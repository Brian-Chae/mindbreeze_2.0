// SDD-338 F2 — AI 목소리(PCM16 24kHz) 재생 큐. 조각을 끊김 없이 이어 붙이고, 끼어들면 즉시 비운다.
import { analyserLevel } from './audio-level';
import { PLAY_RATE, bytesFromBase64, pcm16ToFloat32 } from './pcm';

/** 테스트에서 가짜로 바꿀 수 있는 최소 AudioContext 표면. */
export interface PlayerAudioContext {
  readonly currentTime: number;
  readonly state?: string;
  readonly destination: unknown;
  createBuffer(channels: number, length: number, rate: number): {
    copyToChannel?(src: Float32Array, ch: number): void;
    getChannelData(ch: number): Float32Array;
    duration: number;
  };
  createBufferSource(): PlayerSource;
  createGain(): { gain: { value: number }; connect(n: unknown): unknown };
  createAnalyser(): AnalyserNode;
  resume?(): Promise<void>;
  close?(): Promise<void>;
}

export interface PlayerSource {
  buffer: unknown;
  onended: (() => void) | null;
  connect(n: unknown): unknown;
  start(when?: number): void;
  stop(): void;
}

export class PcmPlayer {
  private readonly ctx: PlayerAudioContext;
  private readonly gain: { connect(n: unknown): unknown };
  private readonly levelFn: (() => number) | null;
  private readonly sources = new Set<PlayerSource>();
  private nextTime = 0;
  private active = false;
  private closed = false;

  /** 재생 큐가 비었다가 채워지거나(true), 모두 끝났을 때(false) 호출. */
  onActiveChange: ((active: boolean) => void) | null = null;

  constructor(ctx?: PlayerAudioContext) {
    this.ctx = ctx ?? createDefaultContext();
    this.gain = this.ctx.createGain();
    let analyser: AnalyserNode | null;
    try {
      analyser = this.ctx.createAnalyser();
      analyser.fftSize = 1024;
    } catch {
      analyser = null;
    }
    this.levelFn = analyser ? analyserLevel(analyser) : null;
    if (analyser) {
      this.gain.connect(analyser);
      analyser.connect(this.ctx.destination as AudioNode);
    } else {
      this.gain.connect(this.ctx.destination);
    }
    void this.ctx.resume?.();
  }

  /** 사용자 제스처 안에서 한 번 호출해 두면 iOS 에서 재생이 막히지 않는다. */
  resume(): void { void this.ctx.resume?.(); }

  get isPlaying(): boolean { return this.sources.size > 0; }
  get queued(): number { return this.sources.size; }
  /** 재생 음량 0~1(물결 source). */
  getLevel = (): number => (this.levelFn && this.isPlaying ? this.levelFn() : 0);

  enqueue(b64: string): void {
    if (this.closed) return;
    const floats = pcm16ToFloat32(bytesFromBase64(b64));
    if (floats.length === 0) return;
    const buffer = this.ctx.createBuffer(1, floats.length, PLAY_RATE);
    if (buffer.copyToChannel) buffer.copyToChannel(floats, 0);
    else buffer.getChannelData(0).set(floats);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gain);
    // 지연 누적 없이 이어 붙인다(gapless). 큐가 비어 있었다면 현재 시각 + 소량 여유부터.
    const startAt = Math.max(this.ctx.currentTime + 0.02, this.nextTime);
    src.onended = () => {
      this.sources.delete(src);
      this.updateActive();
    };
    this.sources.add(src);
    src.start(startAt);
    this.nextTime = startAt + buffer.duration;
    this.updateActive();
  }

  /** 끼어들기: 큐의 모든 소스를 멈추고 비운다. */
  clear(): void {
    const old = Array.from(this.sources);
    this.sources.clear();
    for (const s of old) {
      s.onended = null;
      try { s.stop(); } catch { /* 이미 끝난 소스 */ }
    }
    this.nextTime = 0;
    this.updateActive();
  }

  close(): void {
    if (this.closed) return;
    this.clear();
    this.closed = true;
    this.onActiveChange = null;
    void this.ctx.close?.();
  }

  private updateActive(): void {
    const now = this.sources.size > 0;
    if (now === this.active) return;
    this.active = now;
    this.onActiveChange?.(now);
  }
}

function createDefaultContext(): PlayerAudioContext {
  const Ctor = (window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as typeof AudioContext;
  // 재생용 24kHz. 지원하지 않는 환경이면 기본 레이트로 두고 브라우저가 리샘플한다(AudioBuffer 가 24k 로 생성됨).
  try {
    return new Ctor({ sampleRate: PLAY_RATE }) as unknown as PlayerAudioContext;
  } catch {
    return new Ctor() as unknown as PlayerAudioContext;
  }
}
