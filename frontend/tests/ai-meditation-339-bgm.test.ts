// @vitest-environment jsdom
// SDD-339 폴리시 — 배경음: 끝나갈 때 서서히 사라지기, 음량 곡선·저장, 기법별 기본 음원.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiMedSegment } from '../src/lib/api/ai-meditation';
import { MeditationPlayer, type PlayerAudio } from '../src/lib/ai-meditation/player';
import { SegmentLoader, type LoaderIO } from '../src/lib/ai-meditation/segment-loader';
import {
  BGM_TRACKS, DEFAULT_BGM_VOLUME, loadBgmVolume, pickBgmTrack, saveBgmTrack, saveBgmVolume, volumeToGain, type BgmChannel,
} from '../src/lib/ai-meditation/bgm-engine';

function fakeLoaderIO(): LoaderIO {
  return {
    fetchBlob: async (url) => ({ size: 1, u: url } as unknown as Blob),
    createUrl: (blob) => `blob:${(blob as unknown as { u: string }).u}`,
    revokeUrl: () => undefined,
  };
}

class FakeAudio implements PlayerAudio {
  src = ''; currentTime = 0; duration = 12; volume = 1; loop = false;
  onended: (() => void) | null = null; onerror: (() => void) | null = null;
  plays: string[] = []; paused = true;
  play() { this.paused = false; this.plays.push(this.src); }
  pause() { this.paused = true; }
}
class FakeBgm implements BgmChannel {
  paused = true; fades: number[] = []; plays = 0;
  play() { this.paused = false; this.plays += 1; }
  pause() { this.paused = true; }
  fadeOut(s: number) { this.fades.push(s); }
}
const seg = (i: number, pause = 6): AiMedSegment => ({ index: i, text: `문장${i}`, pause_after_s: pause, audio_url: `https://a/${i}.mp3`, duration_s: 10 });

describe('배경음 끝맺음 페이드', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('마지막 구간 낭독이 시작되면 그 구간 길이+쉼+여유만큼 서서히 줄이고, 끝나면 3초 더 걷어 낸 뒤 멈춘다', async () => {
    const audio = new FakeAudio(); const bgm = new FakeBgm();
    const p = new MeditationPlayer({ audio, bgm, loader: new SegmentLoader(fakeLoaderIO()) });
    p.setSegments([seg(0), seg(1, 7)], { complete: true, totalCount: 2 });
    p.start(); await vi.advanceTimersByTimeAsync(0);
    expect(bgm.fades).toEqual([]);                       // 첫 구간에서는 줄이지 않는다
    audio.onended?.(); await vi.advanceTimersByTimeAsync(6100);
    expect(bgm.fades).toEqual([12 + 7 + 4]);             // 마지막 구간: 낭독 12초 + 쉼 7초 + 여유 4초
    audio.onended?.(); await vi.advanceTimersByTimeAsync(7100);
    expect(p.getState().phase).toBe('ended');
    expect(bgm.fades).toEqual([23, 3]);
    expect(bgm.paused).toBe(false);                      // 뚝 끊지 않는다
    await vi.advanceTimersByTimeAsync(4100);
    expect(bgm.paused).toBe(true);
  });

  it('아직 생성 중(complete=false)이면 마지막으로 보이는 구간이어도 줄이지 않는다', async () => {
    const audio = new FakeAudio(); const bgm = new FakeBgm();
    const p = new MeditationPlayer({ audio, bgm, loader: new SegmentLoader(fakeLoaderIO()) });
    p.setSegments([seg(0)], { complete: false, totalCount: 3 });
    p.start(); await vi.advanceTimersByTimeAsync(0);
    expect(bgm.fades).toEqual([]);
  });

  it('fadeOut 이 없는 채널(구형)은 끝나면 바로 멈춘다', async () => {
    const audio = new FakeAudio(); const bgm = new FakeAudio();
    const p = new MeditationPlayer({ audio, bgm, loader: new SegmentLoader(fakeLoaderIO()) });
    p.setSegments([seg(0, 0)], { complete: true, totalCount: 1 });
    p.start(); await vi.advanceTimersByTimeAsync(0);
    audio.onended?.(); await vi.advanceTimersByTimeAsync(0);
    expect(p.getState().phase).toBe('ended');
    expect(bgm.paused).toBe(true);
  });
});

describe('배경음 설정', () => {
  beforeEach(() => { localStorage.clear(); });

  it('음량 곡선: 0 은 무음, 기본값은 최대의 1/4, 최대도 1 보다 충분히 작다', () => {
    expect(volumeToGain(0)).toBe(0);
    expect(volumeToGain(DEFAULT_BGM_VOLUME)).toBeCloseTo(volumeToGain(1) / 4, 6);
    expect(volumeToGain(1)).toBeLessThan(0.6);
    expect(volumeToGain(2)).toBe(volumeToGain(1));
  });

  it('음량·음원은 기기에 기억한다', () => {
    expect(loadBgmVolume()).toBe(DEFAULT_BGM_VOLUME);
    saveBgmVolume(0.3);
    expect(loadBgmVolume()).toBeCloseTo(0.3);
    expect(pickBgmTrack('breath').id).toBe('ocean');
    saveBgmTrack('rain');
    expect(pickBgmTrack('breath').id).toBe('rain');
  });

  it('기법별 기본 음원, 모르는 값은 숲', () => {
    expect(pickBgmTrack('body_scan').id).toBe('forest');
    expect(pickBgmTrack('loving_kindness').id).toBe('singing-bowl');
    expect(pickBgmTrack('grounding').id).toBe('rain');
    expect(pickBgmTrack(null).id).toBe('forest');
    expect(BGM_TRACKS.every((t) => t.src.startsWith('/bgm/aim/'))).toBe(true);
  });
});
