// SDD-338 F2 — PCM 변환 유틸. 마이크 Float32(기기 샘플레이트) → 16kHz 모노 PCM16, 서버 PCM16(24kHz) → Float32.

export const MIC_RATE = 16000;
export const PLAY_RATE = 24000;
/** 약 100ms 단위(16kHz) 전송. */
export const CHUNK_SAMPLES = 1600;

export function base64FromBytes(bytes: Uint8Array): string {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

export function bytesFromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/** 리틀엔디언 PCM16 바이트 → Float32(-1~1). */
export function pcm16ToFloat32(bytes: Uint8Array): Float32Array {
  const n = Math.floor(bytes.length / 2);
  const out = new Float32Array(n);
  const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
  for (let i = 0; i < n; i += 1) out[i] = view.getInt16(i * 2, true) / 32768;
  return out;
}

/** Float32(-1~1) → 리틀엔디언 PCM16 바이트. */
export function float32ToPcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 32768 : s * 32767, true);
  }
  return out;
}

/**
 * 입력(inRate)을 16kHz 로 선형 보간 다운샘플하고 CHUNK_SAMPLES 단위로 묶어 PCM16 바이트로 내보낸다.
 * 처리하지 못한 꼬리 샘플과 소수 위치를 보존해 블록 경계에서도 소리가 끊기지 않는다.
 */
export class PcmChunker {
  private pos = 0; // tail 기준 다음 출력 샘플의 소수 인덱스
  private tail = new Float32Array(0);
  private out: number[] = [];

  private readonly inRate: number;
  private readonly outRate: number;
  private readonly chunk: number;

  constructor(inRate: number, outRate = MIC_RATE, chunk = CHUNK_SAMPLES) {
    this.inRate = inRate;
    this.outRate = outRate;
    this.chunk = chunk;
  }

  push(input: Float32Array): Uint8Array[] {
    const ratio = this.inRate / this.outRate;
    const data = new Float32Array(this.tail.length + input.length);
    data.set(this.tail, 0);
    data.set(input, this.tail.length);
    const chunks: Uint8Array[] = [];
    while (this.pos + 1 < data.length) {
      const i0 = Math.floor(this.pos);
      const frac = this.pos - i0;
      this.out.push(data[i0] + (data[i0 + 1] - data[i0]) * frac);
      this.pos += ratio;
      if (this.out.length >= this.chunk) {
        chunks.push(float32ToPcm16(Float32Array.from(this.out.splice(0, this.chunk))));
      }
    }
    const drop = Math.min(Math.floor(this.pos), data.length);
    this.tail = data.slice(drop);
    this.pos -= drop;
    return chunks;
  }
}
