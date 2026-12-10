// SDD-338 F2 — 마이크 캡처. getUserMedia → AudioWorklet(인라인 Blob 모듈)로 샘플을 받아 16kHz 모노 PCM16 100ms 조각으로 낸다.
import { analyserLevel } from './audio-level';
import { micKindOf, type MicErrorKind } from './mic-error';
import { PcmChunker } from './pcm';

export type { MicErrorKind };

export class MicError extends Error {
  readonly kind: MicErrorKind;

  /** getUserMedia 가 낸 DOMException 이름(원인 판별용). */
  readonly domName: string | undefined;

  constructor(kind: MicErrorKind, message: string, domName?: string) {
    super(message);
    this.name = 'MicError';
    this.kind = kind;
    this.domName = domName;
  }
}

const WORKLET_SOURCE = `
class MbMicProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('mb-mic-processor', MbMicProcessor);
`;

export function isMicSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

export class MicCapture {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private node: AudioNode | null = null;
  private analyser: AnalyserNode | null = null;
  private levelFn: (() => number) | null = null;
  private muted = false;
  private onChunk: ((pcm: Uint8Array) => void) | null = null;
  private chunker: PcmChunker | null = null;
  private workletUrl: string | null = null;

  /** 마이크 권한을 얻고 장치를 연다(전송은 start 후). 거부·미지원이면 MicError. */
  async open(): Promise<void> {
    if (!isMicSupported()) throw new MicError('unsupported', '이 기기에서는 마이크를 쓸 수 없어요.', 'Unsupported');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      throw new MicError(micKindOf(name), '마이크를 열지 못했어요.', name);
    }
  }

  /** 음성 전송 시작. 약 100ms 단위로 onChunk 호출. */
  async start(onChunk: (pcm: Uint8Array) => void): Promise<void> {
    if (!this.stream) throw new MicError('failed', '마이크가 열려 있지 않아요.');
    this.onChunk = onChunk;
    const Ctor = (window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as typeof AudioContext;
    const ctx = new Ctor();
    this.ctx = ctx;
    if (ctx.state === 'suspended') await ctx.resume();
    this.chunker = new PcmChunker(ctx.sampleRate);
    const source = ctx.createMediaStreamSource(this.stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    this.analyser = analyser;
    this.levelFn = analyserLevel(analyser);
    const handle = (samples: Float32Array): void => {
      if (this.muted || !this.chunker) return;
      for (const chunk of this.chunker.push(samples)) this.onChunk?.(chunk);
    };
    if (ctx.audioWorklet && typeof Blob !== 'undefined' && typeof URL.createObjectURL === 'function') {
      this.workletUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
      await ctx.audioWorklet.addModule(this.workletUrl);
      const node = new AudioWorkletNode(ctx, 'mb-mic-processor');
      node.port.onmessage = (ev: MessageEvent<Float32Array>) => handle(ev.data);
      source.connect(node);
      // 일부 브라우저는 목적지에 이어져야 process 가 돈다. 무음 게인으로 연결한다.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      node.connect(mute);
      mute.connect(ctx.destination);
      this.node = node;
    } else {
      // AudioWorklet 미지원 폴백
      const sp = ctx.createScriptProcessor(2048, 1, 1);
      sp.onaudioprocess = (ev) => handle(new Float32Array(ev.inputBuffer.getChannelData(0)));
      source.connect(sp);
      sp.connect(ctx.destination);
      this.node = sp;
    }
  }

  /** 내 목소리 음량 0~1(물결 source). 음소거 중이면 0. */
  getLevel = (): number => (this.levelFn && !this.muted ? this.levelFn() : 0);

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.stream?.getAudioTracks().forEach((t) => { t.enabled = !muted; });
  }
  get isMuted(): boolean { return this.muted; }
  get hasAnalyser(): boolean { return this.analyser !== null; }

  stop(): void {
    this.onChunk = null;
    try { this.node?.disconnect(); } catch { /* 무시 */ }
    this.node = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.workletUrl) URL.revokeObjectURL(this.workletUrl);
    this.workletUrl = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.levelFn = null;
    this.analyser = null;
  }
}
