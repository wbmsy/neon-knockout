import { SoundEngine } from './audio.js';
import { VisualSettings } from './visualSettings.js';
import { P2PTransport, normalizeRoomCode, generateRandomRoomCode } from './p2p.js';
import { PLAYER_COLORS } from './lib/gameEngine.mjs';
import { generateQrSvg } from './lib/qr.mjs';

const ARENA_W = 1600;
const ARENA_H = 1040;
const CX = ARENA_W / 2;
const CY = ARENA_H / 2;

const ITEM_META = {
  overdrive: { label: '⚡', name: 'OVERDRIVE', color: '#ffe600', ranged: false },
  bomb: { label: '💣', name: 'PLASMA BOMB', color: '#ff5533', ranged: true },
  railgun: { label: '🔫', name: 'RAILGUN (1発)', color: '#00f5d4', ranged: true },
  scatter: { label: '🔱', name: 'TRIPLE SHOT (1発)', color: '#ff55cc', ranged: true },
  boomerang: { label: '🪃', name: 'BOOMERANG (1発)', color: '#38ff9c', ranged: true },
  shield: { label: '🛡️', name: 'AURA SHIELD', color: '#55d6ff', ranged: false },
  shockwave: { label: '🌀', name: 'SHOCKWAVE', color: '#c066ff', ranged: false },
  repair: { label: '💚', name: 'REPAIR -40%', color: '#44ff88', ranged: false },
};

const STAGE_GEOM = {
  ring: {
    baseRadius: 465,
    bumpers: [
      { x: CX - 250, y: CY - 200, r: 28 },
      { x: CX + 250, y: CY - 200, r: 28 },
      { x: CX - 250, y: CY + 200, r: 28 },
      { x: CX + 250, y: CY + 200, r: 28 },
    ],
  },
  cross: {
    armHalfW: 215,
    armHalfL: 475,
    boostPads: [
      { x: CX - 320, y: CY, r: 38, dx: 1, dy: 0 },
      { x: CX + 320, y: CY, r: 38, dx: -1, dy: 0 },
      { x: CX, y: CY - 320, r: 38, dx: 0, dy: 1 },
      { x: CX, y: CY + 320, r: 38, dx: 0, dy: -1 },
    ],
  },
  ice: {
    baseRadius: 470,
    core: { x: CX, y: CY, r: 48 },
  },
};

// Precomputed deterministic ambient particles & crystalline ice facets (zero per-frame allocations)
const AMBIENT_MOTES = Array.from({ length: 48 }, (_, i) => {
  const s1 = Math.sin(i * 12.9898) * 43758.5453;
  const s2 = Math.sin((i + 17) * 78.233) * 24634.6345;
  const s3 = Math.sin((i + 31) * 39.425) * 19531.1234;
  return {
    u: s1 - Math.floor(s1),
    v: s2 - Math.floor(s2),
    r: 1.1 + (s3 - Math.floor(s3)) * 2.1,
    speed: 0.008 + ((i % 7) * 0.003),
    phase: i * 1.17,
  };
});

const ICE_FACETS = [
  [[-360, -180], [-190, -290], [-110, -130], [-250, -50]],
  [[140, -320], [340, -170], [220, -40], [95, -145]],
  [[-330, 120], [-160, 75], [-100, 260], [-270, 290]],
  [[155, 90], [360, 130], [280, 290], [105, 235]],
  [[-120, -390], [115, -390], [70, -240], [-75, -240]],
  [[-115, 390], [115, 390], [75, 245], [-70, 245]],
];

// DOM references
const appEl = document.getElementById('app');
const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');

const hudEl = document.getElementById('hud');
const hudPlayersEl = document.getElementById('hud-players');
const hudTimerEl = document.getElementById('hud-timer');
const hudPingEl = document.getElementById('hud-ping');
const bannerEl = document.getElementById('banner');
const suddenAlertEl = document.getElementById('sudden-alert');
const killFeedEl = document.getElementById('kill-feed');
const toastEl = document.getElementById('toast');

const entryOverlay = document.getElementById('entry-overlay');
const entryNameInput = document.getElementById('entry-name');
const entryRoomInput = document.getElementById('entry-room');
const btnRandomCode = document.getElementById('btn-random-code');
const modeSwitchWrap = document.getElementById('mode-switch-wrap');
const relaySwitchWrap = document.getElementById('relay-switch-wrap');
const transportSelector = document.getElementById('transport-selector');
const relaySelector = document.getElementById('relay-selector');
const btnJoinRoom = document.getElementById('btn-join-room');
const btnEntryLocal = document.getElementById('btn-entry-local');
const btnEntrySolo = document.getElementById('btn-entry-solo');
const entryStatusEl = document.getElementById('entry-status');

const lobbyOverlay = document.getElementById('lobby-overlay');
const lobbyRoomBadge = document.getElementById('lobby-room-badge');
const p2pStatusPill = document.getElementById('p2p-status-pill');
const btnCopyCode = document.getElementById('btn-copy-code');
const btnLeaveRoom = document.getElementById('btn-leave-room');
const resultOverlay = document.getElementById('result-overlay');
const touchControlsEl = document.getElementById('touch-controls');

const inputName = document.getElementById('input-name');
const btnSaveName = document.getElementById('btn-save-name');
const playerCountEl = document.getElementById('player-count');
const playersListEl = document.getElementById('players-list');
const stageListEl = document.getElementById('stage-list');
const stockSelectorEl = document.getElementById('stock-selector');
const btnItemsToggle = document.getElementById('btn-items-toggle');
const btnAddBot = document.getElementById('btn-add-bot');
const btnRemBot = document.getElementById('btn-rem-bot');
const btnStart = document.getElementById('btn-start');
const btnSoloBot = document.getElementById('btn-solo-bot');
const btnReady = document.getElementById('btn-ready');
const waitingMsg = document.getElementById('waiting-msg');
const hostHint = document.getElementById('host-hint');

const qrImg = document.getElementById('qr-img');
const lanSelect = document.getElementById('lan-select');
const btnCopyUrl = document.getElementById('btn-copy-url');
const btnRefreshNet = document.getElementById('btn-refresh-net');
const netBadgeEl = document.getElementById('net-badge');
const wifiDescEl = document.getElementById('wifi-desc');

const resultTitleEl = document.getElementById('result-title');
const resultWinnerEl = document.getElementById('result-winner');
const resultTableEl = document.getElementById('result-table');
const btnRematch = document.getElementById('btn-rematch');
const btnBackLobby = document.getElementById('btn-back-lobby');
const resultWait = document.getElementById('result-wait');

const btnSound = document.getElementById('btn-sound');
const btnLobbySound = document.getElementById('btn-lobby-sound');
const btnFlicker = document.getElementById('btn-flicker');
const btnLobbyFlicker = document.getElementById('btn-lobby-flicker');
const btnEntryFlicker = document.getElementById('btn-entry-flicker');
const btnTouchToggle = document.getElementById('btn-touch-toggle');
const btnFullscreen = document.getElementById('btn-fullscreen');
const btnLobbyFs = document.getElementById('btn-lobby-fs');
const btnHudLobby = document.getElementById('btn-hud-lobby');
const rotateOverlay = document.getElementById('rotate-overlay');
const btnRotateFs = document.getElementById('btn-rotate-fs');
const btnRotateDismiss = document.getElementById('btn-rotate-dismiss');

const stickZone = document.getElementById('stick-zone');
const stickBase = document.getElementById('stick-base');
const stickKnob = document.getElementById('stick-knob');
const btnAtk = document.getElementById('btn-atk');
const btnDash = document.getElementById('btn-dash');
const btnParry = document.getElementById('btn-parry');
const chargeCircle = btnAtk.querySelector('.charge-ring circle');
const guardCircle = btnParry.querySelector('.guard-ring-fill');
const parrySubLabel = btnParry.querySelector('.act-sub');

const sound = new SoundEngine();
const visualSettings = new VisualSettings();

// App State
let ws = null;
let p2p = null;
let activeMode = null; // 'p2p' | 'solo' | 'ws'
let preferredMode = 'p2p';
let preferredRelay = 'nostr';
let localServerInfo = null;
let currentRoomCode = '';
let wsReconnectTimer = null;

let myId = null;
let myReady = false;
let lobbyState = null;
let gameState = null;
let currentPhase = 'entry';
let touchVisible = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
let isMobileTouch = touchVisible && (Math.min(window.screen?.width || 9999, window.screen?.height || 9999) <= 900 || window.matchMedia?.('(pointer: coarse)').matches);
let rotatePromptDismissed = false;
let toastTimer = null;
let bannerTimer = null;
let suddenAlertTimer = null;
let suddenAlertHideTimer = null;
let pingMs = null;
let lastStateReceivedAt = 0;
let lastStateTick = -1;
let lastHudTimerStr = '';
let lastHudPlayersSig = '';
const hudGuardFills = new Map(); // playerId -> HTMLElement
const knownPlayerMeta = new Map(); // playerId -> { name, color, slot }

// Viewport mapping (updated on resize)
const view = { width: 1, height: 1, scale: 1, offsetX: 0, offsetY: 0 };

// Input state
const keys = new Set();
const touchInput = { mx: 0, my: 0, atk: false, dash: false, guard: false };
const mouseInput = { active: false, atk: false, dash: false, aimAngle: null };
let lastInputSent = '';
let lastInputSentAt = 0;
let lastInputActiveAt = 0;
let inputSeq = 0;
const P2P_INPUT_HEARTBEAT_MS = 120;
const P2P_NEUTRAL_REPEAT_MS = 500;

// Visual / Interpolation state
const smoothPlayers = new Map(); // id -> { x, y, a, trail: [] }
const particles = [];
const slashes = [];
const shockwaves = [];
const laserBeams = [];
const floatTexts = [];
const bumperFlash = new Map();
let screenShake = 0;
let flashAlpha = 0;
let flashColor = '#ffffff';
let suddenIntroTimer = 0;
const SUDDEN_INTRO_DURATION = 2.4;

function vibrate(pattern) {
  if (navigator.vibrate) {
    try { navigator.vibrate(pattern); } catch {}
  }
}

function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

function showBanner(text, { duration = 900 } = {}) {
  bannerEl.textContent = text;
  bannerEl.className = '';
  bannerEl.classList.remove('hidden');
  // Re-trigger pop animation (skip aggressive re-pop when reduceFlicker is active)
  if (!visualSettings.reduceFlicker) {
    void bannerEl.offsetWidth;
  }
  clearTimeout(bannerTimer);
  if (duration > 0) {
    bannerTimer = setTimeout(() => bannerEl.classList.add('hidden'), duration);
  }
}

function updateSuddenAlertPosition() {
  if (!suddenAlertEl) return;
  const wrap = document.getElementById('stage-wrap');
  if (!wrap) return;
  const rect = wrap.getBoundingClientRect();
  const hudVisible = hudEl && !hudEl.classList.contains('hidden');
  const hudBottom = hudVisible ? Math.max(0, hudEl.getBoundingClientRect().bottom - rect.top) : 0;
  const topPx = Math.round(Math.min(rect.height * 0.28, hudBottom + 6));
  suddenAlertEl.style.setProperty('--sudden-alert-top', `${Math.max(8, topPx)}px`);
}

function hideSuddenAlert() {
  clearTimeout(suddenAlertTimer);
  clearTimeout(suddenAlertHideTimer);
  if (suddenAlertEl) {
    suddenAlertEl.classList.remove('exiting');
    suddenAlertEl.classList.add('hidden');
  }
}

function showSuddenAlert(duration = 2500) {
  if (!suddenAlertEl) return;
  clearTimeout(suddenAlertTimer);
  clearTimeout(suddenAlertHideTimer);
  updateSuddenAlertPosition();
  suddenAlertEl.classList.remove('exiting', 'hidden');
  if (!visualSettings.reduceFlicker) {
    void suddenAlertEl.offsetWidth;
  }
  if (duration > 0) {
    const exitAnimMs = visualSettings.reduceFlicker ? 0 : 260;
    const holdMs = Math.max(0, duration - exitAnimMs);
    suddenAlertTimer = setTimeout(() => {
      if (exitAnimMs > 0) {
        suddenAlertEl.classList.add('exiting');
        suddenAlertHideTimer = setTimeout(() => {
          suddenAlertEl.classList.remove('exiting');
          suddenAlertEl.classList.add('hidden');
        }, exitAnimMs);
      } else {
        suddenAlertEl.classList.add('hidden');
      }
    }, holdMs);
  }
}

function sanitizeHexColor(val, fallback = '#00f0ff') {
  return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val) ? val : fallback;
}

function sanitizeColorObj(color, fallbackPrimary = '#00f0ff', fallbackDark = '#004966') {
  const primary = sanitizeHexColor(color?.primary, fallbackPrimary);
  const dark = sanitizeHexColor(color?.dark, fallbackDark);
  const glow = sanitizeHexColor(color?.glow, primary);
  return { primary, dark, glow };
}

function safeInt(val, min = -99999, max = 99999, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function safeFloat(val, min = -100000, max = 100000, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function safeText(val, maxLen = 40, fallback = '') {
  if (val === null || val === undefined) return fallback;
  return String(val).slice(0, maxLen);
}

function sanitizeLobbyMessage(msg) {
  const players = Array.isArray(msg.players)
    ? msg.players.slice(0, 16).map((p) => ({
      id: safeText(p?.id, 48),
      name: safeText(p?.name, 20, 'PLAYER'),
      slot: safeInt(p?.slot, 0, 15, 0),
      isHost: Boolean(p?.isHost),
      isBot: Boolean(p?.isBot),
      ready: Boolean(p?.ready),
      color: sanitizeColorObj(p?.color),
    }))
    : [];
  const stages = Array.isArray(msg.stages)
    ? msg.stages.slice(0, 12).map((st) => ({
      id: safeText(st?.id, 24),
      name: safeText(st?.name, 32),
      subtitle: safeText(st?.subtitle, 80),
    }))
    : [];
  return {
    type: 'lobby',
    phase: safeText(msg.phase, 16, 'lobby'),
    hostId: msg.hostId ? safeText(msg.hostId, 48) : null,
    stageId: safeText(msg.stageId, 24, 'ring'),
    stocks: safeInt(msg.stocks, 1, 10, 3),
    itemsEnabled: Boolean(msg.itemsEnabled),
    maxPlayers: safeInt(msg.maxPlayers, 2, 16, 10),
    players,
    stages,
  };
}

function sanitizeStateMessage(msg) {
  const allowedPhases = new Set(['lobby', 'countdown', 'playing', 'result']);
  const phase = allowedPhases.has(msg.phase) ? msg.phase : 'playing';
  const tick = typeof msg.t === 'number' && Number.isFinite(msg.t)
    ? Math.max(0, Math.floor(msg.t))
    : null;
  const players = Array.isArray(msg.players)
    ? msg.players.slice(0, 16).map((p) => {
      const id = safeText(p?.id, 48);
      const cached = knownPlayerMeta.get(id);
      const slot = safeInt(p?.slot, 0, 15, cached?.slot ?? 0);
      const paletteFallback = PLAYER_COLORS[slot % PLAYER_COLORS.length] || PLAYER_COLORS[0];
      const name = p?.name
        ? safeText(p.name, 20, 'PLAYER')
        : (cached?.name || 'PLAYER');
      const color = p?.color
        ? sanitizeColorObj(p.color, paletteFallback.primary, paletteFallback.dark)
        : sanitizeColorObj(cached?.color || paletteFallback, paletteFallback.primary, paletteFallback.dark);
      if (id && (p?.name || p?.color || !cached)) {
        knownPlayerMeta.set(id, { name, color, slot });
      }
      return {
        id,
        name,
        slot,
        color,
        x: safeFloat(p?.x, -5000, 5000, CX),
        y: safeFloat(p?.y, -5000, 5000, CY),
        vx: safeFloat(p?.vx, -5000, 5000, 0),
        vy: safeFloat(p?.vy, -5000, 5000, 0),
        a: safeFloat(p?.a, -100, 100, 0),
        alive: Boolean(p?.alive),
        stocks: safeInt(p?.stocks, 0, 20, 0),
        dmg: safeInt(p?.dmg, 0, 9999, 0),
        kos: safeInt(p?.kos, 0, 999, 0),
        dmgDealt: safeInt(p?.dmgDealt, 0, 999999, 0),
        charge: safeFloat(p?.charge, 0, 5, 0),
        dash: Boolean(p?.dash),
        dashCd: safeFloat(p?.dashCd, 0, 10, 0),
        invuln: Boolean(p?.invuln),
        guard: Boolean(p?.guard),
        parry: Boolean(p?.parry),
        guardE: safeFloat(p?.guardE, 0, 1, 1),
        guardCd: safeFloat(p?.guardCd, 0, 10, 0),
        stun: Boolean(p?.stun),
        guardBroken: Boolean(p?.guardBroken),
        overdrive: Boolean(p?.overdrive),
        shield: Boolean(p?.shield),
        bomb: Boolean(p?.bomb),
        weapon: p?.weapon ? safeText(p.weapon, 24) : (p?.bomb ? 'bomb' : null),
      };
    })
    : [];
  const items = Array.isArray(msg.items)
    ? msg.items.slice(0, 20).map((it) => ({
      id: safeInt(it?.id, 0, 10000000, 0),
      type: safeText(it?.type, 24),
      x: safeFloat(it?.x, -5000, 5000, CX),
      y: safeFloat(it?.y, -5000, 5000, CY),
    }))
    : [];
  const projectiles = Array.isArray(msg.projectiles)
    ? msg.projectiles.slice(0, 40).map((pr) => ({
      id: safeInt(pr?.id, 0, 10000000, 0),
      type: safeText(pr?.type, 24, 'bomb'),
      x: safeFloat(pr?.x, -5000, 5000, CX),
      y: safeFloat(pr?.y, -5000, 5000, CY),
      vx: safeFloat(pr?.vx, -5000, 5000, 0),
      vy: safeFloat(pr?.vy, -5000, 5000, 0),
      color: sanitizeHexColor(pr?.color, '#ff6622'),
    }))
    : [];
  const events = Array.isArray(msg.events) ? msg.events.slice(0, 32) : [];
  const winnerIds = Array.isArray(msg.winnerIds)
    ? msg.winnerIds.slice(0, 16).map((id) => safeText(id, 48))
    : [];
  const placements = Array.isArray(msg.placements)
    ? msg.placements.slice(0, 16).map((id) => safeText(id, 48))
    : [];
  return {
    type: 'state',
    t: tick,
    phase,
    hostId: msg.hostId ? safeText(msg.hostId, 48) : (gameState?.hostId ?? lobbyState?.hostId ?? null),
    stageId: msg.stageId ? safeText(msg.stageId, 24, 'ring') : (gameState?.stageId ?? lobbyState?.stageId ?? 'ring'),
    matchTime: safeFloat(msg.matchTime, 0, 86400, 0),
    shrink: safeFloat(msg.shrink, 0.2, 2.0, 1.0),
    suddenDeath: Boolean(msg.suddenDeath),
    pulseWarning: safeFloat(msg.pulseWarning, 0, 1, 0),
    players,
    items,
    projectiles,
    events,
    winnerIds,
    placements,
  };
}

function pushKillFeed({ killerName, playerName, color }) {
  const el = document.createElement('div');
  el.className = 'kill-item';
  el.style.borderRightColor = sanitizeHexColor(color, '#ff2e97');
  if (killerName) {
    el.appendChild(document.createTextNode('💥 '));
    const kStrong = document.createElement('strong');
    kStrong.textContent = safeText(killerName, 20);
    el.appendChild(kStrong);
    el.appendChild(document.createTextNode(' が '));
    const pStrong = document.createElement('strong');
    pStrong.textContent = safeText(playerName, 20);
    el.appendChild(pStrong);
    el.appendChild(document.createTextNode(' を吹き飛ばした！'));
  } else {
    el.appendChild(document.createTextNode('💀 '));
    const pStrong = document.createElement('strong');
    pStrong.textContent = safeText(playerName, 20);
    el.appendChild(pStrong);
    el.appendChild(document.createTextNode(' が場外落下！'));
  }
  killFeedEl.appendChild(el);
  while (killFeedEl.children.length > 4) killFeedEl.firstChild.remove();
  setTimeout(() => el.remove(), 4200);
}

// ================= NETWORK / TRANSPORT (P2P + WEBSOCKET HYBRID) =================
function buildInviteUrl(baseUrl, roomCode, relay) {
  const url = new URL(baseUrl || getPageBaseUrl());
  url.search = '';
  url.hash = '';
  if (roomCode) {
    url.searchParams.set('room', roomCode);
  }
  if (activeMode === 'p2p' && relay && relay !== 'nostr') {
    url.searchParams.set('relay', relay);
  }
  return url.toString();
}

function getPageBaseUrl() {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  return url.toString();
}

function syncUrlRoomParam(roomCode) {
  try {
    const url = new URL(location.href);
    if (roomCode) {
      url.searchParams.set('room', roomCode);
    } else {
      url.searchParams.delete('room');
    }
    if (activeMode === 'p2p' && preferredRelay !== 'nostr') {
      url.searchParams.set('relay', preferredRelay);
    } else {
      url.searchParams.delete('relay');
    }
    history.replaceState(null, '', url.toString());
  } catch {
    // ignore history API restriction
  }
}

function setEntryStatus(text, isError = false) {
  if (!text) {
    entryStatusEl.classList.add('hidden');
    entryStatusEl.textContent = '';
    return;
  }
  entryStatusEl.textContent = text;
  entryStatusEl.style.color = isError ? '#ff7799' : '#00f0ff';
  entryStatusEl.style.borderColor = isError ? 'rgba(255,80,120,0.5)' : 'rgba(0,240,255,0.35)';
  entryStatusEl.classList.remove('hidden');
}

function handleIncomingMessage(msg) {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'pong') {
    if (msg.isHostSelf) {
      hudPingEl.textContent = 'HOST';
      hudPingEl.style.color = '#a8ff00';
      return;
    }
    pingMs = Math.max(1, Math.round(performance.now() - msg.t));
    hudPingEl.textContent = `${pingMs} ms`;
    hudPingEl.style.color = pingMs < 55 ? '#00f0ff' : pingMs < 130 ? '#ffe755' : '#ff5577';
    return;
  }

  if (msg.type === 'welcome') {
    myId = safeText(msg.playerId, 48);
    const savedName = localStorage.getItem('nk_name');
    if (savedName) {
      inputName.value = savedName;
      if (msg.name !== savedName) {
        send({ type: 'setName', name: savedName });
      }
    } else {
      inputName.value = safeText(msg.name, 12);
    }
    setEntryStatus('');
    return;
  }

  if (msg.type === 'spectator') {
    showToast(safeText(msg.reason, 160, '観戦モードです'));
    setEntryStatus('');
    return;
  }

  if (msg.type === 'roomClosed') {
    const reason = safeText(msg.reason, 160) || 'ホストが退出したためルームが閉じられました';
    leaveRoomToEntry();
    setEntryStatus(reason, true);
    showToast(reason);
    return;
  }

  if (msg.type === 'toast') {
    showToast(safeText(msg.text, 160));
    return;
  }

  if (msg.type === 'lobby') {
    lobbyState = sanitizeLobbyMessage(msg);
    for (const p of lobbyState.players) {
      if (p.id) {
        knownPlayerMeta.set(p.id, { name: p.name, color: p.color, slot: p.slot });
      }
    }
    if (lobbyState.phase === 'lobby') {
      lastStateTick = -1;
      lastInputSent = '';
      switchPhase('lobby');
    }
    renderLobby();
    return;
  }

  if (msg.type === 'events') {
    if (Array.isArray(msg.events)) {
      for (const e of msg.events.slice(0, 32)) handleGameEvent(e);
    }
    return;
  }

  if (msg.type === 'state') {
    const nextState = sanitizeStateMessage(msg);
    const hostChanged = Boolean(
      gameState && nextState.hostId && gameState.hostId && nextState.hostId !== gameState.hostId
    );
    const phaseChanged = Boolean(gameState && nextState.phase !== gameState.phase);
    if (hostChanged || (nextState.phase === 'countdown' && currentPhase !== 'countdown')) {
      lastStateTick = -1;
    }
    if (nextState.t !== null && !phaseChanged && nextState.t < lastStateTick) {
      // Ignore stale out-of-order UDP snapshot positions; still process any attached events
      if (nextState.events && nextState.events.length > 0) {
        for (const e of nextState.events) handleGameEvent(e);
      }
      return;
    }
    if (nextState.t !== null && nextState.t > lastStateTick) {
      lastStateTick = nextState.t;
    }
    gameState = nextState;
    lastStateReceivedAt = performance.now();
    if (gameState.phase !== currentPhase) {
      switchPhase(gameState.phase);
    }
    if (gameState.events && gameState.events.length > 0) {
      for (const e of gameState.events) handleGameEvent(e);
    }
    updateHud();
    if (gameState.phase === 'result') {
      renderResult();
    }
  }
}

function disconnectAll() {
  clearTimeout(wsReconnectTimer);
  wsReconnectTimer = null;
  if (ws) {
    const oldWs = ws;
    ws = null;
    try { oldWs.close(); } catch {}
  }
  if (p2p) {
    p2p.leave();
    p2p = null;
  }
  myId = null;
  myReady = false;
  lobbyState = null;
  gameState = null;
  lastStateTick = -1;
  lastHudTimerStr = '';
  lastHudPlayersSig = '';
  hudGuardFills.clear();
  knownPlayerMeta.clear();
  smoothPlayers.clear();
  lastInputSent = '';
  lastInputSentAt = 0;
  lastInputActiveAt = 0;
  inputSeq = 0;
}

function leaveRoomToEntry() {
  disconnectAll();
  activeMode = null;
  currentRoomCode = '';
  syncUrlRoomParam('');
  setEntryStatus('');
  switchPhase('entry');
}

function connectWS(roomCode = '') {
  disconnectAll();
  activeMode = 'ws';
  currentRoomCode = roomCode;
  syncUrlRoomParam(roomCode);

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const query = roomCode ? `?room=${encodeURIComponent(roomCode)}` : '';
  const socket = new WebSocket(`${proto}//${location.host}${query}`);
  ws = socket;

  setEntryStatus(roomCode ? `ローカルサーバー「${roomCode}」に接続中...` : 'ローカルサーバーに接続中...');

  socket.addEventListener('open', () => {
    if (ws !== socket) return;
    const savedName = localStorage.getItem('nk_name') || entryNameInput.value.trim();
    if (savedName) {
      localStorage.setItem('nk_name', savedName);
      inputName.value = savedName;
      send({ type: 'setName', name: savedName });
    }
    updateRoomHeaderAndInvite();
  });

  socket.addEventListener('message', (ev) => {
    if (ws !== socket) return;
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handleIncomingMessage(msg);
  });

  socket.addEventListener('close', () => {
    if (ws !== socket) return;
    ws = null;
    showToast('サーバー接続が切れました。再接続中...');
    wsReconnectTimer = setTimeout(() => {
      if (activeMode === 'ws') connectWS(currentRoomCode);
    }, 1500);
  });
}

async function connectP2P({ roomCode = '', soloOffline = false } = {}) {
  disconnectAll();
  activeMode = soloOffline ? 'solo' : 'p2p';

  const savedName = entryNameInput.value.trim() || localStorage.getItem('nk_name') || '';
  if (savedName) {
    localStorage.setItem('nk_name', savedName);
    inputName.value = savedName;
  }

  if (soloOffline) {
    currentRoomCode = '';
    syncUrlRoomParam('');
  } else {
    const norm = normalizeRoomCode(roomCode);
    if (!norm.valid) {
      setEntryStatus('合言葉を1〜32文字で入力してください', true);
      activeMode = null;
      return;
    }
    currentRoomCode = norm.display;
    syncUrlRoomParam(currentRoomCode);
  }

  btnJoinRoom.disabled = true;
  p2p = new P2PTransport({
    onMessage: (msg) => handleIncomingMessage(msg),
    onStatus: (st) => {
      if (st.strategy && st.strategy !== preferredRelay && activeMode === 'p2p') {
        preferredRelay = st.strategy;
        updateEntryModeUI();
        syncUrlRoomParam(currentRoomCode);
      }
      if (st.state === 'connecting' && st.text) {
        setEntryStatus(st.text);
      } else if (st.state === 'connected') {
        setEntryStatus('');
      }
      updateRoomHeaderAndInvite(st);
    },
  });

  try {
    await p2p.connect({
      roomCode: currentRoomCode,
      playerName: savedName,
      soloOffline,
      strategy: preferredRelay,
    });
    updateRoomHeaderAndInvite();
  } catch (err) {
    setEntryStatus(`接続エラー: ${err?.message || 'P2P接続に失敗しました'}`, true);
    disconnectAll();
    activeMode = null;
  } finally {
    btnJoinRoom.disabled = false;
  }
}

function send(obj) {
  if (activeMode === 'ws') {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(obj));
    }
  } else if (p2p) {
    p2p.send(obj);
  }
}

// Ping loop
setInterval(() => {
  if (activeMode === 'ws' && ws && ws.readyState === 1) {
    send({ type: 'ping', t: performance.now() });
  } else if (activeMode === 'p2p' && p2p) {
    send({ type: 'ping', t: performance.now() });
  } else if (activeMode === 'solo') {
    hudPingEl.textContent = 'SOLO';
    hudPingEl.style.color = '#ffae00';
  }
}, 2000);

// Detect if local Node server (/api/info) is available
async function detectLocalServer(timeoutMs = 700) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch('/api/info', {
      signal: controller.signal,
      headers: { 'ngrok-skip-browser-warning': 'true' },
    });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) return null;
    const data = await res.json();
    if (!data || !Array.isArray(data.urls)) return null;
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function updateP2PStatusPill(p2pStatus = null) {
  if (!p2pStatusPill) return;
  if (activeMode !== 'p2p') {
    p2pStatusPill.classList.add('hidden');
    p2pStatusPill.className = 'status-pill hidden';
    return;
  }
  const relayCount = p2pStatus?.relayCount ?? p2p?.relayCount ?? 0;
  const peerCount = p2pStatus?.peerCount ?? p2p?.peers?.size ?? 0;
  const directPeerCount = p2pStatus?.directPeerCount ?? p2p?._countDirectPeers?.() ?? 0;
  p2pStatusPill.classList.remove('hidden');
  if (p2pStatus?.state === 'error') {
    p2pStatusPill.className = 'status-pill err';
    p2pStatusPill.textContent = '✕ 中継エラー';
  } else if (peerCount > 0) {
    p2pStatusPill.className = 'status-pill ok';
    if (directPeerCount >= peerCount) {
      p2pStatusPill.textContent = `● P2P直結 (相手${peerCount}人)`;
    } else if (directPeerCount > 0) {
      p2pStatusPill.textContent = `● 接続済 (P2P:${directPeerCount} / 中継:${peerCount - directPeerCount})`;
    } else {
      p2pStatusPill.textContent = `● 中継接続 (相手${peerCount}人)`;
    }
  } else if (relayCount === 0) {
    p2pStatusPill.className = 'status-pill warn';
    p2pStatusPill.textContent = '⏳ 中継接続中...';
  } else {
    p2pStatusPill.className = 'status-pill ok';
    p2pStatusPill.textContent = `● 中継${relayCount}本OK・相手待ち`;
  }
}

function updateRoomHeaderAndInvite(p2pStatus = null) {
  if (activeMode === 'solo') {
    lobbyRoomBadge.textContent = '🤖 CPU練習モード（オフライン）';
    btnCopyCode.classList.add('hidden');
  } else if (activeMode === 'p2p') {
    const roleLabel = p2p?.isHost ? 'HOST' : 'GUEST';
    lobbyRoomBadge.textContent = `🔑 合言葉: ${currentRoomCode} (${roleLabel})`;
    btnCopyCode.classList.remove('hidden');
  } else if (activeMode === 'ws') {
    lobbyRoomBadge.textContent = currentRoomCode
      ? `🔑 合言葉: ${currentRoomCode} (ローカル)`
      : '📶 ローカル共通ロビー';
    btnCopyCode.classList.toggle('hidden', !currentRoomCode);
  }
  updateP2PStatusPill(p2pStatus);

  // Update Invite Box
  lanSelect.replaceChildren();
  netBadgeEl.className = 'net-badge';

  if (activeMode === 'solo') {
    netBadgeEl.textContent = '🤖 オフライン';
    netBadgeEl.classList.add('solo');
    wifiDescEl.textContent = 'オフラインでCPU対戦できます。友達と遊ぶには「退室 / 変更」から合言葉ルームを作ってください。';
    const opt = document.createElement('option');
    opt.value = getPageBaseUrl();
    opt.textContent = getPageBaseUrl();
    lanSelect.appendChild(opt);
    btnRefreshNet.classList.add('hidden');
    updateQr(opt.value);
    return;
  }

  if (activeMode === 'p2p') {
    const strat = (p2pStatus?.strategy || p2p?.strategy || preferredRelay).toUpperCase();
    netBadgeEl.textContent = `🌐 P2P (${strat})`;
    netBadgeEl.classList.add('p2p');
    wifiDescEl.textContent = `QRコード／招待URLを開くか、同じ合言葉「${currentRoomCode}」を入力すると自動マッチングします`;
    const inviteUrl = buildInviteUrl(getPageBaseUrl(), currentRoomCode, p2p?.strategy || preferredRelay);
    const opt = document.createElement('option');
    opt.value = inviteUrl;
    opt.textContent = `🌐 ${inviteUrl}`;
    lanSelect.appendChild(opt);
    btnRefreshNet.classList.add('hidden');
    updateQr(inviteUrl);
    return;
  }

  // WebSocket local server mode
  btnRefreshNet.classList.remove('hidden');
  const info = localServerInfo;
  const list = info?.urls && info.urls.length > 0
    ? info.urls
    : [{ name: 'Local', url: location.origin, kind: 'lan' }];

  for (const item of list) {
    const targetUrl = currentRoomCode
      ? buildInviteUrl(item.url, currentRoomCode, null)
      : item.url;
    const opt = document.createElement('option');
    opt.value = targetUrl;
    const prefix = item.kind === 'ngrok' ? '🌐 ' : '📶 ';
    opt.textContent = `${prefix}${targetUrl} (${item.name})`;
    lanSelect.appendChild(opt);
  }

  if (info?.ngrokActive) {
    netBadgeEl.textContent = '🌐 ngrok 公開中';
    netBadgeEl.classList.add('ngrok');
    wifiDescEl.textContent = 'ngrok経由で外部やスマホからQRコード／URLで参加できます';
  } else {
    netBadgeEl.textContent = '📶 Wi-Fi';
    wifiDescEl.textContent = '同じWi-FiにつないでQRコードを読み取るかURLを開いてください';
  }
  updateQr(lanSelect.value);
}

async function loadNetworkInfo(showFeedback = false) {
  const info = await detectLocalServer(1200);
  if (info) {
    localServerInfo = info;
  }
  updateRoomHeaderAndInvite();
  if (showFeedback) {
    showToast(info?.ngrokActive ? 'ngrok URLを検出しました！' : 'ネットワーク情報を更新しました');
  }
}

function updateQr(url) {
  try {
    const svg = generateQrSvg(url);
    qrImg.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  } catch {
    // Fallback to server SVG endpoint if available
    if (localServerInfo) {
      qrImg.src = `/api/qr.svg?text=${encodeURIComponent(url)}`;
    }
  }
}

lanSelect.addEventListener('change', () => updateQr(lanSelect.value));
btnRefreshNet.addEventListener('click', () => loadNetworkInfo(true));
btnCopyUrl.addEventListener('click', async () => {
  const url = lanSelect.value;
  try {
    await navigator.clipboard.writeText(url);
    showToast(`招待URLをコピーしました！`);
  } catch {
    showToast(url);
  }
});

btnCopyCode.addEventListener('click', async () => {
  if (!currentRoomCode) return;
  try {
    await navigator.clipboard.writeText(currentRoomCode);
    showToast(`合言葉「${currentRoomCode}」をコピーしました！`);
  } catch {
    showToast(`合言葉: ${currentRoomCode}`);
  }
});

btnLeaveRoom.addEventListener('click', () => {
  sound.unlock();
  leaveRoomToEntry();
});

// Notify peers immediately if the host closes the browser tab or app
window.addEventListener('pagehide', () => {
  if (p2p) p2p.leave();
});
window.addEventListener('beforeunload', () => {
  if (p2p) p2p.leave();
});

// ================= PHASE & UI MANAGEMENT =================
function isHost() {
  const hostId = (gameState && gameState.hostId) || (lobbyState && lobbyState.hostId);
  return Boolean(myId && hostId === myId);
}

function switchPhase(phase) {
  currentPhase = phase;
  if (phase === 'entry') {
    entryOverlay.classList.remove('hidden');
    lobbyOverlay.classList.add('hidden');
    resultOverlay.classList.add('hidden');
    hudEl.classList.add('hidden');
    touchControlsEl.classList.add('hidden');
    appEl.classList.remove('touch-active');
    bannerEl.classList.add('hidden');
    hideSuddenAlert();
    suddenIntroTimer = 0;
    hudTimerEl.classList.remove('sudden');
    killFeedEl.replaceChildren();
  } else if (phase === 'lobby') {
    entryOverlay.classList.add('hidden');
    lobbyOverlay.classList.remove('hidden');
    resultOverlay.classList.add('hidden');
    hudEl.classList.add('hidden');
    touchControlsEl.classList.add('hidden');
    appEl.classList.remove('touch-active');
    bannerEl.classList.add('hidden');
    hideSuddenAlert();
    suddenIntroTimer = 0;
    hudTimerEl.classList.remove('sudden');
    killFeedEl.replaceChildren();
  } else if (phase === 'countdown' || phase === 'playing') {
    entryOverlay.classList.add('hidden');
    lobbyOverlay.classList.add('hidden');
    resultOverlay.classList.add('hidden');
    hudEl.classList.remove('hidden');
    if (phase === 'countdown') {
      hideSuddenAlert();
      suddenIntroTimer = 0;
      hudTimerEl.classList.remove('sudden');
    }
    applyTouchVisibility();
    resizeCanvas();
  } else if (phase === 'result') {
    entryOverlay.classList.add('hidden');
    lobbyOverlay.classList.add('hidden');
    resultOverlay.classList.remove('hidden');
    hudEl.classList.remove('hidden');
    touchControlsEl.classList.add('hidden');
    appEl.classList.remove('touch-active');
    hideSuddenAlert();
    suddenIntroTimer = 0;
    resizeCanvas();
  }
  updateRotateOverlay();
  updateHostVisibility();
}

function applyTouchVisibility() {
  const show = touchVisible && (currentPhase === 'countdown' || currentPhase === 'playing');
  touchControlsEl.classList.toggle('hidden', !show);
  appEl.classList.toggle('touch-active', show);
  resizeCanvas();
}

function updateHostVisibility() {
  const host = isHost();
  document.querySelectorAll('.host-only').forEach((el) => {
    el.classList.toggle('hidden', !host);
  });
  document.querySelectorAll('.guest-only').forEach((el) => {
    el.classList.toggle('hidden', host);
  });
  if (lobbyState) {
    const canSolo = host && lobbyState.players.length < 2;
    btnSoloBot.classList.toggle('hidden', !canSolo);
    waitingMsg.classList.toggle('hidden', host);
    hostHint.textContent = host ? 'クリックして変更' : 'ホストが設定中';
  }
}

function renderLobby() {
  if (!lobbyState) return;
  const host = isHost();
  updateHostVisibility();

  const players = lobbyState.players || [];
  const maxPlayers = lobbyState.maxPlayers || 10;
  playerCountEl.textContent = `(${players.length}/${maxPlayers})`;
  playersListEl.replaceChildren();
  playersListEl.classList.toggle('many', players.length > 4);

  const sortedPlayers = [...players].sort((a, b) => a.slot - b.slot);
  for (const p of sortedPlayers) {
    const primary = sanitizeHexColor(p.color?.primary);
    const div = document.createElement('div');
    div.className = 'player-slot';
    div.style.borderColor = primary;

    const dot = document.createElement('div');
    dot.className = 'player-dot';
    dot.style.background = primary;
    dot.style.boxShadow = `0 0 10px ${primary}`;

    const info = document.createElement('div');
    info.className = 'player-info';

    const nameEl = document.createElement('div');
    nameEl.className = 'player-name';
    nameEl.textContent = p.name;

    const badgesEl = document.createElement('div');
    badgesEl.className = 'player-badges';
    const addBadge = (cls, label) => {
      const span = document.createElement('span');
      span.className = `badge ${cls}`;
      span.textContent = label;
      badgesEl.appendChild(span);
    };
    if (p.id === myId) addBadge('you', 'YOU');
    if (p.isHost) addBadge('host', 'HOST');
    if (p.isBot) addBadge('bot', 'CPU');
    if (!p.isHost && !p.isBot) {
      addBadge(p.ready ? 'ready' : 'waiting', p.ready ? 'READY' : '準備中');
    }

    info.appendChild(nameEl);
    info.appendChild(badgesEl);
    div.appendChild(dot);
    div.appendChild(info);
    playersListEl.appendChild(div);
  }

  const remaining = maxPlayers - sortedPlayers.length;
  if (remaining > 0) {
    const emptySlotsToShow = Math.min(remaining, Math.max(1, 4 - sortedPlayers.length));
    for (let i = 0; i < emptySlotsToShow; i++) {
      const div = document.createElement('div');
      div.className = 'player-slot empty';
      const isLast = i === emptySlotsToShow - 1 && remaining > emptySlotsToShow;
      div.textContent = isLast
        ? `参加待ち（あと${remaining}人参加OK）`
        : `SLOT ${sortedPlayers.length + i + 1} - 参加待ち`;
      playersListEl.appendChild(div);
    }
  }

  // Stages
  stageListEl.replaceChildren();
  for (const st of lobbyState.stages || []) {
    const btn = document.createElement('button');
    btn.className = 'stage-card' + (lobbyState.stageId === st.id ? ' active' : '');
    btn.disabled = !host;
    const titleEl = document.createElement('div');
    titleEl.className = 'stage-title';
    titleEl.textContent = st.name;
    const subEl = document.createElement('div');
    subEl.className = 'stage-sub';
    subEl.textContent = st.subtitle;
    btn.appendChild(titleEl);
    btn.appendChild(subEl);
    btn.addEventListener('click', () => {
      if (host) send({ type: 'config', stageId: st.id });
    });
    stageListEl.appendChild(btn);
  }

  // Stocks & Items
  stockSelectorEl.querySelectorAll('.seg-btn').forEach((b) => {
    const val = Number(b.dataset.stock);
    b.classList.toggle('active', val === lobbyState.stocks);
    b.disabled = !host;
  });
  btnItemsToggle.textContent = lobbyState.itemsEnabled ? 'ON' : 'OFF';
  btnItemsToggle.classList.toggle('active', lobbyState.itemsEnabled);
  btnItemsToggle.disabled = !host;

  // Ready button text for guest & Start button lock for host
  const me = players.find((x) => x.id === myId);
  if (me) {
    myReady = me.ready;
    btnReady.textContent = myReady ? '準備完了 ✓ (キャンセル)' : '準備OK';
  }

  if (host) {
    const notReadyGuests = players.filter((p) => !p.isBot && !p.isHost && !p.ready);
    if (players.length < 2) {
      btnStart.disabled = true;
      btnStart.textContent = 'バトル開始！（2人以上必要）';
    } else if (notReadyGuests.length > 0) {
      btnStart.disabled = true;
      btnStart.textContent = `全員の準備待ち（あと${notReadyGuests.length}人）`;
    } else {
      btnStart.disabled = false;
      btnStart.textContent = 'バトル開始！';
    }
  }
}

function renderResult() {
  if (!gameState) return;
  updateHostVisibility();
  const byId = new Map(gameState.players.map((p) => [p.id, p]));
  const winners = (gameState.winnerIds || []).map((id) => byId.get(id)).filter(Boolean);

  if (winners.length === 1) {
    const w = winners[0];
    resultTitleEl.textContent = w.id === myId ? 'YOU WIN!' : 'WINNER!';
    resultWinnerEl.textContent = w.name;
    resultWinnerEl.style.color = w.color.primary;
  } else {
    resultTitleEl.textContent = 'DRAW GAME!';
    resultWinnerEl.textContent = '引き分け';
    resultWinnerEl.style.color = '#ffffff';
  }

  resultTableEl.replaceChildren();
  const orderedIds = gameState.placements && gameState.placements.length > 0
    ? gameState.placements
    : gameState.players.map((p) => p.id);

  orderedIds.forEach((id, idx) => {
    const p = byId.get(id);
    if (!p) return;
    const primary = sanitizeHexColor(p.color?.primary);
    const row = document.createElement('div');
    row.className = 'result-row' + (idx === 0 ? ' first' : '');
    const medals = ['🥇', '🥈', '🥉'];
    const rankLabel = medals[idx] || `${idx + 1}th`;

    const left = document.createElement('div');
    left.style.display = 'flex';
    left.style.alignItems = 'center';
    left.style.gap = '8px';

    const rankEl = document.createElement('strong');
    rankEl.textContent = rankLabel;
    const dot = document.createElement('span');
    dot.style.display = 'inline-block';
    dot.style.width = '10px';
    dot.style.height = '10px';
    dot.style.borderRadius = '50%';
    dot.style.background = primary;
    const nameEl = document.createElement('strong');
    nameEl.textContent = p.name;
    left.append(rankEl, dot, nameEl);

    const right = document.createElement('div');
    right.style.fontSize = '12px';
    right.style.color = '#b8c8e8';
    const koStrong = document.createElement('strong');
    koStrong.textContent = String(safeInt(p.kos, 0, 999));
    const dmgStrong = document.createElement('strong');
    dmgStrong.textContent = `${safeInt(p.dmgDealt, 0, 999999)}%`;
    right.append('KO: ', koStrong, ' / 与ダメ: ', dmgStrong);

    row.append(left, right);
    resultTableEl.appendChild(row);
  });
}

function damageColor(dmg) {
  if (dmg < 40) return '#eef6ff';
  if (dmg < 80) return '#ffe755';
  if (dmg < 120) return '#ff8b2b';
  return '#ff3366';
}

function guardGaugeColor(p, ratio = p.guardE ?? 1) {
  if (p.guardBroken) return '#ff3b5c';
  if (p.parry) return '#fff380';
  if (p.guardCd > 0.01) return '#ffaa44';
  if (!p.guard && ratio < 0.25) return '#ff5c77';
  if (ratio < 0.3) return '#ff8899';
  return '#55e6ff';
}

function updateHud() {
  if (!gameState) return;
  const secs = Math.floor(gameState.matchTime || 0);
  const mm = String(Math.floor(secs / 60)).padStart(2, '0');
  const ss = String(secs % 60).padStart(2, '0');
  const isSudden = Boolean(gameState.suddenDeath);
  const timerStr = isSudden ? `🔥 ${mm}:${ss}` : `${mm}:${ss}`;
  if (timerStr !== lastHudTimerStr) {
    lastHudTimerStr = timerStr;
    hudTimerEl.textContent = timerStr;
  }
  hudTimerEl.classList.toggle('sudden', isSudden);
  if (!isSudden && suddenIntroTimer > 0) {
    suddenIntroTimer = 0;
    hideSuddenAlert();
  }

  const maxStocks = (lobbyState && lobbyState.stocks) || 3;
  // Only rebuild HUD DOM when player scores/stocks/buffs actually change (avoids 30Hz DOM thrashing!)
  let sig = `${maxStocks}|${myId}|${gameState.players.length}`;
  for (const p of gameState.players) {
    sig += `|${p.id}:${p.dmg}:${p.stocks}:${p.overdrive ? 1 : 0}${p.shield ? 1 : 0}${p.weapon || ''}:${p.name}`;
  }
  if (sig !== lastHudPlayersSig) {
    lastHudPlayersSig = sig;
    hudGuardFills.clear();
    hudPlayersEl.classList.toggle('compact', gameState.players.length > 4);
    const frag = document.createDocumentFragment();
    for (const p of gameState.players) {
      const primary = sanitizeHexColor(p.color?.primary);
      const card = document.createElement('div');
      card.className = 'hud-card' + (p.id === myId ? ' me' : '') + (p.stocks <= 0 ? ' dead' : '');
      card.style.borderColor = `${primary}88`;

      const top = document.createElement('div');
      top.className = 'hud-card-top';
      const nameEl = document.createElement('span');
      nameEl.className = 'hud-name';
      nameEl.style.color = primary;
      nameEl.textContent = p.name;
      const buffsEl = document.createElement('span');
      buffsEl.className = 'hud-buffs';
      const weaponIcon = p.weapon && ITEM_META[p.weapon] ? ITEM_META[p.weapon].label : '';
      buffsEl.textContent = (p.overdrive ? '⚡' : '') + (p.shield ? '🛡️' : '') + weaponIcon;
      top.append(nameEl, buffsEl);

      const mid = document.createElement('div');
      mid.className = 'hud-card-mid';
      const dmgEl = document.createElement('span');
      dmgEl.className = 'hud-dmg';
      dmgEl.style.color = damageColor(p.dmg);
      dmgEl.textContent = `${p.dmg}%`;

      const stocksEl = document.createElement('div');
      stocksEl.className = 'hud-stocks';
      const pipCount = Math.min(10, Math.max(maxStocks, p.stocks));
      for (let i = 0; i < pipCount; i++) {
        const pip = document.createElement('span');
        pip.className = 'stock-pip' + (i < p.stocks ? '' : ' lost');
        pip.style.background = primary;
        pip.style.color = primary;
        stocksEl.appendChild(pip);
      }

      const guardTrack = document.createElement('div');
      guardTrack.className = 'hud-guard-track';
      const guardFill = document.createElement('div');
      guardFill.className = 'hud-guard-fill';
      guardTrack.appendChild(guardFill);
      hudGuardFills.set(p.id, guardFill);

      mid.append(dmgEl, stocksEl);
      card.append(top, mid, guardTrack);
      frag.appendChild(card);
    }
    hudPlayersEl.replaceChildren(frag);
  }

  // Update barrier recovery bars in HUD without rebuilding DOM
  for (const p of gameState.players) {
    const fill = hudGuardFills.get(p.id);
    if (!fill) continue;
    const gRatio = Math.max(0, Math.min(1, p.guardE ?? 1));
    fill.style.width = `${Math.round(gRatio * 100)}%`;
    fill.style.backgroundColor = guardGaugeColor(p, gRatio);
  }

  // Update mobile touch button visual indicators
  const me = gameState.players.find((p) => p.id === myId);
  if (me) {
    const pct = Math.min(1, me.charge / 1.05);
    chargeCircle.style.strokeDashoffset = String(283 * (1 - pct));
    btnDash.classList.toggle('cooldown', me.dashCd > 0.05);

    const gRatio = Math.max(0, Math.min(1, me.guardE ?? 1));
    const guardUnavailable = me.guardCd > 0.05 || me.guardBroken || (!me.guard && gRatio < 0.25);
    btnParry.classList.toggle('cooldown', guardUnavailable);
    if (guardCircle) {
      guardCircle.style.strokeDashoffset = String(283 * (1 - gRatio));
      guardCircle.style.stroke = guardGaugeColor(me, gRatio);
    }
    if (parrySubLabel) {
      const gPct = Math.round(gRatio * 100);
      if (me.guardBroken) {
        parrySubLabel.textContent = 'ブレイク';
      } else if (me.guardCd > 0.05) {
        parrySubLabel.textContent = `待機 ${gPct}%`;
      } else if (!me.guard && gRatio < 0.25) {
        parrySubLabel.textContent = `回復 ${gPct}%`;
      } else if (gRatio < 0.99) {
        parrySubLabel.textContent = `ガード ${gPct}%`;
      } else {
        parrySubLabel.textContent = 'ガード';
      }
    }
  }
}

// ================= ENTRY / MATCHMAKING EVENTS =================
function updateEntryModeUI() {
  transportSelector.querySelectorAll('.seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === preferredMode);
  });
  relaySelector.querySelectorAll('.seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.relay === preferredRelay);
  });
  relaySwitchWrap.classList.toggle('hidden', preferredMode !== 'p2p');
}

transportSelector.querySelectorAll('.seg-btn').forEach((b) => {
  b.addEventListener('click', () => {
    preferredMode = b.dataset.mode;
    updateEntryModeUI();
  });
});

relaySelector.querySelectorAll('.seg-btn').forEach((b) => {
  b.addEventListener('click', () => {
    preferredRelay = b.dataset.relay;
    updateEntryModeUI();
  });
});

btnRandomCode.addEventListener('click', () => {
  entryRoomInput.value = generateRandomRoomCode(10);
  entryRoomInput.focus();
  entryRoomInput.select();
});

btnJoinRoom.addEventListener('click', () => {
  sound.unlock();
  requestMobileLandscapeFullscreen();
  const nameVal = entryNameInput.value.trim();
  if (nameVal) {
    localStorage.setItem('nk_name', nameVal);
    inputName.value = nameVal;
  }
  const code = entryRoomInput.value.trim();
  if (!code) {
    setEntryStatus('合言葉を入力するか「🎲 ランダム生成」を押してください', true);
    entryRoomInput.focus();
    return;
  }
  if (preferredMode === 'ws' && localServerInfo) {
    connectWS(code);
  } else {
    connectP2P({ roomCode: code, soloOffline: false });
  }
});

entryRoomInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') btnJoinRoom.click();
});
entryNameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') entryRoomInput.focus();
});

btnEntryLocal.addEventListener('click', () => {
  sound.unlock();
  requestMobileLandscapeFullscreen();
  const nameVal = entryNameInput.value.trim();
  if (nameVal) {
    localStorage.setItem('nk_name', nameVal);
    inputName.value = nameVal;
  }
  connectWS('');
});

btnEntrySolo.addEventListener('click', async () => {
  sound.unlock();
  requestMobileLandscapeFullscreen();
  await connectP2P({ soloOffline: true });
  setTimeout(() => {
    if (activeMode === 'solo') {
      send({ type: 'addBot' });
      setTimeout(() => send({ type: 'start' }), 120);
    }
  }, 80);
});

// ================= LOBBY EVENTS =================
btnSaveName.addEventListener('click', () => {
  sound.unlock();
  const v = inputName.value.trim();
  if (!v) return;
  localStorage.setItem('nk_name', v);
  send({ type: 'setName', name: v });
  showToast('プレイヤー名を変更しました');
});
inputName.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') btnSaveName.click();
});

btnAddBot.addEventListener('click', () => { sound.unlock(); send({ type: 'addBot' }); });
btnRemBot.addEventListener('click', () => { sound.unlock(); send({ type: 'removeBot' }); });

stockSelectorEl.querySelectorAll('.seg-btn').forEach((b) => {
  b.addEventListener('click', () => {
    if (!isHost()) return;
    send({ type: 'config', stocks: Number(b.dataset.stock) });
  });
});

btnItemsToggle.addEventListener('click', () => {
  if (!isHost() || !lobbyState) return;
  send({ type: 'config', itemsEnabled: !lobbyState.itemsEnabled });
});

btnStart.addEventListener('click', () => { sound.unlock(); requestMobileLandscapeFullscreen(); send({ type: 'start' }); });
btnSoloBot.addEventListener('click', () => {
  sound.unlock();
  requestMobileLandscapeFullscreen();
  send({ type: 'addBot' });
  setTimeout(() => send({ type: 'start' }), 120);
});
btnReady.addEventListener('click', () => {
  sound.unlock();
  requestMobileLandscapeFullscreen();
  send({ type: 'ready', ready: !myReady });
});

btnRematch.addEventListener('click', () => { sound.unlock(); requestMobileLandscapeFullscreen(); send({ type: 'rematch' }); });
btnBackLobby.addEventListener('click', () => { sound.unlock(); send({ type: 'toLobby' }); });
btnHudLobby.addEventListener('click', () => { sound.unlock(); send({ type: 'toLobby' }); });

function syncSoundIcons() {
  const icon = sound.muted ? '🔇' : '🔊';
  btnSound.textContent = icon;
  btnLobbySound.textContent = icon;
}
btnSound.addEventListener('click', () => { sound.toggleMute(); syncSoundIcons(); });
btnLobbySound.addEventListener('click', () => { sound.toggleMute(); syncSoundIcons(); });

function syncFlickerButtons() {
  const st = visualSettings.getButtonState();
  const buttons = [btnFlicker, btnLobbyFlicker, btnEntryFlicker];
  for (const btn of buttons) {
    if (!btn) continue;
    btn.classList.toggle('active', st.enabled);
    btn.setAttribute('aria-pressed', String(st.enabled));
    btn.title = st.title;
    btn.setAttribute('aria-label', st.ariaLabel);
    if (btn.classList.contains('icon-btn') || btn.dataset.compact === 'true') {
      btn.textContent = st.icon;
    } else {
      btn.textContent = `${st.icon} ${st.shortLabel}`;
    }
  }
}

function handleToggleFlicker() {
  const enabled = visualSettings.toggle();
  if (enabled) {
    screenShake = 0;
    flashAlpha = 0;
    bumperFlash.clear();
  }
  syncFlickerButtons();
  showToast(visualSettings.getButtonState().toast);
}

visualSettings.onChange((enabled) => {
  if (enabled) {
    screenShake = 0;
    flashAlpha = 0;
    bumperFlash.clear();
  }
  syncFlickerButtons();
});

if (btnFlicker) btnFlicker.addEventListener('click', handleToggleFlicker);
if (btnLobbyFlicker) btnLobbyFlicker.addEventListener('click', handleToggleFlicker);
if (btnEntryFlicker) btnEntryFlicker.addEventListener('click', handleToggleFlicker);
syncFlickerButtons();

btnTouchToggle.addEventListener('click', () => {
  touchVisible = !touchVisible;
  applyTouchVisibility();
});

function isPortraitScreen() {
  return window.innerHeight > window.innerWidth;
}

function updateRotateOverlay() {
  if (!rotateOverlay) return;
  const shouldShow =
    isMobileTouch &&
    !rotatePromptDismissed &&
    isPortraitScreen() &&
    (currentPhase === 'countdown' || currentPhase === 'playing');
  rotateOverlay.classList.toggle('hidden', !shouldShow);
}

async function lockLandscapeOrientation() {
  try {
    if (screen.orientation && typeof screen.orientation.lock === 'function') {
      await screen.orientation.lock('landscape');
      return true;
    }
  } catch {
    // Some browsers (e.g. iOS Safari) do not allow programmatic orientation lock
  }
  return false;
}

async function enterFullscreenAndLandscape() {
  const el = document.documentElement;
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  if (!fsEl) {
    try {
      if (el.requestFullscreen) {
        await el.requestFullscreen({ navigationUI: 'hide' });
      } else if (el.webkitRequestFullscreen) {
        el.webkitRequestFullscreen();
      }
    } catch {
      // ignore if browser denies fullscreen (e.g. iOS Safari)
    }
  }
  await lockLandscapeOrientation();
  setTimeout(() => {
    resizeCanvas();
    updateRotateOverlay();
  }, 120);
}

function requestMobileLandscapeFullscreen() {
  if (!isMobileTouch) return;
  enterFullscreenAndLandscape();
}

async function toggleFullscreen() {
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  if (!fsEl) {
    await enterFullscreenAndLandscape();
  } else {
    try {
      screen.orientation?.unlock?.();
    } catch {}
    try {
      if (document.exitFullscreen) {
        await document.exitFullscreen();
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      }
    } catch {}
  }
}
btnFullscreen.addEventListener('click', toggleFullscreen);
btnLobbyFs.addEventListener('click', toggleFullscreen);

btnRotateFs.addEventListener('click', async () => {
  sound.unlock();
  await enterFullscreenAndLandscape();
  if (isPortraitScreen()) {
    showToast('端末を横向きに回転させてください 📱↻');
  }
});

btnRotateDismiss.addEventListener('click', () => {
  rotatePromptDismissed = true;
  updateRotateOverlay();
  resizeCanvas();
});

document.addEventListener('fullscreenchange', () => {
  if (isMobileTouch && (document.fullscreenElement || document.webkitFullscreenElement)) {
    lockLandscapeOrientation();
  }
  setTimeout(() => {
    resizeCanvas();
    updateRotateOverlay();
  }, 100);
});

// ================= KEYBOARD & MOUSE CONTROLS =================
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  sound.unlock();
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
    e.preventDefault();
  }
  keys.add(e.code);
});

window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
});

window.addEventListener('blur', () => {
  keys.clear();
  mouseInput.atk = false;
  mouseInput.dash = false;
});

function updateMouseAim(clientX, clientY) {
  if (!gameState || !myId) return;
  const me = smoothPlayers.get(myId);
  if (!me) return;
  const rect = canvas.getBoundingClientRect();
  const arenaX = (clientX - rect.left - view.offsetX) / view.scale;
  const arenaY = (clientY - rect.top - view.offsetY) / view.scale;
  mouseInput.aimAngle = Math.atan2(arenaY - me.y, arenaX - me.x);
}

canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse') return;
  sound.unlock();
  if (currentPhase !== 'playing' && currentPhase !== 'countdown') return;
  mouseInput.active = true;
  updateMouseAim(e.clientX, e.clientY);
  if (e.button === 0) mouseInput.atk = true;
  if (e.button === 2) mouseInput.dash = true;
});

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || !mouseInput.active) return;
  updateMouseAim(e.clientX, e.clientY);
});

window.addEventListener('pointerup', (e) => {
  if (e.pointerType !== 'mouse') return;
  if (e.button === 0) mouseInput.atk = false;
  if (e.button === 2) mouseInput.dash = false;
});

canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// ================= MULTI-TOUCH CONTROLS =================
let stickPointerId = null;
let stickOrigin = { x: 0, y: 0 };
const STICK_MAX_R = 48;

function resetStick() {
  stickPointerId = null;
  touchInput.mx = 0;
  touchInput.my = 0;
  stickBase.classList.remove('active');
  stickBase.style.left = '50%';
  stickBase.style.top = '50%';
  stickKnob.style.transform = 'translate(0px, 0px)';
}

stickZone.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  sound.unlock();
  if (stickPointerId !== null) return;
  stickPointerId = e.pointerId;
  stickZone.setPointerCapture(e.pointerId);

  const rect = stickZone.getBoundingClientRect();
  const localX = Math.max(54, Math.min(rect.width - 54, e.clientX - rect.left));
  const localY = Math.max(54, Math.min(rect.height - 54, e.clientY - rect.top));
  stickOrigin = { x: rect.left + localX, y: rect.top + localY };

  stickBase.style.left = `${localX}px`;
  stickBase.style.top = `${localY}px`;
  stickBase.classList.add('active');
  updateStick(e.clientX, e.clientY);
});

stickZone.addEventListener('pointermove', (e) => {
  if (e.pointerId !== stickPointerId) return;
  e.preventDefault();
  updateStick(e.clientX, e.clientY);
});

stickZone.addEventListener('pointerup', (e) => {
  if (e.pointerId === stickPointerId) resetStick();
});
stickZone.addEventListener('pointercancel', (e) => {
  if (e.pointerId === stickPointerId) resetStick();
});

function updateStick(clientX, clientY) {
  const dx = clientX - stickOrigin.x;
  const dy = clientY - stickOrigin.y;
  const dist = Math.hypot(dx, dy);
  const clamped = Math.min(dist, STICK_MAX_R);
  const ang = Math.atan2(dy, dx);
  const kx = Math.cos(ang) * clamped;
  const ky = Math.sin(ang) * clamped;
  stickKnob.style.transform = `translate(${kx}px, ${ky}px)`;

  if (dist < 6) {
    touchInput.mx = 0;
    touchInput.my = 0;
  } else {
    touchInput.mx = kx / STICK_MAX_R;
    touchInput.my = ky / STICK_MAX_R;
  }
}

function bindTouchButton(el, field) {
  let activePointer = null;
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sound.unlock();
    activePointer = e.pointerId;
    el.setPointerCapture(e.pointerId);
    el.classList.add('pressed');
    touchInput[field] = true;
    vibrate(12);
  });
  const release = (e) => {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    el.classList.remove('pressed');
    touchInput[field] = false;
  };
  el.addEventListener('pointerup', release);
  el.addEventListener('pointercancel', release);
}

bindTouchButton(btnAtk, 'atk');
bindTouchButton(btnDash, 'dash');
bindTouchButton(btnParry, 'guard');

// Send combined input at ~60Hz while in match
function pumpInput() {
  if (currentPhase !== 'playing' && currentPhase !== 'countdown') return;

  let kx = 0;
  let ky = 0;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) kx -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) kx += 1;
  if (keys.has('KeyW') || keys.has('ArrowUp')) ky -= 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) ky += 1;

  let mx = Math.abs(touchInput.mx) > 0.02 || Math.abs(touchInput.my) > 0.02 ? touchInput.mx : kx;
  let my = Math.abs(touchInput.mx) > 0.02 || Math.abs(touchInput.my) > 0.02 ? touchInput.my : ky;
  const mag = Math.hypot(mx, my);
  if (mag > 1) {
    mx /= mag;
    my /= mag;
  }

  const atk = touchInput.atk || mouseInput.atk || keys.has('Space') || keys.has('KeyJ');
  const dash = touchInput.dash || mouseInput.dash || keys.has('ShiftLeft') || keys.has('ShiftRight') || keys.has('KeyK');
  const guard = touchInput.guard || keys.has('KeyE') || keys.has('KeyL') || keys.has('KeyQ');
  const aimAngle = (mouseInput.atk || mouseInput.dash) && mouseInput.aimAngle !== null
    ? Math.round(mouseInput.aimAngle * 100) / 100
    : null;

  const payload = {
    type: 'input',
    mx: Math.round(mx * 100) / 100,
    my: Math.round(my * 100) / 100,
    atk,
    dash,
    guard,
    aimAngle,
  };
  const sig = JSON.stringify(payload);
  const now = performance.now();
  const isActive = payload.mx !== 0 || payload.my !== 0 || atk || dash || guard;
  if (isActive) lastInputActiveAt = now;

  const changed = sig !== lastInputSent;
  // Over unreliable direct WebRTC (nk-rt), periodically repeat held/just-released input
  // so a single lost UDP packet can never leave movement or buttons stuck.
  const isDirectGuest = Boolean(
    activeMode === 'p2p' && p2p && !p2p.isHost && p2p.hostPeerId && p2p._hasOpenDataChannel(p2p.hostPeerId)
  );
  const needsHeartbeat = !changed &&
    isDirectGuest &&
    (isActive || now - lastInputActiveAt < P2P_NEUTRAL_REPEAT_MS) &&
    (now - lastInputSentAt >= P2P_INPUT_HEARTBEAT_MS);

  if (changed || needsHeartbeat) {
    lastInputSent = sig;
    lastInputSentAt = now;
    payload.seq = ++inputSeq;
    send(payload);
  }
}

// ================= GAME EVENTS -> VFX & SOUND =================
function triggerShake(amount) {
  const scaled = visualSettings.scaleShake(amount);
  if (scaled > 0) {
    screenShake = Math.max(screenShake, scaled);
  }
}

function triggerFlash(alpha, color) {
  const scaled = visualSettings.scaleFlash(alpha);
  if (scaled > 0) {
    flashAlpha = scaled;
    flashColor = sanitizeHexColor(color, '#ffffff');
  }
}

function spawnParticles(x, y, color, count, speedMin, speedMax, sizeMin = 2.5, sizeMax = 6, life = 0.45) {
  if (particles.length >= 420) return;
  const actualCount = Math.min(visualSettings.scaleParticleCount(count), 420 - particles.length);
  const particleColor = visualSettings.softenFlashColor(sanitizeHexColor(color, '#ffffff'));
  const sx = safeFloat(x, -5000, 5000, CX);
  const sy = safeFloat(y, -5000, 5000, CY);
  for (let i = 0; i < actualCount; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = speedMin + Math.random() * (speedMax - speedMin);
    particles.push({
      x: sx,
      y: sy,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      r: sizeMin + Math.random() * (sizeMax - sizeMin),
      color: particleColor,
      life,
      maxLife: life,
    });
  }
}

function addFloatText(x, y, text, color, size = 20) {
  if (floatTexts.length >= 40) floatTexts.shift();
  floatTexts.push({
    x: safeFloat(x, -5000, 5000, CX),
    y: safeFloat(y, -5000, 5000, CY),
    vy: -65,
    text: safeText(text, 32),
    color: sanitizeHexColor(color, '#ffffff'),
    size: safeInt(size, 10, 48, 20),
    life: 0.9,
    maxLife: 0.9,
  });
}

function handleGameEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  switch (ev.type) {
    case 'countdown': {
      const val = safeInt(ev.value, 1, 10, 1);
      sound.countdown(val);
      showBanner(String(val), { duration: 850 });
      break;
    }
    case 'fight':
      sound.countdown(0);
      showBanner('FIGHT!', { duration: 900 });
      triggerShake(8);
      break;
    case 'suddenDeath':
      sound.suddenDeath();
      showSuddenAlert(2500);
      suddenIntroTimer = SUDDEN_INTRO_DURATION;
      triggerShake(10);
      vibrate([30, 40, 50]);
      break;
    case 'slash':
      sound.slash(safeFloat(ev.power, 0, 2, 0.2));
      if (slashes.length < 40) {
        slashes.push({
          x: safeFloat(ev.x, -5000, 5000, CX),
          y: safeFloat(ev.y, -5000, 5000, CY),
          angle: safeFloat(ev.angle, -100, 100, 0),
          range: safeFloat(ev.range, 20, 300, 80),
          power: safeFloat(ev.power, 0, 2, 0.2),
          color: sanitizeHexColor(ev.color, '#00f0ff'),
          life: 0.22,
          maxLife: 0.22,
        });
      }
      break;
    case 'dash':
      sound.dash();
      spawnParticles(ev.x, ev.y, ev.color, 10, 60, 220, 2, 5, 0.28);
      break;
    case 'hit':
      sound.hit(Boolean(ev.heavy));
      triggerShake(ev.heavy ? 18 : 8);
      if (ev.heavy) {
        triggerFlash(0.16, ev.color);
      }
      if (ev.targetId === myId || ev.attackerId === myId) {
        vibrate(ev.heavy ? [35, 25, 50] : 22);
      }
      spawnParticles(ev.x, ev.y, ev.color, ev.heavy ? 28 : 14, 140, ev.heavy ? 520 : 320, 3, 7, 0.45);
      spawnParticles(ev.x, ev.y, '#ffffff', ev.heavy ? 12 : 6, 80, 280, 2, 4, 0.3);
      addFloatText(ev.x, safeFloat(ev.y, -5000, 5000, CY) - 26, `+${safeInt(ev.dmg, 0, 999)}%`, ev.heavy ? '#ffdf55' : '#ffffff', ev.heavy ? 26 : 19);
      break;
    case 'parry':
      sound.parry();
      triggerShake(15);
      triggerFlash(0.24, '#fff6aa');
      if (ev.targetId === myId) vibrate([20, 20, 45]);
      if (shockwaves.length < 30) {
        shockwaves.push({ x: safeFloat(ev.x, -5000, 5000, CX), y: safeFloat(ev.y, -5000, 5000, CY), r: 10, maxR: 150, color: '#fff380', life: 0.35, maxLife: 0.35 });
      }
      spawnParticles(ev.x, ev.y, '#fff380', 26, 160, 460, 3, 6, 0.45);
      addFloatText(ev.x, safeFloat(ev.y, -5000, 5000, CY) - 32, 'PERFECT PARRY!', '#fff380', 24);
      break;
    case 'guardHit':
      sound.bumper();
      spawnParticles(ev.x, ev.y, '#a8e8ff', 10, 80, 240, 2, 4, 0.25);
      break;
    case 'guardBreak':
      sound.ko();
      triggerShake(14);
      spawnParticles(ev.x, ev.y, '#ff5577', 22, 120, 360, 3, 6, 0.5);
      addFloatText(ev.x, safeFloat(ev.y, -5000, 5000, CY) - 32, 'GUARD BREAK!', '#ff4466', 23);
      break;
    case 'shieldBreak':
      sound.parry();
      if (shockwaves.length < 30) {
        shockwaves.push({ x: safeFloat(ev.x, -5000, 5000, CX), y: safeFloat(ev.y, -5000, 5000, CY), r: 14, maxR: 95, color: '#66d9ff', life: 0.3, maxLife: 0.3 });
      }
      addFloatText(ev.x, safeFloat(ev.y, -5000, 5000, CY) - 28, 'SHIELD BLOCK!', '#66d9ff', 20);
      break;
    case 'bumper':
      sound.bumper();
      bumperFlash.set(`${safeFloat(ev.x, -5000, 5000, CX)},${safeFloat(ev.y, -5000, 5000, CY)}`, 1.0);
      spawnParticles(ev.x, ev.y, '#00f0ff', 10, 90, 240, 2, 4, 0.25);
      break;
    case 'shockwave':
      sound.explosion();
      triggerShake(16);
      if (shockwaves.length < 30) {
        shockwaves.push({
          x: safeFloat(ev.x, -5000, 5000, CX),
          y: safeFloat(ev.y, -5000, 5000, CY),
          r: 15,
          maxR: safeFloat(ev.radius, 20, 600, 180),
          color: sanitizeHexColor(ev.color, '#55e6ff'),
          life: 0.42,
          maxLife: 0.42,
        });
      }
      break;
    case 'explosion':
      sound.explosion();
      triggerShake(22);
      triggerFlash(0.2, '#ff8844');
      if (shockwaves.length < 30) {
        shockwaves.push({
          x: safeFloat(ev.x, -5000, 5000, CX),
          y: safeFloat(ev.y, -5000, 5000, CY),
          r: 16,
          maxR: safeFloat(ev.radius, 20, 600, 180),
          color: '#ff7733',
          life: 0.45,
          maxLife: 0.45,
        });
      }
      spawnParticles(ev.x, ev.y, '#ffaa33', 34, 120, 520, 3, 8, 0.55);
      break;
    case 'throwBomb':
      sound.dash();
      spawnParticles(ev.x, ev.y, ev.color, 8, 60, 180, 2, 4, 0.25);
      break;
    case 'laser': {
      const x1 = safeFloat(ev.x1, -5000, 5000, CX);
      const y1 = safeFloat(ev.y1, -5000, 5000, CY);
      const x2 = safeFloat(ev.x2, -5000, 5000, CX);
      const y2 = safeFloat(ev.y2, -5000, 5000, CY);
      const col = sanitizeHexColor(ev.color, '#00f5d4');
      sound.railgun();
      triggerShake(16);
      triggerFlash(0.14, col);
      if (ev.attackerId === myId) vibrate([25, 15, 40]);
      if (laserBeams.length < 16) {
        laserBeams.push({ x1, y1, x2, y2, color: col, life: 0.36, maxLife: 0.36 });
      }
      if (shockwaves.length < 30) {
        shockwaves.push({ x: x1, y: y1, r: 8, maxR: 70, color: col, life: 0.25, maxLife: 0.25 });
      }
      spawnParticles(x1, y1, col, 18, 120, 380, 2, 5, 0.35);
      spawnParticles(x1, y1, '#ffffff', 8, 80, 240, 2, 4, 0.25);
      break;
    }
    case 'blaster': {
      const col = sanitizeHexColor(ev.color, '#ff55cc');
      sound.blaster();
      triggerShake(7);
      spawnParticles(ev.x, ev.y, col, 14, 90, 280, 2, 4.5, 0.28);
      break;
    }
    case 'throwBoomerang': {
      const col = sanitizeHexColor(ev.color, '#38ff9c');
      sound.boomerang();
      spawnParticles(ev.x, ev.y, col, 12, 80, 240, 2, 4.5, 0.28);
      break;
    }
    case 'itemPickup': {
      sound.pickup();
      const meta = ITEM_META[ev.itemType];
      if (meta) {
        addFloatText(ev.x, safeFloat(ev.y, -5000, 5000, CY) - 24, `${meta.label} ${meta.name}`, meta.color, 18);
        spawnParticles(ev.x, ev.y, meta.color, 16, 80, 260, 2.5, 5, 0.4);
      }
      break;
    }
    case 'ko': {
      const evColor = sanitizeHexColor(ev.color, '#ff2e97');
      const ex = safeFloat(ev.x, -5000, 5000, CX);
      const ey = safeFloat(ev.y, -5000, 5000, CY);
      sound.ko();
      triggerShake(26);
      triggerFlash(0.28, evColor);
      if (ev.playerId === myId || ev.killerId === myId) vibrate([60, 30, 80]);
      if (shockwaves.length < 30) {
        shockwaves.push({ x: ex, y: ey, r: 15, maxR: 260, color: evColor, life: 0.55, maxLife: 0.55 });
      }
      spawnParticles(ex, ey, evColor, 46, 150, 620, 3, 9, 0.7);
      spawnParticles(ex, ey, '#ffffff', 18, 120, 420, 2, 5, 0.5);
      addFloatText(ex, ey, 'RING OUT!', evColor, 30);
      pushKillFeed({
        killerName: ev.killerName ? safeText(ev.killerName, 20) : '',
        playerName: safeText(ev.playerName, 20, 'PLAYER'),
        color: evColor,
      });
      break;
    }
    case 'respawn':
      if (shockwaves.length < 30) {
        shockwaves.push({
          x: safeFloat(ev.x, -5000, 5000, CX),
          y: safeFloat(ev.y, -5000, 5000, CY),
          r: 60,
          maxR: 8,
          color: sanitizeHexColor(ev.color, '#00f0ff'),
          life: 0.3,
          maxLife: 0.3,
        });
      }
      break;
    case 'gameOver':
      sound.victory();
      break;
  }
}

// Prevent mobile viewport pan / rubber-band scroll / iOS pinch-zoom during play
document.addEventListener('touchmove', (e) => {
  if (currentPhase === 'playing' || currentPhase === 'countdown') {
    e.preventDefault();
  }
}, { passive: false });

document.addEventListener('gesturestart', (e) => {
  e.preventDefault();
});

function snapViewportOrigin() {
  if (window.scrollX !== 0 || window.scrollY !== 0) {
    window.scrollTo(0, 0);
  }
}

document.addEventListener('focusout', () => {
  setTimeout(() => {
    snapViewportOrigin();
    resizeCanvas();
  }, 60);
});

if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', () => {
    snapViewportOrigin();
    resizeCanvas();
    updateRotateOverlay();
  });
}

// ================= CANVAS RENDERING =================
function resizeCanvas() {
  const wrap = document.getElementById('stage-wrap');
  const rect = wrap.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.floor(rect.width * dpr));
  canvas.height = Math.max(1, Math.floor(rect.height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  view.width = rect.width;
  view.height = rect.height;
  // Fit 1200x800 arena strictly below the visible HUD so nothing overlaps or clips
  const compactLandscape = rect.height <= 520 && rect.width > rect.height;
  const hudVisible = hudEl && !hudEl.classList.contains('hidden');
  const hudBottom = hudVisible ? Math.max(0, hudEl.getBoundingClientRect().bottom - rect.top) : 0;
  const topMargin = hudVisible ? Math.min(rect.height * 0.28, hudBottom + (compactLandscape ? 4 : 8)) : (compactLandscape ? 8 : 16);
  const bottomMargin = compactLandscape ? 8 : 16;
  const padX = compactLandscape ? 12 : 24;
  const availW = Math.max(120, rect.width - padX);
  const availH = Math.max(120, rect.height - topMargin - bottomMargin);
  const scaleX = availW / ARENA_W;
  const scaleY = availH / ARENA_H;
  view.scale = Math.max(0.18, Math.min(scaleX, scaleY));
  view.offsetX = (rect.width - ARENA_W * view.scale) / 2;
  view.offsetY = topMargin + (availH - ARENA_H * view.scale) / 2;
  updateSuddenAlertPosition();
}

window.addEventListener('resize', () => {
  snapViewportOrigin();
  resizeCanvas();
  updateRotateOverlay();
});
window.addEventListener('orientationchange', () => setTimeout(() => {
  snapViewportOrigin();
  resizeCanvas();
  updateRotateOverlay();
}, 150));

function lerpAngle(a, b, t) {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

function drawBackground(time) {
  const stageId = (gameState && gameState.stageId) || (lobbyState && lobbyState.stageId) || 'ring';
  const sudden = Boolean(gameState && gameState.suddenDeath);

  const grad = ctx.createRadialGradient(
    view.width / 2, view.height / 2, 30,
    view.width / 2, view.height / 2, Math.max(view.width, view.height) * 0.78
  );
  if (sudden) {
    grad.addColorStop(0, '#2a102a');
    grad.addColorStop(0.55, '#13091f');
    grad.addColorStop(1, '#06030d');
  } else if (stageId === 'ice') {
    grad.addColorStop(0, '#0d2642');
    grad.addColorStop(0.55, '#071429');
    grad.addColorStop(1, '#030812');
  } else if (stageId === 'cross') {
    grad.addColorStop(0, '#1f103d');
    grad.addColorStop(0.55, '#0d0924');
    grad.addColorStop(1, '#050311');
  } else {
    grad.addColorStop(0, '#102046');
    grad.addColorStop(0.55, '#081026');
    grad.addColorStop(1, '#030611');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, view.width, view.height);

  // Subtle dual-scale abyss cyber grid
  const gridColor = sudden
    ? 'rgba(255, 60, 120, 0.07)'
    : stageId === 'ice'
      ? 'rgba(110, 235, 255, 0.06)'
      : stageId === 'cross'
        ? 'rgba(200, 90, 255, 0.065)'
        : 'rgba(0, 210, 255, 0.06)';
  ctx.save();
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  const gridSize = 44;
  const shift = visualSettings.reduceFlicker ? 0 : (time * 16) % gridSize;
  ctx.beginPath();
  for (let x = shift; x < view.width; x += gridSize) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, view.height);
  }
  for (let y = shift; y < view.height; y += gridSize) {
    ctx.moveTo(0, y);
    ctx.lineTo(view.width, y);
  }
  ctx.stroke();

  // Concentric atmospheric energy rings deep in the void
  const ringAccent = sudden ? 'rgba(255,60,120,' : stageId === 'ice' ? 'rgba(100,235,255,' : stageId === 'cross' ? 'rgba(199,85,255,' : 'rgba(0,240,255,';
  const maxR = Math.max(view.width, view.height) * 0.65;
  for (let i = 0; i < 3; i++) {
    const phase = visualSettings.reduceFlicker ? (i + 1) / 3.4 : ((time * 0.08 + i / 3) % 1);
    const r = 90 + phase * maxR;
    ctx.beginPath();
    ctx.arc(view.width / 2, view.height / 2, r, 0, Math.PI * 2);
    ctx.strokeStyle = `${ringAccent}${(1 - phase) * 0.085})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // Drifting starfield / cyber data motes
  const moteColor = stageId === 'ice' ? '#a8f6ff' : stageId === 'cross' ? '#e0a6ff' : '#80eaff';
  ctx.fillStyle = moteColor;
  for (const m of AMBIENT_MOTES) {
    const driftY = visualSettings.reduceFlicker ? m.v : ((m.v - time * m.speed) % 1 + 1) % 1;
    const x = m.u * view.width;
    const y = driftY * view.height;
    const tw = visualSettings.reduceFlicker ? 0.35 : 0.2 + 0.35 * (0.5 + 0.5 * Math.sin(time * 2.2 + m.phase));
    ctx.globalAlpha = tw;
    ctx.beginPath();
    ctx.arc(x, y, m.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function traceStagePath(stageId, shrink, scaleOffset = 0) {
  ctx.beginPath();
  if (stageId === 'ring') {
    const r = Math.max(20, STAGE_GEOM.ring.baseRadius * shrink + scaleOffset);
    ctx.arc(CX, CY, r, 0, Math.PI * 2);
  } else if (stageId === 'cross') {
    const w = Math.max(20, STAGE_GEOM.cross.armHalfW * shrink + scaleOffset);
    const l = Math.max(20, STAGE_GEOM.cross.armHalfL * shrink + scaleOffset);
    ctx.moveTo(CX - w, CY - l);
    ctx.lineTo(CX + w, CY - l);
    ctx.lineTo(CX + w, CY - w);
    ctx.lineTo(CX + l, CY - w);
    ctx.lineTo(CX + l, CY + w);
    ctx.lineTo(CX + w, CY + w);
    ctx.lineTo(CX + w, CY + l);
    ctx.lineTo(CX - w, CY + l);
    ctx.lineTo(CX - w, CY + w);
    ctx.lineTo(CX - l, CY + w);
    ctx.lineTo(CX - l, CY - w);
    ctx.lineTo(CX - w, CY - w);
    ctx.closePath();
  } else if (stageId === 'ice') {
    const r = Math.max(20, STAGE_GEOM.ice.baseRadius * shrink + scaleOffset);
    const cut = r * (Math.SQRT2 - 1);
    const pts = [
      [CX - cut, CY - r], [CX + cut, CY - r],
      [CX + r, CY - cut], [CX + r, CY + cut],
      [CX + cut, CY + r], [CX - cut, CY + r],
      [CX - r, CY + cut], [CX - r, CY - cut],
    ];
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
  }
}

function drawStage(time) {
  const stageId = (gameState && gameState.stageId) || (lobbyState && lobbyState.stageId) || 'ring';
  const shrink = (gameState && gameState.shrink) || 1.0;
  const sudden = Boolean(gameState && gameState.suddenDeath);
  const pulse = visualSettings.getRimPulse(time, sudden);
  const rimColor = sudden
    ? `rgba(255, 45, 110, ${0.78 + 0.22 * pulse})`
    : stageId === 'ice'
      ? '#66eeff'
      : stageId === 'cross'
        ? '#c755ff'
        : '#00f0ff';

  // Ghost outline of original full arena when shrinking
  if (shrink < 0.995) {
    ctx.save();
    traceStagePath(stageId, 1.0);
    ctx.strokeStyle = 'rgba(255, 50, 100, 0.24)';
    ctx.setLineDash([12, 10]);
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  }

  // Deep abyss drop shadow beneath the floating battle deck
  ctx.save();
  ctx.translate(0, 34);
  traceStagePath(stageId, shrink, 8);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.48)';
  ctx.fill();
  ctx.restore();

  // 3D floating metallic underside hull & lower energy conduit rim
  ctx.save();
  ctx.translate(0, 20);
  traceStagePath(stageId, shrink);
  ctx.fillStyle = stageId === 'ice' ? '#07182c' : stageId === 'cross' ? '#130928' : '#081229';
  ctx.fill();
  ctx.strokeStyle = sudden ? 'rgba(255, 45, 110, 0.45)' : stageId === 'ice' ? 'rgba(102, 238, 255, 0.35)' : stageId === 'cross' ? 'rgba(199, 85, 255, 0.35)' : 'rgba(0, 240, 255, 0.35)';
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.restore();

  // Intermediate bevel chassis layer
  ctx.save();
  ctx.translate(0, 10);
  traceStagePath(stageId, shrink);
  ctx.fillStyle = stageId === 'ice' ? '#0b223d' : stageId === 'cross' ? '#1a0e36' : '#0d1b3a';
  ctx.fill();
  ctx.restore();

  // Main stage deck surface + clipped bespoke architecture
  ctx.save();
  traceStagePath(stageId, shrink);
  const floorGrad = ctx.createRadialGradient(CX, CY, 35, CX, CY, 520 * shrink);
  if (stageId === 'ice') {
    floorGrad.addColorStop(0, '#1e4b75');
    floorGrad.addColorStop(0.55, '#123052');
    floorGrad.addColorStop(1, '#091b33');
  } else if (stageId === 'cross') {
    floorGrad.addColorStop(0, '#2c1a54');
    floorGrad.addColorStop(0.55, '#1a1038');
    floorGrad.addColorStop(1, '#0f0822');
  } else {
    floorGrad.addColorStop(0, '#1b2f5e');
    floorGrad.addColorStop(0.55, '#111e40');
    floorGrad.addColorStop(1, '#0a1228');
  }
  ctx.fillStyle = floorGrad;
  ctx.fill();

  ctx.clip();

  // Stage floor precision grid
  ctx.strokeStyle = stageId === 'ice' ? 'rgba(145, 238, 255, 0.11)' : stageId === 'cross' ? 'rgba(205, 110, 255, 0.10)' : 'rgba(0, 240, 255, 0.09)';
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  for (let x = CX - 520; x <= CX + 520; x += 52) {
    ctx.moveTo(x, CY - 520);
    ctx.lineTo(x, CY + 520);
  }
  for (let y = CY - 520; y <= CY + 520; y += 52) {
    ctx.moveTo(CX - 520, y);
    ctx.lineTo(CX + 520, y);
  }
  ctx.stroke();

  // Bespoke deck decorations per stage
  if (stageId === 'ring') {
    const r = STAGE_GEOM.ring.baseRadius * shrink;
    // 8 radial cyber stadium sector spokes
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.12)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 8; i++) {
      const ang = (i * Math.PI) / 4;
      ctx.beginPath();
      ctx.moveTo(CX + Math.cos(ang) * 95, CY + Math.sin(ang) * 95);
      ctx.lineTo(CX + Math.cos(ang) * (r - 22), CY + Math.sin(ang) * (r - 22));
      ctx.stroke();
    }
    // Concentric stadium distance rings
    for (const frac of [0.42, 0.74]) {
      ctx.beginPath();
      ctx.arc(CX, CY, r * frac, 0, Math.PI * 2);
      ctx.strokeStyle = frac > 0.7 ? 'rgba(0, 240, 255, 0.18)' : 'rgba(0, 240, 255, 0.11)';
      ctx.setLineDash(frac > 0.7 ? [14, 10] : []);
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Rotating holographic center stadium compass emblem
    const rot = visualSettings.reduceFlicker ? 0 : time * 0.25;
    ctx.save();
    ctx.translate(CX, CY);
    ctx.rotate(rot);
    ctx.strokeStyle = 'rgba(0, 240, 255, 0.28)';
    ctx.lineWidth = 2.5;
    for (let i = 0; i < 4; i++) {
      const a0 = i * (Math.PI / 2) + 0.18;
      ctx.beginPath();
      ctx.arc(0, 0, 86, a0, a0 + Math.PI / 2 - 0.36);
      ctx.stroke();
    }
    ctx.rotate(-rot * 1.8);
    ctx.strokeStyle = 'rgba(255, 46, 151, 0.26)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      const hx = Math.cos(a) * 52;
      const hy = Math.sin(a) * 52;
      if (i === 0) ctx.moveTo(hx, hy);
      else ctx.lineTo(hx, hy);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  } else if (stageId === 'cross') {
    const w = STAGE_GEOM.cross.armHalfW * shrink;
    const l = STAGE_GEOM.cross.armHalfL * shrink;
    // Illuminated central runway tracks along all 4 arms
    ctx.fillStyle = 'rgba(199, 85, 255, 0.08)';
    ctx.fillRect(CX - l, CY - 46, l * 2, 92);
    ctx.fillRect(CX - 46, CY - l, 92, l * 2);

    ctx.strokeStyle = 'rgba(0, 240, 255, 0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(CX - l + 24, CY - 46); ctx.lineTo(CX + l - 24, CY - 46);
    ctx.moveTo(CX - l + 24, CY + 46); ctx.lineTo(CX + l - 24, CY + 46);
    ctx.moveTo(CX - 46, CY - l + 24); ctx.lineTo(CX - 46, CY + l - 24);
    ctx.moveTo(CX + 46, CY - l + 24); ctx.lineTo(CX + 46, CY + l - 24);
    ctx.stroke();

    // Octagonal central junction hub
    const hubR = Math.min(110, w * 0.54);
    const hc = hubR * (Math.SQRT2 - 1);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(CX - hc, CY - hubR); ctx.lineTo(CX + hc, CY - hubR);
    ctx.lineTo(CX + hubR, CY - hc); ctx.lineTo(CX + hubR, CY + hc);
    ctx.lineTo(CX + hc, CY + hubR); ctx.lineTo(CX - hc, CY + hubR);
    ctx.lineTo(CX - hubR, CY + hc); ctx.lineTo(CX - hubR, CY - hc);
    ctx.closePath();
    ctx.fillStyle = 'rgba(15, 10, 38, 0.55)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(199, 85, 255, 0.42)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Inner corner structural brackets at the 4 concave corners
    ctx.strokeStyle = 'rgba(255, 174, 0, 0.45)';
    ctx.lineWidth = 3.5;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const ix = CX + sx * w;
        const iy = CY + sy * w;
        ctx.beginPath();
        ctx.moveTo(ix - sx * 24, iy);
        ctx.lineTo(ix, iy);
        ctx.lineTo(ix, iy - sy * 24);
        ctx.stroke();
      }
    }
    ctx.restore();
  } else if (stageId === 'ice') {
    const r = STAGE_GEOM.ice.baseRadius * shrink;
    const warn = (gameState && gameState.pulseWarning) || 0;
    // Translucent crystalline ice facets
    ctx.save();
    for (let i = 0; i < ICE_FACETS.length; i++) {
      const poly = ICE_FACETS[i];
      ctx.beginPath();
      poly.forEach(([px, py], idx) => {
        const fx = CX + px * shrink;
        const fy = CY + py * shrink;
        if (idx === 0) ctx.moveTo(fx, fy);
        else ctx.lineTo(fx, fy);
      });
      ctx.closePath();
      ctx.fillStyle = i % 2 === 0 ? 'rgba(155, 240, 255, 0.065)' : 'rgba(90, 200, 255, 0.05)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(185, 248, 255, 0.14)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 8 radiant coolant conduit channels connecting octagon corners to central reactor
    const cut = r * (Math.SQRT2 - 1);
    const corners = [
      [CX - cut, CY - r], [CX + cut, CY - r],
      [CX + r, CY - cut], [CX + r, CY + cut],
      [CX + cut, CY + r], [CX - cut, CY + r],
      [CX - r, CY + cut], [CX - r, CY - cut],
    ];
    ctx.strokeStyle = `rgba(110, 242, 255, ${0.16 + warn * 0.55})`;
    ctx.lineWidth = 2.5 + warn * 2.5;
    for (const [vx, vy] of corners) {
      ctx.beginPath();
      ctx.moveTo(CX, CY);
      ctx.lineTo(vx, vy);
      ctx.stroke();
    }
    // Outer cryo-ring
    ctx.beginPath();
    ctx.arc(CX, CY, 290 * shrink, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(110, 242, 255, ${0.14 + warn * 0.35})`;
    ctx.setLineDash([10, 10]);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // Inner edge warning trim (helps judge ring-out distance clearly!)
  ctx.save();
  traceStagePath(stageId, shrink, -18);
  ctx.strokeStyle = sudden
    ? `rgba(255, 65, 115, ${0.42 + 0.25 * pulse})`
    : stageId === 'ice'
      ? 'rgba(120, 240, 255, 0.22)'
      : stageId === 'cross'
        ? 'rgba(210, 110, 255, 0.22)'
        : 'rgba(0, 240, 255, 0.22)';
  ctx.setLineDash([16, 12]);
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  ctx.restore(); // end deck clip

  // Glowing primary neon rim
  ctx.save();
  traceStagePath(stageId, shrink);
  ctx.strokeStyle = rimColor;
  ctx.lineWidth = sudden ? 6.5 : 5;
  ctx.shadowColor = rimColor;
  ctx.shadowBlur = visualSettings.scaleGlow(sudden ? 26 : 18);
  ctx.stroke();
  ctx.restore();

  // Sudden Death intro inward shrink-warning rings along the stage contour (non-blocking)
  if (suddenIntroTimer > 0) {
    const progress = 1 - suddenIntroTimer / SUDDEN_INTRO_DURATION;
    const waves = visualSettings.reduceFlicker
      ? [{ start: 0.0, span: 0.85, maxAlpha: 0.45, color: '#ff4d88' }]
      : [
          { start: 0.0, span: 0.62, maxAlpha: 0.85, color: '#ff2e7a' },
          { start: 0.24, span: 0.66, maxAlpha: 0.72, color: '#ffdf55' },
        ];
    for (const w of waves) {
      const t = (progress - w.start) / w.span;
      if (t <= 0 || t >= 1) continue;
      const eased = 1 - (1 - t) * (1 - t);
      const offset = 115 * (1 - eased) - 4 * eased;
      const alpha = Math.sin(t * Math.PI) * w.maxAlpha;
      ctx.save();
      traceStagePath(stageId, shrink, offset);
      ctx.strokeStyle = w.color;
      ctx.globalAlpha = visualSettings.scaleAlpha(alpha, 0.75);
      ctx.lineWidth = visualSettings.reduceFlicker ? 3 : 4.5 - 1.5 * eased;
      ctx.shadowColor = w.color;
      ctx.shadowBlur = visualSettings.scaleGlow(18);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Stage-specific interactive gimmicks (upgraded visuals!)
  if (stageId === 'ring') {
    for (const b of STAGE_GEOM.ring.bumpers) {
      const key = `${b.x},${b.y}`;
      const fl = bumperFlash.get(key) || 0;
      if (fl > 0) bumperFlash.set(key, Math.max(0, fl - 0.06));
      const bStyle = visualSettings.getBumperStyle(fl);
      const rad = b.r + bStyle.radiusDelta;
      ctx.save();
      ctx.translate(b.x, b.y);
      // Outer shock absorber halo
      ctx.beginPath();
      ctx.arc(0, 0, rad + 7, 0, Math.PI * 2);
      ctx.strokeStyle = fl > 0 ? 'rgba(255, 240, 120, 0.65)' : 'rgba(0, 240, 255, 0.25)';
      ctx.lineWidth = 2;
      ctx.stroke();
      // Main mechanical pylon body
      ctx.beginPath();
      ctx.arc(0, 0, rad, 0, Math.PI * 2);
      ctx.fillStyle = bStyle.fillStyle;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = bStyle.strokeStyle;
      ctx.shadowColor = '#00f0ff';
      ctx.shadowBlur = bStyle.shadowBlur;
      ctx.stroke();
      // Inner glowing energy capacitor core
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(0, 0, rad * 0.42, 0, Math.PI * 2);
      ctx.fillStyle = fl > 0 ? '#fff599' : '#66f7ff';
      ctx.fill();
      ctx.restore();
    }
  } else if (stageId === 'cross') {
    for (const pad of STAGE_GEOM.cross.boostPads) {
      ctx.save();
      ctx.translate(pad.x, pad.y);
      ctx.rotate(Math.atan2(pad.dy, pad.dx));
      // Glowing accelerator pad base
      const pg = ctx.createRadialGradient(0, 0, 4, 0, 0, pad.r);
      pg.addColorStop(0, 'rgba(0, 240, 255, 0.32)');
      pg.addColorStop(1, 'rgba(0, 180, 255, 0.06)');
      ctx.beginPath();
      ctx.arc(0, 0, pad.r, 0, Math.PI * 2);
      ctx.fillStyle = pg;
      ctx.fill();
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.78)';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Side accelerator rail arcs
      ctx.strokeStyle = 'rgba(199, 85, 255, 0.7)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, pad.r + 5, -0.9, 0.9);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, pad.r + 5, Math.PI - 0.9, Math.PI + 0.9);
      ctx.stroke();

      // Animated directional chevrons (steady when reduceFlicker is active)
      const shift = visualSettings.reduceFlicker ? 0 : ((time * 48) % 20) - 10;
      ctx.strokeStyle = '#88ffff';
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (let i = -1; i <= 1; i++) {
        const ox = i * 13 + shift * 0.55;
        ctx.beginPath();
        ctx.moveTo(ox - 7, -12);
        ctx.lineTo(ox + 5, 0);
        ctx.lineTo(ox - 7, 12);
        ctx.stroke();
      }
      ctx.restore();
    }
  } else if (stageId === 'ice') {
    const core = STAGE_GEOM.ice.core;
    const warn = (gameState && gameState.pulseWarning) || 0;
    if (warn > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(core.x, core.y, core.r + warn * (290 - core.r), 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(110, 240, 255, ${0.2 + warn * 0.58})`;
      ctx.lineWidth = 3.5;
      ctx.setLineDash([10, 7]);
      ctx.stroke();
      ctx.restore();
    }
    const coreStyle = visualSettings.getIceCoreStyle(warn);
    const spin = visualSettings.reduceFlicker ? 0 : time * (1.2 + warn * 4.5);
    ctx.save();
    ctx.translate(core.x, core.y);
    // Rotating containment turbine fins
    ctx.save();
    ctx.rotate(spin);
    ctx.strokeStyle = warn > 0 ? '#ccfaff' : 'rgba(130, 240, 255, 0.65)';
    ctx.lineWidth = 3;
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * (core.r - 6), Math.sin(a) * (core.r - 6));
      ctx.lineTo(Math.cos(a) * (core.r + 9), Math.sin(a) * (core.r + 9));
      ctx.stroke();
    }
    ctx.restore();

    ctx.beginPath();
    ctx.arc(0, 0, core.r, 0, Math.PI * 2);
    const cg = ctx.createRadialGradient(0, 0, 5, 0, 0, core.r);
    cg.addColorStop(0, coreStyle.innerColor);
    cg.addColorStop(1, coreStyle.outerColor);
    ctx.fillStyle = cg;
    ctx.shadowColor = '#55e6ff';
    ctx.shadowBlur = coreStyle.shadowBlur;
    ctx.fill();
    ctx.strokeStyle = '#d4fcff';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // Inner plasma heart ring
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(0, 0, core.r * 0.45, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
}

function drawItems(time) {
  if (!gameState) return;
  for (const it of gameState.items || []) {
    const meta = ITEM_META[it.type] || { label: '★', color: '#ffffff', ranged: false };
    const bob = visualSettings.reduceFlicker ? 0 : Math.sin(time * 5 + it.id) * 4;
    const haloDelta = visualSettings.oscillate(time, 8, 2, 0);
    ctx.save();
    ctx.translate(it.x, it.y + bob);

    if (meta.ranged) {
      // Distinctive glowing diamond weapon crate frame for single-use ranged weapons!
      const s = 23 + haloDelta;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, -s);
      ctx.lineTo(s, 0);
      ctx.lineTo(0, s);
      ctx.lineTo(-s, 0);
      ctx.closePath();
      ctx.fillStyle = meta.color + '30';
      ctx.fill();
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = 2.8;
      ctx.shadowColor = meta.color;
      ctx.shadowBlur = visualSettings.scaleGlow(16);
      ctx.stroke();
      ctx.restore();
    } else {
      // Circular buff pedestal
      ctx.beginPath();
      ctx.arc(0, 0, 21 + haloDelta, 0, Math.PI * 2);
      ctx.fillStyle = meta.color + '28';
      ctx.fill();
      ctx.strokeStyle = meta.color;
      ctx.lineWidth = 2.5;
      ctx.shadowColor = meta.color;
      ctx.shadowBlur = visualSettings.scaleGlow(14);
      ctx.stroke();
    }

    ctx.shadowBlur = 0;
    ctx.font = '20px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(meta.label, 0, 1);
    ctx.restore();
  }
}

function drawProjectiles(time) {
  if (!gameState) return;
  for (const pr of gameState.projectiles || []) {
    ctx.save();
    ctx.translate(pr.x, pr.y);

    if (pr.type === 'bolt') {
      const ang = Math.atan2(pr.vy || 0, pr.vx || 1);
      ctx.rotate(ang);
      // Glowing comet trail
      const tg = ctx.createLinearGradient(-30, 0, 12, 0);
      tg.addColorStop(0, 'rgba(255, 85, 204, 0)');
      tg.addColorStop(1, pr.color || '#ff55cc');
      ctx.strokeStyle = tg;
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-28, 0);
      ctx.lineTo(6, 0);
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(3, 0, 11, 6, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = pr.color || '#ff55cc';
      ctx.shadowBlur = visualSettings.scaleGlow(16);
      ctx.fill();
      ctx.strokeStyle = pr.color || '#ff55cc';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    } else if (pr.type === 'boomerang') {
      const spin = visualSettings.reduceFlicker ? time * 4 : time * 18;
      ctx.rotate(spin);
      const col = pr.color || '#38ff9c';
      // Spinning 3-blade neon chakram
      ctx.shadowColor = col;
      ctx.shadowBlur = visualSettings.scaleGlow(18);
      for (let i = 0; i < 3; i++) {
        ctx.save();
        ctx.rotate((i * Math.PI * 2) / 3);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(14, -10, 20, -2);
        ctx.quadraticCurveTo(10, 4, 0, 0);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
      ctx.beginPath();
      ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    } else {
      // Plasma Bomb
      const pulse = 1 + visualSettings.oscillate(time, 24, 0.16, 0);
      ctx.beginPath();
      ctx.arc(0, 0, 14 * pulse, 0, Math.PI * 2);
      ctx.fillStyle = '#ff6622';
      ctx.shadowColor = '#ff5500';
      ctx.shadowBlur = visualSettings.scaleGlow(20);
      ctx.fill();
      ctx.strokeStyle = '#fff599';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    ctx.restore();
  }
}

function drawPlayers(time, dt) {
  if (!gameState) return;

  // Smooth dead-reckoning between network snapshots (full linear up to 60ms,
  // gently damped past 60ms so 1-3 dropped UDP packets don't cause an abrupt freeze)
  const rawSinceSnap = isHost()
    ? 0
    : Math.max(0, (performance.now() - lastStateReceivedAt) / 1000);
  const sinceSnap = rawSinceSnap <= 0.06
    ? rawSinceSnap
    : Math.min(0.125, 0.06 + (rawSinceSnap - 0.06) * 0.45);

  for (const p of gameState.players) {
    let sp = smoothPlayers.get(p.id);
    if (!sp) {
      sp = { x: p.x, y: p.y, a: p.a, trail: [], wasAlive: p.alive, guardE: p.guardE ?? 1, guardBarHold: 0 };
      smoothPlayers.set(p.id, sp);
    }

    const targetGuardE = Math.max(0, Math.min(1, p.guardE ?? 1));
    if (!sp.wasAlive && p.alive || targetGuardE < sp.guardE) {
      sp.guardE = targetGuardE;
    } else {
      sp.guardE += (targetGuardE - sp.guardE) * Math.min(1, dt * 18);
      if (Math.abs(targetGuardE - sp.guardE) < 0.004) sp.guardE = targetGuardE;
    }
    if (p.guard || p.guardBroken || p.guardCd > 0.01 || sp.guardE < 0.995) {
      sp.guardBarHold = 0.55;
    } else if (sp.guardBarHold > 0) {
      sp.guardBarHold = Math.max(0, sp.guardBarHold - dt);
    }

    const targetX = p.x + (p.vx || 0) * sinceSnap;
    const targetY = p.y + (p.vy || 0) * sinceSnap;

    // Snap on respawn or large jump
    const dist = Math.hypot(targetX - sp.x, targetY - sp.y);
    if (!sp.wasAlive && p.alive || dist > 220) {
      sp.x = targetX;
      sp.y = targetY;
      sp.a = p.a;
      sp.trail = [];
    } else {
      const factor = Math.min(1, dt * 24);
      sp.x += (targetX - sp.x) * factor;
      sp.y += (targetY - sp.y) * factor;
      sp.a = lerpAngle(sp.a, p.a, Math.min(1, dt * 26));
    }
    sp.wasAlive = p.alive;

    if (!p.alive) continue;

    // Dash / high-speed afterimage trail
    const speed = Math.hypot(p.vx, p.vy);
    if (p.dash || speed > 520 || p.overdrive) {
      sp.trail.push({ x: sp.x, y: sp.y, a: sp.a, alpha: 0.55 });
      if (sp.trail.length > 7) sp.trail.shift();
    }
    for (let i = sp.trail.length - 1; i >= 0; i--) {
      sp.trail[i].alpha -= dt * 3.2;
      if (sp.trail[i].alpha <= 0) sp.trail.splice(i, 1);
    }

    // Draw trail ghosts
    for (const tr of sp.trail) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, tr.alpha * 0.6);
      ctx.beginPath();
      ctx.arc(tr.x, tr.y, 20, 0, Math.PI * 2);
      ctx.fillStyle = p.color.primary;
      ctx.fill();
      ctx.restore();
    }

    // Invulnerability feedback (calm steady translucent aura in reduceFlicker mode, blink otherwise)
    let invulnCalmRing = false;
    ctx.save();
    if (p.invuln && !p.dash) {
      const inv = visualSettings.getInvulnStyle(time);
      if (inv.alpha < 1) ctx.globalAlpha = inv.alpha;
      invulnCalmRing = inv.showCalmRing;
    }

    ctx.translate(sp.x, sp.y);

    if (invulnCalmRing) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, 29, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(195, 238, 255, 0.65)';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([5, 5]);
      ctx.stroke();
      ctx.restore();
    }

    // Ranged weapon aim laser/sightline OR Charge-up Smash aim cone
    if (p.weapon && ITEM_META[p.weapon]) {
      const wMeta = ITEM_META[p.weapon];
      const aiming = p.charge > 0.02;
      const alpha = p.id === myId ? (aiming ? 0.85 : 0.42) : (aiming ? 0.5 : 0.2);
      ctx.save();
      ctx.rotate(sp.a);
      ctx.strokeStyle = wMeta.color;
      ctx.globalAlpha *= alpha;
      ctx.setLineDash([10, 8]);
      ctx.lineWidth = aiming ? 2.5 : 1.75;
      if (p.weapon === 'scatter') {
        for (const off of [-0.22, 0, 0.22]) {
          ctx.beginPath();
          ctx.moveTo(28, 0);
          ctx.lineTo(Math.cos(off) * 260, Math.sin(off) * 260);
          ctx.stroke();
        }
      } else {
        const sightLen = p.weapon === 'railgun' ? 520 : p.weapon === 'boomerang' ? 320 : 250;
        ctx.beginPath();
        ctx.moveTo(28, 0);
        ctx.lineTo(sightLen, 0);
        ctx.stroke();
      }
      ctx.restore();
    } else if (p.charge > 0.04) {
      const ratio = Math.min(1, p.charge / 1.05);
      const range = 74 + ratio * 34;
      const halfCone = 1.05 + ratio * 0.22;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, range, sp.a - halfCone, sp.a + halfCone);
      ctx.closePath();
      ctx.fillStyle = ratio > 0.65 ? 'rgba(255, 235, 90, 0.22)' : `${p.color.primary}22`;
      ctx.fill();
      ctx.strokeStyle = ratio > 0.65 ? '#ffef66' : p.color.primary;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // Overdrive aura
    if (p.overdrive) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, 31 + visualSettings.oscillate(time, 22, 3, 0), 0, Math.PI * 2);
      ctx.strokeStyle = '#ffe600';
      ctx.lineWidth = 3;
      ctx.setLineDash([6, 6]);
      ctx.stroke();
      ctx.restore();
    }

    // Aura Shield bubble
    if (p.shield) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, 30, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(85, 214, 255, 0.16)';
      ctx.fill();
      ctx.strokeStyle = '#66e0ff';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    }

    // Active Guard / Parry barrier
    if (p.guard || p.parry) {
      const gRatio = Math.max(0, Math.min(1, sp.guardE));
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, 32, 0, Math.PI * 2);
      ctx.fillStyle = p.parry ? 'rgba(255, 245, 130, 0.32)' : 'rgba(180, 230, 255, 0.16)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, 32, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * gRatio);
      ctx.strokeStyle = p.parry ? '#fff380' : gRatio < 0.3 ? '#ff8899' : '#ffffff';
      ctx.lineWidth = p.parry ? 4.5 : 3.2;
      ctx.shadowColor = p.parry ? '#fff380' : '#00f0ff';
      ctx.shadowBlur = visualSettings.scaleGlow(p.parry ? 20 : 10);
      ctx.stroke();
      ctx.restore();
    }

    // Dash cooldown arc around feet
    if (p.dashCd > 0) {
      const readyRatio = Math.max(0, 1 - p.dashCd / 1.05);
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, 27, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * readyRatio);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // Fighter Body (rotated to facing angle)
    ctx.save();
    ctx.rotate(sp.a);

    // Outer glow disc
    ctx.beginPath();
    ctx.arc(0, 0, 22, 0, Math.PI * 2);
    ctx.fillStyle = p.color.dark;
    ctx.shadowColor = p.color.primary;
    ctx.shadowBlur = visualSettings.scaleGlow(p.charge > 0.4 ? 26 : 14);
    ctx.fill();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = p.charge > 0.65 ? '#fff380' : p.color.primary;
    ctx.stroke();

    // Sleek directional nose / striker blade
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.moveTo(27, 0);
    ctx.lineTo(10, -12);
    ctx.lineTo(14, 0);
    ctx.lineTo(10, 12);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // Inner core
    ctx.beginPath();
    ctx.arc(-2, 0, 9, 0, Math.PI * 2);
    ctx.fillStyle = p.color.primary;
    ctx.fill();
    ctx.restore();

    // Held single-use ranged weapon badge above head
    if (p.weapon && ITEM_META[p.weapon]) {
      const wMeta = ITEM_META[p.weapon];
      ctx.save();
      ctx.fillStyle = 'rgba(8, 14, 30, 0.8)';
      ctx.strokeStyle = wMeta.color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(0, -35, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.font = '15px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(wMeta.label, 0, -34);
      ctx.restore();
    }

    // Stun / Guard-broken stars
    if (p.stun || p.guardBroken) {
      const starSpeed = visualSettings.reduceFlicker ? 2.5 : 8;
      for (let i = 0; i < 3; i++) {
        const ang = time * starSpeed + (i * Math.PI * 2) / 3;
        ctx.fillStyle = '#ffee55';
        ctx.beginPath();
        ctx.arc(Math.cos(ang) * 20, -24 + Math.sin(ang) * 6, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Overhead Name + Damage %
    ctx.font = '700 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = p.id === myId ? '#ffffff' : '#d6e4ff';
    ctx.fillText(p.id === myId ? `▼ ${p.name}` : p.name, 0, -34 - (p.weapon ? 20 : 0));

    ctx.font = '900 13px sans-serif';
    ctx.fillStyle = damageColor(p.dmg);
    ctx.fillText(`${p.dmg}%`, 0, 38);

    // Barrier energy / recovery bar below damage % (visible while guarding, cooling down, or recharging)
    if (sp.guardBarHold > 0) {
      const barW = 44;
      const barH = 5;
      const bx = -barW / 2;
      const by = 44;
      const gRatio = Math.max(0, Math.min(1, sp.guardE));
      const fullFade = (!p.guard && !p.guardBroken && p.guardCd <= 0.01 && gRatio >= 0.995)
        ? Math.min(1, sp.guardBarHold / 0.35)
        : 1;
      const barColor = guardGaugeColor(p, gRatio);

      ctx.save();
      ctx.globalAlpha *= fullFade;
      ctx.fillStyle = 'rgba(7, 12, 26, 0.85)';
      ctx.fillRect(bx - 1, by - 1, barW + 2, barH + 2);
      ctx.fillStyle = barColor;
      ctx.fillRect(bx, by, barW * gRatio, barH);
      // 25% minimum usable threshold tick
      ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
      ctx.fillRect(bx + barW * 0.25 - 0.75, by - 0.5, 1.5, barH + 1);
      ctx.strokeStyle = gRatio >= 0.995 ? 'rgba(140, 245, 255, 0.75)' : 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx - 0.5, by - 0.5, barW + 1, barH + 1);
      ctx.restore();
    }

    ctx.restore();
  }
}

function drawVfx(dt) {
  // Railgun laser beams
  for (let i = laserBeams.length - 1; i >= 0; i--) {
    const b = laserBeams[i];
    b.life -= dt;
    if (b.life <= 0) {
      laserBeams.splice(i, 1);
      continue;
    }
    const alpha = b.life / b.maxLife;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.globalAlpha = visualSettings.scaleAlpha(alpha, 0.78);
    ctx.beginPath();
    ctx.moveTo(b.x1, b.y1);
    ctx.lineTo(b.x2, b.y2);
    ctx.strokeStyle = b.color;
    ctx.lineWidth = 22 * alpha + 4;
    ctx.shadowColor = b.color;
    ctx.shadowBlur = visualSettings.scaleGlow(28);
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 8 * alpha + 1.5;
    ctx.stroke();
    ctx.restore();
  }

  // Slash crescents
  for (let i = slashes.length - 1; i >= 0; i--) {
    const s = slashes[i];
    s.life -= dt;
    if (s.life <= 0) {
      slashes.splice(i, 1);
      continue;
    }
    const alpha = s.life / s.maxLife;
    const half = 1.0 + s.power * 0.24;
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.angle);
    ctx.globalAlpha = visualSettings.scaleAlpha(alpha, 0.8);
    ctx.beginPath();
    ctx.arc(0, 0, s.range * (0.85 + 0.2 * (1 - alpha)), -half, half);
    ctx.strokeStyle = s.power > 0.55 ? '#fff380' : s.color;
    ctx.lineWidth = (12 + s.power * 16) * alpha;
    ctx.lineCap = 'round';
    ctx.shadowColor = s.color;
    ctx.shadowBlur = visualSettings.scaleGlow(18);
    ctx.stroke();
    ctx.restore();
  }

  // Shockwaves
  for (let i = shockwaves.length - 1; i >= 0; i--) {
    const w = shockwaves[i];
    w.life -= dt;
    if (w.life <= 0) {
      shockwaves.splice(i, 1);
      continue;
    }
    const p = 1 - w.life / w.maxLife;
    const rad = w.r + (w.maxR - w.r) * p;
    ctx.save();
    ctx.globalAlpha = visualSettings.scaleAlpha(1 - p, 0.62);
    ctx.beginPath();
    ctx.arc(w.x, w.y, Math.max(1, rad), 0, Math.PI * 2);
    ctx.strokeStyle = w.color;
    ctx.lineWidth = (visualSettings.reduceFlicker ? 4.5 : 6) * (1 - p) + 1.5;
    ctx.shadowColor = w.color;
    ctx.shadowBlur = visualSettings.scaleGlow(16);
    ctx.stroke();
    ctx.restore();
  }

  // Particles
  for (let i = particles.length - 1; i >= 0; i--) {
    const pt = particles[i];
    pt.life -= dt;
    if (pt.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    pt.x += pt.vx * dt;
    pt.y += pt.vy * dt;
    pt.vx *= 0.94;
    pt.vy *= 0.94;
    const alpha = pt.life / pt.maxLife;
    ctx.save();
    ctx.globalAlpha = visualSettings.scaleAlpha(alpha, 0.78);
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.r * alpha, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Floating combat texts
  for (let i = floatTexts.length - 1; i >= 0; i--) {
    const ft = floatTexts[i];
    ft.life -= dt;
    if (ft.life <= 0) {
      floatTexts.splice(i, 1);
      continue;
    }
    ft.y += ft.vy * dt;
    ft.vy *= 0.94;
    ctx.save();
    ctx.globalAlpha = Math.min(1, (ft.life / ft.maxLife) * 1.4);
    ctx.font = `900 ${ft.size}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = ft.color;
    ctx.shadowColor = '#000000';
    ctx.shadowBlur = 6;
    ctx.fillText(ft.text, ft.x, ft.y);
    ctx.restore();
  }
}

let lastFrameTime = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
  lastFrameTime = now;
  const time = now / 1000;

  pumpInput();

  drawBackground(time);

  ctx.save();
  // Apply screen shake
  let sx = 0;
  let sy = 0;
  if (visualSettings.reduceFlicker) {
    screenShake = 0;
  } else if (screenShake > 0.2) {
    sx = (Math.random() - 0.5) * screenShake;
    sy = (Math.random() - 0.5) * screenShake;
    screenShake *= 0.86;
  } else {
    screenShake = 0;
  }

  ctx.translate(view.offsetX + sx, view.offsetY + sy);
  ctx.scale(view.scale, view.scale);

  drawStage(time);
  drawItems(time);
  drawProjectiles(time);
  drawPlayers(time, dt);
  drawVfx(dt);
  ctx.restore();

  // Peripheral screen-edge warning vignette for Sudden Death (keeps center 100% clear)
  if (suddenIntroTimer > 0) {
    suddenIntroTimer = Math.max(0, suddenIntroTimer - dt);
    const progress = 1 - suddenIntroTimer / SUDDEN_INTRO_DURATION;
    const envelope = Math.sin(Math.min(1, progress) * Math.PI);
    const pulseWave = visualSettings.reduceFlicker
      ? 1
      : 0.55 + 0.45 * Math.sin(progress * Math.PI * 5);
    const intensity = envelope * pulseWave;
    if (intensity > 0.01) {
      const cx = view.width / 2;
      const cy = view.height / 2;
      const outerR = Math.hypot(cx, cy);
      const innerR = Math.min(cx, cy) * 0.68;
      const edgeAlpha = (visualSettings.reduceFlicker ? 0.16 : 0.34) * intensity;
      ctx.save();
      const vig = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
      vig.addColorStop(0, 'rgba(255, 30, 100, 0)');
      vig.addColorStop(0.72, `rgba(255, 30, 100, ${(edgeAlpha * 0.28).toFixed(3)})`);
      vig.addColorStop(1, `rgba(255, 30, 100, ${edgeAlpha.toFixed(3)})`);
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, view.width, view.height);

      // Subtle neon corner warning brackets at viewport corners
      const pad = 12;
      const len = Math.max(18, Math.min(36, Math.min(view.width, view.height) * 0.055));
      ctx.strokeStyle = `rgba(255, 70, 140, ${(intensity * (visualSettings.reduceFlicker ? 0.45 : 0.82)).toFixed(3)})`;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      // Top-left
      ctx.moveTo(pad, pad + len); ctx.lineTo(pad, pad); ctx.lineTo(pad + len, pad);
      // Top-right
      ctx.moveTo(view.width - pad - len, pad); ctx.lineTo(view.width - pad, pad); ctx.lineTo(view.width - pad, pad + len);
      // Bottom-left
      ctx.moveTo(pad, view.height - pad - len); ctx.lineTo(pad, view.height - pad); ctx.lineTo(pad + len, view.height - pad);
      // Bottom-right
      ctx.moveTo(view.width - pad - len, view.height - pad); ctx.lineTo(view.width - pad, view.height - pad); ctx.lineTo(view.width - pad, view.height - pad - len);
      ctx.stroke();
      ctx.restore();
    }
  }

  if (visualSettings.reduceFlicker) {
    flashAlpha = 0;
  } else if (flashAlpha > 0.005) {
    ctx.save();
    ctx.fillStyle = flashColor;
    ctx.globalAlpha = flashAlpha;
    ctx.fillRect(0, 0, view.width, view.height);
    ctx.restore();
    flashAlpha *= 0.84;
  }

  requestAnimationFrame(loop);
}

// Init
async function bootstrap() {
  resizeCanvas();
  const savedName = localStorage.getItem('nk_name') || '';
  if (savedName) {
    entryNameInput.value = savedName;
    inputName.value = savedName;
  }

  const params = new URLSearchParams(location.search);
  const urlRoom = (params.get('room') || '').trim();
  const urlRelay = params.get('relay');
  const urlMode = params.get('mode');
  if (urlRelay === 'mqtt' || urlRelay === 'nostr') {
    preferredRelay = urlRelay;
  }

  // Probe whether we're running on local Node server (server.mjs) or static hosting (GitHub Pages)
  localServerInfo = await detectLocalServer(650);
  if (localServerInfo) {
    modeSwitchWrap.classList.remove('hidden');
    btnEntryLocal.classList.remove('hidden');
    if (urlMode === 'ws') {
      preferredMode = 'ws';
    }
  } else {
    preferredMode = 'p2p';
  }
  updateEntryModeUI();

  if (urlRoom) {
    entryRoomInput.value = urlRoom;
    if (preferredMode === 'ws' && localServerInfo) {
      connectWS(urlRoom);
    } else {
      connectP2P({ roomCode: urlRoom, soloOffline: false });
    }
  } else {
    switchPhase('entry');
  }

  requestAnimationFrame(loop);
}

bootstrap();
