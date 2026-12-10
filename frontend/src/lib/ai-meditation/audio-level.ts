// SDD-338 — 오디오 음량(0~1) 계산. AnalyserNode 의 RMS 를 dB 로 바꿔 시안(waves.js)과 같은 곡선으로 정규화한다.

export const clamp = (v: number, a = 0, b = 1): number => Math.max(a, Math.min(b, v));

/** RMS(0~1) → 0~1 레벨. -46dB 이하는 0, -12dB 이상은 1. */
export function rmsToLevel(rms: number): number {
  return clamp((20 * Math.log10(rms + 1e-6) + 46) / 34);
}

/** 시간 영역 샘플의 RMS. */
export function computeRms(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** AnalyserNode 로 현재 음량(0~1)을 읽는 함수를 만든다. */
export function analyserLevel(analyser: AnalyserNode): () => number {
  const buf = new Float32Array(analyser.fftSize);
  return () => {
    analyser.getFloatTimeDomainData(buf);
    return rmsToLevel(computeRms(buf));
  };
}
