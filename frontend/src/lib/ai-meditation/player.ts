// SDD-338 F5 — 명상 재생기. 구간 오디오를 순서대로 재생하고, 구간 사이 pause_after_s 만큼 쉰다.
// 다음 구간이 아직 준비되지 않았으면 기다렸다가(waiting) 준비되는 즉시 이어 간다. 배경음(BGM)은 낮은 볼륨으로 반복.
import type { AiMedSegment } from '../api/ai-meditation';

/** 테스트에서 가짜로 바꿀 수 있는 최소 오디오 표면. */
export interface PlayerAudio {
  src: string;
  currentTime: number;
  duration: number;
  volume: number;
  loop: boolean;
  onended: (() => void) | null;
  onerror: (() => void) | null;
  play(): Promise<void> | void;
  pause(): void;
}

export type PlayerPhase = 'idle' | 'playing' | 'resting' | 'waiting' | 'paused' | 'ended';

export interface PlayerState {
  index: number;
  phase: PlayerPhase;
  /** 경과 초(쉼 포함). */
  elapsed: number;
  /** 전체 초 추정(미준비 구간은 평균으로 추정). */
  total: number;
}

export interface MeditationPlayerDeps {
  audio: PlayerAudio;
  bgm?: PlayerAudio | null;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  now?: () => number;
  onChange?: (state: PlayerState) => void;
}

export const BGM_VOLUME = 0.18;
const DEFAULT_SEGMENT_SECONDS = 10;

export class MeditationPlayer {
  private segs: AiMedSegment[] = [];
  private complete = false;
  private totalCount = 0;
  private fallbackTotal = 0;
  private index = 0;
  private phase: PlayerPhase = 'idle';
  private resumePhase: PlayerPhase = 'idle';
  private timer: unknown = null;
  private restRemainingMs = 0;
  private restStartedAt = 0;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;
  private readonly now: () => number;

  private readonly d: MeditationPlayerDeps;

  constructor(deps: MeditationPlayerDeps) {
    const d = deps;
    this.d = d;
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
    this.now = d.now ?? (() => Date.now());
    d.audio.onended = () => this.handleEnded();
    d.audio.onerror = () => this.handleEnded();
    if (d.bgm) { d.bgm.loop = true; d.bgm.volume = BGM_VOLUME; }
  }

  /** 폴링 결과 반영. complete=false 면 아직 구간이 더 생길 수 있다. */
  setSegments(segs: AiMedSegment[], opts: { complete: boolean; totalCount?: number; fallbackTotalSeconds?: number }): void {
    this.segs = segs;
    this.complete = opts.complete;
    this.totalCount = Math.max(opts.totalCount ?? segs.length, segs.length);
    this.fallbackTotal = opts.fallbackTotalSeconds ?? 0;
    if (this.phase === 'waiting') this.playIndex(this.index);
    else this.emit();
  }

  /** 사용자 제스처(시작 버튼) 안에서 호출. */
  start(): void {
    if (this.phase !== 'idle') return;
    this.playBgm();
    this.playIndex(0);
  }

  pause(): void {
    if (this.phase === 'paused' || this.phase === 'idle' || this.phase === 'ended') return;
    this.resumePhase = this.phase;
    if (this.phase === 'playing') this.d.audio.pause();
    if (this.phase === 'resting') {
      this.cancelTimer();
      this.restRemainingMs = Math.max(0, this.restRemainingMs - (this.now() - this.restStartedAt));
    }
    this.d.bgm?.pause();
    this.phase = 'paused';
    this.emit();
  }

  resume(): void {
    if (this.phase !== 'paused') return;
    this.playBgm();
    const from = this.resumePhase;
    if (from === 'playing') {
      this.phase = 'playing';
      void this.d.audio.play();
      this.emit();
    } else if (from === 'resting') {
      this.startRest(this.restRemainingMs);
    } else {
      this.phase = 'waiting';
      this.playIndex(this.index);
    }
  }

  /** 이전(-1)/다음(+1) 구간으로 이동. */
  skip(delta: -1 | 1): void {
    if (this.phase === 'idle' || this.phase === 'ended') return;
    const wasPaused = this.phase === 'paused';
    this.cancelTimer();
    this.d.audio.pause();
    const target = Math.max(0, Math.min(this.segs.length - 1, this.index + delta));
    if (delta > 0 && this.index >= this.segs.length - 1 && this.complete) { this.end(); return; }
    this.index = target;
    if (wasPaused) { this.resumePhase = 'waiting'; this.emit(); return; }
    this.playIndex(target);
  }

  destroy(): void {
    this.cancelTimer();
    this.d.audio.onended = null;
    this.d.audio.onerror = null;
    this.d.audio.pause();
    this.d.bgm?.pause();
    this.phase = 'ended';
  }

  getState(): PlayerState {
    return { index: this.index, phase: this.phase, elapsed: this.elapsed(), total: this.total() };
  }

  // ── 내부 ──────────────────────────────────────────────

  private playIndex(i: number): void {
    this.cancelTimer();
    this.index = i;
    const seg = this.segs[i];
    if (!seg) {
      if (this.complete && i >= this.totalCount) { this.end(); return; }
      this.phase = 'waiting';
      this.emit();
      return;
    }
    if (!seg.audio_url) {
      this.phase = 'waiting';
      this.emit();
      return;
    }
    this.phase = 'playing';
    this.d.audio.src = seg.audio_url;
    this.d.audio.currentTime = 0;
    void this.d.audio.play();
    this.emit();
  }

  private handleEnded(): void {
    if (this.phase !== 'playing') return;
    const seg = this.segs[this.index];
    const ms = Math.max(0, (seg?.pause_after_s ?? 0) * 1000);
    this.startRest(ms);
  }

  private startRest(ms: number): void {
    this.phase = 'resting';
    this.restRemainingMs = ms;
    this.restStartedAt = this.now();
    this.cancelTimer();
    if (ms <= 0) { this.advance(); return; }
    this.timer = this.setTimer(() => { this.timer = null; this.advance(); }, ms);
    this.emit();
  }

  private advance(): void {
    const next = this.index + 1;
    if (next >= this.segs.length && this.complete) { this.end(); return; }
    this.playIndex(next);
  }

  private end(): void {
    this.cancelTimer();
    this.phase = 'ended';
    this.d.bgm?.pause();
    this.emit();
  }

  private cancelTimer(): void {
    if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null; }
  }

  private playBgm(): void {
    const b = this.d.bgm;
    if (!b) return;
    b.volume = BGM_VOLUME;
    try { void b.play(); } catch { /* 자동재생 차단은 무시 */ }
  }

  private emit(): void { this.d.onChange?.(this.getState()); }

  private segSeconds(s: AiMedSegment, avg: number): number {
    return (s.duration_s ?? avg) + (s.pause_after_s ?? 0);
  }

  private avgDuration(): number {
    const known = this.segs.filter((s) => s.duration_s !== null && s.duration_s !== undefined);
    if (known.length === 0) return DEFAULT_SEGMENT_SECONDS;
    return known.reduce((a, s) => a + (s.duration_s ?? 0), 0) / known.length;
  }

  private total(): number {
    if (this.segs.length === 0) return this.fallbackTotal;
    const avg = this.avgDuration();
    const knownSum = this.segs.reduce((a, s) => a + this.segSeconds(s, avg), 0);
    const avgPause = this.segs.reduce((a, s) => a + (s.pause_after_s ?? 0), 0) / this.segs.length;
    const missing = Math.max(0, this.totalCount - this.segs.length);
    const est = knownSum + missing * (avg + avgPause);
    // 구간 길이가 하나도 없을 때(준비 직후)는 계획 길이를 쓴다.
    const hasDuration = this.segs.some((s) => s.duration_s !== null && s.duration_s !== undefined);
    return !hasDuration && this.fallbackTotal > 0 ? this.fallbackTotal : est;
  }

  private elapsed(): number {
    if (this.phase === 'idle') return 0;
    const avg = this.avgDuration();
    let before = 0;
    for (let k = 0; k < Math.min(this.index, this.segs.length); k += 1) before += this.segSeconds(this.segs[k], avg);
    if (this.phase === 'ended') return Math.min(this.total(), this.segs.reduce((a, s) => a + this.segSeconds(s, avg), 0));
    const seg = this.segs[this.index];
    if (!seg) return before;
    if (this.phase === 'playing' || (this.phase === 'paused' && this.resumePhase === 'playing')) {
      return before + (Number.isFinite(this.d.audio.currentTime) ? this.d.audio.currentTime : 0);
    }
    if (this.phase === 'resting' || (this.phase === 'paused' && this.resumePhase === 'resting')) {
      const rest = (seg.pause_after_s ?? 0);
      const remaining = this.phase === 'resting'
        ? Math.max(0, this.restRemainingMs - (this.now() - this.restStartedAt))
        : this.restRemainingMs;
      return before + (seg.duration_s ?? avg) + Math.max(0, rest - remaining / 1000);
    }
    return before;
  }
}

/** 초 → m:ss */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
