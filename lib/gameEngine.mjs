/**
 * NEON KNOCKOUT - Authoritative 60Hz 2D Arena Knockback Game Engine
 * Supports 2-10 players (humans + optional CPU bots), 3 unique arenas,
 * charge smash, dash with i-frames, timed parry/reflect, items, sudden death.
 */

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const ARENA_W = 1600;
export const ARENA_H = 1040;
export const CX = ARENA_W / 2;
export const CY = ARENA_H / 2;
export const MAX_PLAYERS = 10;

export const PLAYER_COLORS = [
  { id: 0, name: 'CYAN', primary: '#00f0ff', glow: '#00b8ff', dark: '#004966' },
  { id: 1, name: 'MAGENTA', primary: '#ff2e97', glow: '#ff66b5', dark: '#660f3b' },
  { id: 2, name: 'LIME', primary: '#a8ff00', glow: '#ccff55', dark: '#3e5e00' },
  { id: 3, name: 'AMBER', primary: '#ffae00', glow: '#ffd055', dark: '#664200' },
  { id: 4, name: 'VIOLET', primary: '#a855ff', glow: '#c88cff', dark: '#3e1a66' },
  { id: 5, name: 'CORAL', primary: '#ff3b3b', glow: '#ff7070', dark: '#661414' },
  { id: 6, name: 'MINT', primary: '#00ff9d', glow: '#66ffc4', dark: '#00663e' },
  { id: 7, name: 'SKY', primary: '#3b8bff', glow: '#75b0ff', dark: '#143666' },
  { id: 8, name: 'GOLD', primary: '#fff024', glow: '#fff675', dark: '#665f0a' },
  { id: 9, name: 'SILVER', primary: '#e6f4ff', glow: '#ffffff', dark: '#3e5266' },
];

export const STAGES = {
  ring: {
    id: 'ring',
    name: 'NEON RING',
    subtitle: '広大な円形サイバースタジアム・4隅エネルギーバンパー',
    friction: 0.87,
    baseRadius: 465,
    minRadius: 235,
    bumpers: [
      { x: CX - 250, y: CY - 200, r: 28, power: 580 },
      { x: CX + 250, y: CY - 200, r: 28, power: 580 },
      { x: CX - 250, y: CY + 200, r: 28, power: 580 },
      { x: CX + 250, y: CY + 200, r: 28, power: 580 },
    ],
    boostPads: [],
    pulseCore: null,
  },
  cross: {
    id: 'cross',
    name: 'CYBER CROSS',
    subtitle: '大型クロスデッキ・四隅の奈落＆高速ブースト床',
    friction: 0.875,
    armHalfW: 215,
    armHalfL: 475,
    bumpers: [],
    boostPads: [
      { x: CX - 320, y: CY, r: 38, dx: 1, dy: 0, power: 820 },
      { x: CX + 320, y: CY, r: 38, dx: -1, dy: 0, power: 820 },
      { x: CX, y: CY - 320, r: 38, dx: 0, dy: 1, power: 820 },
      { x: CX, y: CY + 320, r: 38, dx: 0, dy: -1, power: 820 },
    ],
    pulseCore: null,
  },
  ice: {
    id: 'ice',
    name: 'ICE REACTOR',
    subtitle: '氷結八角リアクター・低摩擦＆中央パルス炉',
    friction: 0.945,
    baseRadius: 470,
    minRadius: 255,
    bumpers: [],
    boostPads: [],
    pulseCore: { x: CX, y: CY, r: 48, interval: 6.5, power: 720, radius: 290 },
  },
};

// 10 spawn offsets safely inside all 3 expanded stages (ring, cross, ice),
// clear of bumpers, boost pads, and the ice reactor core.
export const SPAWN_OFFSETS = [
  { x: -140, y: -140, angle: Math.atan2(140, 140) },
  { x: 140, y: 140, angle: Math.atan2(-140, -140) },
  { x: 140, y: -140, angle: Math.atan2(140, -140) },
  { x: -140, y: 140, angle: Math.atan2(-140, 140) },
  { x: -340, y: -120, angle: Math.atan2(120, 340) },
  { x: 340, y: 120, angle: Math.atan2(-120, -340) },
  { x: 340, y: -120, angle: Math.atan2(120, -340) },
  { x: -340, y: 120, angle: Math.atan2(-120, 340) },
  { x: -120, y: -340, angle: Math.atan2(340, 120) },
  { x: 120, y: 340, angle: Math.atan2(-340, -120) },
];

const ITEM_TYPES = [
  'overdrive',
  'bomb',
  'railgun',
  'scatter',
  'boomerang',
  'shield',
  'shockwave',
  'repair',
];
const RANGED_WEAPONS = new Set(['bomb', 'railgun', 'scatter', 'boomerang']);

// Guard / Parry tuning (prevents infinite guard / parry mashing)
const GUARD_MIN_ENERGY = 0.25;
const GUARD_ACTIVATION_COST = 0.20;
const GUARD_DRAIN_PER_SEC = 0.62;
const GUARD_REGEN_PER_SEC = 0.36;
const GUARD_REGEN_DELAY = 0.55;
const GUARD_DROP_COOLDOWN = 0.45;
const PARRY_WINDOW = 0.18;
const PARRY_COOLDOWN = 0.75;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function hypot(x, y) {
  return Math.sqrt(x * x + y * y);
}

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export class GameRoom {
  constructor() {
    this.phase = 'lobby'; // 'lobby' | 'countdown' | 'playing' | 'result'
    this.stageId = 'ring';
    this.stockSetting = 3;
    this.itemsEnabled = true;

    this.players = new Map(); // id -> Player
    this.hostId = null;
    this.nextBotNum = 1;

    this.tick = 0;
    this.matchTime = 0;
    this.countdownTimer = 0;
    this.hitstopTimer = 0;
    this.shrinkFactor = 1.0; // 1.0 -> down to ~0.55 in sudden death
    this.suddenDeath = false;
    this.pulseTimer = 0;
    this.pulseWarning = 0;

    this.items = [];
    this.projectiles = [];
    this.nextEntityId = 1;
    this.itemSpawnTimer = 4.5;

    this.events = []; // Transient events sent with next snapshot
    this.winnerIds = [];
    this.placements = []; // Ordered list of eliminated/surviving players
  }

  getSlotIndex() {
    const used = new Set([...this.players.values()].map((p) => p.slot));
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!used.has(i)) return i;
    }
    return -1;
  }

  addHumanPlayer(id, rawName) {
    const slot = this.getSlotIndex();
    if (slot === -1) return null;
    const cleanName = String(rawName || `P${slot + 1}`).trim().slice(0, 12) || `P${slot + 1}`;
    const p = this._createPlayer(id, cleanName, slot, false);
    this.players.set(id, p);
    if (!this.hostId || !this.players.has(this.hostId)) {
      this.hostId = id;
    }
    return p;
  }

  addBot() {
    if (this.phase !== 'lobby') return null;
    const slot = this.getSlotIndex();
    if (slot === -1) return null;
    const id = `bot_${this.nextBotNum++}`;
    const names = [
      'CPU-ZERO',
      'CPU-NOVA',
      'CPU-PULSE',
      'CPU-VEX',
      'CPU-APEX',
      'CPU-FLUX',
      'CPU-ECHO',
      'CPU-KAI',
      'CPU-ORION',
      'CPU-ZETA',
    ];
    const p = this._createPlayer(id, names[slot % names.length], slot, true);
    p.ready = true;
    this.players.set(id, p);
    return p;
  }

  removeBot(botId) {
    if (this.phase !== 'lobby') return false;
    if (botId) {
      const p = this.players.get(botId);
      if (p && p.isBot) {
        this.players.delete(botId);
        return true;
      }
      return false;
    }
    // Remove last added bot
    const bots = [...this.players.values()].filter((p) => p.isBot);
    if (bots.length === 0) return false;
    this.players.delete(bots[bots.length - 1].id);
    return true;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);

    // Reassign host to first remaining human
    if (this.hostId === id) {
      const human = [...this.players.values()].find((pl) => !pl.isBot);
      this.hostId = human ? human.id : null;
    }

    // If no humans left, reset to clean lobby and remove bots
    const humansLeft = [...this.players.values()].filter((pl) => !pl.isBot);
    if (humansLeft.length === 0) {
      this.players.clear();
      this.hostId = null;
      this.phase = 'lobby';
      return;
    }

    if (this.phase === 'playing') {
      this._checkWinCondition();
    }
  }

  _createPlayer(id, name, slot, isBot) {
    const spawn = SPAWN_OFFSETS[slot % SPAWN_OFFSETS.length];
    return {
      id,
      name,
      slot,
      isBot,
      ready: isBot,
      color: PLAYER_COLORS[slot % PLAYER_COLORS.length],

      // Physics
      x: CX + spawn.x,
      y: CY + spawn.y,
      vx: 0,
      vy: 0,
      r: 22,
      angle: spawn.angle,

      // Combat stats
      stocks: this.stockSetting,
      damage: 0,
      alive: true,
      respawnTimer: 0,
      invulnTimer: 0,
      stunTimer: 0,

      // Attack / Charge
      attackHold: false,
      prevAttackHold: false,
      chargeTime: 0,
      attackCooldown: 0,
      attackAnimTimer: 0,
      attackArcPower: 0,

      // Dash
      dashTimer: 0,
      dashCooldown: 0,
      dashDirX: 0,
      dashDirY: 0,

      // Parry / Guard
      guardHold: false,
      prevGuardHold: false,
      parryWindowTimer: 0,
      parryCooldown: 0,
      guardEnergy: 1.0,
      guardCooldown: 0,
      guardRegenDelay: 0,
      guardBrokenTimer: 0,
      guardActive: false,

      // Powerups / Held single-use ranged weapon
      overdriveTimer: 0,
      hasShield: false,
      heldWeapon: null, // null | 'bomb' | 'railgun' | 'scatter' | 'boomerang'

      // Tracking for KOs & Stats
      lastHitBy: null,
      lastHitTime: 0,
      kos: 0,
      damageDealt: 0,
      eliminatedAt: 0,

      // Inputs
      input: {
        mx: 0,
        my: 0,
        atk: false,
        dash: false,
        guard: false,
        aimAngle: null,
      },
      prevDashInput: false,

      // AI state
      ai: {
        decisionTimer: 0,
        targetId: null,
        strafeDir: 1,
        wantCharge: 0.25,
        guardHoldTimer: 0,
        evadeCooldown: 0,
        punishTimer: 0,
      },
    };
  }

  setPlayerName(id, name) {
    const p = this.players.get(id);
    if (!p) return;
    const clean = String(name || '').trim().slice(0, 12);
    if (clean) p.name = clean;
  }

  setPlayerReady(id, ready) {
    const p = this.players.get(id);
    if (!p || this.phase !== 'lobby') return;
    p.ready = Boolean(ready);
  }

  updateConfig(requesterId, cfg) {
    if (requesterId !== this.hostId || this.phase !== 'lobby') return;
    if (cfg.stageId && STAGES[cfg.stageId]) {
      this.stageId = cfg.stageId;
    }
    if (typeof cfg.stocks === 'number') {
      this.stockSetting = clamp(Math.round(cfg.stocks), 1, 5);
    }
    if (typeof cfg.itemsEnabled === 'boolean') {
      this.itemsEnabled = cfg.itemsEnabled;
    }
  }

  setInput(id, input) {
    const p = this.players.get(id);
    if (!p || p.isBot) return;
    const mx = Number(input.mx) || 0;
    const my = Number(input.my) || 0;
    const mag = hypot(mx, my);
    if (mag > 1) {
      p.input.mx = mx / mag;
      p.input.my = my / mag;
    } else {
      p.input.mx = mx;
      p.input.my = my;
    }
    p.input.atk = Boolean(input.atk);
    p.input.dash = Boolean(input.dash);
    p.input.guard = Boolean(input.guard);
    if (typeof input.aimAngle === 'number' && Number.isFinite(input.aimAngle)) {
      p.input.aimAngle = input.aimAngle;
    } else {
      p.input.aimAngle = null;
    }
  }

  startMatch(requesterId) {
    if (requesterId !== this.hostId) return { ok: false, reason: 'ホストのみ開始できます' };
    if (this.phase !== 'lobby' && this.phase !== 'result') {
      return { ok: false, reason: '試合中です' };
    }
    if (this.players.size < 2) {
      return { ok: false, reason: '2人以上必要です（CPUを追加できます）' };
    }
    if (this.phase === 'lobby') {
      const notReady = [];
      for (const p of this.players.values()) {
        if (!p.isBot && p.id !== this.hostId && !p.ready) {
          notReady.push(p.name);
        }
      }
      if (notReady.length > 0) {
        return {
          ok: false,
          reason: `全員が「準備OK」を押すまで開始できません（あと${notReady.length}人）`,
        };
      }
    }

    this.phase = 'countdown';
    this.countdownTimer = 3.0;
    this.matchTime = 0;
    this.hitstopTimer = 0;
    this.shrinkFactor = 1.0;
    this.suddenDeath = false;
    this.pulseTimer = 3.5;
    this.pulseWarning = 0;
    this.items = [];
    this.projectiles = [];
    this.itemSpawnTimer = 4.0;
    this.winnerIds = [];
    this.placements = [];
    this.events = [];

    for (const p of this.players.values()) {
      const spawn = SPAWN_OFFSETS[p.slot % SPAWN_OFFSETS.length];
      p.x = CX + spawn.x;
      p.y = CY + spawn.y;
      p.vx = 0;
      p.vy = 0;
      p.angle = spawn.angle;
      p.stocks = this.stockSetting;
      p.damage = 0;
      p.alive = true;
      p.respawnTimer = 0;
      p.invulnTimer = 0.8;
      p.stunTimer = 0;
      p.chargeTime = 0;
      p.attackHold = false;
      p.prevAttackHold = false;
      p.attackCooldown = 0;
      p.attackAnimTimer = 0;
      p.dashTimer = 0;
      p.dashCooldown = 0;
      p.guardHold = false;
      p.prevGuardHold = false;
      p.parryWindowTimer = 0;
      p.parryCooldown = 0;
      p.guardEnergy = 1.0;
      p.guardCooldown = 0;
      p.guardRegenDelay = 0;
      p.guardBrokenTimer = 0;
      p.guardActive = false;
      p.overdriveTimer = 0;
      p.hasShield = false;
      p.heldWeapon = null;
      p.lastHitBy = null;
      p.lastHitTime = 0;
      p.kos = 0;
      p.damageDealt = 0;
      p.eliminatedAt = 0;
      p.ai.guardHoldTimer = 0;
      p.ai.decisionTimer = 0;
      p.ai.evadeCooldown = 0;
      p.ai.punishTimer = 0;
      p.ai.wantCharge = 0.28;
    }

    this.pushEvent({ type: 'countdown', value: 3 });
    return { ok: true };
  }

  returnToLobby(requesterId) {
    if (requesterId !== this.hostId) return;
    this.phase = 'lobby';
    this.items = [];
    this.projectiles = [];
    for (const p of this.players.values()) {
      if (!p.isBot) p.ready = false;
    }
  }

  pushEvent(ev) {
    this.events.push(ev);
  }

  isOnStage(x, y, margin = 0) {
    const stage = STAGES[this.stageId];
    const dx = x - CX;
    const dy = y - CY;

    if (stage.id === 'ring') {
      const r = stage.baseRadius * this.shrinkFactor + margin;
      return dx * dx + dy * dy <= r * r;
    }

    if (stage.id === 'cross') {
      const w = stage.armHalfW * this.shrinkFactor + margin;
      const l = stage.armHalfL * this.shrinkFactor + margin;
      const inHoriz = Math.abs(dx) <= l && Math.abs(dy) <= w;
      const inVert = Math.abs(dx) <= w && Math.abs(dy) <= l;
      return inHoriz || inVert;
    }

    if (stage.id === 'ice') {
      // Regular octagon
      const r = stage.baseRadius * this.shrinkFactor + margin;
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      return ax <= r && ay <= r && ax + ay <= r * 1.41421356;
    }

    return true;
  }

  step() {
    this.tick++;

    if (this.phase === 'countdown') {
      const prevSec = Math.ceil(this.countdownTimer);
      this.countdownTimer -= DT;
      const nextSec = Math.ceil(this.countdownTimer);
      if (nextSec !== prevSec && nextSec > 0) {
        this.pushEvent({ type: 'countdown', value: nextSec });
      }
      if (this.countdownTimer <= 0) {
        this.phase = 'playing';
        this.pushEvent({ type: 'fight' });
      }
      return;
    }

    if (this.phase !== 'playing') return;

    if (this.hitstopTimer > 0) {
      this.hitstopTimer -= DT;
      return;
    }

    this.matchTime += DT;

    // Gradual arena shrink after 35s (Sudden Death escalation!)
    if (this.matchTime > 35) {
      if (!this.suddenDeath) {
        this.suddenDeath = true;
        this.pushEvent({ type: 'suddenDeath' });
      }
      this.shrinkFactor = Math.max(0.56, 1.0 - (this.matchTime - 35) * 0.0085);
    }

    const stage = STAGES[this.stageId];

    // Ice Reactor central pulse core
    if (stage.pulseCore) {
      this.pulseTimer -= DT;
      if (this.pulseTimer <= 1.2 && this.pulseTimer > 0) {
        this.pulseWarning = 1 - this.pulseTimer / 1.2;
      } else {
        this.pulseWarning = 0;
      }
      if (this.pulseTimer <= 0) {
        this.pulseTimer = stage.pulseCore.interval;
        this.pulseWarning = 0;
        this._triggerPulseCore(stage.pulseCore);
      }
    }

    // Update bots AI
    for (const p of this.players.values()) {
      if (p.isBot && p.alive) {
        this._updateBotAI(p);
      }
    }

    // Update players
    for (const p of this.players.values()) {
      this._updatePlayer(p, stage);
    }

    // Player-player body collision
    const alivePlayers = [...this.players.values()].filter((p) => p.alive);
    for (let i = 0; i < alivePlayers.length; i++) {
      for (let j = i + 1; j < alivePlayers.length; j++) {
        this._resolvePlayerCollision(alivePlayers[i], alivePlayers[j]);
      }
    }

    // Update items
    if (this.itemsEnabled) {
      const activeCount = alivePlayers.length;
      const maxItems = Math.min(6, Math.max(4, Math.ceil(activeCount / 2) + 1));
      this.itemSpawnTimer -= DT;
      if (this.itemSpawnTimer <= 0 && this.items.length < maxItems) {
        this._spawnItem();
        const baseDelay = activeCount >= 6 ? Math.max(2.0, 4.2 - (activeCount - 4) * 0.35) : 4.6;
        const jitter = activeCount >= 6 ? 1.4 : 2.8;
        this.itemSpawnTimer = baseDelay + Math.random() * jitter;
      }
      this._updateItems(alivePlayers);
    }

    // Update projectiles (bombs & shockwaves)
    this._updateProjectiles(alivePlayers);

    // Check ring-out for each alive player
    for (const p of alivePlayers) {
      if (!this.isOnStage(p.x, p.y, p.r * 0.35)) {
        this._ringOutPlayer(p);
      }
    }

    this._checkWinCondition();
  }

  _triggerPulseCore(core) {
    this.pushEvent({
      type: 'shockwave',
      x: core.x,
      y: core.y,
      radius: core.radius,
      color: '#55e6ff',
    });
    for (const p of this.players.values()) {
      if (!p.alive || p.invulnTimer > 0) continue;
      const dx = p.x - core.x;
      const dy = p.y - core.y;
      const dist = hypot(dx, dy);
      if (dist < core.radius && dist > 0.01) {
        const falloff = 1 - dist / core.radius;
        const nx = dx / dist;
        const ny = dy / dist;
        const kb = core.power * (0.45 + 0.55 * falloff) * (1 + p.damage / 140);
        p.vx += nx * kb;
        p.vy += ny * kb;
        p.damage += 8;
        p.stunTimer = Math.max(p.stunTimer, 0.16);
      }
    }
  }

  _updatePlayer(p, stage) {
    if (!p.alive) {
      if (p.stocks > 0) {
        p.respawnTimer -= DT;
        if (p.respawnTimer <= 0) {
          this._respawnPlayer(p);
        }
      }
      return;
    }

    // Cooldowns & timers
    if (p.invulnTimer > 0) p.invulnTimer = Math.max(0, p.invulnTimer - DT);
    if (p.stunTimer > 0) p.stunTimer = Math.max(0, p.stunTimer - DT);
    if (p.attackCooldown > 0) p.attackCooldown = Math.max(0, p.attackCooldown - DT);
    if (p.attackAnimTimer > 0) p.attackAnimTimer = Math.max(0, p.attackAnimTimer - DT);
    if (p.dashCooldown > 0) p.dashCooldown = Math.max(0, p.dashCooldown - DT);
    if (p.parryWindowTimer > 0) p.parryWindowTimer = Math.max(0, p.parryWindowTimer - DT);
    if (p.parryCooldown > 0) p.parryCooldown = Math.max(0, p.parryCooldown - DT);
    if (p.guardCooldown > 0) p.guardCooldown = Math.max(0, p.guardCooldown - DT);
    if (p.guardRegenDelay > 0) p.guardRegenDelay = Math.max(0, p.guardRegenDelay - DT);
    if (p.guardBrokenTimer > 0) p.guardBrokenTimer = Math.max(0, p.guardBrokenTimer - DT);
    if (p.overdriveTimer > 0) p.overdriveTimer = Math.max(0, p.overdriveTimer - DT);

    const overdriveMul = p.overdriveTimer > 0 ? 1.32 : 1.0;

    // Input edge detection
    const inp = p.input;
    const dashJustPressed = inp.dash && !p.prevDashInput;
    p.prevDashInput = inp.dash;

    p.prevAttackHold = p.attackHold;
    p.attackHold = inp.atk;

    p.prevGuardHold = p.guardHold;
    p.guardHold = inp.guard;

    // Aim / facing direction
    const moveMag = hypot(inp.mx, inp.my);
    if (p.dashTimer <= 0 && p.stunTimer <= 0) {
      if (inp.aimAngle !== null) {
        p.angle = inp.aimAngle;
      } else if (moveMag > 0.15) {
        p.angle = Math.atan2(inp.my, inp.mx);
      }
    }

    // Guard / Parry logic
    const wasGuarding = p.guardActive;
    p.guardActive = false;
    const canActGuard =
      p.stunTimer <= 0 &&
      p.dashTimer <= 0 &&
      p.guardBrokenTimer <= 0 &&
      p.chargeTime <= 0;

    if (canActGuard) {
      const guardJustPressed = p.guardHold && !p.prevGuardHold;
      const canStartGuard =
        guardJustPressed &&
        p.guardCooldown <= 0 &&
        p.guardEnergy >= GUARD_MIN_ENERGY;
      const canContinueGuard = wasGuarding && p.guardHold && p.guardEnergy > 0.01;

      if (canStartGuard) {
        p.guardActive = true;
        p.guardEnergy = Math.max(0, p.guardEnergy - GUARD_ACTIVATION_COST);
        p.guardRegenDelay = GUARD_REGEN_DELAY;
        if (p.parryCooldown <= 0) {
          // Fresh guard press opens a crisp 0.18s PERFECT PARRY window (while held)
          p.parryWindowTimer = PARRY_WINDOW;
          p.parryCooldown = PARRY_COOLDOWN;
        }
      } else if (canContinueGuard) {
        p.guardActive = true;
        p.guardEnergy = Math.max(0, p.guardEnergy - DT * GUARD_DRAIN_PER_SEC);
        p.guardRegenDelay = GUARD_REGEN_DELAY;
      }

      if (p.guardActive && p.guardEnergy <= 0.01) {
        // Guard break!
        p.guardActive = false;
        p.parryWindowTimer = 0;
        p.guardBrokenTimer = 1.6;
        p.guardRegenDelay = 0.8;
        p.stunTimer = 0.85;
        this.pushEvent({ type: 'guardBreak', x: p.x, y: p.y, color: p.color.primary });
      }
    }

    if (!p.guardActive) {
      // Releasing or losing guard cancels any remaining parry window and starts re-guard cooldown
      p.parryWindowTimer = 0;
      if (wasGuarding && p.guardBrokenTimer <= 0) {
        p.guardCooldown = Math.max(p.guardCooldown, GUARD_DROP_COOLDOWN);
        p.guardRegenDelay = Math.max(p.guardRegenDelay, GUARD_REGEN_DELAY);
      }
      if (p.guardRegenDelay <= 0) {
        const regenRate = canActGuard ? GUARD_REGEN_PER_SEC : 0.25;
        p.guardEnergy = Math.min(1.0, p.guardEnergy + DT * regenRate);
      }
    }

    // Dash trigger
    if (
      dashJustPressed &&
      p.dashCooldown <= 0 &&
      p.stunTimer <= 0 &&
      p.dashTimer <= 0
    ) {
      // Cancel charge or guard if dashing
      p.chargeTime = 0;
      if (p.guardActive) {
        p.guardActive = false;
        p.parryWindowTimer = 0;
        p.guardCooldown = Math.max(p.guardCooldown, GUARD_DROP_COOLDOWN);
        p.guardRegenDelay = Math.max(p.guardRegenDelay, GUARD_REGEN_DELAY);
      }
      const dirX = moveMag > 0.15 ? inp.mx / moveMag : Math.cos(p.angle);
      const dirY = moveMag > 0.15 ? inp.my / moveMag : Math.sin(p.angle);
      p.dashDirX = dirX;
      p.dashDirY = dirY;
      p.angle = Math.atan2(dirY, dirX);
      p.dashTimer = 0.17;
      p.dashCooldown = p.overdriveTimer > 0 ? 0.65 : 1.05;
      p.invulnTimer = Math.max(p.invulnTimer, 0.16);
      p.vx = dirX * 820 * overdriveMul;
      p.vy = dirY * 820 * overdriveMul;
      this.pushEvent({
        type: 'dash',
        id: p.id,
        x: p.x,
        y: p.y,
        angle: p.angle,
        color: p.color.primary,
      });
    }

    // Attack / Charge Smash logic
    if (p.stunTimer <= 0 && p.dashTimer <= 0 && !p.guardActive) {
      if (p.attackHold && p.attackCooldown <= 0) {
        p.chargeTime = Math.min(1.15, p.chargeTime + DT * overdriveMul);
      } else if (!p.attackHold && p.prevAttackHold && p.chargeTime > 0 && p.attackCooldown <= 0) {
        this._executeAttack(p, p.chargeTime);
        p.chargeTime = 0;
      }
    } else if (p.stunTimer > 0) {
      p.chargeTime = 0;
    }

    // Movement forces
    if (p.dashTimer > 0) {
      p.dashTimer -= DT;
      // Keep dash velocity crisp
      p.vx *= 0.96;
      p.vy *= 0.96;
    } else {
      let accel = 1850 * overdriveMul;
      if (stage.id === 'ice') accel *= 0.72;
      if (p.chargeTime > 0) accel *= 0.42;
      if (p.guardActive) accel *= 0.25;
      if (p.stunTimer > 0) accel *= 0.15;

      p.vx += inp.mx * accel * DT;
      p.vy += inp.my * accel * DT;

      // Apply friction (frame-rate independent style at 60Hz)
      const friction = p.stunTimer > 0 ? Math.min(0.96, stage.friction + 0.06) : stage.friction;
      p.vx *= friction;
      p.vy *= friction;
    }

    // Integrate position
    p.x += p.vx * DT;
    p.y += p.vy * DT;

    // Stage Bumpers
    for (const b of stage.bumpers) {
      const dx = p.x - b.x;
      const dy = p.y - b.y;
      const dist = hypot(dx, dy);
      const minD = p.r + b.r;
      if (dist < minD && dist > 0.001) {
        const nx = dx / dist;
        const ny = dy / dist;
        p.x = b.x + nx * minD;
        p.y = b.y + ny * minD;
        const speed = Math.max(b.power, hypot(p.vx, p.vy) * 1.15);
        p.vx = nx * speed;
        p.vy = ny * speed;
        this.pushEvent({ type: 'bumper', x: b.x, y: b.y, color: '#00f0ff' });
      }
    }

    // Stage Boost Pads
    for (const pad of stage.boostPads) {
      const dist = hypot(p.x - pad.x, p.y - pad.y);
      if (dist < pad.r + p.r * 0.4) {
        p.vx += pad.dx * pad.power * DT * 6;
        p.vy += pad.dy * pad.power * DT * 6;
      }
    }

    // Ice Reactor central solid core collision
    if (stage.pulseCore) {
      const core = stage.pulseCore;
      const dx = p.x - core.x;
      const dy = p.y - core.y;
      const dist = hypot(dx, dy);
      const minD = p.r + core.r;
      if (dist < minD && dist > 0.001) {
        const nx = dx / dist;
        const ny = dy / dist;
        p.x = core.x + nx * minD;
        p.y = core.y + ny * minD;
        p.vx = nx * Math.max(360, hypot(p.vx, p.vy) * 0.9);
        p.vy = ny * Math.max(360, hypot(p.vx, p.vy) * 0.9);
      }
    }
  }

  _executeAttack(attacker, chargeTime) {
    // Single-use ranged weapon items (consumed immediately on fire!)
    if (attacker.heldWeapon) {
      const weapon = attacker.heldWeapon;
      attacker.heldWeapon = null;
      this._fireRangedWeapon(attacker, weapon, chargeTime);
      return;
    }

    const chargeRatio = clamp((chargeTime - 0.12) / 0.95, 0, 1);
    const isHeavy = chargeRatio >= 0.45;
    const range = 74 + chargeRatio * 34;
    const coneHalfAngle = 1.05 + chargeRatio * 0.22; // ~60-72 deg half-angle
    const dmg = Math.round(14 + chargeRatio * 24);
    const baseKnockback = 420 + chargeRatio * 560;

    attacker.attackCooldown = attacker.overdriveTimer > 0 ? 0.22 : (0.30 + chargeRatio * 0.14);
    attacker.attackAnimTimer = 0.22;
    attacker.attackArcPower = chargeRatio;

    // Slight forward lunge on attack
    attacker.vx += Math.cos(attacker.angle) * (150 + chargeRatio * 220);
    attacker.vy += Math.sin(attacker.angle) * (150 + chargeRatio * 220);

    this.pushEvent({
      type: 'slash',
      id: attacker.id,
      x: attacker.x,
      y: attacker.y,
      angle: attacker.angle,
      range,
      power: chargeRatio,
      color: attacker.color.primary,
    });

    // Deflect projectiles in attack arc!
    for (const proj of this.projectiles) {
      const dx = proj.x - attacker.x;
      const dy = proj.y - attacker.y;
      const dist = hypot(dx, dy);
      if (dist <= range + proj.r) {
        const ang = Math.atan2(dy, dx);
        if (Math.abs(angleDiff(ang, attacker.angle)) <= coneHalfAngle) {
          proj.ownerId = attacker.id;
          proj.color = attacker.color.primary;
          const sp = Math.max(720, hypot(proj.vx, proj.vy) * 1.25);
          proj.vx = Math.cos(attacker.angle) * sp;
          proj.vy = Math.sin(attacker.angle) * sp;
          proj.ttl = Math.max(proj.ttl, 1.1);
          if (proj.type === 'boomerang') {
            proj.age = 0;
            proj.returning = false;
            proj.hitTimers?.clear();
          }
          this.pushEvent({ type: 'parry', x: proj.x, y: proj.y, color: '#ffffff' });
        }
      }
    }

    // Hit detection against opponents
    for (const target of this.players.values()) {
      if (target.id === attacker.id || !target.alive || target.invulnTimer > 0) continue;
      const dx = target.x - attacker.x;
      const dy = target.y - attacker.y;
      const dist = hypot(dx, dy);
      if (dist > range + target.r) continue;

      const ang = Math.atan2(dy, dx);
      if (dist > attacker.r + target.r * 0.6 && Math.abs(angleDiff(ang, attacker.angle)) > coneHalfAngle) {
        continue;
      }

      const dirX = dist > 0.01 ? dx / dist : Math.cos(attacker.angle);
      const dirY = dist > 0.01 ? dy / dist : Math.sin(attacker.angle);
      this._applyHit(attacker, target, dmg, baseKnockback, dirX, dirY, isHeavy, chargeRatio);
    }
  }

  _fireRangedWeapon(attacker, weapon, chargeTime) {
    const dirX = Math.cos(attacker.angle);
    const dirY = Math.sin(attacker.angle);

    if (weapon === 'bomb') {
      const speed = 620 + chargeTime * 240;
      this.projectiles.push({
        id: this.nextEntityId++,
        type: 'bomb',
        ownerId: attacker.id,
        color: attacker.color.primary,
        x: attacker.x + dirX * (attacker.r + 14),
        y: attacker.y + dirY * (attacker.r + 14),
        vx: dirX * speed,
        vy: dirY * speed,
        r: 14,
        ttl: 2.0,
      });
      attacker.attackCooldown = 0.25;
      this.pushEvent({ type: 'throwBomb', x: attacker.x, y: attacker.y, color: attacker.color.primary });
      return;
    }

    if (weapon === 'railgun') {
      const beamLen = 980;
      const x1 = attacker.x + dirX * (attacker.r + 6);
      const y1 = attacker.y + dirY * (attacker.r + 6);
      const x2 = x1 + dirX * beamLen;
      const y2 = y1 + dirY * beamLen;

      // Crisp recoil kick
      attacker.vx -= dirX * 140;
      attacker.vy -= dirY * 140;
      attacker.attackCooldown = 0.34;

      this.pushEvent({
        type: 'laser',
        x1,
        y1,
        x2,
        y2,
        color: '#00f5d4',
        attackerId: attacker.id,
      });

      // Piercing line-segment hit check against all opponents
      for (const target of this.players.values()) {
        if (target.id === attacker.id || !target.alive || target.invulnTimer > 0) continue;
        const tx = target.x - x1;
        const ty = target.y - y1;
        const projAlong = clamp(tx * dirX + ty * dirY, 0, beamLen);
        const closestX = x1 + dirX * projAlong;
        const closestY = y1 + dirY * projAlong;
        const perpDist = hypot(target.x - closestX, target.y - closestY);
        if (perpDist <= target.r + 16) {
          this._applyHit(attacker, target, 24, 720, dirX, dirY, true, 0.92);
        }
      }
      return;
    }

    if (weapon === 'scatter') {
      const speed = 820 + chargeTime * 160;
      const spreadAngles = [-0.22, 0, 0.22];
      for (const off of spreadAngles) {
        const ang = attacker.angle + off;
        const cx = Math.cos(ang);
        const cy = Math.sin(ang);
        this.projectiles.push({
          id: this.nextEntityId++,
          type: 'bolt',
          ownerId: attacker.id,
          color: '#ff55cc',
          x: attacker.x + cx * (attacker.r + 12),
          y: attacker.y + cy * (attacker.r + 12),
          vx: cx * speed,
          vy: cy * speed,
          r: 9,
          ttl: 1.25,
        });
      }
      attacker.vx -= dirX * 90;
      attacker.vy -= dirY * 90;
      attacker.attackCooldown = 0.28;
      this.pushEvent({
        type: 'blaster',
        x: attacker.x + dirX * (attacker.r + 10),
        y: attacker.y + dirY * (attacker.r + 10),
        angle: attacker.angle,
        color: '#ff55cc',
      });
      return;
    }

    if (weapon === 'boomerang') {
      const speed = 820 + chargeTime * 140;
      this.projectiles.push({
        id: this.nextEntityId++,
        type: 'boomerang',
        ownerId: attacker.id,
        color: '#38ff9c',
        x: attacker.x + dirX * (attacker.r + 16),
        y: attacker.y + dirY * (attacker.r + 16),
        vx: dirX * speed,
        vy: dirY * speed,
        r: 16,
        ttl: 2.2,
        age: 0,
        returning: false,
        hitTimers: new Map(),
      });
      attacker.attackCooldown = 0.26;
      this.pushEvent({
        type: 'throwBoomerang',
        x: attacker.x,
        y: attacker.y,
        color: '#38ff9c',
      });
    }
  }

  _applyHit(attacker, target, dmg, baseKnockback, dirX, dirY, isHeavy, power = 0.5) {
    // 1. Check PERFECT PARRY!
    if (target.guardActive && target.parryWindowTimer > 0) {
      target.parryWindowTimer = 0;
      target.parryCooldown = 0;
      target.guardRegenDelay = 0;
      target.guardEnergy = Math.min(1.0, target.guardEnergy + 0.4);
      target.invulnTimer = 0.25;

      // Counter-blast attacker!
      if (attacker && attacker.alive) {
        const counterKb = 680 * (1 + attacker.damage / 130);
        attacker.vx = -dirX * counterKb;
        attacker.vy = -dirY * counterKb;
        attacker.stunTimer = 0.48;
        attacker.damage += 12;
        attacker.lastHitBy = target.id;
        attacker.lastHitTime = this.matchTime;
      }
      this.hitstopTimer = 0.085;
      this.pushEvent({
        type: 'parry',
        x: (target.x + (attacker ? attacker.x : target.x)) / 2,
        y: (target.y + (attacker ? attacker.y : target.y)) / 2,
        color: '#fff699',
        targetId: target.id,
      });
      return;
    }

    // 2. Check Aura Shield item
    if (target.hasShield) {
      target.hasShield = false;
      target.vx += dirX * 220;
      target.vy += dirY * 220;
      target.invulnTimer = 0.22;
      this.pushEvent({ type: 'shieldBreak', x: target.x, y: target.y, color: '#66d9ff' });
      return;
    }

    // 3. Check standard Guard
    if (target.guardActive) {
      target.guardEnergy = Math.max(0, target.guardEnergy - (0.28 + power * 0.35));
      target.guardRegenDelay = Math.max(target.guardRegenDelay, GUARD_REGEN_DELAY);
      target.vx += dirX * baseKnockback * 0.32;
      target.vy += dirY * baseKnockback * 0.32;
      target.damage += Math.round(dmg * 0.25);
      this.pushEvent({ type: 'guardHit', x: target.x, y: target.y, color: target.color.primary });
      if (target.guardEnergy <= 0.01) {
        target.guardActive = false;
        target.parryWindowTimer = 0;
        target.guardBrokenTimer = 1.6;
        target.guardRegenDelay = 0.8;
        target.stunTimer = 0.85;
        this.pushEvent({ type: 'guardBreak', x: target.x, y: target.y, color: target.color.primary });
      }
      return;
    }

    // 4. Direct Hit! Smash-style knockback scaling with target damage %
    target.damage += dmg;
    if (attacker) {
      attacker.damageDealt += dmg;
      target.lastHitBy = attacker.id;
      target.lastHitTime = this.matchTime;
    }

    const kbMultiplier = 1 + (target.damage / 95) * 1.35;
    const totalKb = baseKnockback * kbMultiplier;
    target.vx = dirX * totalKb;
    target.vy = dirY * totalKb;
    target.stunTimer = Math.max(target.stunTimer, isHeavy ? 0.32 : 0.17);
    target.chargeTime = 0;

    // Hitstop scales with hit intensity
    this.hitstopTimer = Math.max(this.hitstopTimer, isHeavy || target.damage >= 100 ? 0.068 : 0.032);

    this.pushEvent({
      type: 'hit',
      x: target.x,
      y: target.y,
      dirX,
      dirY,
      dmg,
      heavy: isHeavy || totalKb > 900,
      color: attacker ? attacker.color.primary : '#ffffff',
      targetId: target.id,
      attackerId: attacker ? attacker.id : null,
    });
  }

  _resolvePlayerCollision(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = hypot(dx, dy);
    const minD = a.r + b.r;
    if (dist >= minD || dist < 0.001) return;

    const nx = dx / dist;
    const ny = dy / dist;
    const overlap = minD - dist;
    a.x -= nx * overlap * 0.5;
    a.y -= ny * overlap * 0.5;
    b.x += nx * overlap * 0.5;
    b.y += ny * overlap * 0.5;

    // Elastic impulse + dash ram bonus
    const rvx = b.vx - a.vx;
    const rvy = b.vy - a.vy;
    const velAlongNormal = rvx * nx + rvy * ny;
    if (velAlongNormal < 0) {
      const restitution = 0.85;
      const imp = -(1 + restitution) * velAlongNormal * 0.5;
      a.vx -= nx * imp;
      a.vy -= ny * imp;
      b.vx += nx * imp;
      b.vy += ny * imp;

      // Dash ram mini-knockback if one player is dashing
      if (a.dashTimer > 0 && b.dashTimer <= 0 && b.invulnTimer <= 0) {
        b.vx += nx * 280;
        b.vy += ny * 280;
        b.damage += 5;
        b.lastHitBy = a.id;
        b.lastHitTime = this.matchTime;
      } else if (b.dashTimer > 0 && a.dashTimer <= 0 && a.invulnTimer <= 0) {
        a.vx -= nx * 280;
        a.vy -= ny * 280;
        a.damage += 5;
        a.lastHitBy = b.id;
        a.lastHitTime = this.matchTime;
      }
    }
  }

  _spawnItem() {
    // Find a random point safely inside the expanded stage
    for (let tries = 0; tries < 24; tries++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = (70 + Math.random() * 310) * this.shrinkFactor;
      const x = CX + Math.cos(ang) * rad;
      const y = CY + Math.sin(ang) * rad;
      // Avoid center core on ice stage
      if (this.stageId === 'ice' && hypot(x - CX, y - CY) < 100) continue;
      if (this.isOnStage(x, y, -40)) {
        const type = ITEM_TYPES[Math.floor(Math.random() * ITEM_TYPES.length)];
        this.items.push({
          id: this.nextEntityId++,
          type,
          x,
          y,
          r: 19,
          ttl: 16,
          spawnAnim: 0.4,
        });
        this.pushEvent({ type: 'itemSpawn', x, y, itemType: type });
        return;
      }
    }
  }

  _updateItems(alivePlayers) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      it.ttl -= DT;
      if (it.spawnAnim > 0) it.spawnAnim = Math.max(0, it.spawnAnim - DT);
      if (it.ttl <= 0 || !this.isOnStage(it.x, it.y, -10)) {
        this.items.splice(i, 1);
        continue;
      }

      for (const p of alivePlayers) {
        if (hypot(p.x - it.x, p.y - it.y) <= p.r + it.r) {
          this._pickupItem(p, it);
          this.items.splice(i, 1);
          break;
        }
      }
    }
  }

  _pickupItem(p, item) {
    this.pushEvent({
      type: 'itemPickup',
      x: item.x,
      y: item.y,
      itemType: item.type,
      playerId: p.id,
      color: p.color.primary,
    });

    if (item.type === 'overdrive') {
      p.overdriveTimer = 7.0;
    } else if (RANGED_WEAPONS.has(item.type)) {
      p.heldWeapon = item.type;
    } else if (item.type === 'shield') {
      p.hasShield = true;
    } else if (item.type === 'repair') {
      p.damage = Math.max(0, p.damage - 40);
    } else if (item.type === 'shockwave') {
      // Immediate radial blast around player!
      const radius = 285;
      this.pushEvent({ type: 'shockwave', x: p.x, y: p.y, radius, color: p.color.primary });
      for (const other of this.players.values()) {
        if (other.id === p.id || !other.alive || other.invulnTimer > 0) continue;
        const dx = other.x - p.x;
        const dy = other.y - p.y;
        const dist = hypot(dx, dy);
        if (dist < radius && dist > 0.01) {
          this._applyHit(p, other, 18, 720, dx / dist, dy / dist, true, 0.85);
        }
      }
    }
  }

  _updateProjectiles(alivePlayers) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const proj = this.projectiles[i];
      proj.ttl -= DT;

      if (proj.type === 'bomb') {
        proj.x += proj.vx * DT;
        proj.y += proj.vy * DT;
        proj.vx *= 0.992;
        proj.vy *= 0.992;

        let explode = proj.ttl <= 0;
        if (!explode) {
          for (const p of alivePlayers) {
            if (p.id === proj.ownerId && proj.ttl > 1.75) continue;
            if (hypot(p.x - proj.x, p.y - proj.y) <= p.r + proj.r) {
              explode = true;
              break;
            }
          }
        }
        if (explode) {
          this._explodeBomb(proj);
          this.projectiles.splice(i, 1);
        }
        continue;
      }

      if (proj.type === 'bolt') {
        proj.x += proj.vx * DT;
        proj.y += proj.vy * DT;

        let remove = proj.ttl <= 0 || proj.x < -120 || proj.x > ARENA_W + 120 || proj.y < -120 || proj.y > ARENA_H + 120;
        if (!remove) {
          const owner = this.players.get(proj.ownerId) || null;
          for (const p of alivePlayers) {
            if (p.id === proj.ownerId || p.invulnTimer > 0) continue;
            if (hypot(p.x - proj.x, p.y - proj.y) <= p.r + proj.r) {
              const sp = hypot(proj.vx, proj.vy) || 1;
              this._applyHit(owner, p, 14, 520, proj.vx / sp, proj.vy / sp, false, 0.55);
              remove = true;
              break;
            }
          }
        }
        if (remove) {
          this.projectiles.splice(i, 1);
        }
        continue;
      }

      if (proj.type === 'boomerang') {
        proj.age = (proj.age || 0) + DT;
        const owner = this.players.get(proj.ownerId) || null;

        if (!proj.returning) {
          proj.vx *= 0.955;
          proj.vy *= 0.955;
          if (proj.age >= 0.55) {
            proj.returning = true;
          }
        } else if (owner && owner.alive) {
          const dx = owner.x - proj.x;
          const dy = owner.y - proj.y;
          const dist = hypot(dx, dy);
          if (dist <= owner.r + proj.r + 8) {
            // Caught back by thrower (already consumed, simply vanishes)
            this.projectiles.splice(i, 1);
            continue;
          }
          if (dist > 0.01) {
            const accel = 1850;
            proj.vx += (dx / dist) * accel * DT;
            proj.vy += (dy / dist) * accel * DT;
            const sp = hypot(proj.vx, proj.vy);
            if (sp > 920) {
              proj.vx = (proj.vx / sp) * 920;
              proj.vy = (proj.vy / sp) * 920;
            }
          }
        }

        proj.x += proj.vx * DT;
        proj.y += proj.vy * DT;

        if (proj.hitTimers) {
          for (const [pid, rem] of proj.hitTimers.entries()) {
            if (rem - DT <= 0) proj.hitTimers.delete(pid);
            else proj.hitTimers.set(pid, rem - DT);
          }
        }

        for (const p of alivePlayers) {
          if (p.id === proj.ownerId || p.invulnTimer > 0) continue;
          if (proj.hitTimers?.has(p.id)) continue;
          if (hypot(p.x - proj.x, p.y - proj.y) <= p.r + proj.r) {
            const sp = hypot(proj.vx, proj.vy) || 1;
            this._applyHit(owner, p, 17, 560, proj.vx / sp, proj.vy / sp, true, 0.7);
            proj.hitTimers?.set(p.id, 0.38);
          }
        }

        if (proj.ttl <= 0) {
          this.projectiles.splice(i, 1);
        }
      }
    }
  }

  _explodeBomb(proj) {
    const radius = 195;
    const owner = this.players.get(proj.ownerId) || null;
    this.pushEvent({ type: 'explosion', x: proj.x, y: proj.y, radius, color: proj.color });
    for (const p of this.players.values()) {
      if (!p.alive || p.invulnTimer > 0) continue;
      const dx = p.x - proj.x;
      const dy = p.y - proj.y;
      const dist = hypot(dx, dy);
      if (dist <= radius + p.r) {
        const nx = dist > 0.01 ? dx / dist : 1;
        const ny = dist > 0.01 ? dy / dist : 0;
        const falloff = 1 - clamp(dist / (radius + p.r), 0, 0.7);
        const attacker = p.id === proj.ownerId ? null : owner;
        this._applyHit(attacker, p, Math.round(28 * falloff), 820 * falloff, nx, ny, true, 0.9);
      }
    }
  }

  _ringOutPlayer(p) {
    p.alive = false;
    p.stocks = Math.max(0, p.stocks - 1);
    p.chargeTime = 0;
    p.guardActive = false;
    p.parryWindowTimer = 0;
    p.guardCooldown = 0;
    p.parryCooldown = 0;
    p.guardRegenDelay = 0;
    p.heldWeapon = null;
    p.hasShield = false;
    p.overdriveTimer = 0;

    // Credit KO if recently hit (within 5 seconds)
    let killer = null;
    if (p.lastHitBy && this.matchTime - p.lastHitTime <= 5.0) {
      killer = this.players.get(p.lastHitBy);
      if (killer && killer.id !== p.id) {
        killer.kos++;
      }
    }

    this.hitstopTimer = Math.max(this.hitstopTimer, 0.08);
    this.pushEvent({
      type: 'ko',
      playerId: p.id,
      playerName: p.name,
      killerId: killer ? killer.id : null,
      killerName: killer ? killer.name : null,
      x: p.x,
      y: p.y,
      color: p.color.primary,
      stocksLeft: p.stocks,
    });

    if (p.stocks > 0) {
      p.respawnTimer = 1.6;
    } else {
      p.eliminatedAt = this.matchTime;
      this.placements.unshift(p.id);
    }
  }

  _respawnPlayer(p) {
    const stage = STAGES[this.stageId];
    const others = [...this.players.values()].filter((o) => o.id !== p.id && o.alive);

    const isSafePoint = (x, y) => {
      if (!this.isOnStage(x, y, -(p.r + 14))) return false;
      if (stage.pulseCore) {
        if (hypot(x - stage.pulseCore.x, y - stage.pulseCore.y) < stage.pulseCore.r + p.r + 24) {
          return false;
        }
      }
      for (const b of stage.bumpers) {
        if (hypot(x - b.x, y - b.y) < b.r + p.r + 18) return false;
      }
      for (const pad of stage.boostPads) {
        if (hypot(x - pad.x, y - pad.y) < pad.r + p.r + 12) return false;
      }
      return true;
    };

    // Sample candidate points on concentric rings scaled by shrinkFactor and
    // choose the one maximizing clearance from living players.
    const radii = this.stageId === 'ice'
      ? [120, 185, 250].map((r) => Math.max(108, r * this.shrinkFactor))
      : [60, 130, 210].map((r) => r * this.shrinkFactor);
    const angleOffset = Math.random() * Math.PI * 2;
    let bestX = null;
    let bestY = null;
    let bestScore = -Infinity;

    for (const rad of radii) {
      const steps = 12;
      for (let i = 0; i < steps; i++) {
        const ang = angleOffset + (i * Math.PI * 2) / steps;
        const cx = CX + Math.cos(ang) * rad;
        const cy = CY + Math.sin(ang) * rad;
        if (!isSafePoint(cx, cy)) continue;

        let minEnemyDist = 300;
        for (const o of others) {
          const d = hypot(cx - o.x, cy - o.y);
          if (d < minEnemyDist) minEnemyDist = d;
        }
        // Prefer spots well clear of other players, with mild preference toward center
        const score = minEnemyDist - rad * 0.15;
        if (score > bestScore) {
          bestScore = score;
          bestX = cx;
          bestY = cy;
        }
      }
    }

    if (bestX === null) {
      const ang = Math.random() * Math.PI * 2;
      const rad = this.stageId === 'ice' ? 120 : 60;
      bestX = CX + Math.cos(ang) * rad;
      bestY = CY + Math.sin(ang) * rad;
    }

    p.x = bestX;
    p.y = bestY;
    p.vx = 0;
    p.vy = 0;
    p.angle = Math.atan2(CY - p.y, CX - p.x);
    p.damage = 0;
    p.alive = true;
    p.invulnTimer = 2.0;
    p.stunTimer = 0;
    p.guardEnergy = 1.0;
    p.parryWindowTimer = 0;
    p.guardCooldown = 0;
    p.parryCooldown = 0;
    p.guardRegenDelay = 0;
    p.guardBrokenTimer = 0;
    p.lastHitBy = null;
    this.pushEvent({ type: 'respawn', playerId: p.id, x: p.x, y: p.y, color: p.color.primary });
  }

  _checkWinCondition() {
    const contenders = [...this.players.values()].filter((p) => p.stocks > 0);
    if (contenders.length <= 1) {
      this.phase = 'result';
      this.winnerIds = contenders.map((p) => p.id);
      const ordered = [
        ...contenders.map((p) => p.id),
        ...this.placements.filter((id) => !this.winnerIds.includes(id)),
      ];
      this.placements = ordered;
      this.pushEvent({
        type: 'gameOver',
        winnerIds: this.winnerIds,
        placements: this.placements,
      });
    }
  }

  _updateBotAI(bot) {
    bot.ai.decisionTimer -= DT;
    if (bot.ai.guardHoldTimer > 0) bot.ai.guardHoldTimer = Math.max(0, bot.ai.guardHoldTimer - DT);
    if (bot.ai.evadeCooldown > 0) bot.ai.evadeCooldown = Math.max(0, bot.ai.evadeCooldown - DT);
    if (bot.ai.punishTimer > 0) bot.ai.punishTimer = Math.max(0, bot.ai.punishTimer - DT);

    const inp = bot.input;
    inp.dash = false;
    inp.guard = false;
    inp.aimAngle = null;

    // 1. Stage-shape-aware edge recovery priority (early outward-velocity intercept!)
    const toCenterX = CX - bot.x;
    const toCenterY = CY - bot.y;
    const distToCenter = hypot(toCenterX, toCenterY) || 1;
    const centerDirX = toCenterX / distToCenter;
    const centerDirY = toCenterY / distToCenter;
    const outwardVel = bot.vx * -centerDirX + bot.vy * -centerDirY;
    const lookaheadSafe = this.isOnStage(bot.x + bot.vx * 0.34, bot.y + bot.vy * 0.34, -30);
    const innerSafe = this.isOnStage(bot.x, bot.y, -48);
    const nearEdge = !lookaheadSafe || !innerSafe;

    if (nearEdge) {
      inp.mx = centerDirX;
      inp.my = centerDirY;
      inp.atk = false;
      bot.ai.guardHoldTimer = 0;
      const offInner = !this.isOnStage(bot.x, bot.y, -22);
      if ((outwardVel > 140 || offInner) && bot.dashCooldown <= 0) {
        inp.dash = true;
      }
      return;
    }

    // 1.5. Avoid Ice Reactor pulse core blast when warning is high
    const stage = STAGES[this.stageId];
    if (stage.pulseCore && this.pulseWarning > 0.35) {
      const dxC = bot.x - stage.pulseCore.x;
      const dyC = bot.y - stage.pulseCore.y;
      const distC = hypot(dxC, dyC) || 1;
      if (distC < stage.pulseCore.radius + 14) {
        const outX = dxC / distC;
        const outY = dyC / distC;
        if (this.isOnStage(bot.x + outX * 95, bot.y + outY * 95, -42)) {
          inp.mx = outX;
          inp.my = outY;
          inp.atk = false;
          if (this.pulseWarning > 0.7 && bot.dashCooldown <= 0) {
            inp.dash = true;
          }
          return;
        }
      }
    }

    // 2. Find nearest opponent and nearest valuable item
    let nearestEnemy = null;
    let enemyDist = Infinity;
    for (const other of this.players.values()) {
      if (other.id === bot.id || !other.alive) continue;
      const d = hypot(other.x - bot.x, other.y - bot.y);
      if (d < enemyDist) {
        enemyDist = d;
        nearestEnemy = other;
      }
    }

    let nearestItem = null;
    let itemDist = Infinity;
    for (const it of this.items) {
      if (bot.heldWeapon && RANGED_WEAPONS.has(it.type)) continue;
      const d = hypot(it.x - bot.x, it.y - bot.y);
      if (d < itemDist) {
        itemDist = d;
        nearestItem = it;
      }
    }

    // 3. Continue holding guard cleanly while guardHoldTimer is active
    //    (drops immediately to counter-attack if opponent got stunned/parried or finished swinging!)
    if (bot.ai.guardHoldTimer > 0 && bot.guardActive && bot.guardEnergy > 0.14) {
      const enemyStunned = nearestEnemy && nearestEnemy.stunTimer > 0.14 && enemyDist < 170;
      const enemyJustWhiffed = nearestEnemy && nearestEnemy.attackCooldown > 0.14 && nearestEnemy.chargeTime <= 0;
      if (enemyStunned || enemyJustWhiffed) {
        bot.ai.guardHoldTimer = 0;
        bot.ai.punishTimer = 0.65;
      } else {
        // Keep holding guard if enemy is still holding a threatening charge right in front of us
        if (nearestEnemy && nearestEnemy.chargeTime > 0.15 && enemyDist < 145 && bot.guardEnergy > 0.30) {
          bot.ai.guardHoldTimer = Math.max(bot.ai.guardHoldTimer, 0.16);
        }
        inp.guard = true;
        inp.atk = false;
        inp.mx = 0;
        inp.my = 0;
        return;
      }
    }

    // 4. React to incoming enemy projectiles (deflect / dodge / guard)
    for (const proj of this.projectiles) {
      if (proj.ownerId === bot.id) continue;
      const toBotX = bot.x - proj.x;
      const toBotY = bot.y - proj.y;
      const distP = hypot(toBotX, toBotY);
      if (distP > 205 || distP < 0.01) continue;
      const pSpeed = hypot(proj.vx, proj.vy);
      if (pSpeed < 60) continue;
      const approachDot = (toBotX * proj.vx + toBotY * proj.vy) / (distP * pSpeed);
      if (approachDot < 0.55) continue;

      if (distP < 95 && !bot.heldWeapon && bot.attackCooldown <= 0 && bot.chargeTime <= 0) {
        inp.aimAngle = Math.atan2(proj.y - bot.y, proj.x - bot.x);
        inp.mx = (proj.x - bot.x) / distP;
        inp.my = (proj.y - bot.y) / distP;
        inp.atk = !bot.attackHold;
        return;
      }
      if (bot.dashCooldown <= 0) {
        const perpX = -proj.vy / pSpeed;
        const perpY = proj.vx / pSpeed;
        const side = this.isOnStage(bot.x + perpX * 130, bot.y + perpY * 130, -45) ? 1 : -1;
        inp.mx = perpX * side;
        inp.my = perpY * side;
        inp.atk = false;
        inp.dash = true;
        return;
      }
      if (bot.guardCooldown <= 0 && bot.guardEnergy >= 0.35 && bot.guardBrokenTimer <= 0 && bot.chargeTime <= 0) {
        bot.ai.guardHoldTimer = 0.28;
        inp.guard = true;
        inp.atk = false;
        inp.mx = 0;
        inp.my = 0;
        return;
      }
    }

    // Update strafe & next attack charge ONLY when not currently mid-charge!
    if (bot.ai.decisionTimer <= 0) {
      bot.ai.decisionTimer = 0.32 + Math.random() * 0.32;
      if (Math.random() < 0.45) bot.ai.strafeDir *= -1;
      if (bot.chargeTime <= 0) {
        const enemyNearEdge = nearestEnemy && !this.isOnStage(nearestEnemy.x, nearestEnemy.y, -110);
        const finishMode =
          nearestEnemy &&
          (nearestEnemy.damage >= 55 || enemyNearEdge || nearestEnemy.stunTimer > 0.12 || bot.ai.punishTimer > 0);
        if (nearestEnemy && nearestEnemy.guardActive) {
          // Charge a heavy guard-breaking smash!
          bot.ai.wantCharge = 0.58 + Math.random() * 0.3;
        } else if (finishMode) {
          // Real heavy smash to KO!
          bot.ai.wantCharge = 0.42 + Math.random() * 0.38;
        } else {
          const r = Math.random();
          if (r < 0.25) bot.ai.wantCharge = 0.14 + Math.random() * 0.10; // crisp light-mid
          else if (r < 0.78) bot.ai.wantCharge = 0.28 + Math.random() * 0.24; // solid mid smash
          else bot.ai.wantCharge = 0.56 + Math.random() * 0.32; // heavy smash
        }
      }
    }

    // 5. Go for nearby item if safe and closer than fighting
    if (nearestItem && itemDist < 360 && bot.chargeTime <= 0 && (!nearestEnemy || (enemyDist > 160 && itemDist < enemyDist * 0.85))) {
      const dxI = nearestItem.x - bot.x;
      const dyI = nearestItem.y - bot.y;
      const dI = hypot(dxI, dyI) || 1;
      inp.mx = dxI / dI;
      inp.my = dyI / dI;
      inp.atk = false;
      if (itemDist > 180 && bot.dashCooldown <= 0 && Math.random() < 0.04) {
        inp.dash = true;
      }
      return;
    }

    if (!nearestEnemy) {
      inp.mx = 0;
      inp.my = 0;
      inp.atk = false;
      return;
    }

    const dx = nearestEnemy.x - bot.x;
    const dy = nearestEnemy.y - bot.y;
    const d = enemyDist || 1;
    const nx = dx / d;
    const ny = dy / d;
    const angleEnemyToBot = Math.atan2(bot.y - nearestEnemy.y, bot.x - nearestEnemy.x);
    const enemyFacingBot = Math.abs(angleDiff(angleEnemyToBot, nearestEnemy.angle)) < 1.25;

    // 6. Active Threat Defense: NEVER walk uncharged into a charging opponent's smash!
    const enemyChargingNear =
      enemyFacingBot &&
      nearestEnemy.chargeTime > 0.08 &&
      d < 172;
    const enemyAttackingNear =
      enemyFacingBot &&
      d < 148 &&
      (nearestEnemy.chargeTime > 0.05 || nearestEnemy.attackAnimTimer > 0.06);
    const enemyAimingWeapon =
      enemyFacingBot &&
      Boolean(nearestEnemy.heldWeapon) &&
      d < (nearestEnemy.heldWeapon === 'railgun' ? 620 : 340) &&
      nearestEnemy.attackHold;

    const losingChargeRace = bot.chargeTime + 0.08 < nearestEnemy.chargeTime;
    const enemyThreatensQuick = enemyAttackingNear && (bot.chargeTime < 0.25 || nearestEnemy.attackAnimTimer > 0.04);

    if (enemyThreatensQuick || (enemyChargingNear && losingChargeRace) || enemyAimingWeapon) {
      const canDashEvade = bot.dashCooldown <= 0;
      const canGuardNow =
        bot.chargeTime <= 0 &&
        bot.guardCooldown <= 0 &&
        bot.guardBrokenTimer <= 0 &&
        bot.guardEnergy >= 0.35;

      // Inside danger zone (< 148px) or weapon aim: actively dash behind / guard-parry!
      if ((d < 148 || enemyAimingWeapon) && bot.ai.evadeCooldown <= 0) {
        const highThreat = nearestEnemy.chargeTime >= 0.16 || bot.damage >= 60 || enemyAimingWeapon;
        const reactProb = highThreat ? 0.55 : 0.28;
        if (Math.random() < reactProb) {
          // Prefer i-frame flank-dash behind the slow-moving charger, or timed guard/parry!
          const preferDash = canDashEvade && (!canGuardNow || enemyAimingWeapon || bot.chargeTime > 0 || Math.random() < 0.58);
          if (preferDash) {
            // Dash around/behind the opponent's facing cone, staying safely on stage
            const sideA_x = -ny * bot.ai.strafeDir + nx * 0.35;
            const sideA_y = nx * bot.ai.strafeDir + ny * 0.35;
            const sideB_x = ny * bot.ai.strafeDir + nx * 0.35;
            const sideB_y = -nx * bot.ai.strafeDir + ny * 0.35;
            const backX = -nx * 0.75 + centerDirX * 0.35;
            const backY = -ny * 0.75 + centerDirY * 0.35;
            let fx = backX;
            let fy = backY;
            if (this.isOnStage(bot.x + sideA_x * 150, bot.y + sideA_y * 150, -45)) {
              fx = sideA_x;
              fy = sideA_y;
            } else if (this.isOnStage(bot.x + sideB_x * 150, bot.y + sideB_y * 150, -45)) {
              fx = sideB_x;
              fy = sideB_y;
            }
            const fm = hypot(fx, fy) || 1;
            inp.mx = fx / fm;
            inp.my = fy / fm;
            inp.atk = false;
            inp.dash = true;
            bot.ai.evadeCooldown = 0.42 + Math.random() * 0.28;
            bot.ai.punishTimer = 0.65;
            return;
          }
          if (canGuardNow) {
            bot.ai.guardHoldTimer = 0.30 + Math.random() * 0.14;
            bot.ai.evadeCooldown = 0.45 + Math.random() * 0.25;
            bot.ai.punishTimer = 0.55;
            inp.guard = true;
            inp.atk = false;
            inp.mx = 0;
            inp.my = 0;
            return;
          }
        }
      }

      // If opponent is charging right in front of us and we didn't dash/guard yet:
      // NEVER feed them an uncharged poke! Circle out of their cone at full speed to flank or bait a whiff!
      if (enemyChargingNear && d < 168 && bot.chargeTime < 0.28) {
        const pullOut = d < 142 ? -0.78 : -0.25;
        const orbX = nx * pullOut - ny * 0.82 * bot.ai.strafeDir + centerDirX * 0.25;
        const orbY = ny * pullOut + nx * 0.82 * bot.ai.strafeDir + centerDirY * 0.25;
        const om = hypot(orbX, orbY) || 1;
        inp.mx = orbX / om;
        inp.my = orbY / om;
        inp.atk = false;
        inp.aimAngle = Math.atan2(dy, dx);
        return;
      }
    }

    // 7. Fire held single-use ranged weapon with accurate target leading!
    if (bot.heldWeapon) {
      const fireDist = bot.heldWeapon === 'railgun' ? 860 : 520;
      if (d < fireDist && bot.attackCooldown <= 0) {
        const leadT = bot.heldWeapon === 'railgun'
          ? 0.03
          : clamp(d / 820, 0.06, 0.38);
        const aimX = nearestEnemy.x + nearestEnemy.vx * leadT;
        const aimY = nearestEnemy.y + nearestEnemy.vy * leadT;
        inp.aimAngle = Math.atan2(aimY - bot.y, aimX - bot.x);
        inp.mx = nx * 0.2 - ny * 0.75 * bot.ai.strafeDir;
        inp.my = ny * 0.2 + nx * 0.75 * bot.ai.strafeDir;
        inp.atk = !bot.attackHold;
        return;
      }
    }

    // 8. Smart footsies, positioning & charged smash combat
    inp.aimAngle = Math.atan2(dy, dx);

    // During our own post-attack recovery, kite/strafe at safe range instead of hugging enemy face!
    if (bot.attackCooldown > 0.06 && bot.chargeTime <= 0 && d < 150) {
      const kiteX = -nx * 0.65 - ny * 0.65 * bot.ai.strafeDir + centerDirX * 0.2;
      const kiteY = -ny * 0.65 + nx * 0.65 * bot.ai.strafeDir + centerDirY * 0.2;
      const km = hypot(kiteX, kiteY) || 1;
      inp.mx = kiteX / km;
      inp.my = kiteY / km;
      inp.atk = false;
      return;
    }

    // Already charging a smash: keep closing in smoothly & release at full charged reach!
    if (bot.chargeTime > 0) {
      inp.mx = nx * 0.88 - ny * 0.2 * bot.ai.strafeDir;
      inp.my = ny * 0.88 + nx * 0.2 * bot.ai.strafeDir;
      const chargeRatio = clamp((bot.chargeTime - 0.12) / 0.95, 0, 1);
      const curRange = 74 + chargeRatio * 34;
      const readyToHit = d <= curRange + 26;
      const reachedTargetCharge = bot.chargeTime >= bot.ai.wantCharge;
      const canOutrange = bot.chargeTime >= 0.35 && d <= curRange + 18 && !enemyFacingBot;
      if ((reachedTargetCharge && (readyToHit || bot.chargeTime >= 0.95)) || canOutrange) {
        inp.atk = false; // Release full charged smash!
      } else if (d > 240) {
        inp.atk = false; // Target escaped far away
      } else {
        inp.atk = true; // Keep charging!
      }
      return;
    }

    // Pre-charge from mid-range (<= 158px) when we have initiative so our smash arrives with full range & power!
    const engageRange = (!enemyChargingNear || !enemyFacingBot) ? 158 : 122;
    if (d > engageRange) {
      // Approach while favoring center-side positioning (pushes opponent toward the cliff!)
      const centerBias = bot.damage >= 70 ? 0.24 : 0.12;
      const weave = d > 240 ? 0.18 : 0.32;
      const mx = nx * 0.9 - ny * weave * bot.ai.strafeDir + centerDirX * centerBias;
      const my = ny * 0.9 + nx * weave * bot.ai.strafeDir + centerDirY * centerBias;
      const mm = hypot(mx, my) || 1;
      inp.mx = mx / mm;
      inp.my = my / mm;
      inp.atk = false;

      // Aggressive dash-in to punish or close distance!
      const dashChance = bot.ai.punishTimer > 0 ? 0.24 : 0.055;
      if (
        d > 175 &&
        d < 500 &&
        bot.dashCooldown <= 0 &&
        this.isOnStage(bot.x + nx * 165, bot.y + ny * 165, -45) &&
        Math.random() < dashChance
      ) {
        inp.dash = true;
      }
    } else {
      // Strike range: commit to a real charged smash while angling toward enemy
      inp.mx = nx * 0.55 - ny * 0.45 * bot.ai.strafeDir;
      inp.my = ny * 0.55 + nx * 0.45 * bot.ai.strafeDir;
      if (bot.attackCooldown <= 0) {
        inp.atk = true;
      }
    }
  }

  getLobbyState() {
    return {
      type: 'lobby',
      phase: this.phase,
      hostId: this.hostId,
      maxPlayers: MAX_PLAYERS,
      stageId: this.stageId,
      stocks: this.stockSetting,
      itemsEnabled: this.itemsEnabled,
      stages: Object.values(STAGES).map((s) => ({
        id: s.id,
        name: s.name,
        subtitle: s.subtitle,
      })),
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        slot: p.slot,
        isBot: p.isBot,
        ready: p.ready,
        color: p.color,
        isHost: p.id === this.hostId,
      })),
    };
  }

  getSnapshot() {
    const events = this.events;
    this.events = [];

    return {
      type: 'state',
      t: this.tick,
      phase: this.phase,
      hostId: this.hostId,
      stageId: this.stageId,
      matchTime: Math.round(this.matchTime * 10) / 10,
      countdown: Math.max(0, Math.ceil(this.countdownTimer)),
      shrink: Math.round(this.shrinkFactor * 1000) / 1000,
      suddenDeath: this.suddenDeath,
      pulseWarning: Math.round(this.pulseWarning * 100) / 100,
      winnerIds: this.winnerIds,
      placements: this.placements,
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        slot: p.slot,
        isBot: p.isBot,
        color: p.color,
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        vx: Math.round(p.vx),
        vy: Math.round(p.vy),
        a: Math.round(p.angle * 100) / 100,
        stocks: p.stocks,
        dmg: Math.round(p.damage),
        alive: p.alive,
        respawn: Math.round(p.respawnTimer * 10) / 10,
        invuln: p.invulnTimer > 0,
        stun: p.stunTimer > 0,
        charge: Math.round(p.chargeTime * 100) / 100,
        dash: p.dashTimer > 0,
        dashCd: Math.round(p.dashCooldown * 100) / 100,
        guard: p.guardActive,
        parry: p.guardActive && p.parryWindowTimer > 0,
        guardE: Math.round(p.guardEnergy * 100) / 100,
        guardCd: Math.round(p.guardCooldown * 100) / 100,
        guardBroken: p.guardBrokenTimer > 0,
        overdrive: p.overdriveTimer > 0,
        shield: p.hasShield,
        bomb: p.heldWeapon === 'bomb',
        weapon: p.heldWeapon,
        kos: p.kos,
        dmgDealt: Math.round(p.damageDealt),
      })),
      items: this.items.map((it) => ({
        id: it.id,
        type: it.type,
        x: Math.round(it.x),
        y: Math.round(it.y),
        ttl: Math.round(it.ttl * 10) / 10,
      })),
      projectiles: this.projectiles.map((pr) => ({
        id: pr.id,
        type: pr.type,
        x: Math.round(pr.x),
        y: Math.round(pr.y),
        vx: Math.round(pr.vx),
        vy: Math.round(pr.vy),
        color: pr.color,
        ttl: Math.round(pr.ttl * 10) / 10,
      })),
      events,
    };
  }
}
