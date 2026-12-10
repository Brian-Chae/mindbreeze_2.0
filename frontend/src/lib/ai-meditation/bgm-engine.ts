// SDD-339 폴리시 — AI 명상 배경음 엔진.
// <audio loop> 는 mp3 인코더 여백 때문에 이음새마다 '툭' 끊기고, iOS 사파리는 audio.volume 을 무시해(항상 최대) 배경음이 크게 들렸다.
// 그래서 Web Audio 로 음원을 한 번 디코딩한 뒤 두 개의 목소리를 겹쳐 등전력 크로스페이드로 끝없이 잇고(이음새 없음),
// 음량은 GainNode 로 조절한다(iOS 포함). 일시정지는 AudioContext 를 잠시 멈춰 페이드 진행 상태까지 그대로 보존한다.

export interface BgmTrack {
  id: string;
  label: string;
  src: string;
}

/** KCCS 배경음(2026-11 교체본, 60초 무이음 루프)을 -24 LUFS 로 맞춘 음원. */
export const BGM_TRACKS: readonly BgmTrack[] = [
  { id: 'forest', label: '숲', src: '/bgm/aim/forest.mp3' },
  { id: 'ocean', label: '바다', src: '/bgm/aim/ocean.mp3' },
  { id: 'rain', label: '빗소리', src: '/bgm/aim/rain.mp3' },
  { id: 'singing-bowl', label: '싱잉볼', src: '/bgm/aim/singing-bowl.mp3' },
  { id: 'morning-birds', label: '아침 새소리', src: '/bgm/aim/morning-birds.mp3' },
  { id: 'string-drone', label: '잔잔한 현악', src: '/bgm/aim/string-drone.mp3' },
];

/** 명상 기법별 기본 배경음. */
const TECHNIQUE_TRACK: Record<string, string> = {
  body_scan: 'forest',
  breath: 'ocean',
  loving_kindness: 'singing-bowl',
  grounding: 'rain',
};

export const DEFAULT_BGM_VOLUME = 0.5;
/** 사용자 음량(0~1) → 실제 이득. 제곱 곡선으로 작은 쪽을 세밀하게, 최대도 낭독보다 충분히 낮게. */
const MAX_GAIN = 0.55;
export const volumeToGain = (v: number): number => {
  const c = Math.min(1, Math.max(0, v));
  return MAX_GAIN * c * c;
};

const VOLUME_KEY = 'aim-bgm-volume';
const TRACK_KEY = 'aim-bgm-track';

function readStorage(key: string): string | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage.getItem(key); } catch { return null; }
}
function writeStorage(key: string, value: string): void {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, value); } catch { /* 사생활 보호 모드 등은 무시 */ }
}

export function loadBgmVolume(): number {
  const raw = readStorage(VOLUME_KEY);
  const v = raw === null ? NaN : Number(raw);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_BGM_VOLUME;
}
export function saveBgmVolume(v: number): void { writeStorage(VOLUME_KEY, String(Math.min(1, Math.max(0, v)))); }

export function pickBgmTrack(technique: string | null | undefined): BgmTrack {
  const saved = readStorage(TRACK_KEY);
  const id = (saved && BGM_TRACKS.some((t) => t.id === saved)) ? saved : TECHNIQUE_TRACK[technique ?? ''] ?? 'forest';
  return BGM_TRACKS.find((t) => t.id === id) ?? BGM_TRACKS[0];
}
export function saveBgmTrack(id: string): void { writeStorage(TRACK_KEY, id); }

/** 재생기가 쓰는 최소 표면(테스트의 가짜 오디오도 play/pause 만 있으면 된다). */
export interface BgmChannel {
  play(): Promise<void> | void;
  pause(): void;
  /** 지금 음량에서 seconds 동안 서서히 0 으로. 끝나도 재생 상태는 유지(소리만 0). */
  fadeOut?(seconds: number): void;
}

type AudioContextCtor = new () => AudioContext;

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

const CROSSFADE_S = 6;
const FADE_IN_S = 3;
const LOOKAHEAD_MS = 1000;

/** Web Audio 크로스페이드 루프 배경음. Web Audio 가 없으면 아무 소리도 내지 않는다(낭독은 영향 없음). */
export class BgmEngine implements BgmChannel {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buffer: AudioBuffer | null = null;
  private loading: Promise<void> | null = null;
  private src: string;
  private volume: number;
  private fading = false;
  private started = false;
  private wantPlaying = false;
  private nextStart = 0;
  private voices: AudioBufferSourceNode[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(src: string, volume: number = DEFAULT_BGM_VOLUME) {
    this.src = src;
    this.volume = volume;
  }

  /** 사용자 제스처 안에서 불러 AudioContext 를 연다(iOS 잠금 해제). 디코딩은 미리 시작한다. */
  unlock(): void {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === 'suspended' && !this.wantPlaying) {
      // 아직 재생 전이면 잠금만 풀고 바로 다시 멈춘다(소리 없음).
      void ctx.resume().then(() => { if (!this.wantPlaying) void ctx.suspend(); }).catch(() => undefined);
    }
    void this.load();
  }

  play(): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    this.wantPlaying = true;
    const ctx = this.ensureContext();
    if (!ctx) return Promise.resolve();
    return ctx.resume().catch(() => undefined).then(() => this.load()).then(() => {
      if (!this.wantPlaying || this.destroyed || !this.buffer || !this.ctx || !this.master) return;
      if (!this.started) {
        this.started = true;
        const now = this.ctx.currentTime;
        this.master.gain.cancelScheduledValues(now);
        this.master.gain.setValueAtTime(0, now);
        this.master.gain.linearRampToValueAtTime(this.fading ? 0 : volumeToGain(this.volume), now + FADE_IN_S);
        this.nextStart = now + 0.05;
        this.schedule();
      }
    });
  }

  pause(): void {
    this.wantPlaying = false;
    if (this.ctx && this.ctx.state === 'running') void this.ctx.suspend().catch(() => undefined);
  }

  /** 사용자 음량(0~1). 페이드아웃 중에는 저장만 하고 소리를 다시 키우지 않는다. */
  setVolume(v: number): void {
    this.volume = Math.min(1, Math.max(0, v));
    if (this.fading || !this.ctx || !this.master || !this.started) return;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setValueAtTime(this.master.gain.value, now);
    this.master.gain.linearRampToValueAtTime(volumeToGain(this.volume), now + 0.25);
  }

  getVolume(): number { return this.volume; }

  fadeOut(seconds: number): void {
    if (this.fading) return;
    this.fading = true;
    if (!this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    const g = this.master.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    // 지수형에 가까운 자연스러운 감쇠(처음엔 천천히, 끝에서 사라지듯).
    g.setTargetAtTime(0, now, Math.max(0.3, seconds) / 4);
  }

  /** 다른 음원으로 바꾼다(현재 재생 중이면 짧게 교차해 잇는다). */
  setTrack(src: string): void {
    if (src === this.src) return;
    this.src = src;
    this.buffer = null;
    this.loading = null;
    if (!this.started || !this.ctx || !this.master) return;
    const ctx = this.ctx;
    const old = this.voices;
    this.voices = [];
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    void this.load().then(() => {
      if (this.destroyed || !this.buffer) return;
      const now = ctx.currentTime;
      for (const v of old) { try { v.stop(now + 1.5); } catch { /* 이미 멈춤 */ } }
      this.nextStart = now + 0.05;
      this.schedule();
    });
  }

  destroy(): void {
    this.destroyed = true;
    this.wantPlaying = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    for (const v of this.voices) { try { v.stop(); } catch { /* 이미 멈춤 */ } }
    this.voices = [];
    if (this.ctx) void this.ctx.close().catch(() => undefined);
    this.ctx = null;
  }

  // ── 내부 ──────────────────────────────────────────────

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = audioContextCtor();
    if (!Ctor) return null;
    try {
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0;
      this.master.connect(this.ctx.destination);
    } catch {
      this.ctx = null;
      this.master = null;
    }
    return this.ctx;
  }

  private load(): Promise<void> {
    if (this.buffer) return Promise.resolve();
    if (this.loading) return this.loading;
    const ctx = this.ensureContext();
    if (!ctx) return Promise.resolve();
    const src = this.src;
    this.loading = fetch(src)
      .then((r) => { if (!r.ok) throw new Error(`bgm ${r.status}`); return r.arrayBuffer(); })
      .then((data) => new Promise<AudioBuffer>((resolve, reject) => {
        // 사파리 구버전은 콜백형만 지원한다.
        const p = ctx.decodeAudioData(data, resolve, reject);
        if (p && typeof (p as Promise<AudioBuffer>).then === 'function') (p as Promise<AudioBuffer>).then(resolve, reject);
      }))
      .then((buf) => { if (src === this.src) this.buffer = buf; })
      .catch(() => { if (src === this.src) this.loading = null; });
    return this.loading;
  }

  /** 다음 목소리를 미리 예약한다. 각 목소리는 CROSSFADE_S 만큼 겹치며 등전력 곡선으로 교차한다. */
  private schedule(): void {
    if (this.destroyed || !this.ctx || !this.master || !this.buffer) return;
    const ctx = this.ctx;
    const buf = this.buffer;
    const xf = Math.min(CROSSFADE_S, buf.duration / 4);
    while (this.nextStart < ctx.currentTime + 2 * LOOKAHEAD_MS / 1000 + xf) {
      const start = Math.max(this.nextStart, ctx.currentTime + 0.02);
      const end = start + buf.duration;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      const steps = 32;
      const fadeIn = new Float32Array(steps);
      const fadeOut = new Float32Array(steps);
      for (let k = 0; k < steps; k += 1) {
        const x = k / (steps - 1);
        fadeIn[k] = Math.sin((x * Math.PI) / 2);
        fadeOut[k] = Math.cos((x * Math.PI) / 2);
      }
      g.gain.setValueAtTime(0, start);
      g.gain.setValueCurveAtTime(fadeIn, start, xf);
      g.gain.setValueAtTime(1, end - xf);
      g.gain.setValueCurveAtTime(fadeOut, end - xf, xf - 0.01);
      src.connect(g);
      g.connect(this.master);
      src.start(start);
      src.stop(end);
      src.onended = () => { this.voices = this.voices.filter((v) => v !== src); };
      this.voices.push(src);
      this.nextStart = end - xf;
    }
    this.timer = setTimeout(() => { this.timer = null; this.schedule(); }, LOOKAHEAD_MS);
  }
}
