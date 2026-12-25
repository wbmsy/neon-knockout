import { GameRoom, TICK_RATE, MAX_PLAYERS } from './lib/gameEngine.mjs';

const TRYSTERO_URLS = {
  nostr: 'https://cdn.jsdelivr.net/npm/trystero@0.22.0/nostr/+esm',
  mqtt: 'https://cdn.jsdelivr.net/npm/trystero@0.22.0/mqtt/+esm',
};

const APP_ID = 'neon-knockout-arena-p2p-v1';

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const RANDOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * Normalize a user-entered passphrase so full-width / case / whitespace differences still match.
 */
export function normalizeRoomCode(raw) {
  const trimmed = String(raw || '').trim();
  const key = trimmed
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return {
    display: trimmed,
    key,
    valid: key.length >= 1 && key.length <= 32,
  };
}

export function generateRandomRoomCode(len = 4) {
  let out = '';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) {
    out += RANDOM_CODE_ALPHABET[bytes[i] % RANDOM_CODE_ALPHABET.length];
  }
  return out;
}

async function hashRoomKey(normalizedKey) {
  const data = new TextEncoder().encode(`nk-v1:${normalizedKey}`);
  if (crypto?.subtle?.digest) {
    const digest = await crypto.subtle.digest('SHA-256', data);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return `nk-${hex.slice(0, 24)}`;
  }
  // Fallback for non-secure HTTP contexts (e.g. LAN testing without HTTPS)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const b of data) {
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= b;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `nk-${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}`;
}

/**
 * Deterministic host precedence comparator.
 * Returns < 0 if `a` has higher host priority than `b`.
 */
function compareHostPriority(a, b) {
  // 1. Active match always wins so ongoing games are never interrupted
  if (Boolean(a.inMatch) !== Boolean(b.inMatch)) {
    return a.inMatch ? -1 : 1;
  }
  // 2. Group with more human players wins over a solo room
  const aHumans = a.humanCount || 0;
  const bHumans = b.humanCount || 0;
  if ((aHumans > 1 || bHumans > 1) && aHumans !== bHumans) {
    return bHumans - aHumans;
  }
  // 3. Earlier room joiner wins
  if (a.joinedAt !== b.joinedAt) {
    return a.joinedAt - b.joinedAt;
  }
  // 4. Lexicographic peerId tiebreaker (100% deterministic across all peers)
  return String(a.peerId).localeCompare(String(b.peerId));
}

/**
 * Serverless WebRTC P2P Transport using Trystero (Nostr relays by default, MQTT fallback).
 * Speaks the exact same JSON protocol as server.mjs so game.js can seamlessly run in
 * either P2P (GitHub Pages) or WebSocket (local Node server) mode.
 */
export class P2PTransport {
  constructor({ onMessage, onStatus } = {}) {
    this.onMessage = onMessage || (() => {});
    this.onStatus = onStatus || (() => {});

    this.mode = 'p2p';
    this.strategy = 'nostr';
    this.roomDisplay = '';
    this.roomKey = '';
    this.playerName = '';
    this.soloOffline = false;

    this.selfId = null;
    this.joinedAt = 0;
    this.trysteroRoom = null;
    this.sendCtrl = null;
    this.sendGame = null;

    this.isHost = false;
    this.hostPeerId = null;
    this.welcomedByHost = false;
    this.peers = new Map(); // peerId -> meta
    this.pendingJoins = new Map(); // peerId -> name
    this.joinedGuests = new Set(); // peerIds registered in engine
    this.spectatorPeers = new Set(); // peerIds spectating

    this.engine = null;
    this.loopTimer = null;
    this.discoveryTimer = null;
    this.joinRetryTimer = null;
    this.lastStepMs = 0;
    this.stepAccum = 0;
    this.lastPhase = 'lobby';
    this.broadcastCounter = 0;
    this.closed = false;
  }

  _emitStatus(patch) {
    this.onStatus({
      mode: this.soloOffline ? 'solo' : 'p2p',
      strategy: this.strategy,
      roomDisplay: this.roomDisplay,
      isHost: this.isHost,
      hostPeerId: this.hostPeerId,
      peerCount: this.peers.size,
      ...patch,
    });
  }

  _getSelfMeta() {
    let humanCount = 0;
    let inMatch = false;
    if (this.isHost && this.engine) {
      for (const p of this.engine.players.values()) {
        if (!p.isBot) humanCount++;
      }
      inMatch = this.engine.phase === 'countdown' || this.engine.phase === 'playing';
    }
    return {
      peerId: this.selfId,
      joinedAt: this.joinedAt,
      hosting: this.isHost,
      inMatch,
      humanCount,
      hostId: this.hostPeerId,
    };
  }

  async connect({ roomCode, playerName = '', soloOffline = false, strategy = 'nostr' }) {
    this.leave();
    this.closed = false;
    this.soloOffline = soloOffline;
    this.playerName = playerName || '';
    this.strategy = strategy === 'mqtt' ? 'mqtt' : 'nostr';
    this.joinedAt = Date.now();

    if (soloOffline) {
      this.selfId = 'local_' + Math.random().toString(36).slice(2, 10);
      this.roomDisplay = 'オフライン練習';
      this.roomKey = 'solo';
      this._becomeHost({ silent: true });
      this._emitStatus({ state: 'connected', text: 'CPU対戦モード（オフライン）' });
      return;
    }

    const norm = normalizeRoomCode(roomCode);
    if (!norm.valid) {
      throw new Error('合言葉を入力してください（1〜32文字）');
    }
    this.roomDisplay = norm.display;
    this.roomKey = await hashRoomKey(norm.key);

    this._emitStatus({ state: 'connecting', text: `合言葉「${this.roomDisplay}」に接続中...` });

    let mod;
    try {
      mod = await import(TRYSTERO_URLS[this.strategy]);
    } catch (err) {
      // Fallback to alternate strategy if primary CDN module fails
      const alt = this.strategy === 'nostr' ? 'mqtt' : 'nostr';
      this.strategy = alt;
      mod = await import(TRYSTERO_URLS[alt]);
    }

    if (this.closed) return;

    this.selfId = mod.selfId;
    const room = mod.joinRoom(
      {
        appId: APP_ID,
        rtcConfig: { iceServers: ICE_SERVERS },
      },
      this.roomKey
    );
    this.trysteroRoom = room;

    const [sendCtrl, onCtrl] = room.makeAction('ctrl');
    const [sendGame, onGame] = room.makeAction('game');
    this.sendCtrl = sendCtrl;
    this.sendGame = sendGame;

    onCtrl((msg, peerId) => {
      if (this.closed || !msg || typeof msg !== 'object') return;
      this._handleCtrl(msg, peerId);
    });

    onGame((msg, peerId) => {
      if (this.closed || !msg || typeof msg !== 'object') return;
      this._handleGameMsg(msg, peerId);
    });

    room.onPeerJoin((peerId) => {
      if (this.closed) return;
      this.peers.set(peerId, { peerId, joinedAt: Number.MAX_SAFE_INTEGER, hosting: false, inMatch: false, humanCount: 0 });
      this._safeSendCtrl({ kind: 'hello', meta: this._getSelfMeta() }, peerId);
      this._emitStatus({ state: 'connected', peerCount: this.peers.size });
    });

    room.onPeerLeave((peerId) => {
      if (this.closed) return;
      this.peers.delete(peerId);
      this.joinedGuests.delete(peerId);
      this.spectatorPeers.delete(peerId);

      if (this.isHost && this.engine) {
        this.engine.removePlayer(peerId);
        this._broadcastLobby();
      } else if (peerId === this.hostPeerId) {
        this._handleHostLost();
      }
      this._emitStatus({ state: 'connected', peerCount: this.peers.size });
    });

    // Wait briefly to discover an existing host; if none responds, host immediately!
    this.discoveryTimer = setTimeout(() => {
      if (this.closed) return;
      if (!this.isHost && !this.hostPeerId) {
        this._becomeHost({ silent: true });
        this._emitStatus({ state: 'connected', text: `合言葉「${this.roomDisplay}」で待機中（ホスト）` });
      }
    }, 1250);
  }

  _safeSendCtrl(payload, targetPeerId) {
    if (!this.sendCtrl || this.closed) return;
    try {
      if (targetPeerId) {
        this.sendCtrl(payload, targetPeerId);
      } else {
        this.sendCtrl(payload);
      }
    } catch {
      // ignore transient RTC channel close
    }
  }

  _safeSendGame(payload, targetPeerId) {
    if (!this.sendGame || this.closed) return;
    try {
      if (targetPeerId) {
        this.sendGame(payload, targetPeerId);
      } else {
        this.sendGame(payload);
      }
    } catch {
      // ignore transient RTC channel close
    }
  }

  _handleCtrl(msg, peerId) {
    switch (msg.kind) {
      case 'hello': {
        if (msg.meta) {
          this.peers.set(peerId, { ...msg.meta, peerId });
        }
        // Reply once so the sender also has our latest metadata
        if (!msg.isAck) {
          this._safeSendCtrl({ kind: 'hello', meta: this._getSelfMeta(), isAck: true }, peerId);
        }
        this._reconcileHost();
        break;
      }

      case 'hostClaim': {
        if (msg.meta) {
          this.peers.set(peerId, { ...msg.meta, peerId, hosting: true });
        }
        this._reconcileHost();
        if (!this.isHost && this.hostPeerId === peerId && !this.welcomedByHost) {
          this._safeSendCtrl({ kind: 'joinPlayer', name: this.playerName }, peerId);
        }
        break;
      }

      case 'joinPlayer': {
        if (!this.isHost || !this.engine) {
          this.pendingJoins.set(peerId, msg.name || '');
          return;
        }
        this._acceptGuestPeer(peerId, msg.name);
        break;
      }

      case 'ping': {
        this._safeSendCtrl({ kind: 'pong', t: msg.t }, peerId);
        break;
      }

      case 'pong': {
        this.onMessage({ type: 'pong', t: msg.t });
        break;
      }
    }
  }

  _reconcileHost() {
    // Check if any peer already explicitly knows an active host we're connected to
    const candidates = [this._getSelfMeta()];
    for (const meta of this.peers.values()) {
      if (meta && meta.peerId) candidates.push(meta);
    }

    // Prefer already-hosting peers if any are hosting
    const activeHosts = candidates.filter((c) => c.hosting);
    let winner;
    if (activeHosts.length > 0) {
      activeHosts.sort(compareHostPriority);
      winner = activeHosts[0];
    } else {
      candidates.sort(compareHostPriority);
      winner = candidates[0];
    }

    if (winner.peerId === this.selfId) {
      if (!this.isHost) {
        clearTimeout(this.discoveryTimer);
        this._becomeHost({ silent: false });
      }
    } else {
      // Another peer is the authoritative host
      clearTimeout(this.discoveryTimer);
      if (this.isHost) {
        this._stopHosting();
      }
      const changedHost = this.hostPeerId !== winner.peerId;
      this.hostPeerId = winner.peerId;
      if (changedHost) {
        this.welcomedByHost = false;
        this._requestJoinFromHost(winner.peerId);
        this._emitStatus({
          state: 'connected',
          isHost: false,
          hostPeerId: winner.peerId,
          text: `合言葉「${this.roomDisplay}」に参加中（ゲスト）`,
        });
      }
    }
  }

  _requestJoinFromHost(hostId) {
    clearTimeout(this.joinRetryTimer);
    this._safeSendCtrl({ kind: 'joinPlayer', name: this.playerName }, hostId);
    this.joinRetryTimer = setTimeout(() => {
      if (!this.closed && !this.isHost && this.hostPeerId === hostId && !this.welcomedByHost) {
        this._safeSendCtrl({ kind: 'joinPlayer', name: this.playerName }, hostId);
      }
    }, 1200);
  }

  _handleHostLost() {
    this.hostPeerId = null;
    this.welcomedByHost = false;
    clearTimeout(this.joinRetryTimer);
    this.onMessage({ type: 'toast', text: 'ホストが切断されました。新しいホストを選出中...' });

    const candidates = [this._getSelfMeta()];
    for (const meta of this.peers.values()) {
      if (meta && meta.peerId) {
        candidates.push({ ...meta, hosting: false, inMatch: false, humanCount: 0 });
      }
    }
    candidates.sort(compareHostPriority);
    const winner = candidates[0];

    if (winner.peerId === this.selfId) {
      this._becomeHost({ silent: false });
      this.onMessage({ type: 'toast', text: 'あなたが新しいホストになりました！' });
    } else {
      this.hostPeerId = winner.peerId;
      // Wait briefly for new host to initialize, then request join
      setTimeout(() => {
        if (!this.closed && !this.isHost && this.hostPeerId === winner.peerId) {
          this._requestJoinFromHost(winner.peerId);
        }
      }, 350);
    }
  }

  _becomeHost({ silent = true } = {}) {
    if (this.isHost && this.engine) return;
    this._stopHosting();

    this.isHost = true;
    this.hostPeerId = this.selfId;
    this.engine = new GameRoom();
    this.lastPhase = this.engine.phase;
    this.broadcastCounter = 0;
    this.joinedGuests.clear();
    this.spectatorPeers.clear();

    const me = this.engine.addHumanPlayer(this.selfId, this.playerName || null);
    if (me) {
      this.onMessage({
        type: 'welcome',
        playerId: this.selfId,
        slot: me.slot,
        name: me.name,
        color: me.color,
      });
    }

    this._startHostLoop();

    // Flush any guest join requests that arrived just before host init finished
    if (this.pendingJoins.size > 0) {
      for (const [gPeerId, gName] of this.pendingJoins.entries()) {
        if (this.peers.has(gPeerId)) {
          this._acceptGuestPeer(gPeerId, gName);
        }
      }
      this.pendingJoins.clear();
    }

    this._broadcastLobby();

    // Announce host authority to all connected peers so they join our GameRoom
    if (!this.soloOffline) {
      this._safeSendCtrl({ kind: 'hostClaim', meta: this._getSelfMeta() });
    }

    if (!silent) {
      this._emitStatus({
        state: 'connected',
        isHost: true,
        hostPeerId: this.selfId,
        text: `合言葉「${this.roomDisplay}」でホスト中`,
      });
    }
  }

  _stopHosting() {
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    this.isHost = false;
    this.engine = null;
    this.joinedGuests.clear();
    this.spectatorPeers.clear();
  }

  _acceptGuestPeer(peerId, name) {
    if (!this.engine) return;
    let player = this.engine.players.get(peerId);
    if (!player) {
      player = this.engine.addHumanPlayer(peerId, name || null);
    } else if (name) {
      this.engine.setPlayerName(peerId, name);
    }

    if (!player) {
      this.spectatorPeers.add(peerId);
      this._safeSendGame(
        { type: 'spectator', reason: `満員（最大${MAX_PLAYERS}人）のため観戦モードです` },
        peerId
      );
      this._safeSendGame(this.engine.getLobbyState(), peerId);
      if (this.engine.phase !== 'lobby') {
        this._safeSendGame(this.engine.getSnapshot(), peerId);
      }
      return;
    }

    this.joinedGuests.add(peerId);
    this._safeSendGame(
      {
        type: 'welcome',
        playerId: peerId,
        slot: player.slot,
        name: player.name,
        color: player.color,
      },
      peerId
    );
    this._broadcastLobby();
    if (this.engine.phase !== 'lobby') {
      this._safeSendGame(this.engine.getSnapshot(), peerId);
    }
  }

  _startHostLoop() {
    if (this.loopTimer) clearInterval(this.loopTimer);
    const stepMs = 1000 / TICK_RATE;
    this.lastStepMs = performance.now();
    this.stepAccum = 0;

    this.loopTimer = setInterval(() => {
      if (!this.isHost || !this.engine) return;
      const now = performance.now();
      const elapsed = Math.min(100, now - this.lastStepMs);
      this.lastStepMs = now;

      if (this.engine.phase === 'countdown' || this.engine.phase === 'playing') {
        this.stepAccum += elapsed;
        let stepped = false;
        let safety = 0;
        while (this.stepAccum >= stepMs && safety < 4) {
          this.stepAccum -= stepMs;
          this.engine.step();
          this.broadcastCounter++;
          stepped = true;
          safety++;
          if (this.engine.phase !== 'countdown' && this.engine.phase !== 'playing') {
            break;
          }
        }
        if (stepped) {
          const hasEvents = this.engine.events.length > 0;
          const phaseChanged = this.engine.phase !== this.lastPhase;
          if (this.broadcastCounter >= 2 || hasEvents || phaseChanged) {
            this.broadcastCounter = 0;
            this._broadcastAll(this.engine.getSnapshot());
          }
        }
      } else {
        this.stepAccum = 0;
        if (this.engine.phase !== this.lastPhase) {
          this._broadcastLobby();
        }
      }
      this.lastPhase = this.engine.phase;
    }, Math.round(stepMs));
  }

  _broadcastAll(obj) {
    this.onMessage(obj);
    if (!this.soloOffline && this.peers.size > 0) {
      this._safeSendGame(obj);
    }
  }

  _broadcastLobby() {
    if (!this.engine) return;
    this._broadcastAll(this.engine.getLobbyState());
  }

  _handleGameMsg(msg, peerId) {
    if (this.isHost) {
      // Guest -> Host command
      this._processHostCommand(peerId, msg);
    } else if (peerId === this.hostPeerId) {
      if (msg.type === 'welcome' || msg.type === 'spectator') {
        this.welcomedByHost = true;
        clearTimeout(this.joinRetryTimer);
      }
      // Host -> Guest state / lobby / welcome / toast
      this.onMessage(msg);
    }
  }

  _processHostCommand(pid, msg) {
    if (!this.engine) return;
    switch (msg.type) {
      case 'input':
        this.engine.setInput(pid, msg);
        break;
      case 'setName':
        if (pid === this.selfId) this.playerName = msg.name || '';
        this.engine.setPlayerName(pid, msg.name);
        this._broadcastLobby();
        break;
      case 'ready':
        this.engine.setPlayerReady(pid, msg.ready);
        this._broadcastLobby();
        break;
      case 'config':
        this.engine.updateConfig(pid, msg);
        this._broadcastLobby();
        break;
      case 'addBot':
        if (pid === this.engine.hostId) {
          this.engine.addBot();
          this._broadcastLobby();
        }
        break;
      case 'removeBot':
        if (pid === this.engine.hostId) {
          this.engine.removeBot(msg.botId);
          this._broadcastLobby();
        }
        break;
      case 'start': {
        const res = this.engine.startMatch(pid);
        if (!res.ok) {
          this._sendToPlayer(pid, { type: 'toast', text: res.reason });
        } else {
          this._broadcastLobby();
          this._broadcastAll(this.engine.getSnapshot());
        }
        break;
      }
      case 'rematch': {
        const res = this.engine.startMatch(pid);
        if (res.ok) {
          this._broadcastAll(this.engine.getSnapshot());
        }
        break;
      }
      case 'toLobby':
        this.engine.returnToLobby(pid);
        this._broadcastLobby();
        break;
    }
  }

  _sendToPlayer(pid, obj) {
    if (pid === this.selfId) {
      this.onMessage(obj);
    } else {
      this._safeSendGame(obj, pid);
    }
  }

  send(msg) {
    if (this.closed || !msg) return;
    if (msg.type === 'setName' && msg.name) {
      this.playerName = msg.name;
    }
    if (msg.type === 'ping') {
      if (this.isHost) {
        this.onMessage({ type: 'pong', t: msg.t, isHostSelf: true });
      } else if (this.hostPeerId) {
        this._safeSendCtrl({ kind: 'ping', t: msg.t }, this.hostPeerId);
      }
      return;
    }
    if (this.isHost) {
      this._processHostCommand(this.selfId, msg);
    } else if (this.hostPeerId) {
      this._safeSendGame(msg, this.hostPeerId);
    }
  }

  leave() {
    this.closed = true;
    clearTimeout(this.discoveryTimer);
    this.discoveryTimer = null;
    clearTimeout(this.joinRetryTimer);
    this.joinRetryTimer = null;
    this.welcomedByHost = false;
    this.pendingJoins.clear();
    this._stopHosting();
    if (this.trysteroRoom) {
      try {
        this.trysteroRoom.leave();
      } catch {
        // ignore
      }
      this.trysteroRoom = null;
    }
    this.sendCtrl = null;
    this.sendGame = null;
    this.hostPeerId = null;
    this.peers.clear();
  }
}
