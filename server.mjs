import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { MiniWebSocketServer } from './lib/ws.mjs';
import { GameRoom, TICK_RATE, MAX_PLAYERS } from './lib/gameEngine.mjs';
import { generateQrSvg, generateQrTerminal } from './lib/qr.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const LIB_DIR = path.join(__dirname, 'lib');
const BROWSER_LIB_FILES = new Set(['gameEngine.mjs', 'qr.mjs']);

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const NGROK_API_URL = (process.env.NGROK_API_URL || 'http://127.0.0.1:4040/api/tunnels').trim();
const AUTO_NGROK = process.argv.includes('--ngrok') || process.env.NGROK === '1' || process.env.NGROK === 'true';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function getLanAddresses() {
  const ifaces = os.networkInterfaces();
  const list = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        const lower = name.toLowerCase();
        let priority = 2;
        if (lower.includes('wi-fi') || lower.includes('wifi') || lower.includes('wlan')) priority = 0;
        else if (lower.includes('eth') || lower.includes('en0') || lower.includes('enp')) priority = 1;
        else if (lower.includes('vethernet') || lower.includes('docker') || lower.includes('wsl') || lower.includes('br-')) priority = 4;
        if (entry.address.startsWith('192.168.')) priority -= 0.5;
        list.push({ name, address: entry.address, priority });
      }
    }
  }
  list.sort((a, b) => a.priority - b.priority);
  return list;
}

async function fetchNgrokTunnels(timeoutMs = 350) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(NGROK_API_URL, { signal: controller.signal });
    if (!res.ok) return [];
    const data = await res.json();
    const tunnels = Array.isArray(data?.tunnels) ? data.tunnels : [];
    const urls = [];
    for (const t of tunnels) {
      const pub = typeof t?.public_url === 'string' ? t.public_url.replace(/\/+$/, '') : '';
      if (!pub || (!pub.startsWith('https://') && !pub.startsWith('http://'))) continue;
      const addr = String(t?.config?.addr || '');
      const matchesPort = !addr || addr.endsWith(`:${PORT}`) || addr === String(PORT);
      urls.push({
        url: pub,
        proto: t.proto || (pub.startsWith('https://') ? 'https' : 'http'),
        matchesPort,
      });
    }
    urls.sort((a, b) => {
      if (a.matchesPort !== b.matchesPort) return a.matchesPort ? -1 : 1;
      if (a.proto !== b.proto) return a.proto === 'https' ? -1 : 1;
      return 0;
    });
    return urls;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function getRequestPublicOrigin(req) {
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (!rawHost) return null;
  const hostNoPort = rawHost.split(':')[0].toLowerCase();
  const isLocal =
    hostNoPort === 'localhost' ||
    hostNoPort === '127.0.0.1' ||
    hostNoPort === '::1' ||
    hostNoPort.startsWith('192.168.') ||
    hostNoPort.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostNoPort);
  if (isLocal) return null;

  const rawProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = rawProto === 'https' || hostNoPort.includes('ngrok') ? 'https' : (rawProto || 'http');
  return `${proto}://${rawHost}`;
}

async function collectConnectionUrls(req = null) {
  const seen = new Set();
  const urls = [];
  const add = (url, name, kind) => {
    const clean = String(url || '').replace(/\/+$/, '');
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    urls.push({ url: clean, name, kind });
  };

  if (PUBLIC_URL) {
    add(PUBLIC_URL, 'PUBLIC_URL', 'ngrok');
  }

  const ngrokTunnels = await fetchNgrokTunnels();
  for (const t of ngrokTunnels) {
    const tag = t.proto === 'https' ? 'ngrok HTTPS' : 'ngrok HTTP';
    add(t.url, tag, 'ngrok');
  }

  if (req) {
    const reqOrigin = getRequestPublicOrigin(req);
    if (reqOrigin) {
      const label = reqOrigin.includes('ngrok') ? 'ngrok (接続中)' : '公開URL';
      add(reqOrigin, label, 'ngrok');
    }
  }

  for (const a of getLanAddresses()) {
    add(`http://${a.address}:${PORT}`, `Wi-Fi / ${a.name}`, 'lan');
  }

  const ngrokActive = urls.some((u) => u.kind === 'ngrok');
  const reqHost = req?.headers?.host || `localhost:${PORT}`;
  const primaryUrl = urls.length > 0 ? urls[0].url : `http://${reqHost}`;

  return { port: PORT, primaryUrl, ngrokActive, urls, maxPlayers: MAX_PLAYERS };
}

function normalizeRoomKey(raw) {
  const key = String(raw || '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return key || '__default__';
}

// Multi-room registry: roomKey -> RoomSession
const rooms = new Map();

function getOrCreateRoom(roomKey) {
  let session = rooms.get(roomKey);
  if (!session) {
    session = {
      key: roomKey,
      room: new GameRoom(),
      clients: new Set(),
      playerIdByClient: new Map(),
      lastPhase: 'lobby',
      broadcastCounter: 0,
    };
    rooms.set(roomKey, session);
  }
  return session;
}

function broadcastToRoom(session, obj) {
  const json = JSON.stringify(obj);
  for (const ws of session.clients) {
    if (ws.readyState === 1) {
      ws.send(json);
    }
  }
}

function broadcastLobby(session) {
  broadcastToRoom(session, session.room.getLobbyState());
}

const server = http.createServer(async (req, res) => {
  const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
  const urlObj = new URL(req.url || '/', `${proto}://${hostHeader}`);
  const pathname = urlObj.pathname;

  if (pathname === '/api/info') {
    const info = await collectConnectionUrls(req);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(info));
    return;
  }

  if (pathname === '/api/qr.svg') {
    let targetUrl = urlObj.searchParams.get('text');
    if (!targetUrl) {
      const info = await collectConnectionUrls(req);
      targetUrl = info.primaryUrl;
    }
    try {
      const svg = generateQrSvg(targetUrl);
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'no-store',
      });
      res.end(svg);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('QR generation failed');
    }
    return;
  }

  // Expose browser-safe shared modules (/lib/gameEngine.mjs, /lib/qr.mjs)
  if (pathname.startsWith('/lib/')) {
    const filename = path.basename(pathname);
    if (!BROWSER_LIB_FILES.has(filename)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }
    const libFile = path.join(LIB_DIR, filename);
    fs.readFile(libFile, (err, content) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(content);
    });
    return;
  }

  // Static files from public/
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const fullPath = path.resolve(PUBLIC_DIR, '.' + safePath);
  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
});

const wss = new MiniWebSocketServer(server);

wss.on('connection', (ws, req) => {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const roomKey = normalizeRoomKey(urlObj.searchParams.get('room'));
  const session = getOrCreateRoom(roomKey);
  const { room } = session;

  session.clients.add(ws);

  const playerId = 'p_' + crypto.randomBytes(4).toString('hex');
  const joined = room.addHumanPlayer(playerId, null);

  if (!joined) {
    ws.send(JSON.stringify({ type: 'spectator', reason: `満員（最大${MAX_PLAYERS}人）のため観戦モードです` }));
    ws.send(JSON.stringify(room.getLobbyState()));
    if (room.phase !== 'lobby') {
      ws.send(JSON.stringify(room.getSnapshot()));
    }
  } else {
    session.playerIdByClient.set(ws, playerId);
    ws.send(JSON.stringify({
      type: 'welcome',
      playerId,
      slot: joined.slot,
      name: joined.name,
      color: joined.color,
    }));
    broadcastLobby(session);
    if (room.phase !== 'lobby') {
      ws.send(JSON.stringify(room.getSnapshot()));
    }
  }

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', t: msg.t }));
      return;
    }

    const pid = session.playerIdByClient.get(ws);
    if (!pid) return;

    switch (msg.type) {
      case 'input':
        room.setInput(pid, msg);
        break;
      case 'setName':
        room.setPlayerName(pid, msg.name);
        broadcastLobby(session);
        break;
      case 'ready':
        room.setPlayerReady(pid, msg.ready);
        broadcastLobby(session);
        break;
      case 'config':
        room.updateConfig(pid, msg);
        broadcastLobby(session);
        break;
      case 'addBot':
        if (pid === room.hostId) {
          room.addBot();
          broadcastLobby(session);
        }
        break;
      case 'removeBot':
        if (pid === room.hostId) {
          room.removeBot(msg.botId);
          broadcastLobby(session);
        }
        break;
      case 'start': {
        const res = room.startMatch(pid);
        if (!res.ok) {
          ws.send(JSON.stringify({ type: 'toast', text: res.reason }));
        } else {
          broadcastLobby(session);
          broadcastToRoom(session, room.getSnapshot());
        }
        break;
      }
      case 'rematch': {
        const res = room.startMatch(pid);
        if (res.ok) {
          broadcastToRoom(session, room.getSnapshot());
        }
        break;
      }
      case 'toLobby':
        room.returnToLobby(pid);
        broadcastLobby(session);
        break;
    }
  });

  ws.on('close', () => {
    session.clients.delete(ws);
    const pid = session.playerIdByClient.get(ws);
    const wasHost = Boolean(pid && pid === room.hostId);
    if (pid) {
      session.playerIdByClient.delete(ws);
      room.removePlayer(pid);
    }

    if (wasHost && session.clients.size > 0) {
      broadcastToRoom(session, {
        type: 'roomClosed',
        reason: 'ホストが退出したためルームが閉じられました',
      });
      for (const client of Array.from(session.clients)) {
        session.clients.delete(client);
        session.playerIdByClient.delete(client);
        try { client.close(); } catch {}
      }
      rooms.delete(session.key);
      return;
    }

    if (pid && session.clients.size > 0) {
      broadcastLobby(session);
    }
    // Remove empty rooms so memory doesn't grow unbounded
    if (session.clients.size === 0) {
      rooms.delete(session.key);
    }
  });
});

// Fixed-timestep 60Hz game loop across all active rooms
setInterval(() => {
  for (const session of rooms.values()) {
    const { room } = session;
    if (room.phase === 'countdown' || room.phase === 'playing') {
      room.step();
      session.broadcastCounter++;
      const hasEvents = room.events.length > 0;
      const phaseChanged = room.phase !== session.lastPhase;
      if (session.broadcastCounter >= 2 || hasEvents || phaseChanged) {
        session.broadcastCounter = 0;
        broadcastToRoom(session, room.getSnapshot());
      }
    } else if (room.phase !== session.lastPhase) {
      broadcastLobby(session);
    }
    session.lastPhase = room.phase;
  }
}, Math.round(1000 / TICK_RATE));

let ngrokProc = null;

async function startNgrokTunnel() {
  const existing = await fetchNgrokTunnels(400);
  if (existing.length > 0) {
    return existing[0].url;
  }

  console.log('  🌐 ngrok トンネルを起動中...');
  const bin = process.platform === 'win32' ? 'ngrok.exe' : 'ngrok';
  let spawnErr = null;
  try {
    ngrokProc = spawn(bin, ['http', String(PORT)], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
  } catch (err) {
    spawnErr = err;
  }

  if (spawnErr || !ngrokProc) {
    console.error('  ⚠ ngrok の起動に失敗しました。ngrok がインストールされているか確認してください。');
    return null;
  }

  let stderrBuf = '';
  ngrokProc.stderr?.on('data', (d) => {
    stderrBuf += d.toString();
  });
  ngrokProc.on('error', (err) => {
    spawnErr = err;
  });

  for (let i = 0; i < 25; i++) {
    if (spawnErr || ngrokProc.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 400));
    const tunnels = await fetchNgrokTunnels(400);
    if (tunnels.length > 0) {
      return tunnels[0].url;
    }
  }

  if (spawnErr?.code === 'ENOENT') {
    console.error('  ⚠ `ngrok` コマンドが見つかりません。https://ngrok.com/download からインストールしてください。');
  } else {
    console.error('  ⚠ ngrok トンネルの取得がタイムアウトしました。`ngrok config add-authtoken <TOKEN>` が設定済みか確認してください。');
    if (stderrBuf.trim()) console.error('  ' + stderrBuf.trim().split('\n')[0]);
  }
  return null;
}

function cleanupAndExit() {
  if (ngrokProc && !ngrokProc.killed) {
    ngrokProc.kill('SIGTERM');
  }
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}

process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);

server.listen(PORT, HOST, async () => {
  let autoNgrokUrl = null;
  if (AUTO_NGROK) {
    autoNgrokUrl = await startNgrokTunnel();
  }

  const info = await collectConnectionUrls();
  const primaryUrl = autoNgrokUrl || info.primaryUrl;

  console.log('');
  console.log('=======================================================');
  console.log(`   ⚡ NEON KNOCKOUT - Up to ${MAX_PLAYERS}P Online P2P / LAN Arena ⚡`);
  console.log('=======================================================');
  console.log(`  PC (この端末):   http://localhost:${PORT}`);
  for (const item of info.urls) {
    const icon = item.kind === 'ngrok' ? '🌐' : '📶';
    console.log(`  ${icon} ${item.name}: ${item.url}`);
  }
  if (!info.ngrokActive && !AUTO_NGROK) {
    console.log(`  💡 ngrok公開する場合: 別ターミナルで "ngrok http ${PORT}" または "node server.mjs --ngrok"`);
  }
  console.log('');
  console.log(`  📱 スマホでQRコードを読み取って参加 (${primaryUrl}):`);
  console.log('');
  try {
    console.log(generateQrTerminal(primaryUrl));
  } catch {
    // ignore
  }
  console.log('');
  console.log('  終了するには Ctrl+C を押してください');
  console.log('=======================================================');
});
