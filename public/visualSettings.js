/**
 * Visual comfort / flicker-reduction settings manager for NEON KNOCKOUT.
 * Persists user preference in localStorage ('nk_reduce_flicker'), defaults to
 * OS `prefers-reduced-motion: reduce` when unset, toggles `.reduce-flicker` on
 * `document.documentElement`, and exposes helpers for calming canvas VFX.
 */

export const FLICKER_STORAGE_KEY = 'nk_reduce_flicker';
export const FLICKER_ROOT_CLASS = 'reduce-flicker';

export class VisualSettings {
  constructor({
    storageKey = FLICKER_STORAGE_KEY,
    rootClass = FLICKER_ROOT_CLASS,
  } = {}) {
    this.storageKey = storageKey;
    this.rootClass = rootClass;
    this._listeners = new Set();
    this._hasExplicitPref = false;
    this._reduceFlicker = this._loadInitialValue();

    this.applyDocumentClass();
    this._bindSystemPreference();
  }

  _readStorage() {
    try {
      return typeof localStorage !== 'undefined'
        ? localStorage.getItem(this.storageKey)
        : null;
    } catch {
      return null;
    }
  }

  _writeStorage(enabled) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.storageKey, enabled ? '1' : '0');
      }
    } catch {
      // Ignore storage errors (e.g., private browsing quota restrictions)
    }
  }

  _prefersReducedMotion() {
    try {
      return Boolean(
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
    } catch {
      return false;
    }
  }

  _loadInitialValue() {
    const saved = this._readStorage();
    if (saved === '1' || saved === 'true') {
      this._hasExplicitPref = true;
      return true;
    }
    if (saved === '0' || saved === 'false') {
      this._hasExplicitPref = true;
      return false;
    }
    this._hasExplicitPref = false;
    return this._prefersReducedMotion();
  }

  _bindSystemPreference() {
    try {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      const handler = (ev) => {
        if (this._hasExplicitPref) return;
        this.setReduceFlicker(Boolean(ev.matches), { persist: false });
      };
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', handler);
      } else if (typeof mq.addListener === 'function') {
        mq.addListener(handler);
      }
    } catch {
      // Ignore matchMedia listener incompatibilities
    }
  }

  get reduceFlicker() {
    return this._reduceFlicker;
  }

  setReduceFlicker(enabled, { persist = true } = {}) {
    const next = Boolean(enabled);
    if (persist) {
      this._hasExplicitPref = true;
      this._writeStorage(next);
    }
    const changed = next !== this._reduceFlicker;
    this._reduceFlicker = next;
    this.applyDocumentClass();
    if (changed) {
      for (const fn of this._listeners) {
        try { fn(this._reduceFlicker); } catch {}
      }
    }
    return this._reduceFlicker;
  }

  toggle() {
    return this.setReduceFlicker(!this._reduceFlicker, { persist: true });
  }

  onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  applyDocumentClass() {
    try {
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.classList.toggle(this.rootClass, this._reduceFlicker);
      }
    } catch {
      // Ignore in non-DOM environments
    }
  }

  // ================= CANVAS EFFECT HELPERS =================

  /** Disable full-screen flashes completely in reduce-flicker mode. */
  scaleFlash(alpha) {
    return this._reduceFlicker ? 0 : alpha;
  }

  /** Disable camera shake completely in reduce-flicker mode. */
  scaleShake(amount) {
    return this._reduceFlicker ? 0 : amount;
  }

  /** Cap particle bursts (~42% fewer bright particles) while keeping hit feedback clear. */
  scaleParticleCount(count) {
    if (!this._reduceFlicker) return count;
    if (count <= 0) return 0;
    return Math.max(1, Math.round(count * 0.58));
  }

  /** Soften harsh pure-white spark bursts into a gentler cool tint. */
  softenFlashColor(color) {
    if (!this._reduceFlicker) return color;
    if (typeof color === 'string' && color.toLowerCase() === '#ffffff') {
      return '#cfe6ff';
    }
    return color;
  }

  /** Soften neon shadowBlur intensity to reduce harsh glare. */
  scaleGlow(blur) {
    return this._reduceFlicker ? Math.round(blur * 0.42) : blur;
  }

  /** Soften effect opacity in reduce-flicker mode. */
  scaleAlpha(alpha, calmFactor = 0.72) {
    return this._reduceFlicker ? alpha * calmFactor : alpha;
  }

  /** Replace rapid sinusoidal oscillations with a steady value in reduce-flicker mode. */
  oscillate(time, speed, amplitude = 1, steadyValue = 0) {
    return this._reduceFlicker ? steadyValue : Math.sin(time * speed) * amplitude;
  }

  /** Calm steady rim pulse value for stage border (eliminates 10Hz sudden-death strobing). */
  getRimPulse(time, sudden) {
    if (this._reduceFlicker) return 0.5;
    return 0.5 + 0.5 * Math.sin(time * (sudden ? 10 : 3));
  }

  /** Calm steady translucency + aura ring during invulnerability (eliminates 20Hz blink). */
  getInvulnStyle(time) {
    if (this._reduceFlicker) {
      return { alpha: 0.72, showCalmRing: true };
    }
    return {
      alpha: Math.floor(time * 20) % 2 === 0 ? 0.45 : 1,
      showCalmRing: false,
    };
  }

  /** Calm cyan bumper hit feedback instead of pure-white strobe flash. */
  getBumperStyle(flash) {
    if (this._reduceFlicker) {
      return {
        radiusDelta: flash * 3,
        fillStyle: flash > 0 ? '#2b5c8a' : '#18345e',
        strokeStyle: flash > 0 ? '#66e6ff' : '#00f0ff',
        shadowBlur: 8 + flash * 4,
      };
    }
    return {
      radiusDelta: flash * 6,
      fillStyle: flash > 0 ? '#ffffff' : '#18345e',
      strokeStyle: flash > 0 ? '#ffef77' : '#00f0ff',
      shadowBlur: 12 + flash * 16,
    };
  }

  /** Calm ice-stage core warning appearance without harsh white glare. */
  getIceCoreStyle(warn) {
    if (this._reduceFlicker) {
      return {
        innerColor: warn > 0 ? '#bceeff' : '#88e6f5',
        outerColor: warn > 0 ? '#2988c2' : '#14446e',
        shadowBlur: 9 + warn * 8,
      };
    }
    return {
      innerColor: warn > 0 ? '#ffffff' : '#99f6ff',
      outerColor: warn > 0 ? '#00b8ff' : '#14446e',
      shadowBlur: 18 + warn * 26,
    };
  }

  /** UI button labels, tooltips, and toast messages. */
  getButtonState() {
    if (this._reduceFlicker) {
      return {
        enabled: true,
        icon: '🌙',
        shortLabel: 'ちらつき軽減: ON',
        title: '画面のちらつき軽減: ON（クリックでOFF）',
        ariaLabel: '画面のちらつき軽減（現在ON）',
        toast: 'ちらつき軽減: ON（フラッシュ・点滅・揺れを抑えます）',
      };
    }
    return {
      enabled: false,
      icon: '👁️',
      shortLabel: 'ちらつき軽減: OFF',
      title: '画面のちらつき軽減: OFF（クリックでON）',
      ariaLabel: '画面のちらつき軽減（現在OFF）',
      toast: 'ちらつき軽減: OFF',
    };
  }
}
