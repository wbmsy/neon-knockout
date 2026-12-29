/**
 * NEON KNOCKOUT - Authoritative 60Hz 2D Arena Knockback Game Engine
 * Supports 2-10 players (humans + optional CPU bots), 3 unique arenas,
 * charge smash, dash with i-frames, timed parry/reflect, items, sudden death.
 */

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const ARENA_W = 1200;
export const ARENA_H = 800;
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
    subtitle: 'スタンダード円形アリーナ・4隅バンパー',
    friction: 0.87,
    baseRadius: 345,
    minRadius: 175,
    bumpers: [
      { x: CX - 190, y: CY - 155, r: 24, power: 540 },
      { x: CX + 190, y: CY - 155, r: 24, power: 540 },
      { x: CX - 190, y: CY + 155, r: 24, power: 540 },
      { x: CX + 190, y: CY + 155, r: 24, power: 540 },
    ],
    boostPads: [],
    pulseCore: null,
  },
  cross: {
    id: 'cross',
    name: 'CYBER CROSS',
    subtitle: '十字型ステージ・四隅の奈落＆ブースト床',
    friction: 0.875,
    armHalfW: 165,
    armHalfL: 355,
    bumpers: [],
    boostPads: [
      { x: CX - 235, y: CY, r: 34, dx: 1, dy: 0, power: 760 },
      { x: CX + 235, y: CY, r: 34, dx: -1, dy: 0, power: 760 },
      { x: CX, y: CY - 235, r: 34, dx: 0, dy: 1, power: 760 },
      { x: CX, y: CY + 235, r: 34, dx: 0, dy: -1, power: 760 },
    ],
    pulseCore: null,
  },
  ice: {
    id: 'ice',
    name: 'ICE REACTOR',
    subtitle: '氷の八角形・低摩擦＆中央パルスコア',
    friction: 0.945,
    baseRadius: 350,
    minRadius: 195,
    bumpers: [],
    boostPads: [],
    pulseCore: { x: CX, y: CY, r: 42, interval: 6.5, power: 680, radius: 220 },
  },
};

// 10 spawn offsets safely inside all 3 stages (ring, cross, ice),
// clear of bumpers, boost pads, and the ice reactor core.
export const SPAWN_OFFSETS = [
  { x: -108, y: -108, angle: Math.atan2(108, 108) },
  { x: 108, y: 108, angle: Math.atan2(-108, -108) },
  { x: 108, y: -108, angle: Math.atan2(108, -108) },
  { x: -108, y: 108, angle: Math.atan2(-108, 108) },
  { x: -250, y: -90, angle: Math.atan2(90, 250) },
  { x: 250, y: 90, angle: Math.atan2(-90, -250) },
  { x: 250, y: -90, angle: Math.atan2(90, -250) },
  { x: -250, y: 90, angle: Math.atan2(-90, 250) },
  { x: -90, y: -255, angle: Math.atan2(255, 90) },
  { x: 90, y: 255, angle: Math.atan2(-255, -90) },
];

const ITEM_TYPES = ['overdrive', 'bomb', 'shield', 'shockwave', 'repair'];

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

      // Powerups / Held item
      overdriveTimer: 0,
      hasShield: false,
      hasBomb: false,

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
        wantCharge: 0,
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
      p.hasBomb = false;
      p.lastHitBy = null;
      p.lastHitTime = 0;
      p.kos = 0;
      p.damageDealt = 0;
      p.eliminatedAt = 0;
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
      const maxItems = Math.min(5, Math.max(3, Math.ceil(activeCount / 2)));
      this.itemSpawnTimer -= DT;
      if (this.itemSpawnTimer <= 0 && this.items.length < maxItems) {
        this._spawnItem();
        const baseDelay = activeCount >= 6 ? Math.max(2.2, 4.6 - (activeCount - 4) * 0.4) : 5.5;
        const jitter = activeCount >= 6 ? 1.5 : 3.5;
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
    // If holding a Plasma Bomb, throw it!
    if (attacker.hasBomb) {
      attacker.hasBomb = false;
      const speed = 560 + chargeTime * 220;
      const proj = {
        id: this.nextEntityId++,
        type: 'bomb',
        ownerId: attacker.id,
        color: attacker.color.primary,
        x: attacker.x + Math.cos(attacker.angle) * (attacker.r + 14),
        y: attacker.y + Math.sin(attacker.angle) * (attacker.r + 14),
        vx: Math.cos(attacker.angle) * speed,
        vy: Math.sin(attacker.angle) * speed,
        r: 14,
        ttl: 1.8,
      };
      this.projectiles.push(proj);
      attacker.attackCooldown = 0.25;
      this.pushEvent({ type: 'throwBomb', x: attacker.x, y: attacker.y, color: attacker.color.primary });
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

    // Deflect bombs in attack arc!
    for (const proj of this.projectiles) {
      const dx = proj.x - attacker.x;
      const dy = proj.y - attacker.y;
      const dist = hypot(dx, dy);
      if (dist <= range + proj.r) {
        const ang = Math.atan2(dy, dx);
        if (Math.abs(angleDiff(ang, attacker.angle)) <= coneHalfAngle) {
          proj.ownerId = attacker.id;
          proj.color = attacker.color.primary;
          const sp = Math.max(680, hypot(proj.vx, proj.vy) * 1.25);
          proj.vx = Math.cos(attacker.angle) * sp;
          proj.vy = Math.sin(attacker.angle) * sp;
          proj.ttl = Math.max(proj.ttl, 1.1);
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
    // Find a random point safely inside the stage
    for (let tries = 0; tries < 20; tries++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = (50 + Math.random() * 210) * this.shrinkFactor;
      const x = CX + Math.cos(ang) * rad;
      const y = CY + Math.sin(ang) * rad;
      // Avoid center core on ice stage
      if (this.stageId === 'ice' && hypot(x - CX, y - CY) < 85) continue;
      if (this.isOnStage(x, y, -35)) {
        const type = ITEM_TYPES[Math.floor(Math.random() * ITEM_TYPES.length)];
        this.items.push({
          id: this.nextEntityId++,
          type,
          x,
          y,
          r: 18,
          ttl: 14,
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
    } else if (item.type === 'bomb') {
      p.hasBomb = true;
    } else if (item.type === 'shield') {
      p.hasShield = true;
    } else if (item.type === 'repair') {
      p.damage = Math.max(0, p.damage - 40);
    } else if (item.type === 'shockwave') {
      // Immediate radial blast around player!
      const radius = 250;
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
      proj.x += proj.vx * DT;
      proj.y += proj.vy * DT;
      proj.vx *= 0.992;
      proj.vy *= 0.992;

      let explode = proj.ttl <= 0;
      if (!explode) {
        for (const p of alivePlayers) {
          if (p.id === proj.ownerId && proj.ttl > 1.55) continue;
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
    }
  }

  _explodeBomb(proj) {
    const radius = 175;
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
    p.hasBomb = false;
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
      ? [95, 135, 175].map((r) => Math.max(92, r * this.shrinkFactor))
      : [40, 95, 150].map((r) => r * this.shrinkFactor);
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
      const rad = this.stageId === 'ice' ? 95 : 40;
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
    const inp = bot.input;
    inp.dash = false;
    inp.guard = false;

    // 1. Edge recovery priority!
    const distFromCenter = hypot(bot.x - CX, bot.y - CY);
    const dangerDist = (this.stageId === 'cross' ? 240 : 255) * this.shrinkFactor;
    const nearEdge = !this.isOnStage(bot.x + bot.vx * 0.25, bot.y + bot.vy * 0.25, -24) || distFromCenter > dangerDist;

    if (nearEdge) {
      const toCenterX = CX - bot.x;
      const toCenterY = CY - bot.y;
      const d = hypot(toCenterX, toCenterY) || 1;
      inp.mx = toCenterX / d;
      inp.my = toCenterY / d;
      inp.atk = false;
      // Dash back inward if flying outward fast!
      const outwardVel = (bot.vx * -inp.mx + bot.vy * -inp.my);
      if (outwardVel > 240 && bot.dashCooldown <= 0) {
        inp.dash = true;
      }
      return;
    }

    // 2. Find nearest opponent or item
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
      const d = hypot(it.x - bot.x, it.y - bot.y);
      if (d < itemDist) {
        itemDist = d;
        nearestItem = it;
      }
    }

    if (bot.ai.decisionTimer <= 0) {
      bot.ai.decisionTimer = 0.25 + Math.random() * 0.35;
      if (Math.random() < 0.35) bot.ai.strafeDir *= -1;
      bot.ai.wantCharge = Math.random() < 0.35 ? 0.45 + Math.random() * 0.45 : 0.08;
    }

    // Go for nearby item
    if (nearestItem && itemDist < 220 && (!nearestEnemy || itemDist < enemyDist * 0.9)) {
      const dx = nearestItem.x - bot.x;
      const dy = nearestItem.y - bot.y;
      const d = hypot(dx, dy) || 1;
      inp.mx = dx / d;
      inp.my = dy / d;
      inp.atk = false;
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

    // Throw bomb if holding one
    if (bot.hasBomb && d < 320) {
      inp.mx = nx;
      inp.my = ny;
      inp.atk = !bot.attackHold;
      return;
    }

    // Defensive parry/guard if enemy is heavily charging nearby
    if (nearestEnemy.chargeTime > 0.35 && d < 120 && Math.random() < 0.25) {
      inp.guard = true;
      inp.atk = false;
      inp.mx = -nx * 0.5;
      inp.my = -ny * 0.5;
      return;
    }

    // Combat movement & attacking
    if (d > 115) {
      inp.mx = nx * 0.85 - ny * 0.35 * bot.ai.strafeDir;
      inp.my = ny * 0.85 + nx * 0.35 * bot.ai.strafeDir;
      inp.atk = false;
      if (d > 210 && d < 320 && bot.dashCooldown <= 0 && Math.random() < 0.03) {
        inp.dash = true;
      }
    } else {
      inp.mx = nx * 0.4 - ny * 0.6 * bot.ai.strafeDir;
      inp.my = ny * 0.4 + nx * 0.6 * bot.ai.strafeDir;
      if (bot.chargeTime >= bot.ai.wantCharge) {
        inp.atk = false; // Release!
      } else if (bot.attackCooldown <= 0) {
        inp.atk = true; // Start/continue charge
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
        bomb: p.hasBomb,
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
        color: pr.color,
        ttl: Math.round(pr.ttl * 10) / 10,
      })),
      events,
    };
  }
}
