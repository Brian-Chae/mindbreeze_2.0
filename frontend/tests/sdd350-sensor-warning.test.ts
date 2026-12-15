import { describe, expect, it } from 'vitest';
import { sensorWarning } from '../src/components/class/player/host/sensor-warning';

describe('코치 센서 안내', () => {
  const partial = { seq: 1, missing: ['acc'], reason: 'partial', attempts: 2 };
  it('누락된 센서만 안내한다', () => {
    expect(sensorWarning(partial)).toContain('움직임');
    expect(sensorWarning(partial)).not.toContain('뇌파');
    expect(sensorWarning({ ...partial, missing: ['acc', 'ppg', 'eeg'], reason: 'offline' })).toContain('수업은 계속');
  });
  it('자연 복귀·상태 없음·잘못된 계약에는 안내하지 않는다', () => {
    for (const value of [null, undefined, { ...partial, missing: [], reason: 'recovered' },
      { ...partial, missing: ['acc', 'acc'] }, { ...partial, attempts: 3 }, { ...partial, seq: 0 }]) {
      expect(sensorWarning(value)).toBeNull();
    }
  });
});
