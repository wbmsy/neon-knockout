import { GameRoom, TICK_RATE, MAX_PLAYERS } from './lib/gameEngine.mjs';

const TRYSTERO_URLS = {
  nostr: 'https://cdn.jsdelivr.net/npm/trystero@0.22.0/nostr/+esm',
  mqtt: 'https://cdn.jsdelivr.net/npm/trystero@0.22.0/mqtt/+esm',
  torrent: 'https://cdn.jsdelivr.net/npm/trystero@0.22.0/torrent/+esm',
};

export const P2P_STRATEGIES = ['nostr', 'mqtt', 'torrent'];

/**
 * Live-verified signaling endpoints per strategy.
 * Trystero's built-in default Nostr shuffle picks several dead / auth-required /
 * whitelist-only relays for our APP_ID, and several default MQTT/Torrent endpoints
 * fail WebSocket handshakes. Passing explicit verified relayUrls ensures fast,
 * reliable peer discovery for all clients on the same room code.
 */
export const VERIFIED_RELAYS = {
  nostr: [
    'wss://yabu.me/v2',
    'wss://nostr.bitcoiner.social',
    'wss://offchain.pub',
    'wss://nostr.sathoarder.com',
    'wss://relay.primal.net',
    'wss://nos.lol',
  ],
  mqtt: [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker-cn.emqx.io:8084/mqtt',
  ],
  torrent: [
    'wss://tracker.openwebtorrent.com',
    'wss://tracker.novage.com.ua',
  ],
};

const APP_ID = 'neon-knockout-arena-p2p-v1';

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const DISCOVERY_TIMEOUT_MS = 2400;
const DISCOVERY_PEER_GRACE_MS = 1200;
const SYNC_INTERVAL_MS = 900;
const RELAY_MONITOR_INTERVAL_MS = 500;
const RELAY_FALLBACK_TIMEOUT_MS = 4500;
const HOST_CLAIM_COOLDOWN_MS = 700;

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
export function compareHostPriority(a, b) {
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

function normalizeStrategy(strategy) {
  return P2P_STRATEGIES.includes(strategy) ? strategy : 'nostr';
}

function defaultModuleLoader(strategy) {
  return import(TRYSTERO_URLS[strategy]);
}

/**
 * Serverless WebRTC P2P Transport using Trystero (verified Nostr relays by default,
 * with verified MQTT and WebTorrent options & automatic zero-relay fallback).
 * Speaks the exact same JSON protocol as server.mjs so game.js can seamlessly run in
 * either P2P (GitHub Pages) or WebSocket (local Node server) mode.
 */
export class P2PTransport {
  constructor({ onMessage, onStatus, moduleLoader, timing } = {}) {
    this.onMessage = onMessage || (() => {});
    this.onStatus = onStatus || (() => {});
    this._loadStrategyModule = moduleLoader || defaultModuleLoader;
    this._timing = {
      discoveryTimeoutMs: timing?.discoveryTimeoutMs ?? DISCOVERY_TIMEOUT_MS,
      discoveryPeerGraceMs: timing?.discoveryPeerGraceMs ?? DISCOVERY_PEER_GRACE_MS,
      syncIntervalMs: timing?.syncIntervalMs ?? SYNC_INTERVAL_MS,
      relayMonitorIntervalMs: timing?.relayMonitorIntervalMs ?? RELAY_MONITOR_INTERVAL_MS,
      relayFallbackTimeoutMs: timing?.relayFallbackTimeoutMs ?? RELAY_FALLBACK_TIMEOUT_MS,
      hostClaimCooldownMs: timing?.hostClaimCooldownMs ?? HOST_CLAIM_COOLDOWN_MS,
      hostLostJoinDelayMs: timing?.hostLostJoinDelayMs ?? 350,
    };

    this.mode = 'p2p';
    this.strategy = 'nostr';
    this.roomDisplay = '';
    this.roomKey = '';
    this.playerName = '';
    this.soloOffline = false;

    this.selfId = null;
    this.joinedAt = 0;
    this.trysteroMod = null;
    this.trysteroRoom = null;
    this.sendCtrl = null;
    this.sendGame = null;
    this.relayCount = 0;

    this.isHost = false;
    this.hostPeerId = null;
    this.welcomedByHost = false;
    this.peers = new Map(); // peerId -> { peerId, joinedAt, hosting, inMatch, humanCount, hostId, synced, lastClaimSentAt }
    this.pendingJoins = new Map(); // peerId -> name
    this.joinedGuests = new Set(); // peerIds registered in engine
    this.spectatorPeers = new Set(); // peerIds spectating
    this._triedStrategies = new Set();
    this._joinRetryCount = 0;
    this._connectEpoch = 0;
    this._lobbySeq = 0;
    this._lastHostLobbySeq = 0;
    this._syncTick = 0;

    this.engine = null;
    this.loopTimer = null;
    this.discoveryTimer = null;
    this.syncTimer = null;
    this.relayMonitorTimer = null;
    this.relayFallbackTimer = null;
    this.hostLostTimer = null;
    this.lastStepMs = 0;
    this.stepAccum = 0;
    this.lastPhase = 'lobby';
    this.broadcastCounter = 0;
    this.closed = false;
  }

  _isReady() {
    return this.isHost || Boolean(this.hostPeerId);
  }

  _emitStatus(patch = {}) {
    this.onStatus({
      mode: this.soloOffline ? 'solo' : 'p2p',
      state: this._isReady() ? 'connected' : 'connecting',
      text: '',
      strategy: this.strategy,
      relayCount: this.relayCount,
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

  _countOpenRelays() {
    if (!this.trysteroMod || typeof this.trysteroMod.getRelaySockets !== 'function') {
      return 0;
    }
    try {
      const sockets = this.trysteroMod.getRelaySockets();
      if (!sockets || typeof sockets !== 'object') return 0;
      let open = 0;
      for (const sock of Object.values(sockets)) {
        if (!sock) continue;
        if (sock.readyState === 1 || sock.readyState === 'open' || sock.connected === true) {
          open++;
        }
      }
      return open;
    } catch {
      return 0;
    }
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
      this.selfId = 'local_' + Math.random().toString(36).slice(2, 10);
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
    this.roomKey = await hashRoomKey(norm.key);

    if (this.closed || epoch !== this._connectEpoch) return;

    this._emitStatus({
      state: 'connecting',
      text: `合言葉「${this.roomDisplay}」に接続中...`,
    });

    await this._openSignalingRoom(this.strategy, epoch);
    if (this.closed || epoch !== this._connectEpoch) return;

    this._startSyncLoop();
    this._scheduleDiscovery(this._timing.discoveryTimeoutMs);
  }

  async _loadStrategyWithFallback(preferredStrategy) {
    const order = [
      preferredStrategy,
      ...P2P_STRATEGIES.filter((s) => s !== preferredStrategy && !this._triedStrategies.has(s)),
    ];

    let lastErr = null;
    for (const strat of order) {
      if (this._triedStrategies.has(strat)) continue;
      this._triedStrategies.add(strat);
      try {
        const mod = await this._loadStrategyModule(strat);
        if (mod && typeof mod.joinRoom === 'function') {
          this.strategy = strat;
          return mod;
        }
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('P2P通信モジュールの読み込みに失敗しました');
  }

  async _openSignalingRoom(targetStrategy, epoch) {
    this._teardownSignaling();

    const mod = await this._loadStrategyWithFallback(targetStrategy);
    if (this.closed || epoch !== this._connectEpoch) return;

    this.trysteroMod = mod;
    this.selfId = mod.selfId;

    const relayUrls = VERIFIED_RELAYS[this.strategy];
    const roomConfig = {
      appId: APP_ID,
      rtcConfig: { iceServers: ICE_SERVERS },
    };
    if (Array.isArray(relayUrls) && relayUrls.length > 0) {
      roomConfig.relayUrls = [...relayUrls];
      roomConfig.relayRedundancy = relayUrls.length;
    }

    const room = mod.joinRoom(roomConfig, this.roomKey);
    this.trysteroRoom = room;

    const [sendCtrl, onCtrl] = room.makeAction('ctrl');
    const [sendGame, onGame] = room.makeAction('game');
    this.sendCtrl = sendCtrl;
    this.sendGame = sendGame;

    onCtrl((msg, peerId) => {
      if (this.closed || epoch !== this._connectEpoch || !msg || typeof msg !== 'object') return;
      this._handleCtrl(msg, peerId);
    });

    onGame((msg, peerId) => {
      if (this.closed || epoch !== this._connectEpoch || !msg || typeof msg !== 'object') return;
      this._handleGameMsg(msg, peerId);
    });

    room.onPeerJoin((peerId) => {
      if (this.closed || epoch !== this._connectEpoch) return;
      if (!this.peers.has(peerId)) {
        this.peers.set(peerId, {
          peerId,
          joinedAt: Number.MAX_SAFE_INTEGER,
          hosting: false,
          inMatch: false,
          humanCount: 0,
          hostId: null,
          synced: false,
          lastClaimSentAt: 0,
        });
      }
      this._safeSendCtrl({ kind: 'hello', meta: this._getSelfMeta() }, peerId);
      this._emitStatus({
        state: this._isReady() ? 'connected' : 'connecting',
        text: this._isReady()
          ? ''
          : `合言葉「${this.roomDisplay}」の相手を検出！同期中...`,
        peerCount: this.peers.size,
      });
    });

    room.onPeerLeave((peerId) => {
      if (this.closed || epoch !== this._connectEpoch) return;
      this.peers.delete(peerId);
      this.pendingJoins.delete(peerId);
      this.joinedGuests.delete(peerId);
      this.spectatorPeers.delete(peerId);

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
    });

    this.relayCount = this._countOpenRelays();
    this._startRelayMonitor(epoch);
  }

  _teardownSignaling() {
    clearInterval(this.relayMonitorTimer);
    this.relayMonitorTimer = null;
    clearTimeout(this.relayFallbackTimer);
    this.relayFallbackTimer = null;

    if (this.trysteroRoom) {
      try {
        this.trysteroRoom.leave();
      } catch {
        // ignore
      }
      this.trysteroRoom = null;
    }
    this.trysteroMod = null;
    this.sendCtrl = null;
    this.sendGame = null;
    this.relayCount = 0;
  }

  _startRelayMonitor(epoch) {
    clearInterval(this.relayMonitorTimer);
    clearTimeout(this.relayFallbackTimer);

    const checkRelays = () => {
      if (this.closed || epoch !== this._connectEpoch) return;
      const open = this._countOpenRelays();
      if (open !== this.relayCount) {
        this.relayCount = open;
        if (open > 0) {
          clearTimeout(this.relayFallbackTimer);
          this.relayFallbackTimer = null;
        }
        const statusText = this._isReady()
          ? ''
          : open > 0
            ? `合言葉「${this.roomDisplay}」で相手を検索中...（中継 ${open}本接続）`
            : `合言葉「${this.roomDisplay}」の中継サーバーに接続中...`;
        this._emitStatus({
          state: this._isReady() ? 'connected' : 'connecting',
          text: statusText,
          relayCount: open,
        });
      }
    };

    checkRelays();
    this.relayMonitorTimer = setInterval(checkRelays, this._timing.relayMonitorIntervalMs);

    // Only auto-fallback to another strategy if ZERO relay sockets open AND no peers joined.
    if (this.relayCount === 0 && this._timing.relayFallbackTimeoutMs > 0) {
      this.relayFallbackTimer = setTimeout(() => {
        this.relayFallbackTimer = null;
        if (this.closed || epoch !== this._connectEpoch) return;
        const open = this._countOpenRelays();
        this.relayCount = open;
        if (open > 0 || this.peers.size > 0) return;

        const nextStrategy = P2P_STRATEGIES.find((s) => !this._triedStrategies.has(s));
        if (!nextStrategy) return;

        // Avoid disrupting an active match if user already started playing with bots
        const inMatch =
          this.isHost &&
          this.engine &&
          (this.engine.phase === 'countdown' || this.engine.phase === 'playing');
        if (inMatch) return;

        const prevStrategy = this.strategy;
        this._switchStrategy(nextStrategy, epoch, prevStrategy);
      }, this._timing.relayFallbackTimeoutMs);
    }
  }

  async _switchStrategy(nextStrategy, epoch, prevStrategy) {
    if (this.closed || epoch !== this._connectEpoch) return;
    const prevSelfId = this.selfId;

    this._emitStatus({
      state: this._isReady() ? 'connected' : 'connecting',
      strategy: nextStrategy,
      relayCount: 0,
      text: `${prevStrategy.toUpperCase()}中継に接続できないため ${nextStrategy.toUpperCase()} へ切替中...`,
    });

    if (this._isReady()) {
      this.onMessage({
        type: 'toast',
        text: `中継サーバーに接続できないため ${nextStrategy.toUpperCase()} に自動切替します`,
      });
    }

    try {
      await this._openSignalingRoom(nextStrategy, epoch);
      if (this.closed || epoch !== this._connectEpoch) return;

      // If we were already hosting a solo lobby with the old selfId, re-bind host engine to the new selfId
      if (this.isHost && this.engine && prevSelfId && this.selfId && prevSelfId !== this.selfId) {
        this._rebindSoloHostId(prevSelfId, this.selfId);
      }

      this._emitStatus({
        state: this._isReady() ? 'connected' : 'connecting',
        strategy: this.strategy,
        relayCount: this.relayCount,
        text: this._isReady()
          ? `合言葉「${this.roomDisplay}」で待機中（ホスト / ${this.strategy.toUpperCase()}）`
          : `合言葉「${this.roomDisplay}」で相手を検索中...（${this.strategy.toUpperCase()}）`,
      });
    } catch {
      // Keep current state if fallback module also fails to load
    }
  }

  _rebindSoloHostId(oldId, newId) {
    if (!this.engine) return;
    const oldPlayer = this.engine.players.get(oldId);
    if (!oldPlayer) return;
    this.engine.players.delete(oldId);
    oldPlayer.id = newId;
    this.engine.players.set(newId, oldPlayer);
    if (this.engine.hostId === oldId) {
      this.engine.hostId = newId;
    }
    this.hostPeerId = newId;
    this.onMessage({
      type: 'welcome',
      playerId: newId,
      slot: oldPlayer.slot,
      name: oldPlayer.name,
      color: oldPlayer.color,
    });
    this._broadcastLobby();
  }

  _scheduleDiscovery(delayMs) {
    clearTimeout(this.discoveryTimer);
    this.discoveryTimer = setTimeout(() => {
      this.discoveryTimer = null;
      if (this.closed || this.isHost || this.hostPeerId) return;

      // If a peer just connected via WebRTC and hasn't finished exchanging `hello` yet,
      // wait one brief grace period so we don't needlessly spin up a duplicate host.
      const hasUnsyncedPeers = Array.from(this.peers.values()).some((m) => !m.synced);
      if (hasUnsyncedPeers && delayMs === this._timing.discoveryTimeoutMs) {
        for (const meta of this.peers.values()) {
          if (!meta.synced) {
            this._safeSendCtrl({ kind: 'hello', meta: this._getSelfMeta() }, meta.peerId);
          }
        }
        this._scheduleDiscovery(this._timing.discoveryPeerGraceMs);
        return;
      }

      // If we have synced peers, run deterministic election; otherwise host solo and stay ready to late-merge.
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

      // 1. Re-send hello to any connected peer whose metadata has not yet arrived
      for (const meta of this.peers.values()) {
        if (!meta.synced) {
          this._safeSendCtrl({ kind: 'hello', meta: this._getSelfMeta() }, meta.peerId);
        }
      }

      // 2. If guest awaiting welcome from chosen host, retry joinPlayer reliably until welcomed
      if (!this.isHost && this.hostPeerId && !this.welcomedByHost) {
        if (!this.peers.has(this.hostPeerId)) {
          this._handleHostLost();
          return;
        }
        this._joinRetryCount++;
        this._safeSendCtrl({ kind: 'joinPlayer', name: this.playerName }, this.hostPeerId);
        // Periodically refresh hello too so the chosen host has our metadata and can promote/claim
        if (this._joinRetryCount % 2 === 0) {
          this._safeSendCtrl({ kind: 'hello', meta: this._getSelfMeta() }, this.hostPeerId);
        }
      }

      // 3. If host, detect any peer that still thinks another host is authoritative and assert claim
      if (this.isHost) {
        const now = Date.now();
        let needsReconcile = false;
        for (const meta of this.peers.values()) {
          if (!meta.synced) continue;
          if (meta.hosting) {
            needsReconcile = true;
          }
        }
        if (needsReconcile) {
          this._reconcileHost();
        }
        if (this.isHost) {
          for (const meta of this.peers.values()) {
            if (!meta.synced) continue;
            const misaligned =
              meta.hosting || (meta.hostId && meta.hostId !== this.selfId);
            if (misaligned && now - (meta.lastClaimSentAt || 0) >= this._timing.hostClaimCooldownMs) {
              meta.lastClaimSentAt = now;
              this._safeSendCtrl({ kind: 'hostClaim', meta: this._getSelfMeta() }, meta.peerId);
            }
          }
          // Periodic lightweight lobby resync so no guest can ever remain stuck with stale lobby state
          if (this.engine && this.engine.phase === 'lobby' && this.peers.size > 0 && this._syncTick % 3 === 0) {
            this._broadcastLobby();
          }
        }
      }
    }, this._timing.syncIntervalMs);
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
      lastClaimSentAt: prev.lastClaimSentAt || 0,
      ...overrides,
    };
    this.peers.set(peerId, next);
    return next;
  }

  _broadcastMetaUpdate() {
    if (this.soloOffline || this.peers.size === 0) return;
    this._safeSendCtrl({ kind: 'hello', meta: this._getSelfMeta(), isAck: true });
  }

  _sendHostClaimIfAllowed(peerId) {
    const meta = this.peers.get(peerId);
    const now = Date.now();
    if (meta && now - (meta.lastClaimSentAt || 0) < this._timing.hostClaimCooldownMs) {
      return;
    }
    if (meta) meta.lastClaimSentAt = now;
    this._safeSendCtrl({ kind: 'hostClaim', meta: this._getSelfMeta() }, peerId);
  }

  _handleCtrl(msg, peerId) {
    switch (msg.kind) {
      case 'hello': {
        const peerMeta = msg.meta
          ? this._upsertPeerMeta(peerId, msg.meta)
          : this.peers.get(peerId);

        // Reply once so the sender also has our latest metadata
        if (!msg.isAck) {
          this._safeSendCtrl({ kind: 'hello', meta: this._getSelfMeta(), isAck: true }, peerId);
        }

        this._reconcileHost();

        // If we remain the authoritative host and this peer still thinks it (or someone else)
        // is host, explicitly assert hostClaim so split-brain always resolves immediately.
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
          // We outranked their hostClaim — tell them our authoritative state so they yield cleanly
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
            lastClaimSentAt: 0,
          });
        }
        if (!this.isHost || !this.engine) {
          this.pendingJoins.set(peerId, msg.name || '');
          // If we already know another host, inform the sender; otherwise sync hello to finish election
          this._safeSendCtrl({ kind: 'hello', meta: this._getSelfMeta() }, peerId);
          this._reconcileHost();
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
    const candidates = [this._getSelfMeta()];
    for (const meta of this.peers.values()) {
      if (meta && meta.peerId && meta.synced) {
        candidates.push(meta);
      }
    }

    if (candidates.length <= 1) return;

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
        this.discoveryTimer = null;
        this._becomeHost({ silent: false });
      }
    } else {
      // Another peer is the authoritative host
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
        // Notify all peers that we yielded host / updated our hostId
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
    this._safeSendCtrl({ kind: 'joinPlayer', name: this.playerName }, hostId);
  }

  _handleHostLost() {
    this.hostPeerId = null;
    this.welcomedByHost = false;
    this._joinRetryCount = 0;
    this._lastHostLobbySeq = 0;
    clearTimeout(this.hostLostTimer);
    this.hostLostTimer = null;
    this.onMessage({ type: 'toast', text: 'ホストが切断されました。新しいホストを選出中...' });

    const candidates = [this._getSelfMeta()];
    for (const meta of this.peers.values()) {
      if (meta && meta.peerId && meta.synced) {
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
      this._emitStatus({
        state: 'connected',
        isHost: false,
        hostPeerId: winner.peerId,
        text: '新しいホストへ接続中...',
      });
      // Wait briefly for new host to initialize, then request join (sync loop continues retrying if needed)
      this.hostLostTimer = setTimeout(() => {
        this.hostLostTimer = null;
        if (!this.closed && !this.isHost && this.hostPeerId === winner.peerId && !this.welcomedByHost) {
          this._requestJoinFromHost(winner.peerId);
        }
      }, this._timing.hostLostJoinDelayMs);
    }
  }

  _becomeHost({ silent = true } = {}) {
    if (this.isHost && this.engine) return;
    this._stopHosting();

    this.isHost = true;
    this.hostPeerId = this.selfId;
    this.welcomedByHost = true;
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
      const now = Date.now();
      for (const meta of this.peers.values()) {
        meta.lastClaimSentAt = now;
      }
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
    this.pendingJoins.clear();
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
    const peerMeta = this.peers.get(peerId);
    if (peerMeta) {
      peerMeta.hosting = false;
      peerMeta.hostId = this.selfId;
    }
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
    if (isNew) {
      this._broadcastMetaUpdate();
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
      this._safeSendGame(obj);
    }
  }

  _broadcastLobby() {
    if (!this.engine) return;
    const lobby = this.engine.getLobbyState();
    this.onMessage(lobby);
    if (!this.soloOffline && this.peers.size > 0) {
      this._safeSendGame({ ...lobby, _seq: ++this._lobbySeq });
    }
  }

  _handleGameMsg(msg, peerId) {
    if (this.isHost) {
      // Guest -> Host command
      this._processHostCommand(peerId, msg);
    } else if (peerId === this.hostPeerId) {
      if (msg.type === 'welcome' || msg.type === 'spectator') {
        this.welcomedByHost = true;
        this._joinRetryCount = 0;
      }
      if (msg.type === 'lobby' && typeof msg._seq === 'number') {
        if (msg._seq < this._lastHostLobbySeq) return;
        this._lastHostLobbySeq = msg._seq;
        const { _seq, ...cleanLobby } = msg;
        this.onMessage(cleanLobby);
        return;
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
    this._connectEpoch++;
    clearTimeout(this.discoveryTimer);
    this.discoveryTimer = null;
    clearInterval(this.syncTimer);
    this.syncTimer = null;
    clearTimeout(this.hostLostTimer);
    this.hostLostTimer = null;
    this.welcomedByHost = false;
    this._joinRetryCount = 0;
    this._lobbySeq = 0;
    this._lastHostLobbySeq = 0;
    this._syncTick = 0;
    this.pendingJoins.clear();
    this._stopHosting();
    this._teardownSignaling();
    this.hostPeerId = null;
    this.peers.clear();
  }
}
