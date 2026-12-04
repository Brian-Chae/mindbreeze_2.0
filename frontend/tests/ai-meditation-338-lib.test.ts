// @vitest-environment jsdom
// SDD-338 — AI 대화형 맞춤 명상 프론트 라이브러리 검증(QA338-32/33/34/35/37 + 보조)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api/client';
import { aiMedErrorCode, type AiMedSegment } from '../src/lib/api/ai-meditation';
import { flowReducer, initialFlow, eventForApiError, freeCountLabel } from '../src/lib/ai-meditation/flow';
import { LiveClient, type LiveMic, type LivePlayer, type LiveSocket, type LiveTurn } from '../src/lib/ai-meditation/live-client';
import { buildAudioMessage, buildConnectUrl, buildSetupMessage, frameToText, parseServerMessage } from '../src/lib/ai-meditation/live-protocol';
import { MeditationPlayer, formatClock, type PlayerAudio } from '../src/lib/ai-meditation/player';
import { SegmentLoader, type LoaderIO } from '../src/lib/ai-meditation/segment-loader';
import { PcmChunker, base64FromBytes, bytesFromBase64, float32ToPcm16, pcm16ToFloat32 } from '../src/lib/ai-meditation/pcm';
import { PcmPlayer, type PlayerAudioContext, type PlayerSource } from '../src/lib/ai-meditation/pcm-player';
import { RippleWaves } from '../src/lib/ai-meditation/waves';
import { rmsToLevel } from '../src/lib/ai-meditation/audio-level';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

// ── QA338-32 물결 ────────────────────────────────────────
function fakeCanvas() {
  const ys = new Map<number, number>(); // x → y (마지막 프레임, 같은 입자끼리 비교)
  const ctx = {
    setTransform: vi.fn(), clearRect: vi.fn(() => { ys.clear(); }), fillRect: vi.fn((x: number, y: number) => { ys.set(Math.round(x * 1000), y); }),
    beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), addColorStop: vi.fn(), fillStyle: '', globalCompositeOperation: '',
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  };
  const canvas = { getContext: () => ctx, getBoundingClientRect: () => ({ width: 300, height: 200 }), width: 0, height: 0 } as unknown as HTMLCanvasElement;
  return { canvas, ctx, ys };
}
function runFrames(w: RippleWaves, n: number): void { for (let i = 0; i < n; i += 1) w.frame(1000 + i * 16.7); }

describe('QA338-32 waves', () => {
  it('레벨 0 과 0.8 은 진폭(입자 y 변위)이 다르다', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1));
    const quiet = fakeCanvas(); const loud = fakeCanvas();
    const a = new RippleWaves(quiet.canvas, { seed: 3 }); a.setSource(() => 0);
    const b = new RippleWaves(loud.canvas, { seed: 3 }); b.setSource(() => 0.8);
    runFrames(a, 120); runFrames(b, 120);
    expect(b.getLevel()).toBeGreaterThan(0.6);
    expect(a.getLevel()).toBeLessThan(0.05);
    let sum = 0; let n = 0;
    quiet.ys.forEach((y, key) => { const other = loud.ys.get(key); if (other !== undefined) { sum += Math.abs(y - other); n += 1; } });
    expect(n).toBeGreaterThan(50);
    expect(sum / n).toBeGreaterThan(0.2);
    a.destroy(); b.destroy();
  });

  it('prefers-reduced-motion 이면 한 번만 그리고 rAF 를 쓰지 않는다', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const raf = vi.fn(() => 1);
    vi.stubGlobal('requestAnimationFrame', raf);
    const { canvas, ctx } = fakeCanvas();
    const w = new RippleWaves(canvas, { breath: true });
    expect(raf).not.toHaveBeenCalled();
    expect(w.isAnimating()).toBe(false);
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    w.destroy();
  });

  it('움직임 허용이면 rAF 로 구동하고 destroy 가 멈춘다', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const raf = vi.fn(() => 7);
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const w = new RippleWaves(fakeCanvas().canvas);
    expect(raf).toHaveBeenCalled();
    w.destroy();
    expect(cancel).toHaveBeenCalledWith(7);
  });

  it('RMS → 레벨: 무음 0, 큰 소리 1 에 가깝다', () => {
    expect(rmsToLevel(0)).toBe(0);
    expect(rmsToLevel(0.3)).toBeGreaterThan(0.9);
  });
});

// ── QA338-33 live-client ─────────────────────────────────
class FakeSocket implements LiveSocket {
  readyState = 1; sent: string[] = [];
  onopen: (() => void) | null = null; onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null; onerror: (() => void) | null = null;
  constructor(public url: string) {}
  send(d: string) { this.sent.push(d); }
  close() { this.readyState = 3; }
  recv(obj: unknown) { this.onmessage?.({ data: typeof obj === 'string' ? obj : JSON.stringify(obj) }); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));
function harness(extra: Partial<{ maxReconnects: number }> = {}) {
  const sockets: FakeSocket[] = [];
  const player: LivePlayer = { enqueue: vi.fn(), clear: vi.fn(), close: vi.fn(), isPlaying: false, getLevel: () => 0, onActiveChange: null };
  let chunkCb: ((p: Uint8Array) => void) | null = null;
  const mic: LiveMic = { start: vi.fn(async (cb) => { chunkCb = cb; }), stop: vi.fn(), getLevel: () => 0, setMuted: vi.fn(), isMuted: false };
  const turns: LiveTurn[] = []; const onReady = vi.fn(); const onFail = vi.fn();
  const getToken = vi.fn(async () => ({ token: 'tok/+=', model: 'gemini-3.8-live', ws_url: 'wss://example.test/ws', expires_at: '', voice: 'Achird' }));
  const client = new LiveClient({
    getToken, player, mic, onTurn: (t) => turns.push(t), onReady, onFail,
    createSocket: (url) => { const s = new FakeSocket(url); sockets.push(s); return s; }, ...extra,
  });
  return { client, sockets, player, mic, turns, onReady, onFail, getToken, chunk: (p: Uint8Array) => chunkCb?.(p) };
}

describe('QA338-33 live-client', () => {
  it('접속 URL 에 토큰이 인코딩되고 open 후 setup 을 보낸다', async () => {
    const h = harness();
    await h.client.start();
    const s = h.sockets[0];
    expect(s.url).toBe('wss://example.test/ws?access_token=tok%2F%2B%3D');
    s.onopen?.();
    expect(JSON.parse(s.sent[0])).toEqual({ setup: { model: 'models/gemini-3.8-live' } });
  });

  it('setupComplete → ready, AI 먼저 말하기 요청, 마이크 시작', async () => {
    const h = harness();
    await h.client.start();
    const s = h.sockets[0]; s.onopen?.();
    s.recv({ setupComplete: {} });
    await tick();
    expect(h.client.isReady).toBe(true);
    expect(h.onReady).toHaveBeenCalledTimes(1);
    expect(h.mic.start).toHaveBeenCalledTimes(1);
    const kickoff = JSON.parse(s.sent[1]);
    expect(kickoff.clientContent.turnComplete).toBe(true);
    expect(kickoff.clientContent.turns[0].parts[0].text).toBe('(대화 시작)');
    h.chunk(new Uint8Array([1, 2, 3, 4]));
    expect(JSON.parse(s.sent[2]).realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000');
  });

  it('오디오 조각은 재생 큐로, interrupted 는 큐 비움, turnComplete 는 전사 콜백 1회', async () => {
    const h = harness();
    await h.client.start();
    const s = h.sockets[0]; s.onopen?.(); s.recv({ setupComplete: {} }); await tick();
    s.recv({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAAA', mimeType: 'audio/pcm;rate=24000' } }] } } }); await tick();
    expect(h.player.enqueue).toHaveBeenCalledWith('AAAA');
    s.recv({ serverContent: { inputTranscription: { text: '어깨가 ' } } });
    s.recv({ serverContent: { inputTranscription: { text: '뭉쳤어요' } } });
    s.recv({ serverContent: { outputTranscription: { text: '아이고, ' } } });
    s.recv({ serverContent: { outputTranscription: { text: '그렇군요.' } } });
    await tick();
    s.recv({ serverContent: { interrupted: true } }); await tick();
    expect(h.player.clear).toHaveBeenCalledTimes(1);
    expect(h.turns).toHaveLength(0);
    s.recv({ serverContent: { turnComplete: true } }); await tick();
    expect(h.turns).toEqual([{ user: '어깨가 뭉쳤어요', ai: '아이고, 그렇군요.', id: expect.any(String) }]);
    s.recv({ serverContent: { turnComplete: true } }); await tick();
    expect(h.turns).toHaveLength(1); // 빈 턴은 보내지 않는다
  });

  it('Blob 프레임도 해석한다', async () => {
    const h = harness();
    await h.client.start();
    const s = h.sockets[0]; s.onopen?.();
    s.onmessage?.({ data: new Blob([JSON.stringify({ setupComplete: {} })]) });
    await new Promise((r) => setTimeout(r, 20));
    expect(h.client.isReady).toBe(true);
  });

  it('닫히면 새 토큰으로 한 번 재연결하고, 또 닫히면 실패를 알린다', async () => {
    const h = harness();
    await h.client.start();
    h.sockets[0].onclose?.({ code: 1011 }); await tick(); await tick();
    expect(h.getToken).toHaveBeenCalledTimes(2);
    expect(h.sockets).toHaveLength(2);
    expect(h.onFail).not.toHaveBeenCalled();
    h.sockets[1].onclose?.({ code: 1007 }); await tick();
    expect(h.onFail).toHaveBeenCalledWith('closed');
    expect(h.mic.stop).toHaveBeenCalled();
  });

  it('토큰 발급 실패는 connect 실패, close() 후에는 콜백이 없다', async () => {
    const h = harness();
    h.getToken.mockRejectedValueOnce(new Error('x'));
    await h.client.start();
    expect(h.onFail).toHaveBeenCalledWith('connect');
    const h2 = harness();
    await h2.client.start();
    h2.client.close();
    h2.sockets[0].onclose?.({ code: 1000 }); await tick();
    expect(h2.onFail).not.toHaveBeenCalled();
  });

  it('프로토콜 파서·빌더', () => {
    expect(parseServerMessage('not json')).toEqual([]);
    expect(parseServerMessage(JSON.stringify({ serverContent: { turnComplete: true, interrupted: true } })).map((e) => e.type)).toEqual(['interrupted', 'turnComplete']);
    expect(buildSetupMessage('m')).toBe('{"setup":{"model":"models/m"}}');
    expect(buildConnectUrl('wss://a?x=1', 't')).toBe('wss://a?x=1&access_token=t');
    expect(JSON.parse(buildAudioMessage('QQ==')).realtimeInput.audio.data).toBe('QQ==');
    return expect(frameToText(42)).resolves.toBeNull();
  });
});

describe('PCM', () => {
  it('base64·PCM16 왕복', () => {
    const f = Float32Array.from([0, 0.5, -0.5, 1, -1]);
    const back = pcm16ToFloat32(bytesFromBase64(base64FromBytes(float32ToPcm16(f))));
    f.forEach((v, i) => expect(back[i]).toBeCloseTo(v, 2));
  });
  it('48kHz → 16kHz 다운샘플은 100ms(1600샘플=3200바이트) 단위, 블록 경계에서도 개수가 맞다', () => {
    const c = new PcmChunker(48000);
    let total = 0;
    for (let i = 0; i < 100; i += 1) for (const ch of c.push(new Float32Array(128).fill(0.2))) { expect(ch.length).toBe(3200); total += 1; }
    // 100 블록 × 128 샘플 = 12800 샘플(48k) → 4266 샘플(16k) → 조각 2개
    expect(total).toBe(2);
  });
  it('44.1kHz 입력도 처리한다', () => {
    const c = new PcmChunker(44100);
    const out = c.push(new Float32Array(44100));
    expect(out.length).toBe(10);
  });
});

describe('PcmPlayer 재생 큐', () => {
  function fakeCtx() {
    const started: { when: number; src: PlayerSource }[] = [];
    const ctx: PlayerAudioContext = {
      currentTime: 1, destination: {},
      createBuffer: (_c, len, rate) => ({ duration: len / rate, getChannelData: () => new Float32Array(len) }),
      createBufferSource: () => { const src: PlayerSource = { buffer: null, onended: null, connect: vi.fn(), start: (w) => { started.push({ when: w ?? 0, src }); }, stop: vi.fn() }; return src; },
      createGain: () => ({ gain: { value: 1 }, connect: vi.fn() }),
      createAnalyser: () => { throw new Error('no analyser'); },
    };
    return { ctx, started };
  }
  const chunk = base64FromBytes(float32ToPcm16(new Float32Array(2400).fill(0.1))); // 100ms @24k
  it('조각을 끊김 없이 이어 붙이고 interrupted 시 비운다', () => {
    const { ctx, started } = fakeCtx();
    const p = new PcmPlayer(ctx);
    const active: boolean[] = []; p.onActiveChange = (a) => active.push(a);
    p.enqueue(chunk); p.enqueue(chunk);
    expect(started[1].when).toBeCloseTo(started[0].when + 0.1, 5);
    expect(p.isPlaying).toBe(true);
    p.clear();
    expect(p.isPlaying).toBe(false);
    expect(started[0].src.stop).toHaveBeenCalled();
    expect(active).toEqual([true, false]);
  });
  it('소스가 끝나면 isPlaying 이 꺼진다', () => {
    const { ctx, started } = fakeCtx();
    const p = new PcmPlayer(ctx);
    p.enqueue(chunk);
    started[0].src.onended?.();
    expect(p.isPlaying).toBe(false);
  });
});

// ── QA338-34/35 단계 전이·오류 매핑 ─────────────────────
describe('QA338-34 단계 전이', () => {
  it('start → consent → voice → preparing → playing → done', () => {
    let s = flowReducer(initialFlow, { type: 'REQUEST_START', mode: 'voice', consented: false });
    expect(s.stage).toBe('consent');
    s = flowReducer(s, { type: 'CONSENTED' });
    expect(s.stage).toBe('voice');
    s = flowReducer(s, { type: 'PLAN_STARTED' });
    expect(s.stage).toBe('preparing');
    s = flowReducer(s, { type: 'PLAY' });
    expect(s.stage).toBe('playing');
    s = flowReducer(s, { type: 'PLAY_ENDED' });
    expect(s.stage).toBe('done');
  });
  it('동의 취소는 시작으로, 이미 동의했으면 곧바로 대화로', () => {
    let s = flowReducer(initialFlow, { type: 'REQUEST_START', mode: 'text', consented: false });
    expect(flowReducer(s, { type: 'CONSENT_CANCEL' }).stage).toBe('start');
    s = flowReducer(initialFlow, { type: 'REQUEST_START', mode: 'text', consented: true });
    expect(s.stage).toBe('text');
  });
  it('재생 전에는 PLAY_ENDED 가 아닌 PLAY 만 playing 으로 보낸다', () => {
    expect(flowReducer(initialFlow, { type: 'PLAY' }).stage).toBe('start');
  });
  it('무료 횟수 문구', () => {
    expect(freeCountLabel(3, 0)).toBe('무료 3회 중 첫 번째');
    expect(freeCountLabel(3, 2)).toBe('무료 3회 중 세 번째');
  });
});

function apiErr(status: number, code: string) { return new ApiError(status, 'x', { detail: { code } }); }
describe('QA338-35/36 오류 코드 → 화면', () => {
  it('402 → 한도 안내, 403 동의 → 동의 시트, 위기 → 위기 화면', () => {
    expect(eventForApiError(apiErr(402, 'AI_MED_FREE_LIMIT'), 'voice')).toEqual({ type: 'LIMIT' });
    expect(eventForApiError(apiErr(403, 'AI_MED_CONSENT_REQUIRED'), 'text')).toEqual({ type: 'CONSENT_REQUIRED', mode: 'text' });
    // SDD-339 L1-12: 닫힌 세션은 일반 안내(안전 중단 여부는 페이지가 세션 상태로 확인), 위기는 AI_MED_CRISIS 코드
    expect(eventForApiError(apiErr(409, 'AI_MED_SESSION_CLOSED'), 'text').type).toBe('ERROR');
    expect(eventForApiError(apiErr(409, 'AI_MED_CRISIS'), 'text')).toEqual({ type: 'CRISIS' });
    expect(flowReducer(initialFlow, { type: 'LIMIT' }).stage).toBe('limit');
    expect(flowReducer(initialFlow, { type: 'CRISIS' }).stage).toBe('crisis');
  });
  it('마이크 거부 → 글 대화 + 안내', () => {
    const s = flowReducer(initialFlow, { type: 'MIC_UNAVAILABLE', notice: '글로 이야기해요' });
    expect(s.stage).toBe('text');
    expect(s.notice).toBe('글로 이야기해요');
  });
  it('토큰 한도·모드 불일치는 글로, 그 밖은 오류 화면', () => {
    expect(eventForApiError(apiErr(429, 'AI_MED_TOKEN_LIMIT'), 'voice').type).toBe('SWITCH_TO_TEXT');
    expect(eventForApiError(apiErr(503, 'AI_MED_LLM_UNAVAILABLE'), 'text').type).toBe('ERROR');
    expect(eventForApiError(new Error('network'), 'text').type).toBe('ERROR');
  });
  it('detail.code 추출', () => {
    expect(aiMedErrorCode(apiErr(402, 'AI_MED_FREE_LIMIT'))).toBe('AI_MED_FREE_LIMIT');
    expect(aiMedErrorCode(apiErr(400, 'SOMETHING_ELSE'))).toBeNull();
    expect(aiMedErrorCode(new Error('x'))).toBeNull();
  });
});

// ── QA338-37 재생기 ──────────────────────────────────────
class FakeAudio implements PlayerAudio {
  src = ''; currentTime = 0; duration = 0; volume = 1; loop = false;
  onended: (() => void) | null = null; onerror: (() => void) | null = null;
  plays: string[] = []; paused = true;
  play() { this.paused = false; this.plays.push(this.src); }
  pause() { this.paused = true; }
}
const seg = (i: number, ready = true, pause = 6): AiMedSegment => ({ index: i, text: `문장${i}`, pause_after_s: pause, audio_url: ready ? `https://a/${i}.mp3` : null, duration_s: ready ? 10 : null });

/** 네트워크 없이 즉시 성공하는 로더 입출력. Object URL 은 `blob:<원본 URL>` 로 흉내 낸다. */
export function fakeLoaderIO(): LoaderIO {
  return {
    fetchBlob: async (url) => ({ size: 1, u: url } as unknown as Blob),
    createUrl: (blob) => `blob:${(blob as unknown as { u: string }).u}`,
    revokeUrl: () => undefined,
  };
}

describe('QA338-37 재생기', () => {
  function setup() {
    vi.useFakeTimers();
    const audio = new FakeAudio(); const bgm = new FakeAudio();
    const changes: string[] = [];
    const p = new MeditationPlayer({ audio, bgm, loader: new SegmentLoader(fakeLoaderIO()), onChange: (s) => changes.push(`${s.index}:${s.phase}`) });
    const settle = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0); };
    return { audio, bgm, p, changes, settle };
  }
  it('구간을 순서대로 재생하고 pause_after_s 만큼 쉰 뒤 다음으로 간다', async () => {
    const { audio, bgm, p, settle } = setup();
    p.setSegments([seg(0), seg(1)], { complete: true, totalCount: 2 });
    p.start(); await settle();
    expect(audio.plays).toEqual(['blob:https://a/0.mp3']);
    expect(bgm.volume).toBe(0.18);
    expect(bgm.loop).toBe(true);
    expect(bgm.paused).toBe(false);
    audio.onended?.();
    expect(p.getState().phase).toBe('resting');
    await vi.advanceTimersByTimeAsync(5900);
    expect(audio.plays).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(audio.plays).toEqual(['blob:https://a/0.mp3', 'blob:https://a/1.mp3']);
    audio.onended?.();
    await vi.advanceTimersByTimeAsync(6100);
    expect(p.getState().phase).toBe('ended');
    expect(bgm.paused).toBe(true);
  });
  it('다음 구간이 미준비면 기다렸다가 준비되면 이어 간다(BGM 도 함께 대기)', async () => {
    const { audio, bgm, p, settle } = setup();
    p.setSegments([seg(0), seg(1, false)], { complete: false, totalCount: 2 });
    p.start(); await settle();
    audio.onended?.();
    await vi.advanceTimersByTimeAsync(6100);
    expect(p.getState().phase).toBe('waiting');
    expect(bgm.paused).toBe(true);
    expect(audio.plays).toHaveLength(1);
    p.setSegments([seg(0), seg(1)], { complete: true, totalCount: 2 });
    await settle();
    expect(p.getState().phase).toBe('playing');
    expect(bgm.paused).toBe(false);
    expect(audio.plays[1]).toBe('blob:https://a/1.mp3');
  });
  it('쉬는 중 일시정지하면 타이머가 멈추고 재개하면 남은 시간만 쉰다', async () => {
    const { audio, p, settle } = setup();
    p.setSegments([seg(0), seg(1)], { complete: true, totalCount: 2 });
    p.start(); await settle(); audio.onended?.();
    await vi.advanceTimersByTimeAsync(2000);
    p.pause();
    await vi.advanceTimersByTimeAsync(30000);
    expect(audio.plays).toHaveLength(1);
    p.resume();
    await vi.advanceTimersByTimeAsync(3900);
    expect(audio.plays).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(audio.plays).toHaveLength(2);
  });
  it('재생 중 일시정지·재개, 전체 시간은 Σ(길이+쉼), 미준비 구간은 평균으로 추정', async () => {
    const { audio, p, settle } = setup();
    p.setSegments([seg(0), seg(1), seg(2, false)], { complete: false, totalCount: 3 });
    p.start(); await settle();
    expect(p.getState().total).toBe(10 + 6 + 10 + 6 + (10 + 6));
    audio.currentTime = 4;
    expect(p.getState().elapsed).toBe(4);
    p.pause(); expect(audio.paused).toBe(true); expect(p.getState().phase).toBe('paused');
    p.resume(); expect(audio.paused).toBe(false); expect(p.getState().phase).toBe('playing');
  });
  it('이전/다음 구간 건너뛰기', async () => {
    const { audio, p, settle } = setup();
    p.setSegments([seg(0), seg(1), seg(2)], { complete: true, totalCount: 3 });
    p.start(); await settle();
    p.skip(1); await settle(); expect(p.getState().index).toBe(1);
    p.skip(-1); await settle(); expect(p.getState().index).toBe(0);
    expect(audio.plays.at(-1)).toBe('blob:https://a/0.mp3');
  });
  it('시계 표기', () => { expect(formatClock(252)).toBe('4:12'); expect(formatClock(-3)).toBe('0:00'); });
});
