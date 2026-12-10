// SDD-338 F5 / SDD-339 F4 — 명상 재생기. 구간 오디오를 순서대로 재생하고, 구간 사이 pause_after_s 만큼 쉰다.
// 다음 구간이 아직 준비되지 않았으면 기다렸다가(waiting) 준비되는 즉시 이어 간다. 배경음(BGM)은 낮은 볼륨으로 반복.
// SDD-339: 구간 음원은 SegmentLoader(fetch→Blob→Object URL)로 받는다. 받기·디코딩·재생 실패는 ended 와 분리해
// BGM·쉼을 멈추고 → 새 URL 로 자동 1회 재시도 → 재실패면 failed(수동 재시도). 실패 구간을 조용히 건너뛰지 않는다.
import type { AiMedSegment } from '../api/ai-meditation';
import { aimLog } from './aim-log';
import type { BgmChannel } from './bgm-engine';
import { LoadError, SegmentLoader, type LoadFailReason } from './segment-loader';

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

export type PlayerPhase = 'idle' | 'playing' | 'resting' | 'waiting' | 'paused' | 'ended' | 'failed';

export interface PlayerFailure { index: number; sentence: string; reason: LoadFailReason }

export interface PlayerState {
  index: number;
  phase: PlayerPhase;
  /** 경과 초(쉼 포함). */
  elapsed: number;
  /** 전체 초 추정(미준비 구간은 평균으로 추정). */
  total: number;
  /** phase 'failed' 일 때 실패 구간. */
  failure: PlayerFailure | null;
  /** 새 URL 로 다시 불러오는 중(자동·수동 재시도). */
  recovering: boolean;
  /** 브라우저가 자동 재생을 막아 '눌러서 이어 듣기'가 필요(phase 는 paused). */
  needsGesture: boolean;
  /** SDD-345: 다음 구간을 오래 기다리는 중 — '기다리기 / 마무리하고 끝내기'를 보인다. */
  waitingLong?: boolean;
  /** SDD-345: 실제로 들은 초(마무리로 건너뛴 구간 제외). */
  listened?: number;
}

/** 실패 복구용 최신 세션 조회 결과. */
export interface RefreshedSegments {
  segments: AiMedSegment[];
  complete: boolean;
  totalCount?: number;
  generation?: number;
}

export interface MeditationPlayerDeps {
  audio: PlayerAudio;
  /** 배경음 — 음량·루프는 채널(BgmEngine)이 소유한다. 재생기는 켜고·끄고·끝맺음 페이드만 부른다. */
  bgm?: BgmChannel | null;
  /** 구간 음원 로더(없으면 기본 fetch 로더). 첫 구간을 미리 받아 둔 로더를 넘길 수 있다. */
  loader?: SegmentLoader;
  /** 실패 시 세션을 다시 읽어 새 서명 URL 을 받는다. null/throw 면 복구 불가. */
  refreshSegments?: () => Promise<RefreshedSegments | null>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  now?: () => number;
  onChange?: (state: PlayerState) => void;
}

/** 마지막 구간에서 배경음을 줄이기 시작해 이 초만큼 여유를 두고 사라지게 한다. */
const BGM_FADE_TAIL_S = 4;
/** 명상이 끝난 뒤 남은 배경음을 걷어 내는 시간. */
const BGM_END_FADE_S = 3;
const DEFAULT_SEGMENT_SECONDS = 10;
/** SDD-345: 긴 명상에서 다음 구간을 이만큼 기다리면 선택지를 보이고, 더 지나면 마무리로 넘어간다. */
const WAIT_PROMPT_MS = 90_000;
const WAIT_CLOSE_MS = 300_000;
/** 서명 URL 만료 이만큼 전이면 새로 받는다. */
const URL_MARGIN_S = 60;

const isNotAllowed = (e: unknown): boolean => (e as { name?: string } | null)?.name === 'NotAllowedError';
const isAbort = (e: unknown): boolean => (e as { name?: string } | null)?.name === 'AbortError';

export class MeditationPlayer {
  private segs: AiMedSegment[] = [];
  private complete = false;
  private totalCount = 0;
  private fallbackTotal = 0;
  private generation: number | null = null;
  private index = 0;
  private phase: PlayerPhase = 'idle';
  private resumePhase: PlayerPhase = 'idle';
  private timer: unknown = null;
  private restRemainingMs = 0;
  private restStartedAt = 0;
  /** 구간 시도 번호 — 중복 error/rejection·구세대 콜백을 같은 시도로 합치거나 버린다. */
  private attempt = 0;
  private loading = false;
  private recovering = false;
  /** 복구 중 일시정지됨 — 재개할 때 복구부터 다시 한다. */
  private recoveryPaused = false;
  private needsGesture = false;
  private failure: PlayerFailure | null = null;
  /** 자동 재시도를 이미 쓴 구간. 수동 재시도만 다시 연다. */
  private readonly autoRetried = new Set<number>();
  private bgmHeld = false;
  private destroyed = false;
  private long = false;
  private urlTtlS = 0;
  private urlsAt = 0;
  private waitTimers: unknown[] = [];
  private waitingLong = false;
  private closingRequested = false;
  private skippedSeconds = 0;
  private readonly loader: SegmentLoader;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;
  private readonly now: () => number;

  private readonly d: MeditationPlayerDeps;

  constructor(deps: MeditationPlayerDeps) {
    const d = deps;
    this.d = d;
    this.loader = d.loader ?? new SegmentLoader();
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
    this.now = d.now ?? (() => Date.now());
    d.audio.onended = () => this.handleEnded();
    // 미디어 오류는 ended 가 아니다 — 실패로 다룬다.
    d.audio.onerror = () => this.handleFailure(this.index, this.attempt, 'media');
  }

  /** 폴링 결과 반영. complete=false 면 아직 구간이 더 생길 수 있다. generation 이 바뀌면 이전 세대 재생을 버린다. */
  setSegments(segs: AiMedSegment[], opts: { complete: boolean; totalCount?: number; fallbackTotalSeconds?: number; generation?: number; long?: boolean; urlTtlSeconds?: number }): void {
    if (opts.generation !== undefined) {
      if (this.generation !== null && opts.generation !== this.generation) this.resetForNewGeneration();
      this.generation = opts.generation;
    }
    this.segs = segs;
    this.urlsAt = this.now();
    this.long = opts.long ?? false;
    this.urlTtlS = opts.urlTtlSeconds ?? 0;
    this.complete = opts.complete;
    this.totalCount = Math.max(opts.totalCount ?? segs.length, segs.length);
    this.fallbackTotal = opts.fallbackTotalSeconds ?? 0;
    if (this.phase === 'waiting' && !this.recovering) this.playIndex(this.index);
    else this.emit();
  }

  /** 사용자 제스처(시작 버튼) 안에서 호출. */
  start(): void {
    if (this.phase !== 'idle') return;
    this.bgmHeld = true; // 낭독 play() 가 성공한 뒤에 BGM 을 시작한다(낭독이 막히면 BGM 만 들리지 않게)
    this.playIndex(0);
  }

  pause(): void {
    if (this.phase === 'paused' || this.phase === 'idle' || this.phase === 'ended' || this.phase === 'failed') return;
    this.resumePhase = this.phase;
    // 진행 중이던 받기·복구 콜백이 늦게 끝나 일시정지를 덮어쓰지 않게 시도 번호를 올린다. 재개 때 다시 시작한다.
    if ((this.phase === 'playing' && this.loading) || this.recovering) {
      this.attempt += 1;
      if (this.recovering) this.recoveryPaused = true;
      this.loading = false;
      this.resumePhase = 'waiting';
    }
    if (this.phase === 'playing') this.d.audio.pause();
    if (this.phase === 'resting') {
      this.cancelTimer();
      this.restRemainingMs = Math.max(0, this.restRemainingMs - (this.now() - this.restStartedAt));
    }
    this.clearWait();
    this.d.bgm?.pause();
    this.phase = 'paused';
    this.emit();
  }

  resume(): void {
    if (this.phase !== 'paused') return;
    this.needsGesture = false;
    const from = this.resumePhase;
    if (from === 'playing') {
      this.bgmHeld = true; // 낭독 재생이 시작되면 BGM 도 이어 튼다
      this.phase = 'playing';
      // 아직 받는 중이면 받기가 끝날 때 재생을 시작한다.
      if (!this.loading) this.tryPlay(this.index, this.attempt);
      this.emit();
    } else if (from === 'resting') {
      this.playBgm();
      this.startRest(this.restRemainingMs);
    } else if (this.recoveryPaused) {
      this.recoveryPaused = false;
      this.bgmHeld = true;
      this.beginRecovery(this.index);
    } else {
      this.bgmHeld = true;
      this.phase = 'waiting';
      this.playIndex(this.index);
    }
  }

  /** 이전(-1)/다음(+1) 구간으로 이동. 명시적 조작이므로 실패 상태에서도 넘어갈 수 있다. */
  skip(delta: -1 | 1): void {
    if (this.phase === 'idle' || this.phase === 'ended') return;
    const wasPaused = this.phase === 'paused';
    this.attempt += 1;
    this.loading = false;
    this.recovering = false;
    this.recoveryPaused = false;
    this.needsGesture = false;
    this.failure = null;
    this.cancelTimer();
    this.clearWait();
    this.d.audio.pause();
    const target = Math.max(0, Math.min(this.segs.length - 1, this.index + delta));
    if (delta > 0 && this.index >= this.segs.length - 1 && this.complete) { this.end(); return; }
    this.index = target;
    if (wasPaused) { this.resumePhase = 'waiting'; this.emit(); return; }
    this.playIndex(target);
  }

  /** '기다리기' — 선택지만 접는다. */
  keepWaiting(): void {
    this.waitingLong = false;
    this.emit();
  }

  /** 마무리하고 끝내기 · 생성 실패 — 준비 안 된 곳에 닿으면 마무리 구간으로 간다. 듣던 문장은 끊지 않는다. */
  finishEarly(): void {
    if (this.phase === 'idle' || this.phase === 'ended') return;
    this.closingRequested = true;
    if (this.phase === 'waiting') this.jumpToClosing();
  }

  /** 실패 화면의 수동 재시도 — 같은 구간을 새 URL 로 다시 불러온다(자동 재시도 예산을 다시 연다). */
  retry(): void {
    if (this.phase !== 'failed') return;
    this.autoRetried.delete(this.index);
    this.beginRecovery(this.index);
  }

  destroy(): void {
    this.destroyed = true;
    this.attempt += 1;
    this.cancelTimer();
    this.clearWait();
    this.d.audio.onended = null;
    this.d.audio.onerror = null;
    this.d.audio.pause();
    this.d.bgm?.pause();
    this.loader.abortAll();
    this.phase = 'ended';
  }

  getState(): PlayerState {
    return {
      index: this.index, phase: this.phase, elapsed: this.elapsed(), total: this.total(),
      failure: this.failure, recovering: this.recovering, needsGesture: this.needsGesture,
      waitingLong: this.waitingLong, listened: Math.max(0, this.elapsed() - this.skippedSeconds),
    };
  }

  // ── 내부 ──────────────────────────────────────────────

  private resetForNewGeneration(): void {
    this.attempt += 1;
    this.loading = false;
    this.recovering = false;
    this.needsGesture = false;
    this.failure = null;
    this.autoRetried.clear();
    this.recoveryPaused = false;
    this.cancelTimer();
    this.clearWait();
    this.closingRequested = false;
    this.skippedSeconds = 0;
    this.d.audio.pause();
    this.d.bgm?.pause();
    this.loader.abortAll();
    this.index = 0;
    this.phase = 'idle';
  }

  private playIndex(i: number): void {
    this.cancelTimer();
    this.index = i;
    this.failure = null;
    const seg = this.segs[i];
    if (!seg) {
      if (this.complete && i >= this.totalCount) { this.end(); return; }
      this.enterWaiting();
      return;
    }
    if (seg.state === 'silent') {
      this.clearWait();
      this.attempt += 1;
      this.loading = false;
      this.d.audio.pause();
      if (this.bgmHeld) { this.bgmHeld = false; this.playBgm(); }
      this.startRest(Math.max(0, seg.pause_after_s * 1000));
      return;
    }
    if (!seg.audio_url) { this.enterWaiting(); return; }
    this.clearWait();
    this.phase = 'playing';
    const token = (this.attempt += 1);
    const ready = this.loader.peek(i);
    if (ready) { this.startAudio(ready, i, token); return; }
    this.loading = true;
    this.emit();
    this.freshUrl(i, seg.audio_url).then((url) => this.loader.load(i, url)).then(
      (url) => {
        if (this.destroyed || token !== this.attempt) return;
        this.loading = false;
        this.startAudio(url, i, token);
      },
      (e: unknown) => {
        if (this.destroyed || token !== this.attempt || isAbort(e)) return;
        this.loading = false;
        this.handleFailure(i, token, e instanceof LoadError ? e.reason : 'network');
      },
    );
  }

  /** 다음 구간이 아직 없으면 대기한다. 긴 명상은 배경음을 이어 둔 채 기다린다. */
  private enterWaiting(): void {
    this.phase = 'waiting';
    if (this.closingRequested) { this.jumpToClosing(); return; }
    if (this.index > 0 && !this.long) { this.d.bgm?.pause(); this.bgmHeld = true; }
    // 폴링 갱신으로 다시 들어와도 대기 시계는 되돌리지 않는다.
    if (this.long && this.index > 0 && this.waitTimers.length === 0) {
      this.waitTimers = [
        this.setTimer(() => { this.waitingLong = true; this.emit(); }, WAIT_PROMPT_MS),
        this.setTimer(() => { this.finishEarly(); }, WAIT_CLOSE_MS),
      ];
    }
    this.emit();
  }

  private clearWait(): void {
    this.waitTimers.forEach((t) => this.clearTimer(t));
    this.waitTimers = [];
    this.waitingLong = false;
  }

  /** 지금 자리 뒤의 첫 마무리 구간으로. 없으면 여기서 끝낸다. */
  private jumpToClosing(): void {
    this.clearWait();
    const k = this.segs.findIndex((s, n) => n >= this.index && s.section === 'closing' && Boolean(s.audio_url));
    const to = k >= 0 ? k : this.segs.length;
    const avg = this.avgDuration();
    this.skippedSeconds += this.segs.slice(this.index, to).reduce((a, s) => a + this.segSeconds(s, avg), 0);
    this.closingRequested = false;
    this.complete = true;
    if (k < 0) { this.index = to; this.end(); return; }
    this.playIndex(k);
  }

  /** 폴링이 멈춘 뒤 오래 들으면 서명 URL 이 만료된다 — 만료 직전이면 먼저 새로 받는다. */
  private freshUrl(i: number, url: string): Promise<string> {
    const refresh = this.d.refreshSegments;
    const stale = this.urlTtlS > 0 && this.now() - this.urlsAt > (this.urlTtlS - URL_MARGIN_S) * 1000;
    if (!stale || !refresh) return Promise.resolve(url);
    return refresh().then(
      (fresh) => {
        if (!fresh || (fresh.generation !== undefined && this.generation !== null && fresh.generation !== this.generation)) return url;
        this.segs = fresh.segments;
        this.urlsAt = this.now();
        return fresh.segments[i]?.audio_url ?? url;
      },
      () => url,
    );
  }

  private startAudio(objectUrl: string, i: number, token: number): void {
    this.d.audio.src = objectUrl;
    this.d.audio.currentTime = 0;
    // 현재·다음 구간만 메모리에 둔다.
    this.loader.releaseExcept([i, i + 1]);
    this.prefetch(i + 1);
    // 일시정지 중에 받기가 끝났다면 재생은 resume 에서.
    if (this.phase !== 'playing') return;
    this.tryPlay(i, token);
    this.emit();
  }

  private tryPlay(i: number, token: number): void {
    let result: Promise<void> | void;
    try { result = this.d.audio.play(); } catch (e) { this.onPlayRejected(e, i, token); return; }
    if (result && typeof (result as Promise<void>).then === 'function') {
      (result as Promise<void>).then(
        () => { this.onPlayStarted(i, token); },
        (e: unknown) => { this.onPlayRejected(e, i, token); },
      );
    } else {
      this.onPlayStarted(i, token);
    }
  }

  private onPlayStarted(i: number, token: number): void {
    if (this.destroyed || token !== this.attempt) return;
    if (this.bgmHeld) { this.bgmHeld = false; this.playBgm(); }
    this.maybeFadeBgm(i);
    if (this.recovering) {
      this.recovering = false;
      aimLog({ event: 'narration', index: i, attempt: 1, reason: 'media', result: 'recovered' });
      this.emit();
    }
  }

  private onPlayRejected(e: unknown, i: number, token: number): void {
    if (this.destroyed || token !== this.attempt || isAbort(e)) return;
    if (isNotAllowed(e)) {
      // 자동 재생 차단 — 같은 구간에서 '눌러서 이어 듣기'. 구간을 넘기지 않는다.
      aimLog({ event: 'narration', index: i, attempt: this.autoRetried.has(i) ? 1 : 0, reason: 'gesture', result: 'paused' });
      this.resumePhase = 'playing';
      this.phase = 'paused';
      this.needsGesture = true;
      this.d.bgm?.pause();
      this.emit();
      return;
    }
    this.handleFailure(i, token, 'media');
  }

  private prefetch(i: number): void {
    const seg = this.segs[i];
    if (!seg?.audio_url || this.loader.peek(i)) return;
    if (this.urlTtlS > 0 && this.now() - this.urlsAt > (this.urlTtlS - URL_MARGIN_S) * 1000) return; // 만료 직전 URL 은 차례에 새로 받는다.
    this.loader.load(i, seg.audio_url).catch(() => undefined); // 실패하면 실제 차례에 다시 받는다.
  }

  /** 받기·디코딩·재생 실패. 같은 시도에서 여러 번 와도 한 번만 처리한다. */
  private handleFailure(i: number, token: number, reason: LoadFailReason): void {
    if (this.destroyed || token !== this.attempt) return;
    if (this.phase !== 'playing') return;
    this.attempt += 1;
    this.loading = false;
    this.cancelTimer();
    this.d.audio.pause();
    this.d.bgm?.pause();
    this.bgmHeld = true;
    this.loader.release(i);
    const attemptNo: 0 | 1 = this.autoRetried.has(i) ? 1 : 0;
    aimLog({ event: 'narration', index: i, attempt: attemptNo, reason, result: 'error' });
    if (!this.autoRetried.has(i)) { this.beginRecovery(i); return; }
    this.toFailed(i, reason);
  }

  /** 세션을 다시 읽어 새 URL 을 받아 같은 구간을 한 번 더 재생한다. */
  private beginRecovery(i: number): void {
    this.autoRetried.add(i);
    this.recovering = true;
    this.failure = null;
    this.phase = 'waiting';
    const token = (this.attempt += 1);
    this.emit();
    const refresh = this.d.refreshSegments;
    if (!refresh) { this.recovering = false; this.toFailed(i, 'network'); return; }
    refresh().then(
      (fresh) => {
        if (this.destroyed || token !== this.attempt) return;
        if (!fresh || (this.generation !== null && fresh.generation !== undefined && fresh.generation !== this.generation)) {
          this.toFailed(i, 'network');
          return;
        }
        this.segs = fresh.segments;
        this.urlsAt = this.now();
        this.complete = fresh.complete;
        this.totalCount = Math.max(fresh.totalCount ?? fresh.segments.length, fresh.segments.length);
        this.recovering = true;
        this.playIndex(i);
      },
      () => { if (!this.destroyed && token === this.attempt) this.toFailed(i, 'network'); },
    );
  }

  private toFailed(i: number, reason: LoadFailReason): void {
    this.recovering = false;
    this.loading = false;
    this.phase = 'failed';
    this.failure = { index: i, sentence: this.segs[i]?.text ?? '', reason };
    this.d.audio.pause();
    this.d.bgm?.pause();
    this.emit();
  }

  private handleEnded(): void {
    if (this.phase !== 'playing' || this.loading) return;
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
    const b = this.d.bgm;
    if (b?.fadeOut) {
      // 뚝 끊지 않고 서서히 걷어 낸 뒤 멈춘다.
      b.fadeOut(BGM_END_FADE_S);
      this.setTimer(() => { if (this.phase === 'ended') b.pause(); }, (BGM_END_FADE_S + 1) * 1000);
    } else {
      b?.pause();
    }
    this.loader.abortAll();
    this.emit();
  }

  private cancelTimer(): void {
    if (this.timer !== null) { this.clearTimer(this.timer); this.timer = null; }
  }

  /** 마지막 구간 낭독이 시작되면 배경음을 그 구간 길이에 걸쳐 서서히 줄인다(끝나갈 때 자연스럽게 사라지게). */
  private maybeFadeBgm(i: number): void {
    const b = this.d.bgm;
    if (!b?.fadeOut || !this.complete || i !== this.segs.length - 1) return;
    const seg = this.segs[i];
    const dur = Number.isFinite(this.d.audio.duration) && this.d.audio.duration > 0
      ? this.d.audio.duration : (seg?.duration_s ?? this.avgDuration());
    b.fadeOut(dur + (seg?.pause_after_s ?? 0) + BGM_FADE_TAIL_S);
  }

  private playBgm(): void {
    const b = this.d.bgm;
    if (!b) return;
    try { void b.play(); } catch { /* 자동재생 차단은 무시 */ }
  }

  private emit(): void { this.d.onChange?.(this.getState()); }

  private segSeconds(s: AiMedSegment, avg: number): number {
    const speech = s.state === 'silent' ? 0 : (s.duration_s ?? avg);
    return speech + (s.pause_after_s ?? 0);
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
      return before + this.segSeconds(seg, avg) - rest + Math.max(0, rest - remaining / 1000);
    }
    return before;
  }
}

/** 초 → m:ss */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
