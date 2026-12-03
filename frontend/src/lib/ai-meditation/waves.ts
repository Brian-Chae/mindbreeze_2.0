// SDD-338 F1 — 수면 동심원 입자 물결(시안 designs/ai-meditation/assets/waves.js 의 ripple 변형만 이식).
// 평소엔 미세하게 숨 쉬고, 소리 크기에 따라 가운데서 바깥으로 동심원이 퍼진다.
// AI 말함=라벤더, 내가 말함=민트, 준비·마침=6초 호흡, 명상 진행=calm(반응 세기 .45).
import { clamp } from './audio-level';

export type WaveMode = 'idle' | 'listen' | 'speak';

export interface WaveOptions {
  mode?: WaveMode;
  /** true 면 소리와 무관하게 6초 주기 호흡으로 움직인다. */
  breath?: boolean;
  /** true 면 소리 반응 세기를 줄인다(명상 낭독). */
  calm?: boolean;
  scale?: number;
  seed?: number;
}

interface Particle { rad: number; th: number; ph: number; sz: number; a: number; c: 0 | 1 | 2 }

const mix = (a: number, b: number, k: number): number => a + (b - a) * k;
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// 색 팔레트: speak(라벤더) ↔ listen(민트)
const PAL = {
  speak: [[250, 247, 243], [226, 204, 252], [178, 132, 242]],
  listen: [[250, 247, 243], [198, 242, 229], [90, 224, 196]],
} as const;

const HIST = 240;
const RINGS = 26;

/** 입자 배치(동심원 26겹). 겹마다 반지름에 비례해 입자 수가 늘어난다. */
function buildParticles(seed: number): Particle[] {
  const r = rng(seed * 977 + 13);
  const size = (): number => (r() < 0.05 ? 2.6 + r() * 2 : 0.7 + r() * 0.9);
  const color = (): 0 | 1 | 2 => (r() < 0.45 ? 0 : r() < 0.75 ? 1 : 2);
  const out: Particle[] = [];
  for (let k = 0; k < RINGS; k += 1) {
    const rad = 0.06 + (k / (RINGS - 1)) * 0.94;
    const m = Math.round(28 + 140 * rad);
    for (let i = 0; i < m; i += 1) {
      out.push({
        rad: rad + (r() - 0.5) * 0.012,
        th: ((i + r() * 0.6) / m) * 6.283,
        ph: r() * 6.283,
        sz: size(),
        a: 0.4 + r() * 0.5,
        c: color(),
      });
    }
  }
  return out;
}

export class RippleWaves {
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly particles: Particle[];
  private readonly opts: Required<Omit<WaveOptions, 'seed'>> & { seed: number };
  private readonly hist = new Float32Array(HIST);
  private hi = 0;
  private level = 0;
  private mk: number;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private raf = 0;
  private still = false;
  private destroyed = false;
  private source: (() => number) | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly onWindowResize = (): void => this.resize();
  private readonly t0: number;

  private readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement, options: WaveOptions = {}) {
    this.canvas = canvas;
    this.opts = {
      mode: options.mode ?? 'speak',
      breath: options.breath ?? false,
      calm: options.calm ?? false,
      scale: options.scale ?? 1,
      seed: options.seed ?? 7,
    };
    this.mk = this.opts.mode === 'listen' ? 1 : 0;
    this.ctx = canvas.getContext('2d');
    this.particles = buildParticles(this.opts.seed);
    this.t0 = now();
    this.still = prefersReducedMotion();
    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas);
    } else if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.onWindowResize);
    }
    if (this.still) {
      // 동작 줄이기: 한 번만 그리고 rAF 를 쓰지 않는다(정적 원).
      this.frame(this.t0 + 1000);
    } else {
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  /** 소리 크기 원천(0~1). null 이면 조용한 상태. */
  setSource(fn: (() => number) | null): void { this.source = fn; }
  setMode(mode: WaveMode): void { this.opts.mode = mode; }
  setBreath(breath: boolean): void { this.opts.breath = breath; }
  getLevel(): number { return this.level; }
  isAnimating(): boolean { return !this.still && !this.destroyed; }

  destroy(): void {
    this.destroyed = true;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (typeof window !== 'undefined') window.removeEventListener('resize', this.onWindowResize);
  }

  private readonly tick = (ts: number): void => {
    if (this.destroyed) return;
    this.frame(ts);
    if (!this.still && !this.destroyed) this.raf = requestAnimationFrame(this.tick);
  };

  private resize(): void {
    const b = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(2, (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1);
    this.w = b.width;
    this.h = b.height;
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
  }

  private past(sec: number): number {
    return this.hist[(this.hi - Math.min(HIST - 1, Math.round(sec * 60)) + HIST) % HIST];
  }

  private rgb(c: number, k: number): string {
    const a = PAL.speak[c];
    const b = PAL.listen[c];
    return `${mix(a[0], b[0], k) | 0},${mix(a[1], b[1], k) | 0},${mix(a[2], b[2], k) | 0}`;
  }

  /** 한 프레임을 계산해 그린다. 테스트에서 직접 호출할 수 있다. */
  frame(ts: number): void {
    const { opts } = this;
    const t = (ts - this.t0) / 1000;
    let target: number;
    if (opts.breath) target = 0.1 + 0.14 * (0.5 - 0.5 * Math.cos((t * 6.283) / 6)); // 6초 호흡
    else if (opts.mode === 'idle') target = 0.02;
    else target = this.source ? clamp(this.source()) : 0;
    this.level += (target - this.level) * (target > this.level ? 0.35 : 0.06);
    this.hi = (this.hi + 1) % HIST;
    this.hist[this.hi] = this.level;
    this.mk += ((opts.mode === 'listen' ? 1 : 0) - this.mk) * 0.06;

    const ctx = this.ctx;
    if (!ctx) return;
    const { w, h } = this;
    const L = this.level;
    const cx = w / 2;
    const cy = h / 2;
    const rgbs = [this.rgb(0, this.mk), this.rgb(1, this.mk), this.rgb(2, this.mk)];
    const VA = opts.calm ? 0.45 : 1; // 목소리 반응 세기
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    const R0 = Math.min(w, h * 1.6) * 0.42 * opts.scale;
    const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, R0 * (1 + 0.4 * L));
    gr.addColorStop(0, `rgba(${rgbs[1]},${0.06 + 0.14 * L})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(0, 0, w, h);

    const RX = w * 0.46 * opts.scale;
    const RZ = h * 0.2 * opts.scale;
    const HH = h * 0.55;
    for (const p of this.particles) {
      const d = this.past(p.rad * 1.3) * VA; // 중심→바깥 동심원
      const hgt = 0.025 * Math.sin(p.rad * 8 - t * 1.1)
        + d * 0.3 * Math.sin(p.rad * 16 - t * 6) * (1 - 0.55 * p.rad) * clamp(p.rad / 0.3);
      const X = cx + Math.cos(p.th) * p.rad * RX;
      const Z = Math.sin(p.th) * p.rad;
      const Y = cy + Z * RZ - hgt * HH;
      const fade = Math.pow(1 - p.rad, 0.55) * (0.55 + (0.45 * (Z + 1)) / 2);
      this.dot(ctx, X, Y, p.sz * (0.8 + (0.4 * (Z + 1)) / 2), p.a * fade * (0.7 + 0.5 * d), rgbs[p.c]);
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  private dot(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, a: number, rgb: string): void {
    if (a < 0.012) return;
    if (s > 2.2) {
      ctx.fillStyle = `rgba(${rgb},${a * 0.28})`;
      ctx.beginPath();
      ctx.arc(x, y, s * 0.5, 0, 6.283);
      ctx.fill();
    } else {
      ctx.fillStyle = `rgba(${rgb},${a})`;
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
    }
  }
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export function prefersReducedMotion(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}
