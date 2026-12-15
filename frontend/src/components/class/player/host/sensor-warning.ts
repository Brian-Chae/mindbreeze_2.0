const labels = new Map([['eeg', '뇌파'], ['ppg', '맥파'], ['acc', '움직임']]);

export function sensorWarning(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const { seq, missing, reason, attempts } = value as Record<string, unknown>;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1
    || typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 0 || attempts > 2
    || !Array.isArray(missing) || !missing.every(key => typeof key === 'string' && labels.has(key))
    || new Set(missing).size !== missing.length) return null;
  if (reason === 'offline' && missing.length === 3) return '밴드 측정이 중단됐습니다. 수업은 계속 진행됩니다.';
  if (reason !== 'partial' || missing.length === 0 || missing.length >= 3) return null;
  return missing.map(key => labels.get(key)).join('·') + ' 측정이 중단됐습니다. 수업 후 밴드를 점검해 주세요.';
}
