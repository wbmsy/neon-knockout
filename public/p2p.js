import { GameRoom, TICK_RATE, MAX_PLAYERS } from './lib/gameEngine.mjs';

const SECP256K1_URL = 'https://cdn.jsdelivr.net/npm/@noble/secp256k1@3.0.0/+esm';

export const P2P_STRATEGIES = ['nostr', 'mqtt'];

/**
 * Live-verified, low-latency signaling & fallback endpoints.
 * All Nostr relays run on standard port 443 and were verified with 5KB payloads & 15Hz bursts.
 */
export const VERIFIED_RELAYS = {
  nostr: [
    'wss://yabu.me/v2',
    'wss://nostr.bitcoiner.social',
    'wss://nostr.sathoarder.com',
    'wss://relay.primal.net',
    'wss://nos.lol',
  ],
  mqtt: [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker-cn.emqx.io:8084/mqtt',
  ],
};

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const NOSTR_BASE_KIND = 25000;
const NOSTR_KIND_SPAN = 4000;
const CLOCK_SKEW_SEC = 90;

const DISCOVERY_TIMEOUT_MS = 1800;
const DISCOVERY_PEER_GRACE_MS = 1000;
const PRESENCE_INTERVAL_MS = 2800;
const PRESENCE_MATCH_INTERVAL_MS = 20000;
const SYNC_INTERVAL_MS = 900;
const PEER_STALE_MS = 11500;
const RTC_HANDSHAKE_TIMEOUT_MS = 8000;
const RTC_RETRY_COOLDOWN_MS = 6000;
const RTC_MAX_RETRIES = 3;
const RTC_DISCONNECT_DEGRADE_MS = 1400;
const RTC_DISCONNECT_CLOSE_MS = 4500;
const RTC_MATCH_SILENCE_DEGRADE_MS = 2200;
const RTC_IDLE_SILENCE_DEGRADE_MS = 6000;
const MAX_RT_BUFFERED_BYTES = 16384;
const RELAY_FALLBACK_TIMEOUT_MS = 4500;
const RELAY_RATE_LIMIT_COOLDOWN_MS = 8000;
const HOST_CLAIM_COOLDOWN_MS = 700;
const RELAY_STATE_TICK_DIVISOR = 4; // 60Hz / 4 = 15Hz over relay fallback (vs 30Hz over direct WebRTC)
const RELAY_INPUT_MIN_INTERVAL_MS = 65; // Cap continuous stick relay input to ~15Hz (buttons always instant)

const E2EE_VERSION = 3;
const E2EE_PBKDF2_ITERATIONS = 100000;
const MAX_RELAY_PAYLOAD_BYTES = 65536;
const MAX_MQTT_BUFFER_BYTES = 262144;
const MAX_TRACKED_PEERS = 32;

const RANDOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PEER_ID_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function randomId(len = 14) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += PEER_ID_ALPHABET[bytes[i] % PEER_ID_ALPHABET.length];
  }
  return out;
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length === 0 || (hex.length & 1) !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || b64.length === 0) return null;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function deriveRoomE2eeKey(normalizedKey, roomKey) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const baseKey = await subtle.importKey(
      'raw',
      textEncoder.encode(normalizedKey),
      'PBKDF2',
      false,
      ['deriveKey']
    );
    return await subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: textEncoder.encode(`neon-knockout-e2ee-v3:${roomKey}`),
        iterations: E2EE_PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  } catch {
    return null;
  }
}

async function encryptRelayEnvelope(e2eeKey, roomKey, envelope) {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ivB64 = bytesToBase64(iv);
  const plaintext = textEncoder.encode(JSON.stringify(envelope));
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: textEncoder.encode(roomKey) },
    e2eeKey,
    plaintext
  );
  return {
    ivB64,
    wireText: JSON.stringify({
      v: E2EE_VERSION,
      iv: ivB64,
      ct: bytesToBase64(new Uint8Array(ctBuf)),
    }),
  };
}

async function decryptRelayEnvelope(e2eeKey, roomKey, outer) {
  if (!outer || typeof outer !== 'object') return null;
  if (e2eeKey) {
    // Strict E2EE: reject unencrypted / downgrade packets when E2EE is active
    if (outer.v !== E2EE_VERSION || typeof outer.iv !== 'string' || typeof outer.ct !== 'string') {
      return null;
    }
    const iv = base64ToBytes(outer.iv);
    const ct = base64ToBytes(outer.ct);
    if (!iv || iv.length !== 12 || !ct || ct.length < 16) return null;
    try {
      const ptBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: textEncoder.encode(roomKey) },
        e2eeKey,
        ct
      );
      const env = JSON.parse(textDecoder.decode(ptBuf));
      return env && typeof env === 'object' ? env : null;
    } catch {
      return null;
    }
  }
  // Fallback only when WebCrypto (crypto.subtle) is unavailable (e.g. plain HTTP LAN)
  if (outer.v === E2EE_VERSION) return null;
  return outer;
}

function isValidPeerId(id) {
  return typeof id === 'string' && id.length >= 1 && id.length <= 48;
}

/**
 * Pure-JS SHA-256 (works identically in both HTTPS and non-HTTPS contexts, Node & browser).
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Bytes(input) {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  const bitLen = bytes.length * 8;
  const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, h0, false); ov.setUint32(4, h1, false); ov.setUint32(8, h2, false); ov.setUint32(12, h3, false);
  ov.setUint32(16, h4, false); ov.setUint32(20, h5, false); ov.setUint32(24, h6, false); ov.setUint32(28, h7, false);
  return out;
}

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

export function generateRandomRoomCode(len = 10) {
  let out = '';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < len; i++) {
    out += RANDOM_CODE_ALPHABET[bytes[i] % RANDOM_CODE_ALPHABET.length];
  }
  return out;
}

function hashRoomKey(normalizedKey) {
  return `nk2-${bytesToHex(sha256Bytes(`neon-knockout-v2:${normalizedKey}`)).slice(0, 24)}`;
}

function deriveNostrKind(roomKey) {
  let sum = 0;
  for (let i = 0; i < roomKey.length; i++) {
    sum = (sum * 31 + roomKey.charCodeAt(i)) % NOSTR_KIND_SPAN;
  }
  return NOSTR_BASE_KIND + sum;
}

/**
 * Deterministic host precedence comparator.
 * Returns < 0 if `a` has higher host priority than `b`.
 */
export function compareHostPriority(a, b) {
  if (Boolean(a.inMatch) !== Boolean(b.inMatch)) {
    return a.inMatch ? -1 : 1;
  }
  const aHumans = a.humanCount || 0;
  const bHumans = b.humanCount || 0;
  if ((aHumans > 1 || bHumans > 1) && aHumans !== bHumans) {
    return bHumans - aHumans;
  }
  if (a.joinedAt !== b.joinedAt) {
    return a.joinedAt - b.joinedAt;
  }
  return String(a.peerId).localeCompare(String(b.peerId));
}

function normalizeStrategy(strategy) {
  return P2P_STRATEGIES.includes(strategy) ? strategy : 'nostr';
}

/**
 * Strip static metadata and default-falsy fields from routine in-match snapshots
 * so WebRTC packets fit inside a single UDP MTU (~1200B) and relay traffic stays lean.
 */
function compactSnapshot(snap, { includeEvents = false } = {}) {
  const out = {
    type: 'state',
    t: snap.t,
    phase: snap.phase,
    matchTime: snap.matchTime,
    players: snap.players.map((p) => {
      const cp = {
        id: p.id,
        slot: p.slot,
        x: p.x,
        y: p.y,
        vx: p.vx,
        vy: p.vy,
        a: p.a,
        stocks: p.stocks,
        dmg: p.dmg,
      };
      if (p.alive) cp.alive = true;
      if (p.invuln) cp.invuln = true;
      if (p.stun) cp.stun = true;
      if (p.charge > 0) cp.charge = p.charge;
      if (p.dash) cp.dash = true;
      if (p.dashCd > 0) cp.dashCd = p.dashCd;
      if (p.guard) cp.guard = true;
      if (p.parry) cp.parry = true;
      if (p.guardE < 0.999) cp.guardE = p.guardE;
      if (p.guardCd > 0) cp.guardCd = p.guardCd;
      if (p.guardBroken) cp.guardBroken = true;
      if (p.overdrive) cp.overdrive = true;
      if (p.shield) cp.shield = true;
      if (p.weapon) cp.weapon = p.weapon;
      if (p.kos > 0) cp.kos = p.kos;
      if (p.dmgDealt > 0) cp.dmgDealt = p.dmgDealt;
      return cp;
    }),
  };
  if (snap.shrink !== 1) out.shrink = snap.shrink;
  if (snap.suddenDeath) out.suddenDeath = true;
  if (snap.pulseWarning > 0) out.pulseWarning = snap.pulseWarning;
  if (snap.items && snap.items.length > 0) out.items = snap.items;
  if (snap.projectiles && snap.projectiles.length > 0) out.projectiles = snap.projectiles;
  if (includeEvents && snap.events && snap.events.length > 0) out.events = snap.events;
  return out;
}

// ================= DIRECT NOSTR RELAY BUS =================
let cachedSchnorr = null;
async function loadSchnorr() {
  if (cachedSchnorr) return cachedSchnorr;
  const mod = await import(SECP256K1_URL);
  cachedSchnorr = mod.schnorr;
  return cachedSchnorr;
}

class NostrRelayBus {
  constructor({ urls, roomKey, e2eeKey = null, selfId, onEnvelope, onRelayCountChange }) {
    this.urls = urls;
    this.roomKey = roomKey;
    this.e2eeKey = e2eeKey;
    this.selfId = selfId;
    this.kind = deriveNostrKind(roomKey);
    this.onEnvelope = onEnvelope;
    this.onRelayCountChange = onRelayCountChange;

    this.schnorr = null;
    this.secretKey = null;
    this.pubKeyHex = '';
    this.conns = new Map(); // url -> { ws, subId, open, reconnectTimer, retryMs, openedAt, cooldownUntil }
    this.seenIds = new Set();
    this.peerPubkeys = new Map(); // peerId -> verified pubKeyHex
    this.pubkeyToPeer = new Map(); // pubKeyHex -> peerId
    this.closed = false;
    this._lastOpenCount = 0;
    this._hasEverOpened = false;
  }

  async start() {
    this.schnorr = await loadSchnorr();
    const { secretKey, publicKey } = this.schnorr.keygen();
    this.secretKey = secretKey;
    this.pubKeyHex = bytesToHex(publicKey);

    for (const url of this.urls) {
      this._connectRelay(url);
    }
  }

  _connectRelay(url) {
    if (this.closed) return;
    const prev = this.conns.get(url);
    if (prev?.reconnectTimer) clearTimeout(prev.reconnectTimer);
    const retryMs = prev ? Math.min(12000, prev.retryMs * 1.7) : 1800;

    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      return;
    }

    const state = {
      ws,
      subId: 's_' + randomId(10),
      open: false,
      reconnectTimer: null,
      retryMs,
      openedAt: 0,
      cooldownUntil: 0,
    };
    this.conns.set(url, state);

    ws.addEventListener('open', () => {
      if (this.closed || this.conns.get(url) !== state) {
        try { ws.close(); } catch {}
        return;
      }
      state.open = true;
      state.retryMs = 1800;
      state.openedAt = Date.now();
      state.cooldownUntil = 0;

      // Wide 90s clock-skew window on initial connect; narrow 5s window on reconnects
      // so reconnecting relays don't replay a burst of stale events onto the main thread.
      const skewWindow = this._hasEverOpened ? 5 : CLOCK_SKEW_SEC;
      this._hasEverOpened = true;
      const since = Math.floor(Date.now() / 1000) - skewWindow;
      const req = JSON.stringify([
        'REQ',
        state.subId,
        { kinds: [this.kind], since, '#x': [this.roomKey] },
      ]);
      try { ws.send(req); } catch {}
      this._notifyCount();
    });

    ws.addEventListener('message', (ev) => {
      if (this.closed) return;
      void this._handleIncomingEvent(ev.data, state);
    });

    const onDrop = () => {
      if (this.conns.get(url) !== state) return;
      if (state.open) {
        state.open = false;
        this._notifyCount();
      }
      if (!this.closed) {
        state.reconnectTimer = setTimeout(() => this._connectRelay(url), state.retryMs);
      }
    };

    ws.addEventListener('close', onDrop);
    ws.addEventListener('error', onDrop);
  }

  _rememberSeenId(id) {
    this.seenIds.add(id);
    if (this.seenIds.size > 2000) {
      const arr = Array.from(this.seenIds);
      this.seenIds = new Set(arr.slice(arr.length - 1000));
    }
  }

  async _handleIncomingEvent(rawData, relayState = null) {
    if (this.closed || !this.schnorr) return;
    if (typeof rawData !== 'string' || rawData.length > MAX_RELAY_PAYLOAD_BYTES) return;
    let frame;
    try { frame = JSON.parse(rawData); } catch { return; }
    if (!Array.isArray(frame)) return;

    // Detect Nostr relay rate-limiting / rejection so we immediately rotate to healthy relays
    if (frame[0] === 'OK' && frame[2] === false) {
      if (relayState) {
        const reason = String(frame[3] || '').toLowerCase();
        if (!reason || /rate|slow|limit|blocked|spam|throttle|too many|quota/.test(reason)) {
          relayState.cooldownUntil = Date.now() + RELAY_RATE_LIMIT_COOLDOWN_MS;
        }
      }
      return;
    }
    if (frame[0] === 'NOTICE') {
      if (relayState) {
        const notice = String(frame[1] || '').toLowerCase();
        if (/rate|slow|limit|blocked|spam|throttle|too many|quota/.test(notice)) {
          relayState.cooldownUntil = Date.now() + RELAY_RATE_LIMIT_COOLDOWN_MS;
        }
      }
      return;
    }
    if (frame[0] !== 'EVENT') return;
    const eventObj = frame[2];
    if (
      !eventObj ||
      eventObj.kind !== this.kind ||
      typeof eventObj.id !== 'string' ||
      typeof eventObj.pubkey !== 'string' ||
      typeof eventObj.sig !== 'string' ||
      typeof eventObj.created_at !== 'number' ||
      !Array.isArray(eventObj.tags) ||
      typeof eventObj.content !== 'string'
    ) {
      return;
    }
    if (eventObj.id.length !== 64 || eventObj.pubkey.length !== 64 || eventObj.sig.length !== 128) {
      return;
    }
    if (this.seenIds.has(eventObj.id)) return;
    this._rememberSeenId(eventObj.id);

    // Reject stale or far-future events
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - eventObj.created_at) > CLOCK_SKEW_SEC * 2) return;

    // Decrypt E2EE payload FIRST via native WebCrypto (sub-0.1ms) to reject unauthorized traffic
    // before spending main-thread CPU on pure-JS Schnorr verification.
    let outer;
    try { outer = JSON.parse(eventObj.content); } catch { return; }
    const env = await decryptRelayEnvelope(this.e2eeKey, this.roomKey, outer);
    if (!env || this.closed) return;
    if (!isValidPeerId(env.from) || env.from === this.selfId) return;
    if (env.to && env.to !== this.selfId) return;

    const boundPub = this.peerPubkeys.get(env.from);
    if (boundPub && boundPub !== eventObj.pubkey) return;
    const boundPeer = this.pubkeyToPeer.get(eventObj.pubkey);
    if (boundPeer && boundPeer !== env.from) return;

    // For already TOFU-verified peers under active AES-GCM E2EE, high-frequency 'game'
    // packets are already authenticated by AES-GCM; still verify full BIP-340 Schnorr
    // on first contact, on all ctrl/rtc/bye packets, and whenever E2EE is inactive.
    const skipSchnorr = Boolean(
      this.e2eeKey &&
      boundPub === eventObj.pubkey &&
      boundPeer === env.from &&
      env.ch === 'game'
    );

    if (!skipSchnorr) {
      // Verify Nostr event ID hash and BIP-340 Schnorr signature
      const serialized = JSON.stringify([
        0,
        eventObj.pubkey,
        eventObj.created_at,
        eventObj.kind,
        eventObj.tags,
        eventObj.content,
      ]);
      const expectedIdBytes = sha256Bytes(serialized);
      if (bytesToHex(expectedIdBytes) !== eventObj.id) return;

      const sigBytes = hexToBytes(eventObj.sig);
      const pubBytes = hexToBytes(eventObj.pubkey);
      if (!sigBytes || !pubBytes) return;
      let sigValid = false;
      try {
        sigValid = await this.schnorr.verifyAsync(sigBytes, expectedIdBytes, pubBytes);
      } catch {
        return;
      }
      if (!sigValid || this.closed) return;

      if (!boundPub) {
        if (this.peerPubkeys.size >= 64) return;
        this.peerPubkeys.set(env.from, eventObj.pubkey);
        this.pubkeyToPeer.set(eventObj.pubkey, env.from);
      }
    }

    this.onEnvelope(env);
  }

  getOpenCount() {
    let n = 0;
    for (const c of this.conns.values()) {
      if (c.open && c.ws.readyState === 1) n++;
    }
    return n;
  }

  _notifyCount() {
    const count = this.getOpenCount();
    if (count !== this._lastOpenCount) {
      this._lastOpenCount = count;
      this.onRelayCountChange(count);
    }
  }

  async publish(envelope, { maxRelays = 0 } = {}) {
    if (this.closed || !this.schnorr || !this.secretKey) return;
    const now = Date.now();
    const openConns = [];
    for (const c of this.conns.values()) {
      if (c.open && c.ws.readyState === 1) openConns.push(c);
    }
    if (openConns.length === 0) return;

    // Prefer non-rate-limited relays first, then earliest-opened (lowest-latency) relay
    openConns.sort((a, b) => {
      const aCool = now < (a.cooldownUntil || 0) ? 1 : 0;
      const bCool = now < (b.cooldownUntil || 0) ? 1 : 0;
      if (aCool !== bCool) return aCool - bCool;
      return a.openedAt - b.openedAt;
    });
    const targets = maxRelays > 0 ? openConns.slice(0, maxRelays) : openConns;

    let content;
    if (this.e2eeKey) {
      const enc = await encryptRelayEnvelope(this.e2eeKey, this.roomKey, envelope);
      content = enc.wireText;
    } else {
      content = JSON.stringify(envelope);
    }
    if (this.closed) return;

    const created_at = Math.floor(Date.now() / 1000);
    const tags = [['x', this.roomKey]];
    const serialized = JSON.stringify([0, this.pubKeyHex, created_at, this.kind, tags, content]);
    const idBytes = sha256Bytes(serialized);
    const id = bytesToHex(idBytes);
    const sigBytes = await this.schnorr.signAsync(idBytes, this.secretKey);
    if (this.closed) return;
    const sig = bytesToHex(sigBytes);
    const frame = JSON.stringify([
      'EVENT',
      { id, pubkey: this.pubKeyHex, created_at, kind: this.kind, tags, content, sig },
    ]);

    this._rememberSeenId(id);
    for (const c of targets) {
      try { c.ws.send(frame); } catch {}
    }
  }

  close() {
    this.closed = true;
    for (const c of this.conns.values()) {
      if (c.reconnectTimer) clearTimeout(c.reconnectTimer);
      try {
        if (c.ws.readyState === 1) {
          c.ws.send(JSON.stringify(['CLOSE', c.subId]));
        }
        c.ws.close();
      } catch {}
    }
    this.conns.clear();
  }
}

// ================= ZERO-DEPENDENCY MQTT 3.1.1 OVER WEBSOCKET BUS =================
function mqttEncodeStr(s) {
  const b = textEncoder.encode(s);
  const out = new Uint8Array(2 + b.length);
  out[0] = (b.length >> 8) & 0xff;
  out[1] = b.length & 0xff;
  out.set(b, 2);
  return out;
}

function mqttEncodeVarInt(n) {
  const out = [];
  do {
    let d = n & 0x7f;
    n >>= 7;
    if (n > 0) d |= 0x80;
    out.push(d);
  } while (n > 0);
  return new Uint8Array(out);
}

function concatBytes(...arrs) {
  let len = 0;
  for (const a of arrs) len += a.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrs) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function mqttPacket(typeFlags, payload) {
  return concatBytes(new Uint8Array([typeFlags]), mqttEncodeVarInt(payload.length), payload);
}

function mqttBuildConnect(clientId) {
  const vh = concatBytes(mqttEncodeStr('MQTT'), new Uint8Array([4, 2, 0, 45]));
  return mqttPacket(0x10, concatBytes(vh, mqttEncodeStr(clientId)));
}

function mqttBuildSubscribe(packetId, topic) {
  const vh = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff]);
  return mqttPacket(0x82, concatBytes(vh, mqttEncodeStr(topic), new Uint8Array([0])));
}

function mqttBuildPublish(topic, text) {
  return mqttPacket(0x30, concatBytes(mqttEncodeStr(topic), textEncoder.encode(text)));
}

const MQTT_PINGREQ = new Uint8Array([0xc0, 0x00]);

class MqttRelayBus {
  constructor({ urls, roomKey, e2eeKey = null, selfId, onEnvelope, onRelayCountChange }) {
    this.urls = urls;
    this.roomKey = roomKey;
    this.e2eeKey = e2eeKey;
    this.topic = `nk2/${roomKey}`;
    this.selfId = selfId;
    this.onEnvelope = onEnvelope;
    this.onRelayCountChange = onRelayCountChange;

    this.conns = new Map();
    this.seenIds = new Set();
    this.closed = false;
    this._lastOpenCount = 0;
  }

  async start() {
    for (const url of this.urls) {
      this._connectBroker(url);
    }
  }

  _connectBroker(url) {
    if (this.closed) return;
    const prev = this.conns.get(url);
    if (prev?.reconnectTimer) clearTimeout(prev.reconnectTimer);
    if (prev?.pingTimer) clearInterval(prev.pingTimer);
    const retryMs = prev ? Math.min(12000, prev.retryMs * 1.7) : 2000;

    let ws;
    try {
      ws = new WebSocket(url, ['mqtt']);
      ws.binaryType = 'arraybuffer';
    } catch {
      return;
    }

    const state = {
      ws,
      open: false,
      buf: new Uint8Array(0),
      reconnectTimer: null,
      pingTimer: null,
      retryMs,
      openedAt: 0,
    };
    this.conns.set(url, state);

    ws.addEventListener('open', () => {
      if (this.closed || this.conns.get(url) !== state) {
        try { ws.close(); } catch {}
        return;
      }
      try {
        ws.send(mqttBuildConnect('nk_' + randomId(12)));
      } catch {}
    });

    ws.addEventListener('message', (ev) => {
      if (this.closed || !(ev.data instanceof ArrayBuffer)) return;
      const chunk = new Uint8Array(ev.data);
      if (state.buf.length + chunk.length > MAX_MQTT_BUFFER_BYTES) {
        state.buf = new Uint8Array(0);
        try { ws.close(); } catch {}
        return;
      }
      state.buf = state.buf.length === 0 ? chunk : concatBytes(state.buf, chunk);
      this._drainMqttBuffer(url, state);
    });

    const onDrop = () => {
      if (this.conns.get(url) !== state) return;
      if (state.pingTimer) {
        clearInterval(state.pingTimer);
        state.pingTimer = null;
      }
      if (state.open) {
        state.open = false;
        this._notifyCount();
      }
      if (!this.closed) {
        state.reconnectTimer = setTimeout(() => this._connectBroker(url), state.retryMs);
      }
    };

    ws.addEventListener('close', onDrop);
    ws.addEventListener('error', onDrop);
  }

  _drainMqttBuffer(url, state) {
    let i = 0;
    const buf = state.buf;
    while (i + 2 <= buf.length) {
      const type = buf[i] >> 4;
      let j = i + 1;
      let mult = 1;
      let rem = 0;
      let b;
      let incomplete = false;
      do {
        if (j >= buf.length) { incomplete = true; break; }
        b = buf[j++];
        rem += (b & 0x7f) * mult;
        mult *= 128;
      } while (b & 0x80);
      if (incomplete || j + rem > buf.length) break;

      const bodyStart = j;
      const bodyEnd = j + rem;
      i = bodyEnd;

      if (type === 2) {
        // CONNACK
        if (!state.open) {
          state.open = true;
          state.retryMs = 2000;
          state.openedAt = Date.now();
          try { state.ws.send(mqttBuildSubscribe(1, this.topic)); } catch {}
          state.pingTimer = setInterval(() => {
            if (state.ws.readyState === 1) {
              try { state.ws.send(MQTT_PINGREQ); } catch {}
            }
          }, 25000);
          this._notifyCount();
        }
      } else if (type === 3 && bodyEnd - bodyStart >= 2) {
        // PUBLISH
        const tlen = (buf[bodyStart] << 8) | buf[bodyStart + 1];
        const pStart = bodyStart + 2 + tlen;
        if (pStart <= bodyEnd && bodyEnd - pStart <= MAX_RELAY_PAYLOAD_BYTES) {
          const text = textDecoder.decode(buf.subarray(pStart, bodyEnd));
          void this._handleIncomingPayload(text);
        }
      }
    }
    state.buf = i > 0 ? buf.subarray(i) : buf;
    void url;
  }

  _rememberSeenId(id) {
    this.seenIds.add(id);
    if (this.seenIds.size > 2000) {
      const arr = Array.from(this.seenIds);
      this.seenIds = new Set(arr.slice(arr.length - 1000));
    }
  }

  async _handleIncomingPayload(text) {
    if (this.closed || text.length > MAX_RELAY_PAYLOAD_BYTES) return;
    let outer;
    try { outer = JSON.parse(text); } catch { return; }
    if (!outer || typeof outer !== 'object') return;

    const dedupId = this.e2eeKey
      ? (typeof outer.iv === 'string' ? outer.iv : null)
      : (typeof outer.mid === 'string' ? outer.mid : null);
    if (dedupId) {
      if (this.seenIds.has(dedupId)) return;
      this._rememberSeenId(dedupId);
    }

    const env = await decryptRelayEnvelope(this.e2eeKey, this.roomKey, outer);
    if (!env || this.closed) return;
    if (!isValidPeerId(env.from) || env.from === this.selfId) return;
    if (env.to && env.to !== this.selfId) return;
    this.onEnvelope(env);
  }

  getOpenCount() {
    let n = 0;
    for (const c of this.conns.values()) {
      if (c.open && c.ws.readyState === 1) n++;
    }
    return n;
  }

  _notifyCount() {
    const count = this.getOpenCount();
    if (count !== this._lastOpenCount) {
      this._lastOpenCount = count;
      this.onRelayCountChange(count);
    }
  }

  async publish(envelope, { maxRelays = 0 } = {}) {
    if (this.closed) return;
    const openConns = [];
    for (const c of this.conns.values()) {
      if (c.open && c.ws.readyState === 1) openConns.push(c);
    }
    if (openConns.length === 0) return;

    openConns.sort((a, b) => a.openedAt - b.openedAt);
    const targets = maxRelays > 0 ? openConns.slice(0, maxRelays) : openConns;

    let wireText;
    if (this.e2eeKey) {
      const enc = await encryptRelayEnvelope(this.e2eeKey, this.roomKey, envelope);
      if (this.closed) return;
      this._rememberSeenId(enc.ivB64);
      wireText = enc.wireText;
    } else {
      const mid = envelope.mid || randomId(10);
      this._rememberSeenId(mid);
      wireText = JSON.stringify({ ...envelope, mid });
    }
    const pkt = mqttBuildPublish(this.topic, wireText);
    for (const c of targets) {
      try { c.ws.send(pkt); } catch {}
    }
  }

  close() {
    this.closed = true;
    for (const c of this.conns.values()) {
      if (c.reconnectTimer) clearTimeout(c.reconnectTimer);
      if (c.pingTimer) clearInterval(c.pingTimer);
      try { c.ws.close(); } catch {}
    }
    this.conns.clear();
  }
}

/**
 * Serverless Hybrid P2P Transport:
 * - Instant peer discovery & room matchmaking directly over live-verified Nostr/MQTT relays (<0.5s!)
 * - Background True Trickle-ICE WebRTC DataChannel upgrade per peer (30Hz direct low-latency P2P)
 * - Automatic seamless relay fallback (15Hz) for peers behind strict Symmetric NAT / carrier 4G/5G!
 *
 * Speaks the exact same JSON game protocol as server.mjs.
 */
export class P2PTransport {
  constructor({ onMessage, onStatus, busFactory, timing } = {}) {
    this.onMessage = onMessage || (() => {});
    this.onStatus = onStatus || (() => {});
    this._busFactory = busFactory || null;
    this._timing = {
      discoveryTimeoutMs: timing?.discoveryTimeoutMs ?? DISCOVERY_TIMEOUT_MS,
      discoveryPeerGraceMs: timing?.discoveryPeerGraceMs ?? DISCOVERY_PEER_GRACE_MS,
      presenceIntervalMs: timing?.presenceIntervalMs ?? PRESENCE_INTERVAL_MS,
      syncIntervalMs: timing?.syncIntervalMs ?? SYNC_INTERVAL_MS,
      peerStaleMs: timing?.peerStaleMs ?? PEER_STALE_MS,
      relayFallbackTimeoutMs: timing?.relayFallbackTimeoutMs ?? RELAY_FALLBACK_TIMEOUT_MS,
      hostClaimCooldownMs: timing?.hostClaimCooldownMs ?? HOST_CLAIM_COOLDOWN_MS,
      hostLostJoinDelayMs: timing?.hostLostJoinDelayMs ?? 300,
    };

    this.mode = 'p2p';
    this.strategy = 'nostr';
    this.roomDisplay = '';
    this.roomKey = '';
    this.e2eeKey = null;
    this.e2eeEnabled = false;
    this.playerName = '';
    this.soloOffline = false;

    this.selfId = null;
    this.joinedAt = 0;
    this.bus = null;
    this.relayCount = 0;

    this.isHost = false;
    this.hostPeerId = null;
    this.welcomedByHost = false;

    // peerId -> { peerId, joinedAt, hosting, inMatch, humanCount, hostId, synced, lastSeen, lastClaimSentAt }
    this.peers = new Map();
    // peerId -> { pc, dcCtrl, dcRt, initiator, pendingIce: [], startedAt, lastAttemptAt, retries }
    this.rtcLinks = new Map();
    // peerId -> candidate[] buffered when ICE arrives BEFORE offer
    this.earlyIceByPeer = new Map();
    // peerId -> { count, lastAttemptAt }
    this.rtcAttempts = new Map();

    // Relay-mode guest input throttle state (buttons always sent immediately; stick throttled to ~15Hz)
    this._lastRelayInputAt = 0;
    this._lastRelayButtons = '';
    this._pendingRelayInput = null;
    this._relayInputTimer = null;
    this._lastDirectButtons = '';
    this._lastInputSeqByPeer = new Map();
    this._rtcResetSentAt = new Map();
    this._remotePhase = 'lobby';
    this._lastPresenceAt = 0;
    this._relayStatePublishing = false;

    this.pendingJoins = new Map(); // peerId -> name
    this.joinedGuests = new Set();
    this.spectatorPeers = new Set();

    this._triedStrategies = new Set();
    this._joinRetryCount = 0;
    this._connectEpoch = 0;
    this._lobbySeq = 0;
    this._lastHostLobbySeq = 0;
    this._syncTick = 0;

    this.engine = null;
    this.loopTimer = null;
    this.discoveryTimer = null;
    this.presenceTimer = null;
    this.syncTimer = null;
    this.relayFallbackTimer = null;
    this.hostLostTimer = null;
    this.lastStepMs = 0;
    this.stepAccum = 0;
    this.lastPhase = 'lobby';
    this.rtcBroadcastCounter = 0;
    this.relayBroadcastCounter = 0;
    this.closed = false;
  }

  _isReady() {
    return this.isHost || Boolean(this.hostPeerId);
  }

  _isInMatch() {
    const phase = this.isHost ? this.engine?.phase : this._remotePhase;
    return phase === 'countdown' || phase === 'playing';
  }

  _countDirectPeers() {
    let n = 0;
    for (const peerId of this.peers.keys()) {
      if (this._hasOpenDataChannel(peerId)) n++;
    }
    return n;
  }

  _hasOpenDataChannel(peerId) {
    const link = this.rtcLinks.get(peerId);
    return Boolean(link && !link.degraded && link.dcCtrl && link.dcCtrl.readyState === 'open');
  }

  _sendOnDataChannel(peerId, json, { unreliable = false, forceCtrl = false } = {}) {
    const link = this.rtcLinks.get(peerId);
    if (!link || link.degraded) return false;
    const ch = !forceCtrl && unreliable && link.dcRt && link.dcRt.readyState === 'open'
      ? link.dcRt
      : link.dcCtrl;
    if (!ch || ch.readyState !== 'open') return false;
    // Backpressure: drop stale unreliable frames when SCTP send buffer is backed up
    // instead of building multi-hundred-ms bufferbloat or spilling onto relay.
    if (unreliable && typeof ch.bufferedAmount === 'number' && ch.bufferedAmount > MAX_RT_BUFFERED_BYTES) {
      return true;
    }
    try {
      ch.send(json);
      return true;
    } catch {
      return false;
    }
  }

  _emitStatus(patch = {}) {
    const directPeerCount = this._countDirectPeers();
    this.onStatus({
      mode: this.soloOffline ? 'solo' : 'p2p',
      state: this._isReady() ? 'connected' : 'connecting',
      text: '',
      strategy: this.strategy,
      relayCount: this.relayCount,
      e2ee: this.e2eeEnabled,
      roomDisplay: this.roomDisplay,
      isHost: this.isHost,
      hostPeerId: this.hostPeerId,
      peerCount: this.peers.size,
      directPeerCount,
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
    this._connectEpoch++;
    const epoch = this._connectEpoch;
    this.soloOffline = soloOffline;
    this.playerName = playerName || '';
    this.strategy = normalizeStrategy(strategy);
    this.joinedAt = Date.now();
    this._triedStrategies = new Set();

    if (soloOffline) {
      this.selfId = 'local_' + randomId(8);
      this.roomDisplay = 'オフライン練習';
      this.roomKey = 'solo';
      this.relayCount = 0;
      this._becomeHost({ silent: true });
      this._emitStatus({ state: 'connected', text: 'CPU対戦モード（オフライン）' });
      return;
    }

    const norm = normalizeRoomCode(roomCode);
    if (!norm.valid) {
      throw new Error('合言葉を入力してください（1〜32文字）');
    }
    this.roomDisplay = norm.display;
    this.roomKey = hashRoomKey(norm.key);
    this.e2eeKey = await deriveRoomE2eeKey(norm.key, this.roomKey);
    this.e2eeEnabled = Boolean(this.e2eeKey);
    if (this.closed || epoch !== this._connectEpoch) return;
    this.selfId = 'p_' + randomId(12);

    this._emitStatus({
      state: 'connecting',
      text: `合言葉「${this.roomDisplay}」の中継に接続中...`,
    });

    await this._openRelayBus(this.strategy, epoch);
    if (this.closed || epoch !== this._connectEpoch) return;

    this._startPresenceLoop();
    this._startSyncLoop();
    this._scheduleDiscovery(this._timing.discoveryTimeoutMs);
  }

  async _openRelayBus(targetStrategy, epoch) {
    this._teardownBus();
    this.strategy = normalizeStrategy(targetStrategy);
    this._triedStrategies.add(this.strategy);

    const onEnvelope = (env) => {
      if (this.closed || epoch !== this._connectEpoch) return;
      this._handleRelayEnvelope(env);
    };
    const onRelayCountChange = (count) => {
      if (this.closed || epoch !== this._connectEpoch) return;
      const prev = this.relayCount;
      this.relayCount = count;
      if (count > 0) {
        clearTimeout(this.relayFallbackTimer);
        this.relayFallbackTimer = null;
        if (prev === 0) {
          // Immediately announce ourselves as soon as the first relay opens!
          this._announcePresence();
        }
      }
      const statusText = this._isReady()
        ? ''
        : count > 0
          ? `合言葉「${this.roomDisplay}」で相手を検索中...（中継 ${count}本接続）`
          : `合言葉「${this.roomDisplay}」の中継に接続中...`;
      this._emitStatus({
        state: this._isReady() ? 'connected' : 'connecting',
        text: statusText,
        relayCount: count,
      });
    };

    if (this._busFactory) {
      this.bus = this._busFactory({
        strategy: this.strategy,
        urls: VERIFIED_RELAYS[this.strategy],
        roomKey: this.roomKey,
        e2eeKey: this.e2eeKey,
        selfId: this.selfId,
        onEnvelope,
        onRelayCountChange,
      });
    } else if (this.strategy === 'mqtt') {
      this.bus = new MqttRelayBus({
        urls: VERIFIED_RELAYS.mqtt,
        roomKey: this.roomKey,
        e2eeKey: this.e2eeKey,
        selfId: this.selfId,
        onEnvelope,
        onRelayCountChange,
      });
    } else {
      this.bus = new NostrRelayBus({
        urls: VERIFIED_RELAYS.nostr,
        roomKey: this.roomKey,
        e2eeKey: this.e2eeKey,
        selfId: this.selfId,
        onEnvelope,
        onRelayCountChange,
      });
    }

    try {
      await this.bus.start();
    } catch (err) {
      // If Nostr CDN (@noble/secp256k1) fails to load, immediately fall back to zero-dep MQTT!
      const alt = P2P_STRATEGIES.find((s) => !this._triedStrategies.has(s));
      if (alt) {
        return this._openRelayBus(alt, epoch);
      }
      throw err;
    }

    if (this.closed || epoch !== this._connectEpoch) return;
    this.relayCount = this.bus.getOpenCount();
    if (this.relayCount > 0) {
      this._announcePresence();
    } else if (this._timing.relayFallbackTimeoutMs > 0) {
      this.relayFallbackTimer = setTimeout(() => {
        this.relayFallbackTimer = null;
        if (this.closed || epoch !== this._connectEpoch) return;
        if (this.relayCount > 0 || this.peers.size > 0) return;
        const alt = P2P_STRATEGIES.find((s) => !this._triedStrategies.has(s));
        if (!alt) return;
        const inMatch =
          this.isHost &&
          this.engine &&
          (this.engine.phase === 'countdown' || this.engine.phase === 'playing');
        if (inMatch) return;
        this._emitStatus({
          text: `${this.strategy.toUpperCase()}中継に接続できないため ${alt.toUpperCase()} へ切替中...`,
        });
        this._openRelayBus(alt, epoch).catch(() => {});
      }, this._timing.relayFallbackTimeoutMs);
    }
  }

  _teardownBus() {
    clearTimeout(this.relayFallbackTimer);
    this.relayFallbackTimer = null;
    if (this.bus) {
      try { this.bus.close(); } catch {}
      this.bus = null;
    }
    this.relayCount = 0;
  }

  // ================= TRANSPORT DISPATCH (WEBRTC DIRECT + RELAY FALLBACK) =================
  _sendEnvelope(channel, payload, targetPeerId = null, { preferRelay = false, maxRelays = 0, unreliable = false } = {}) {
    if (this.closed || this.soloOffline) return;

    // 1. Targeted send
    if (targetPeerId) {
      if (!preferRelay && this._hasOpenDataChannel(targetPeerId)) {
        if (this._sendOnDataChannel(targetPeerId, JSON.stringify({ ch: channel, p: payload }), { unreliable })) {
          return;
        }
      }
      this.bus?.publish({ ch: channel, from: this.selfId, to: targetPeerId, p: payload }, { maxRelays });
      return;
    }

    // 2. Broadcast to all peers: send direct over open DataChannels, and relay only if needed
    let needsRelay = preferRelay || this.peers.size === 0;
    const directJson = JSON.stringify({ ch: channel, p: payload });
    for (const peerId of this.peers.keys()) {
      if (!preferRelay && this._hasOpenDataChannel(peerId)) {
        if (!this._sendOnDataChannel(peerId, directJson, { unreliable })) {
          needsRelay = true;
        }
      } else {
        needsRelay = true;
      }
    }
    if (needsRelay) {
      this.bus?.publish({ ch: channel, from: this.selfId, p: payload }, { maxRelays });
    }
  }

  _sendCtrl(msg, targetPeerId = null) {
    this._sendEnvelope('ctrl', msg, targetPeerId);
  }

  _sendGame(msg, targetPeerId = null, opts = {}) {
    this._sendEnvelope('game', msg, targetPeerId, opts);
  }

  _announcePresence(targetPeerId = null, { maxRelays = 0 } = {}) {
    if (this.closed || this.soloOffline || !this.bus) return;
    this.bus.publish(
      {
        ch: 'ctrl',
        from: this.selfId,
        ...(targetPeerId ? { to: targetPeerId } : {}),
        p: { kind: 'hello', meta: this._getSelfMeta(), isAck: Boolean(targetPeerId) },
      },
      { maxRelays }
    );
  }

  _handleRelayEnvelope(env) {
    const peerId = env.from;
    if (!isValidPeerId(peerId) || peerId === this.selfId) return;

    // Update liveness timestamp whenever any packet arrives from this peer
    const isNewPeer = !this.peers.has(peerId);
    if (isNewPeer && this.peers.size >= MAX_TRACKED_PEERS) return;
    const meta = this.peers.get(peerId);
    if (meta) {
      meta.lastSeen = Date.now();
    } else if (env.ch !== 'bye') {
      this.peers.set(peerId, {
        peerId,
        joinedAt: Number.MAX_SAFE_INTEGER,
        hosting: false,
        inMatch: false,
        humanCount: 0,
        hostId: null,
        synced: false,
        lastSeen: Date.now(),
        lastClaimSentAt: 0,
      });
    }

    if (env.ch === 'bye') {
      this._handlePeerLeft(peerId);
      return;
    }

    if (isNewPeer) {
      this._emitStatus({
        state: this._isReady() ? 'connected' : 'connecting',
        text: this._isReady() ? '' : `合言葉「${this.roomDisplay}」の相手を検出！同期中...`,
        peerCount: this.peers.size,
      });
    }

    if (env.ch === 'rtc') {
      this._handleRtcSignal(peerId, env.p);
    } else if (env.ch === 'ctrl') {
      this._handleCtrl(env.p, peerId);
      // Initiate Trickle-ICE WebRTC once we've exchanged at least one ctrl packet (peer is definitely subscribed!)
      if (this.peers.get(peerId)?.synced && !this._hasOpenDataChannel(peerId)) {
        this._ensureRtcConnection(peerId);
      }
    } else if (env.ch === 'game') {
      this._handleGameMsg(env.p, peerId);
    }
  }

  // ================= TRUE TRICKLE-ICE WEBRTC UPGRADE =================
  _ensureRtcConnection(peerId) {
    if (this.closed || this.soloOffline || typeof RTCPeerConnection === 'undefined') return;
    const existing = this.rtcLinks.get(peerId);
    const now = Date.now();
    if (existing) {
      const open = existing.dcCtrl?.readyState === 'open';
      const failed =
        existing.pc.connectionState === 'failed' ||
        existing.pc.connectionState === 'closed' ||
        existing.pc.iceConnectionState === 'failed' ||
        existing.pc.iceConnectionState === 'closed';
      if (open) return;
      if (!failed && now - existing.startedAt < RTC_HANDSHAKE_TIMEOUT_MS) return;
      this._closeRtcLink(peerId);
    }

    // Deterministic initiator prevents offer glare: lexicographically smaller ID initiates
    const isInitiator = String(this.selfId) < String(peerId);
    if (!isInitiator) return;

    const attempt = this.rtcAttempts.get(peerId) || { count: 0, lastAttemptAt: 0 };
    if (attempt.count >= RTC_MAX_RETRIES) return;
    if (attempt.lastAttemptAt && now - attempt.lastAttemptAt < RTC_RETRY_COOLDOWN_MS) return;
    attempt.count++;
    attempt.lastAttemptAt = now;
    this.rtcAttempts.set(peerId, attempt);

    this._createRtcPeer(peerId, true);
  }

  _createRtcPeer(peerId, isInitiator) {
    if (typeof RTCPeerConnection === 'undefined') return null;
    this._closeRtcLink(peerId);

    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: ICE_SERVERS, iceCandidatePoolSize: 2 });
    } catch {
      try {
        pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      } catch {
        return null;
      }
    }

    const now = Date.now();
    const link = {
      pc,
      dcCtrl: null,
      dcRt: null,
      initiator: isInitiator,
      pendingIce: [],
      outboundIceBuffer: [],
      offerSent: !isInitiator,
      startedAt: now,
      lastAttemptAt: now,
      lastDcMsgAt: now,
      degraded: false,
      disconnectTimer: null,
      closeTimer: null,
    };
    this.rtcLinks.set(peerId, link);

    const bindChannel = (dc) => {
      if (dc.label === 'nk-rt') {
        link.dcRt = dc;
      } else {
        link.dcCtrl = dc;
      }
      dc.addEventListener('open', () => {
        if (this.closed || this.rtcLinks.get(peerId) !== link) return;
        link.lastDcMsgAt = Date.now();
        link.degraded = false;
        this._clearLinkTimers(link);
        this.rtcAttempts.delete(peerId);
        this._emitStatus();
      });
      dc.addEventListener('message', (ev) => {
        if (this.closed || typeof ev.data !== 'string' || ev.data.length > MAX_RELAY_PAYLOAD_BYTES) return;
        let pkt;
        try { pkt = JSON.parse(ev.data); } catch { return; }
        if (!pkt || typeof pkt !== 'object') return;
        const msgNow = Date.now();
        link.lastDcMsgAt = msgNow;
        if (link.degraded) {
          link.degraded = false;
          this._clearLinkTimers(link);
          this._emitStatus();
        }
        const peerMeta = this.peers.get(peerId);
        if (peerMeta) peerMeta.lastSeen = msgNow;
        if (pkt.ch === 'ctrl') this._handleCtrl(pkt.p, peerId);
        else if (pkt.ch === 'game') this._handleGameMsg(pkt.p, peerId);
      });
      dc.addEventListener('close', () => {
        if (this.rtcLinks.get(peerId) === link) {
          this._emitStatus();
        }
      });
    };

    const sendIceCandidate = (cand) => {
      this.bus?.publish({
        ch: 'rtc',
        from: this.selfId,
        to: peerId,
        p: { kind: 'ice', candidate: cand },
      });
    };

    pc.addEventListener('icecandidate', (ev) => {
      if (this.closed || this.rtcLinks.get(peerId) !== link) return;
      if (!ev.candidate) return;
      const cand = ev.candidate.toJSON ? ev.candidate.toJSON() : ev.candidate;
      // Buffer ICE until our SDP offer/answer has been published so remote never sees ICE before SDP
      if (!link.offerSent) {
        if (link.outboundIceBuffer.length < 40) link.outboundIceBuffer.push(cand);
        return;
      }
      sendIceCandidate(cand);
    });

    const onStateChange = () => {
      if (this.rtcLinks.get(peerId) !== link) return;
      const cs = pc.connectionState;
      const ics = pc.iceConnectionState;
      const failed = cs === 'failed' || cs === 'closed' || ics === 'failed' || ics === 'closed';
      if (failed) {
        this._resetStalledRtcLink(peerId);
        return;
      }
      const disconnected = cs === 'disconnected' || ics === 'disconnected';
      const connected = cs === 'connected' || ics === 'connected' || ics === 'completed';
      if (disconnected) {
        if (!link.disconnectTimer && !link.degraded) {
          link.disconnectTimer = setTimeout(() => {
            link.disconnectTimer = null;
            if (this.closed || this.rtcLinks.get(peerId) !== link) return;
            link.degraded = true;
            this._emitStatus();
          }, RTC_DISCONNECT_DEGRADE_MS);
        }
        if (!link.closeTimer) {
          link.closeTimer = setTimeout(() => {
            link.closeTimer = null;
            if (this.closed || this.rtcLinks.get(peerId) !== link) return;
            this._resetStalledRtcLink(peerId);
          }, RTC_DISCONNECT_CLOSE_MS);
        }
      } else if (connected) {
        this._clearLinkTimers(link);
        if (link.degraded) {
          link.degraded = false;
          link.lastDcMsgAt = Date.now();
          this._emitStatus();
        }
      }
    };
    pc.addEventListener('connectionstatechange', onStateChange);
    pc.addEventListener('iceconnectionstatechange', onStateChange);

    if (isInitiator) {
      // Two DataChannels: reliable ordered control + UDP-like zero-retransmit realtime channel
      bindChannel(pc.createDataChannel('nk-ctrl', { ordered: true }));
      bindChannel(pc.createDataChannel('nk-rt', { ordered: false, maxRetransmits: 0 }));

      pc.createOffer()
        .then((offer) => pc.setLocalDescription(offer).then(() => offer))
        .then(async (offer) => {
          if (this.closed || this.rtcLinks.get(peerId) !== link) return;
          await this.bus?.publish({
            ch: 'rtc',
            from: this.selfId,
            to: peerId,
            p: { kind: 'offer', sdp: { type: offer.type, sdp: offer.sdp } },
          });
          if (this.closed || this.rtcLinks.get(peerId) !== link) return;
          link.offerSent = true;
          // Flush any ICE candidates gathered while offer was being published
          for (const cand of link.outboundIceBuffer) {
            sendIceCandidate(cand);
          }
          link.outboundIceBuffer = [];
        })
        .catch(() => {
          this._closeRtcLink(peerId);
        });
    } else {
      pc.addEventListener('datachannel', (ev) => {
        if (this.rtcLinks.get(peerId) !== link) return;
        bindChannel(ev.channel);
      });
    }

    return link;
  }

  async _handleRtcSignal(peerId, msg) {
    if (!msg || typeof RTCPeerConnection === 'undefined') return;
    try {
      if (msg.kind === 'offer' && msg.sdp) {
        const link = this._createRtcPeer(peerId, false);
        if (!link) return;
        link.offerSent = false; // Hold responder ICE until answer is published
        await link.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));

        // Flush any ICE candidates that arrived BEFORE this offer!
        const early = this.earlyIceByPeer.get(peerId);
        if (early && early.length > 0) {
          this.earlyIceByPeer.delete(peerId);
          for (const c of early) {
            await link.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
          }
        }
        for (const c of link.pendingIce) {
          await link.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        link.pendingIce = [];

        const answer = await link.pc.createAnswer();
        await link.pc.setLocalDescription(answer);
        if (this.closed || this.rtcLinks.get(peerId) !== link) return;
        await this.bus?.publish({
          ch: 'rtc',
          from: this.selfId,
          to: peerId,
          p: { kind: 'answer', sdp: { type: answer.type, sdp: answer.sdp } },
        });
        if (this.closed || this.rtcLinks.get(peerId) !== link) return;
        link.offerSent = true;
        for (const cand of link.outboundIceBuffer) {
          this.bus?.publish({
            ch: 'rtc',
            from: this.selfId,
            to: peerId,
            p: { kind: 'ice', candidate: cand },
          });
        }
        link.outboundIceBuffer = [];
      } else if (msg.kind === 'answer' && msg.sdp) {
        const link = this.rtcLinks.get(peerId);
        if (!link || link.pc.signalingState !== 'have-local-offer') return;
        await link.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        const early = this.earlyIceByPeer.get(peerId);
        if (early && early.length > 0) {
          this.earlyIceByPeer.delete(peerId);
          for (const c of early) {
            await link.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
          }
        }
        for (const c of link.pendingIce) {
          await link.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
        }
        link.pendingIce = [];
      } else if (msg.kind === 'ice' && msg.candidate) {
        const link = this.rtcLinks.get(peerId);
        if (!link) {
          // Buffer early ICE candidates instead of dropping them!
          let list = this.earlyIceByPeer.get(peerId);
          if (!list) {
            list = [];
            this.earlyIceByPeer.set(peerId, list);
          }
          if (list.length < 40) list.push(msg.candidate);
          return;
        }
        if (link.pc.remoteDescription) {
          await link.pc.addIceCandidate(new RTCIceCandidate(msg.candidate)).catch(() => {});
        } else if (link.pendingIce.length < 40) {
          link.pendingIce.push(msg.candidate);
        }
      }
    } catch {
      // Relay fallback continues working smoothly even if WebRTC signaling fails
    }
  }

  _clearLinkTimers(link) {
    if (!link) return;
    if (link.disconnectTimer) {
      clearTimeout(link.disconnectTimer);
      link.disconnectTimer = null;
    }
    if (link.closeTimer) {
      clearTimeout(link.closeTimer);
      link.closeTimer = null;
    }
  }

  _closeRtcLink(peerId) {
    const link = this.rtcLinks.get(peerId);
    if (!link) return;
    this._clearLinkTimers(link);
    this.rtcLinks.delete(peerId);
    try { link.dcCtrl?.close(); } catch {}
    try { link.dcRt?.close(); } catch {}
    try { link.pc?.close(); } catch {}
  }

  _resetStalledRtcLink(peerId) {
    this._closeRtcLink(peerId);
    this._emitStatus();
    if (this.closed || !this.peers.has(peerId)) return;
    if (String(this.selfId) < String(peerId)) {
      this._ensureRtcConnection(peerId);
    } else {
      // Non-initiator asks the initiator over relay to start a fresh WebRTC handshake
      const now = Date.now();
      const lastSent = this._rtcResetSentAt.get(peerId) || 0;
      if (now - lastSent >= 5000) {
        this._rtcResetSentAt.set(peerId, now);
        this._sendEnvelope('ctrl', { kind: 'rtcReset' }, peerId, { preferRelay: true, maxRelays: 2 });
      }
    }
  }

  // ================= PRESENCE, SYNC & HOST ELECTION =================
  _startPresenceLoop() {
    clearInterval(this.presenceTimer);
    if (this.soloOffline) return;

    this._lastPresenceAt = Date.now();
    this.presenceTimer = setInterval(() => {
      if (this.closed) return;
      const now = Date.now();
      const inMatch = this._isInMatch();

      // Skip periodic Nostr presence bursts (which run main-thread Schnorr sign/verify)
      // while direct WebRTC is active during a match; immediately resumes if DC drops.
      if (!this.isHost && this.hostPeerId && this._hasOpenDataChannel(this.hostPeerId)) {
        if (inMatch) return;
        if (now - this._lastPresenceAt < 10000) return;
      } else if (this.isHost && inMatch && this.peers.size > 0 && this._countDirectPeers() >= this.peers.size) {
        if (now - this._lastPresenceAt < PRESENCE_MATCH_INTERVAL_MS) return;
        this._lastPresenceAt = now;
        this._announcePresence(null, { maxRelays: 2 });
        return;
      }

      this._lastPresenceAt = now;
      this._announcePresence();
    }, this._timing.presenceIntervalMs);
  }

  _scheduleDiscovery(delayMs) {
    clearTimeout(this.discoveryTimer);
    this.discoveryTimer = setTimeout(() => {
      this.discoveryTimer = null;
      if (this.closed || this.isHost || this.hostPeerId) return;

      const hasUnsyncedPeers = Array.from(this.peers.values()).some((m) => !m.synced);
      if (hasUnsyncedPeers && delayMs === this._timing.discoveryTimeoutMs) {
        this._announcePresence();
        this._scheduleDiscovery(this._timing.discoveryPeerGraceMs);
        return;
      }

      const hasSyncedPeers = Array.from(this.peers.values()).some((m) => m.synced);
      if (hasSyncedPeers) {
        this._reconcileHost();
      }
      if (!this.isHost && !this.hostPeerId) {
        this._becomeHost({ silent: true });
        this._emitStatus({
          state: 'connected',
          text: `合言葉「${this.roomDisplay}」で待機中（ホスト）`,
        });
      }
    }, delayMs);
  }

  _startSyncLoop() {
    clearInterval(this.syncTimer);
    if (this.soloOffline) return;

    this.syncTimer = setInterval(() => {
      if (this.closed) return;
      this._syncTick++;
      const now = Date.now();

      // 0. Evict stale peers that vanished without sending bye (e.g. closed browser tab)
      for (const [peerId, meta] of Array.from(this.peers.entries())) {
        if (!this._hasOpenDataChannel(peerId) && now - (meta.lastSeen || 0) > this._timing.peerStaleMs) {
          this._handlePeerLeft(peerId);
        }
      }

      // 0b. Keep direct WebRTC NAT pinholes warm & detect silently stalled DataChannels
      const inMatch = this._isInMatch();
      for (const [peerId, link] of Array.from(this.rtcLinks.entries())) {
        if (!link.dcCtrl || link.dcCtrl.readyState !== 'open') continue;
        const silenceMs = now - (link.lastDcMsgAt || link.startedAt);
        const degradeThreshold = (!this.isHost && peerId === this.hostPeerId && inMatch)
          ? RTC_MATCH_SILENCE_DEGRADE_MS
          : RTC_IDLE_SILENCE_DEGRADE_MS;

        if (!link.degraded && silenceMs > 3000 && silenceMs <= degradeThreshold) {
          // Proactive keepalive on idle DC to prevent NAT mapping timeouts
          this._sendOnDataChannel(
            peerId,
            JSON.stringify({ ch: 'ctrl', p: { kind: 'ping', t: 0, internal: true } }),
            { forceCtrl: true }
          );
        }

        if (!link.degraded && silenceMs > degradeThreshold) {
          link.degraded = true;
          this._emitStatus();
          if (!this.isHost && peerId === this.hostPeerId) {
            this._sendEnvelope(
              'ctrl',
              { kind: 'ping', t: 0, internal: true },
              peerId,
              { preferRelay: true, maxRelays: 1 }
            );
          }
        } else if (link.degraded && silenceMs > degradeThreshold + RTC_DISCONNECT_CLOSE_MS) {
          this._resetStalledRtcLink(peerId);
        }
      }

      // 1. Re-send hello to unsynced peers & retry WebRTC upgrade in background if needed
      for (const meta of this.peers.values()) {
        if (!meta.synced) {
          this._sendCtrl({ kind: 'hello', meta: this._getSelfMeta() }, meta.peerId);
        }
        if (this._syncTick % 4 === 0 && !this._hasOpenDataChannel(meta.peerId)) {
          this._ensureRtcConnection(meta.peerId);
        }
      }

      // 2. Guest waiting for welcome from host -> retry joinPlayer reliably
      if (!this.isHost && this.hostPeerId && !this.welcomedByHost) {
        if (!this.peers.has(this.hostPeerId)) {
          this._handleHostLost();
          return;
        }
        this._joinRetryCount++;
        this._sendCtrl({ kind: 'joinPlayer', name: this.playerName }, this.hostPeerId);
        if (this._joinRetryCount % 2 === 0) {
          this._sendCtrl({ kind: 'hello', meta: this._getSelfMeta() }, this.hostPeerId);
        }
      }

      // 3. Host split-brain monitor & periodic lobby resync
      if (this.isHost) {
        let needsReconcile = false;
        for (const meta of this.peers.values()) {
          if (meta.synced && meta.hosting) needsReconcile = true;
        }
        if (needsReconcile) {
          this._reconcileHost();
        }
        if (this.isHost) {
          for (const meta of this.peers.values()) {
            if (!meta.synced) continue;
            const misaligned = meta.hosting || (meta.hostId && meta.hostId !== this.selfId);
            if (misaligned && now - (meta.lastClaimSentAt || 0) >= this._timing.hostClaimCooldownMs) {
              meta.lastClaimSentAt = now;
              this._sendCtrl({ kind: 'hostClaim', meta: this._getSelfMeta() }, meta.peerId);
            }
          }
          if (this.engine && this.engine.phase === 'lobby' && this.peers.size > 0 && this._syncTick % 3 === 0) {
            this._broadcastLobby();
          }
        }
      }
    }, this._timing.syncIntervalMs);
  }

  _handlePeerLeft(peerId) {
    if (!this.peers.has(peerId)) return;
    this.peers.delete(peerId);
    this.pendingJoins.delete(peerId);
    this.joinedGuests.delete(peerId);
    this.spectatorPeers.delete(peerId);
    this.earlyIceByPeer.delete(peerId);
    this.rtcAttempts.delete(peerId);
    this._lastInputSeqByPeer.delete(peerId);
    this._rtcResetSentAt.delete(peerId);
    this._closeRtcLink(peerId);

    if (this.isHost && this.engine) {
      this.engine.removePlayer(peerId);
      this._broadcastLobby();
      this._broadcastMetaUpdate();
    } else if (peerId === this.hostPeerId) {
      this._handleHostLost();
    }
    this._emitStatus({
      state: this._isReady() ? 'connected' : 'connecting',
      peerCount: this.peers.size,
    });
  }

  _upsertPeerMeta(peerId, incomingMeta, overrides = {}) {
    const prev = this.peers.get(peerId) || {};
    const next = {
      peerId,
      joinedAt:
        typeof incomingMeta?.joinedAt === 'number'
          ? incomingMeta.joinedAt
          : prev.joinedAt ?? Number.MAX_SAFE_INTEGER,
      hosting:
        typeof incomingMeta?.hosting === 'boolean'
          ? incomingMeta.hosting
          : Boolean(prev.hosting),
      inMatch:
        typeof incomingMeta?.inMatch === 'boolean'
          ? incomingMeta.inMatch
          : Boolean(prev.inMatch),
      humanCount:
        typeof incomingMeta?.humanCount === 'number'
          ? incomingMeta.humanCount
          : prev.humanCount || 0,
      hostId:
        incomingMeta && 'hostId' in incomingMeta
          ? incomingMeta.hostId
          : prev.hostId ?? null,
      synced: true,
      lastSeen: Date.now(),
      lastClaimSentAt: prev.lastClaimSentAt || 0,
      ...overrides,
    };
    this.peers.set(peerId, next);
    return next;
  }

  _broadcastMetaUpdate() {
    if (this.soloOffline || this.peers.size === 0) return;
    this._sendCtrl({ kind: 'hello', meta: this._getSelfMeta(), isAck: true });
  }

  _sendHostClaimIfAllowed(peerId) {
    const meta = this.peers.get(peerId);
    const now = Date.now();
    if (meta && now - (meta.lastClaimSentAt || 0) < this._timing.hostClaimCooldownMs) {
      return;
    }
    if (meta) meta.lastClaimSentAt = now;
    this._sendCtrl({ kind: 'hostClaim', meta: this._getSelfMeta() }, peerId);
  }

  _handleCtrl(msg, peerId) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.kind) {
      case 'hello': {
        const peerMeta = msg.meta
          ? this._upsertPeerMeta(peerId, msg.meta)
          : this.peers.get(peerId);

        if (!msg.isAck) {
          this._sendCtrl({ kind: 'hello', meta: this._getSelfMeta(), isAck: true }, peerId);
        }

        this._reconcileHost();

        if (this.isHost && peerMeta) {
          const conflicting =
            peerMeta.hosting || (peerMeta.hostId && peerMeta.hostId !== this.selfId);
          if (conflicting) {
            this._sendHostClaimIfAllowed(peerId);
          }
        }
        break;
      }

      case 'hostClaim': {
        if (msg.meta) {
          this._upsertPeerMeta(peerId, msg.meta, { hosting: true });
        } else {
          this._upsertPeerMeta(peerId, {}, { hosting: true });
        }

        this._reconcileHost();

        if (this.isHost) {
          this._sendHostClaimIfAllowed(peerId);
        } else if (this.hostPeerId === peerId && !this.welcomedByHost) {
          this._requestJoinFromHost(peerId);
        }
        break;
      }

      case 'joinPlayer': {
        if (!this.peers.has(peerId)) {
          this.peers.set(peerId, {
            peerId,
            joinedAt: Number.MAX_SAFE_INTEGER,
            hosting: false,
            inMatch: false,
            humanCount: 0,
            hostId: this.selfId,
            synced: false,
            lastSeen: Date.now(),
            lastClaimSentAt: 0,
          });
        }
        if (!this.isHost || !this.engine) {
          this.pendingJoins.set(peerId, msg.name || '');
          this._sendCtrl({ kind: 'hello', meta: this._getSelfMeta() }, peerId);
          this._reconcileHost();
          return;
        }
        this._acceptGuestPeer(peerId, msg.name);
        break;
      }

      case 'roomClosed': {
        if (!this.isHost && peerId === this.hostPeerId) {
          this._handleHostLost(msg.reason || 'ホストが退出したためルームが閉じられました');
        }
        break;
      }

      case 'rtcReset': {
        if (String(this.selfId) < String(peerId)) {
          this._closeRtcLink(peerId);
          this.rtcAttempts.delete(peerId);
          this._ensureRtcConnection(peerId);
        }
        break;
      }

      case 'ping': {
        this._sendCtrl(
          msg.internal ? { kind: 'pong', t: msg.t, internal: true } : { kind: 'pong', t: msg.t },
          peerId
        );
        break;
      }

      case 'pong': {
        if (msg.internal) break;
        this.onMessage({ type: 'pong', t: msg.t });
        break;
      }
    }
  }

  _reconcileHost() {
    const candidates = [this._getSelfMeta()];
    for (const meta of this.peers.values()) {
      if (meta && meta.peerId && meta.synced) {
        candidates.push(meta);
      }
    }
    if (candidates.length <= 1) return;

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
        this.discoveryTimer = null;
        this._becomeHost({ silent: false });
      }
    } else {
      clearTimeout(this.discoveryTimer);
      this.discoveryTimer = null;
      const wasHost = this.isHost;
      if (this.isHost) {
        this._stopHosting();
      }
      const changedHost = this.hostPeerId !== winner.peerId || wasHost;
      this.hostPeerId = winner.peerId;
      if (changedHost) {
        this.welcomedByHost = false;
        this._joinRetryCount = 0;
        this._lastHostLobbySeq = 0;
        if (wasHost) {
          this.onMessage({ type: 'toast', text: '他のプレイヤーのルームに合流しました！' });
        }
        this._requestJoinFromHost(winner.peerId);
        this._broadcastMetaUpdate();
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
    this._joinRetryCount = 0;
    this._sendCtrl({ kind: 'joinPlayer', name: this.playerName }, hostId);
  }

  _handleHostLost(reason = 'ホストが退出したためルームが閉じられました') {
    if (this.closed) return;
    this.hostPeerId = null;
    this.welcomedByHost = false;
    this._joinRetryCount = 0;
    this._lastHostLobbySeq = 0;
    clearTimeout(this.hostLostTimer);
    this.hostLostTimer = null;

    // Close the room cleanly when the host leaves/disconnects
    this.leave({ notifyHostClose: false });
    this.onMessage({ type: 'roomClosed', reason });
  }

  _becomeHost({ silent = true } = {}) {
    if (this.isHost && this.engine) return;
    this._stopHosting();

    this.isHost = true;
    this.hostPeerId = this.selfId;
    this.welcomedByHost = true;
    this.engine = new GameRoom();
    this.lastPhase = this.engine.phase;
    this.rtcBroadcastCounter = 0;
    this.relayBroadcastCounter = 0;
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

    if (this.pendingJoins.size > 0) {
      for (const [gPeerId, gName] of this.pendingJoins.entries()) {
        if (this.peers.has(gPeerId)) {
          this._acceptGuestPeer(gPeerId, gName);
        }
      }
      this.pendingJoins.clear();
    }

    this._broadcastLobby();

    if (!this.soloOffline) {
      this._sendCtrl({ kind: 'hostClaim', meta: this._getSelfMeta() });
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
    this._lastInputSeqByPeer.clear();
  }

  _acceptGuestPeer(peerId, name) {
    if (!this.engine) return;
    const isNew = !this.engine.players.has(peerId);
    let player = this.engine.players.get(peerId);
    if (!player) {
      player = this.engine.addHumanPlayer(peerId, name || null);
    } else if (name) {
      this.engine.setPlayerName(peerId, name);
    }

    if (!player) {
      this.spectatorPeers.add(peerId);
      this._sendGame(
        { type: 'spectator', reason: `満員（最大${MAX_PLAYERS}人）のため観戦モードです` },
        peerId
      );
      this._sendGame({ ...this.engine.getLobbyState(), _seq: ++this._lobbySeq }, peerId);
      if (this.engine.phase !== 'lobby') {
        this._sendGame(this.engine.getSnapshot(), peerId);
      }
      return;
    }

    this.joinedGuests.add(peerId);
    this._lastInputSeqByPeer.delete(peerId);
    this._sendGame(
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
    if (isNew) {
      this._broadcastMetaUpdate();
      this.onMessage({ type: 'toast', text: `${player.name} が参加しました！` });
    }
    if (this.engine.phase !== 'lobby') {
      this._sendGame(this.engine.getSnapshot(), peerId);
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
          this.rtcBroadcastCounter++;
          this.relayBroadcastCounter++;
          stepped = true;
          safety++;
          if (this.engine.phase !== 'countdown' && this.engine.phase !== 'playing') {
            break;
          }
        }
        if (stepped) {
          const hasEvents = this.engine.events.length > 0;
          const phaseChanged = this.engine.phase !== this.lastPhase;
          const rtcTickDue = this.rtcBroadcastCounter >= 2;
          const sendRtc = rtcTickDue || hasEvents || phaseChanged;
          const sendRelay = this.relayBroadcastCounter >= RELAY_STATE_TICK_DIVISOR || hasEvents || phaseChanged;

          if (sendRtc || sendRelay) {
            const snap = this.engine.getSnapshot();
            this.onMessage(snap);

            if (!this.soloOffline && this.peers.size > 0) {
              if (sendRtc) {
                if (rtcTickDue || phaseChanged) {
                  this.rtcBroadcastCounter = 0;
                }
                if (phaseChanged) {
                  // Phase transitions (countdown -> playing -> result) go reliably with full metadata
                  const fullJson = JSON.stringify({ ch: 'game', p: snap });
                  for (const peerId of this.peers.keys()) {
                    if (this._hasOpenDataChannel(peerId)) {
                      this._sendOnDataChannel(peerId, fullJson, { unreliable: false });
                    }
                  }
                } else {
                  // Keep combat events strictly on reliable nk-ctrl (tiny payload) and
                  // movement snapshots strictly on zero-HoL-blocking nk-rt (compact payload)!
                  if (hasEvents) {
                    const eventsJson = JSON.stringify({
                      ch: 'game',
                      p: { type: 'events', t: snap.t, events: snap.events },
                    });
                    for (const peerId of this.peers.keys()) {
                      if (this._hasOpenDataChannel(peerId)) {
                        this._sendOnDataChannel(peerId, eventsJson, { unreliable: false });
                      }
                    }
                  }
                  if (rtcTickDue) {
                    const rtJson = JSON.stringify({
                      ch: 'game',
                      p: compactSnapshot(snap, { includeEvents: false }),
                    });
                    for (const peerId of this.peers.keys()) {
                      if (this._hasOpenDataChannel(peerId)) {
                        this._sendOnDataChannel(peerId, rtJson, { unreliable: true });
                      }
                    }
                  }
                }
              }
              if (sendRelay) {
                this.relayBroadcastCounter = 0;
                let anyRelayedPeer = false;
                for (const peerId of this.peers.keys()) {
                  if (!this._hasOpenDataChannel(peerId)) {
                    anyRelayedPeer = true;
                    break;
                  }
                }
                if (anyRelayedPeer && (phaseChanged || hasEvents || !this._relayStatePublishing)) {
                  const relayPayload = phaseChanged
                    ? snap
                    : compactSnapshot(snap, { includeEvents: hasEvents });
                  // Use 1 fastest healthy relay for routine snapshots (2 for events/phase changes)
                  const p = this.bus?.publish(
                    { ch: 'game', from: this.selfId, p: relayPayload },
                    { maxRelays: hasEvents || phaseChanged ? 2 : 1 }
                  );
                  if (p && typeof p.finally === 'function') {
                    this._relayStatePublishing = true;
                    p.finally(() => {
                      this._relayStatePublishing = false;
                    });
                  }
                }
              }
            }
          }
          if (phaseChanged) {
            this._broadcastMetaUpdate();
          }
        }
      } else {
        this.stepAccum = 0;
        if (this.engine.phase !== this.lastPhase) {
          this._broadcastLobby();
          this._broadcastMetaUpdate();
        }
      }
      this.lastPhase = this.engine.phase;
    }, Math.round(stepMs));
  }

  _broadcastAll(obj) {
    this.onMessage(obj);
    if (!this.soloOffline && this.peers.size > 0) {
      this._sendGame(obj);
    }
  }

  _broadcastLobby() {
    if (!this.engine) return;
    const state = this.engine.getLobbyState();
    this.onMessage(state);
    if (!this.soloOffline && this.peers.size > 0) {
      this._sendGame({ ...state, _seq: ++this._lobbySeq });
    }
  }

  _handleGameMsg(msg, peerId) {
    if (!msg || typeof msg !== 'object') return;
    if (this.isHost) {
      this._processHostCommand(peerId, msg);
    } else if (peerId === this.hostPeerId) {
      if (msg.type === 'welcome' || msg.type === 'spectator') {
        this.welcomedByHost = true;
        this._joinRetryCount = 0;
      }
      if (msg.type === 'lobby') {
        this._remotePhase = msg.phase || 'lobby';
        if (typeof msg._seq === 'number') {
          if (msg._seq < this._lastHostLobbySeq) return;
          this._lastHostLobbySeq = msg._seq;
          const clean = { ...msg };
          delete clean._seq;
          this.onMessage(clean);
          return;
        }
      } else if (msg.type === 'state' && typeof msg.phase === 'string') {
        this._remotePhase = msg.phase;
      }
      this.onMessage(msg);
    }
  }

  _processHostCommand(pid, msg) {
    if (!this.engine) return;
    switch (msg.type) {
      case 'input':
        if (typeof msg.seq === 'number' && Number.isFinite(msg.seq)) {
          const prevSeq = this._lastInputSeqByPeer.get(pid) ?? -1;
          if (msg.seq <= prevSeq) return;
          this._lastInputSeqByPeer.set(pid, msg.seq);
        }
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
          this._broadcastMetaUpdate();
        }
        break;
      }
      case 'rematch': {
        const res = this.engine.startMatch(pid);
        if (res.ok) {
          this._broadcastAll(this.engine.getSnapshot());
          this._broadcastMetaUpdate();
        }
        break;
      }
      case 'toLobby':
        this.engine.returnToLobby(pid);
        this._broadcastLobby();
        this._broadcastMetaUpdate();
        break;
    }
  }

  _sendToPlayer(pid, obj) {
    if (pid === this.selfId) {
      this.onMessage(obj);
    } else {
      this._sendGame(obj, pid);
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
        this._sendCtrl({ kind: 'ping', t: msg.t }, this.hostPeerId);
      }
      return;
    }
    if (this.isHost) {
      this._processHostCommand(this.selfId, msg);
    } else if (this.hostPeerId) {
      if (msg.type === 'input') {
        const btnSig = `${msg.atk ? 1 : 0}${msg.dash ? 1 : 0}${msg.guard ? 1 : 0}`;
        // Direct WebRTC: send immediately on UDP-like unreliable channel (zero HoL blocking!).
        // On button press/release edges, ALSO mirror on reliable nk-ctrl with the same seq so
        // a dropped UDP packet never loses an attack release, dash, or parry!
        if (this._hasOpenDataChannel(this.hostPeerId)) {
          const directJson = JSON.stringify({ ch: 'game', p: msg });
          this._sendOnDataChannel(this.hostPeerId, directJson, { unreliable: true });
          const directBtnChanged = btnSig !== this._lastDirectButtons;
          this._lastDirectButtons = btnSig;
          if (directBtnChanged) {
            this._sendOnDataChannel(this.hostPeerId, directJson, { forceCtrl: true });
          }
          return;
        }
        // Relay fallback: send button press/release IMMEDIATELY, throttle stick movement to ~15Hz
        // so smartphones don't burn CPU doing 60 Schnorr signatures/sec or hit relay rate-limits!
        const now = performance.now();
        const buttonChanged = btnSig !== this._lastRelayButtons;
        const stoppedMoving = msg.mx === 0 && msg.my === 0;
        const elapsed = now - this._lastRelayInputAt;

        if (buttonChanged || stoppedMoving || elapsed >= RELAY_INPUT_MIN_INTERVAL_MS) {
          clearTimeout(this._relayInputTimer);
          this._relayInputTimer = null;
          this._pendingRelayInput = null;
          this._lastRelayInputAt = now;
          this._lastRelayButtons = btnSig;
          this._sendGame(msg, this.hostPeerId, { maxRelays: 1 });
        } else {
          this._pendingRelayInput = msg;
          if (!this._relayInputTimer) {
            const wait = Math.max(8, RELAY_INPUT_MIN_INTERVAL_MS - elapsed);
            this._relayInputTimer = setTimeout(() => {
              this._relayInputTimer = null;
              if (this.closed || !this._pendingRelayInput || !this.hostPeerId) return;
              const pending = this._pendingRelayInput;
              this._pendingRelayInput = null;
              this._lastRelayInputAt = performance.now();
              this._lastRelayButtons = `${pending.atk ? 1 : 0}${pending.dash ? 1 : 0}${pending.guard ? 1 : 0}`;
              this._sendGame(pending, this.hostPeerId, { maxRelays: 1 });
            }, wait);
          }
        }
        return;
      }
      this._sendGame(msg, this.hostPeerId);
    }
  }

  leave({ notifyHostClose = true } = {}) {
    const wasActive = !this.closed && !this.soloOffline;
    const wasHost = this.isHost;
    const oldSelfId = this.selfId;
    const oldBus = this.bus;
    const closeReason = 'ホストが退出したためルームが閉じられました';

    // Synchronously notify direct DataChannel peers before closing them
    if (wasActive && wasHost && notifyHostClose) {
      const closeJson = JSON.stringify({
        ch: 'ctrl',
        p: { kind: 'roomClosed', reason: closeReason },
      });
      for (const peerId of this.peers.keys()) {
        this._sendOnDataChannel(peerId, closeJson, { unreliable: false });
      }
    }

    this.closed = true;
    this._connectEpoch++;
    clearTimeout(this.discoveryTimer);
    this.discoveryTimer = null;
    clearInterval(this.presenceTimer);
    this.presenceTimer = null;
    clearInterval(this.syncTimer);
    this.syncTimer = null;
    clearTimeout(this.hostLostTimer);
    this.hostLostTimer = null;
    clearTimeout(this._relayInputTimer);
    this._relayInputTimer = null;
    this._pendingRelayInput = null;
    this._lastRelayButtons = '';
    this._lastRelayInputAt = 0;
    this._lastDirectButtons = '';
    this._lastInputSeqByPeer.clear();
    this._rtcResetSentAt.clear();
    this._remotePhase = 'lobby';
    this._lastPresenceAt = 0;
    this._relayStatePublishing = false;

    this.welcomedByHost = false;
    this._joinRetryCount = 0;
    this._lobbySeq = 0;
    this._lastHostLobbySeq = 0;
    this._syncTick = 0;
    this.pendingJoins.clear();
    this.earlyIceByPeer.clear();
    this.rtcAttempts.clear();
    this._stopHosting();

    for (const peerId of Array.from(this.rtcLinks.keys())) {
      this._closeRtcLink(peerId);
    }

    // Flush async roomClosed/bye frames over the relay bus BEFORE closing its sockets
    clearTimeout(this.relayFallbackTimer);
    this.relayFallbackTimer = null;
    this.bus = null;
    this.relayCount = 0;
    if (oldBus) {
      if (wasActive && oldSelfId) {
        const flushPromises = [];
        if (wasHost && notifyHostClose) {
          flushPromises.push(
            oldBus.publish({
              ch: 'ctrl',
              from: oldSelfId,
              p: { kind: 'roomClosed', reason: closeReason },
            }).catch(() => {})
          );
        }
        flushPromises.push(
          oldBus.publish({ ch: 'bye', from: oldSelfId }).catch(() => {})
        );
        Promise.allSettled(flushPromises).finally(() => {
          setTimeout(() => {
            try { oldBus.close(); } catch {}
          }, 120);
        });
      } else {
        try { oldBus.close(); } catch {}
      }
    }

    this.hostPeerId = null;
    this.e2eeKey = null;
    this.e2eeEnabled = false;
    this.peers.clear();
    this._triedStrategies.clear();
  }
}
