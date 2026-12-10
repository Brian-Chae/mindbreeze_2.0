// @vitest-environment jsdom
// SDD-339 W-CORE — 명상 전환(동의 판정·도구 호출·단일 전환)·낭독 신뢰성(구간 실패 복구)·페이지 상태기계 검증.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiMedSegment } from '../src/lib/api/ai-meditation';
import {
  flowReducer, initialFlow, isConsentUtterance, isMeditationOffer, TRANSITION_LINE,
} from '../src/lib/ai-meditation/flow';
import { LiveClient, type LiveMic, type LivePlayer, type LiveSocket } from '../src/lib/ai-meditation/live-client';
import { buildToolResponseMessage, parseServerMessage } from '../src/lib/ai-meditation/live-protocol';
import { MeditationPlayer, type PlayerAudio, type PlayerState, type RefreshedSegments } from '../src/lib/ai-meditation/player';
import { LoadError, SegmentLoader, type LoaderIO } from '../src/lib/ai-meditation/segment-loader';
import { planWithRecovery, TransitionController, type TransitionSteps } from '../src/lib/ai-meditation/transition';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

// ── 동의 판정 ────────────────────────────────────────────
describe('isConsentUtterance — 완결 동의만', () => {
  it.each(['좋아', '응', '그래', '시작하자', '좋아요 해볼게', '좋아.', '응, 좋아!', '네 시작해요', '좋아요 해볼게요', 'OK'])('동의: %s', (t) => {
    expect(isConsentUtterance(t)).toBe(true);
  });
  it.each(['아니 더 얘기할래', '응 근데', '잠깐', '아니', '좋아 근데 어깨가 아파요', '', '   ', '음… 글쎄', '조금만 더 이야기하고요'])('동의 아님: %s', (t) => {
    expect(isConsentUtterance(t)).toBe(false);
  });
  it('AI 제안 문장 판정', () => {
    expect(isMeditationOffer('오늘 이야기로 몸의 긴장을 푸는 짧은 명상 해 볼까요?')).toBe(true);
    expect(isMeditationOffer('어깨가 많이 뭉쳤군요. 언제부터 그랬어요?')).toBe(false);
    expect(isMeditationOffer('명상은 마음을 가라앉히는 데 도움이 돼요.')).toBe(false);
  });
});

// ── 프로토콜 ────────────────────────────────────────────
describe('Live 프로토콜 — toolCall', () => {
  it('최상위 toolCall·toolCallCancellation 을 serverContent 와 독립으로 파싱한다', () => {
    const ev = parseServerMessage(JSON.stringify({ toolCall: { functionCalls: [{ id: 'c1', name: 'start_meditation', args: {} }] } }));
    expect(ev).toEqual([{ type: 'toolCall', calls: [{ id: 'c1', name: 'start_meditation', args: {} }] }]);
    expect(parseServerMessage(JSON.stringify({ toolCallCancellation: { ids: ['c1'] } }))).toEqual([{ type: 'toolCancel', ids: ['c1'] }]);
    // id 없는 호출은 버린다
    expect(parseServerMessage(JSON.stringify({ toolCall: { functionCalls: [{ name: 'start_meditation' }] } }))).toEqual([]);
  });
  it('toolResponse 빌더', () => {
    expect(JSON.parse(buildToolResponseMessage('c1', 'start_meditation', { accepted: true }))).toEqual({
      toolResponse: { functionResponses: [{ id: 'c1', name: 'start_meditation', response: { accepted: true } }] },
    });
  });
});

// ── LiveClient 전환 ──────────────────────────────────────
class FakeSocket implements LiveSocket {
  readyState = 1; sent: string[] = [];
  onopen: (() => void) | null = null; onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null; onerror: (() => void) | null = null;
  constructor(public url: string) {}
  send(d: string) { this.sent.push(d); }
  close() { this.readyState = 3; }
  recv(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const audioMsg = (d: string) => ({ serverContent: { modelTurn: { parts: [{ inlineData: { data: d, mimeType: 'audio/pcm;rate=24000' } }] } } });
const said = (text: string) => ({ serverContent: { inputTranscription: { text } } });
const modelSaid = (text: string) => ({ serverContent: { outputTranscription: { text } } });
const done = { serverContent: { turnComplete: true } };

async function liveHarness() {
  const sockets: FakeSocket[] = [];
  const player: LivePlayer = { enqueue: vi.fn(), clear: vi.fn(), close: vi.fn(), isPlaying: false, getLevel: () => 0, onActiveChange: null };
  const mic: LiveMic = { start: vi.fn(async () => undefined), stop: vi.fn(), getLevel: () => 0, setMuted: vi.fn(), isMuted: false };
  const onConsent = vi.fn(); const turns: { user: string; ai: string; id?: string }[] = [];
  const client = new LiveClient({
    getToken: async () => ({ token: 't', model: 'm', ws_url: 'wss://x/ws', expires_at: '', voice: 'v' }),
    player, mic, onTurn: (t) => turns.push(t), onFail: vi.fn(), onConsent, settleMs: 15,
    createSocket: (url) => { const s = new FakeSocket(url); sockets.push(s); return s; },
  });
  await client.start();
  const s = sockets[0]; s.onopen?.(); s.recv({ setupComplete: {} }); await tick();
  const offer = async () => { s.recv(modelSaid('오늘 이야기로 짧은 명상 해 볼까요?')); s.recv(done); await tick(); };
  return { client, s, player, onConsent, turns, offer };
}

describe('LiveClient — 명상 전환', () => {
  it('도구 호출: 제안 뒤 전사가 없으면 수락 응답을 보내고 모델 음성을 비운 뒤 전환 신호 1회', async () => {
    const h = await liveHarness();
    await h.offer();
    h.s.recv({ toolCall: { functionCalls: [{ id: 'c1', name: 'start_meditation', args: {} }] } }); await tick();
    expect(JSON.parse(h.s.sent.at(-1) as string).toolResponse.functionResponses[0]).toEqual({ id: 'c1', name: 'start_meditation', response: { accepted: true } });
    expect(h.onConsent).toHaveBeenCalledTimes(1);
    expect(h.onConsent).toHaveBeenCalledWith('tool', '');
    expect(h.player.clear).toHaveBeenCalled();
    // 같은 id 재전송은 한 번만 소비
    h.s.recv({ toolCall: { functionCalls: [{ id: 'c1', name: 'start_meditation', args: {} }] } }); await tick();
    expect(h.onConsent).toHaveBeenCalledTimes(1);
  });
  it('도구 호출: 전사가 동의가 아니면 거절 응답, 모르는 함수는 오류 응답 — 전환 없음', async () => {
    const h = await liveHarness();
    await h.offer();
    h.s.recv(said('아니 더 얘기할래')); await tick();
    h.s.recv({ toolCall: { functionCalls: [{ id: 'c2', name: 'start_meditation', args: {} }, { id: 'c3', name: 'other', args: {} }] } }); await tick();
    const resp = h.s.sent.slice(-2).map((x) => JSON.parse(x).toolResponse.functionResponses[0]);
    expect(resp[0].response.accepted).toBe(false);
    expect(resp[1].response.error).toBe('unknown_function');
    expect(h.onConsent).not.toHaveBeenCalled();
  });
  it('도구 호출: 제안이 없던 상태에서는 거절', async () => {
    const h = await liveHarness();
    h.s.recv({ toolCall: { functionCalls: [{ id: 'c1', name: 'start_meditation', args: {} }] } }); await tick();
    expect(JSON.parse(h.s.sent.at(-1) as string).toolResponse.functionResponses[0].response.accepted).toBe(false);
    expect(h.onConsent).not.toHaveBeenCalled();
  });
  it('동의 전사: 제안 직후 "좋아" → 모델 음성은 재생되지 않고 전환 신호 1회', async () => {
    const h = await liveHarness();
    await h.offer();
    h.s.recv(said('좋아')); h.s.recv(audioMsg('AAAA')); await tick();
    expect(h.onConsent).toHaveBeenCalledWith('transcript', '좋아');
    expect(h.player.enqueue).not.toHaveBeenCalled();
    h.s.recv(audioMsg('BBBB')); h.s.recv(modelSaid('편하게 앉아 눈을 감고…')); await tick();
    expect(h.player.enqueue).not.toHaveBeenCalled();
    expect(h.onConsent).toHaveBeenCalledTimes(1);
  });
  it('동의 전사: 모델 음성이 전사보다 먼저 와도 버퍼에 쥐었다가 판정한다', async () => {
    const h = await liveHarness();
    await h.offer();
    h.s.recv(audioMsg('AAAA')); await tick();
    expect(h.player.enqueue).not.toHaveBeenCalled(); // 아직 판정 전 — 재생하지 않는다
    h.s.recv(said('응')); await new Promise((r) => setTimeout(r, 40));
    expect(h.onConsent).toHaveBeenCalledWith('transcript', '응');
    expect(h.player.enqueue).not.toHaveBeenCalled();
  });
  it('거절·추가 질문이면 버퍼를 풀고 정상 대화로 돌아간다', async () => {
    const h = await liveHarness();
    await h.offer();
    h.s.recv(said('응 근데 어깨가 더 아파요')); h.s.recv(audioMsg('AAAA')); await tick();
    expect(h.onConsent).not.toHaveBeenCalled();
    expect(h.player.enqueue).toHaveBeenCalledWith('AAAA');
    // 제안이 닫혔으므로 이후 "좋아"는 전환이 아니다
    h.s.recv(done); await tick();
    h.s.recv(said('좋아')); h.s.recv(audioMsg('CCCC')); await tick();
    expect(h.onConsent).not.toHaveBeenCalled();
  });
  it('제안이 없었던 대화의 "좋아"는 전환하지 않는다', async () => {
    const h = await liveHarness();
    h.s.recv(modelSaid('어깨가 많이 뭉쳤군요.')); h.s.recv(done); await tick();
    h.s.recv(said('좋아')); h.s.recv(audioMsg('AAAA')); await tick();
    expect(h.onConsent).not.toHaveBeenCalled();
    expect(h.player.enqueue).toHaveBeenCalledWith('AAAA');
  });
  it('consumeTurn: 끝나지 않은 발화를 멱등 키와 함께 꺼내고 같은 턴은 다시 보고되지 않는다', async () => {
    const h = await liveHarness();
    h.s.recv(said('좋아')); await tick();
    const t = h.client.consumeTurn();
    expect(t).toMatchObject({ user: '좋아', ai: '' });
    expect(typeof t?.id).toBe('string');
    h.s.recv(done); await tick();
    expect(h.turns).toHaveLength(0);
  });
});

// ── 전환 컨트롤러 ────────────────────────────────────────
function steps(over: Partial<TransitionSteps<string>> = {}) {
  const log: string[] = [];
  const base: TransitionSteps<string> = {
    enter: (p) => { log.push(`enter:${p}`); },
    teardown: () => { log.push('teardown'); },
    flush: async () => { log.push('flush'); return { stop: false, failed: false }; },
    plan: async (m) => { log.push(`plan:${m ?? '-'}`); return 'S'; },
    onStatus: (s) => { log.push(`status:${s}`); },
    onPlanned: (s) => { log.push(`planned:${s}`); },
    onCrisis: () => { log.push('crisis'); },
    onFailed: () => { log.push('failed'); return false; },
  };
  return { log, steps: { ...base, ...over } };
}

describe('TransitionController — 세션당 단일 전환', () => {
  it('순서: 화면 → 음성 종료 → 저장·안전 → plan → 완료', async () => {
    const { log, steps: st } = steps();
    await new TransitionController(st).run('tool', 5);
    expect(log).toEqual(['enter:tool', 'teardown', 'status:saving', 'flush', 'status:creating', 'plan:5', 'planned:S']);
  });
  it('버튼·도구·전사가 동시에 와도 plan 은 1회', async () => {
    const { log, steps: st } = steps();
    const c = new TransitionController(st);
    const results = await Promise.all([c.run('button'), c.run('tool'), c.run('transcript')]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(log.filter((l) => l.startsWith('plan:'))).toHaveLength(1);
    expect(log.filter((l) => l === 'teardown')).toHaveLength(1);
    // 끝난 뒤의 호출도 무시
    expect(await c.run('button')).toBe(false);
  });
  it('안전 stop 이면 plan 없이 위기 화면', async () => {
    const { log, steps: st } = steps({ flush: async () => ({ stop: true }) });
    await new TransitionController(st).run('button');
    expect(log).toContain('crisis');
    expect(log.some((l) => l.startsWith('plan:'))).toBe(false);
  });
  it('저장 실패(L1-01)는 생성하지 않고 blocked — 안전 확인 없이 명상을 만들지 않는다', async () => {
    const { log, steps: st } = steps({ flush: async () => { throw new Error('net'); } });
    await new TransitionController(st).run('button');
    expect(log.some((l) => l.startsWith('plan:'))).toBe(false);
    expect(log.at(-1)).toBe('status:blocked');
  });
  it('plan 실패 → blocked(수동 버튼) → retry 로 한 번 더, 성공 뒤에는 잠금', async () => {
    let n = 0;
    const { log, steps: st } = steps({ plan: async () => { n += 1; if (n === 1) throw new Error('net'); return 'S'; } });
    const c = new TransitionController(st);
    await c.run('tool');
    expect(log.at(-1)).toBe('status:blocked');
    expect(await c.retry()).toBe(true);
    expect(log.at(-1)).toBe('planned:S');
    expect(await c.retry()).toBe(false);
    expect(log.filter((l) => l === 'teardown')).toHaveLength(1);
  });
  it('화면이 직접 처리한 실패(true)는 수동 버튼 없이 종료', async () => {
    const { log, steps: st } = steps({ plan: async () => { throw new Error('limit'); }, onFailed: () => true });
    const c = new TransitionController(st);
    await c.run('button');
    expect(log).not.toContain('status:blocked');
    expect(await c.retry()).toBe(false);
  });
  it('planWithRecovery: 네트워크 오류 뒤 세션이 이미 plan 됐으면 재요청하지 않는다', async () => {
    const plan = vi.fn().mockRejectedValue(new Error('net'));
    const out = await planWithRecovery(plan, async () => ({ status: 'preparing' }), () => false);
    expect(out.status).toBe('preparing');
    expect(plan).toHaveBeenCalledTimes(1);
  });
  it('planWithRecovery: 아직 talking 이면 한 번만 다시 요청, HTTP 오류는 그대로 던진다', async () => {
    const plan = vi.fn().mockRejectedValueOnce(new Error('net')).mockResolvedValueOnce({ status: 'preparing' });
    await planWithRecovery(plan, async () => ({ status: 'talking' }), () => false);
    expect(plan).toHaveBeenCalledTimes(2);
    const http = new Error('402');
    await expect(planWithRecovery(vi.fn().mockRejectedValue(http), async () => ({ status: 'talking' }), (e) => e === http)).rejects.toBe(http);
  });
});

describe('flow — 전환·낭독 실패 단계', () => {
  it('voice/text → transition → preparing, playing ↔ failed', () => {
    let st = { ...initialFlow, stage: 'text' as const };
    st = flowReducer(st, { type: 'TRANSITION_STARTED' }); expect(st.stage).toBe('transition');
    st = flowReducer(st, { type: 'PLAN_STARTED' }); expect(st.stage).toBe('preparing');
    st = flowReducer(st, { type: 'PLAY' }); expect(st.stage).toBe('playing');
    st = flowReducer(st, { type: 'NARRATION_FAILED' }); expect(st.stage).toBe('failed');
    st = flowReducer(st, { type: 'NARRATION_RESUMED' }); expect(st.stage).toBe('playing');
  });
  it('전환은 대화 단계에서만 시작되고 시작 화면에서는 무시', () => {
    expect(flowReducer(initialFlow, { type: 'TRANSITION_STARTED' }).stage).toBe('start');
    expect(flowReducer(initialFlow, { type: 'NARRATION_FAILED' }).stage).toBe('start');
  });
  it('전환 고정 문구', () => { expect(TRANSITION_LINE).toBe('좋아요, 지금 이야기로 명상을 만들어 볼게요'); });
});

// ── 구간 로더·재생기 ─────────────────────────────────────
class FakeAudio implements PlayerAudio {
  src = ''; currentTime = 0; duration = 0; volume = 1; loop = false;
  onended: (() => void) | null = null; onerror: (() => void) | null = null;
  plays: string[] = []; paused = true;
  playError: { name: string } | null = null;
  play(): Promise<void> {
    this.plays.push(this.src);
    if (this.playError) return Promise.reject(this.playError);
    this.paused = false;
    return Promise.resolve();
  }
  pause() { this.paused = true; }
}
const seg = (i: number, url?: string | null): AiMedSegment => ({
  index: i, text: `문장${i}`, pause_after_s: 0, audio_url: url === undefined ? `https://a/${i}.mp3` : url, duration_s: 5,
});

/** URL 별로 실패를 주입할 수 있는 로더 입출력. */
function ioWith(fail: (url: string) => LoadError | null) {
  const revoked: string[] = [];
  const io: LoaderIO = {
    fetchBlob: async (url) => { const e = fail(url); if (e) throw e; return { size: 1, u: url } as unknown as Blob; },
    createUrl: (b) => `blob:${(b as unknown as { u: string }).u}`,
    revokeUrl: (u) => { revoked.push(u); },
  };
  return { io, revoked };
}

function playerHarness(fail: (url: string) => LoadError | null, refreshed: () => Promise<RefreshedSegments | null>) {
  const { io, revoked } = ioWith(fail);
  const audio = new FakeAudio(); const bgm = new FakeAudio();
  const states: PlayerState[] = [];
  const refresh = vi.fn(refreshed);
  const p = new MeditationPlayer({
    audio, bgm, loader: new SegmentLoader(io), refreshSegments: refresh, onChange: (s) => states.push(s),
  });
  const settle = async (): Promise<void> => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); await tick(); };
  return { p, audio, bgm, refresh, revoked, states, settle };
}

describe('SegmentLoader', () => {
  it('같은 구간은 한 번만 받고 현재·다음 외에는 Object URL 을 해제한다', async () => {
    const fetched: string[] = [];
    const { io, revoked } = ioWith((u) => { fetched.push(u); return null; });
    const l = new SegmentLoader(io);
    const [a, b] = await Promise.all([l.load(0, 'u0'), l.load(0, 'u0')]);
    expect(a).toBe(b);
    expect(fetched).toEqual(['u0']);
    await l.load(1, 'u1'); await l.load(2, 'u2');
    l.releaseExcept([1, 2]);
    expect(revoked).toEqual(['blob:u0']);
    expect(l.peek(0)).toBeNull();
    l.abortAll();
    expect(revoked).toContain('blob:u2');
  });
  it('실패한 항목은 캐시에 남지 않아 다시 받을 수 있다', async () => {
    let bad = true;
    const { io } = ioWith(() => (bad ? new LoadError('http', 'HTTP 403') : null));
    const l = new SegmentLoader(io);
    await expect(l.load(0, 'u0')).rejects.toMatchObject({ reason: 'http' });
    bad = false;
    await expect(l.load(0, 'u0')).resolves.toBe('blob:u0');
  });
  it('probe 실패(디코딩 불가)는 media 로 전달된다', async () => {
    const io: LoaderIO = { ...ioWith(() => null).io, probe: async () => { throw new LoadError('media', 'decode'); } };
    await expect(new SegmentLoader(io).load(0, 'u0', { probe: true })).rejects.toMatchObject({ reason: 'media' });
  });
});

describe('MeditationPlayer — 구간 실패 복구', () => {
  const fresh = (segs: AiMedSegment[]): RefreshedSegments => ({ segments: segs, complete: true, totalCount: segs.length });

  it('HTTP 오류는 ended 가 아니다: BGM 정지 → 세션 재조회로 새 URL → 같은 구간 자동 1회 재시도 → 복구', async () => {
    let expired = true;
    const h = playerHarness((u) => (u === 'https://a/0.mp3' && expired ? new LoadError('http', 'HTTP 403') : null),
      async () => { expired = false; return fresh([seg(0, 'https://b/0.mp3'), seg(1)]); });
    h.p.setSegments([seg(0), seg(1)], { complete: true, totalCount: 2 });
    h.p.start(); await h.settle();
    expect(h.refresh).toHaveBeenCalledTimes(1);
    expect(h.audio.plays).toEqual(['blob:https://b/0.mp3']);   // 새 URL 로 같은 구간
    expect(h.p.getState().index).toBe(0);                       // 건너뛰지 않았다
    expect(h.p.getState().phase).toBe('playing');
    expect(h.p.getState().recovering).toBe(false);
    expect(h.bgm.paused).toBe(false);                           // 복구 뒤 BGM 재개
  });
  it('재실패 → failed(문장 보존)·BGM 정지·건너뛰지 않음, 수동 재시도는 예산을 다시 연다', async () => {
    let broken = true;
    const h = playerHarness((u) => (broken && u.includes('/0.') ? new LoadError('network', 'x') : null),
      async () => fresh([seg(0, 'https://b/0.mp3'), seg(1)]));
    h.p.setSegments([seg(0), seg(1)], { complete: true, totalCount: 2 });
    h.p.start(); await h.settle();
    const s = h.p.getState();
    expect(s.phase).toBe('failed');
    expect(s.failure).toEqual({ index: 0, sentence: '문장0', reason: 'network' });
    expect(h.bgm.paused).toBe(true);
    expect(h.audio.plays).toHaveLength(0);
    expect(h.refresh).toHaveBeenCalledTimes(1);
    // 수동 재시도 — 이번엔 성공
    broken = false;
    h.p.retry(); await h.settle();
    expect(h.refresh).toHaveBeenCalledTimes(2);
    expect(h.p.getState().phase).toBe('playing');
    expect(h.audio.plays).toEqual(['blob:https://b/0.mp3']);
    expect(h.bgm.paused).toBe(false);
  });
  it('미디어 error 이벤트도 ended 가 아니라 실패 — 모든 구간이 실패해도 조용히 끝나지 않는다', async () => {
    const h = playerHarness(() => null, async () => null);
    h.p.setSegments([seg(0), seg(1)], { complete: true, totalCount: 2 });
    h.p.start(); await h.settle();
    h.audio.onerror?.(); h.audio.onerror?.();                   // 같은 시도의 중복 error 는 한 번
    await h.settle();
    expect(h.p.getState().phase).toBe('failed');
    expect(h.p.getState().index).toBe(0);
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });
  it('play() NotAllowedError → 같은 구간에서 눌러서 이어 듣기(paused+needsGesture), 탭하면 재생', async () => {
    const h = playerHarness(() => null, async () => null);
    h.audio.playError = { name: 'NotAllowedError' };
    h.p.setSegments([seg(0), seg(1)], { complete: true, totalCount: 2 });
    h.p.start(); await h.settle();
    const s = h.p.getState();
    expect(s.phase).toBe('paused');
    expect(s.needsGesture).toBe(true);
    expect(s.index).toBe(0);
    expect(h.refresh).not.toHaveBeenCalled();
    h.audio.playError = null;
    h.p.resume(); await h.settle();
    expect(h.p.getState().phase).toBe('playing');
    expect(h.p.getState().needsGesture).toBe(false);
    expect(h.audio.plays.at(-1)).toBe('blob:https://a/0.mp3');
  });
  it('재생 중 다음 구간만 미리 받고 지난 구간은 해제한다', async () => {
    const h = playerHarness(() => null, async () => null);
    h.p.setSegments([seg(0), seg(1), seg(2)], { complete: true, totalCount: 3 });
    h.p.start(); await h.settle();
    h.audio.onended?.(); await h.settle();                      // 쉼 0초 → 구간 1
    h.audio.onended?.(); await h.settle();                      // 구간 2
    expect(h.audio.plays).toEqual(['blob:https://a/0.mp3', 'blob:https://a/1.mp3', 'blob:https://a/2.mp3']);
    expect(h.revoked).toContain('blob:https://a/0.mp3');
  });
  it('세대가 바뀌면 이전 세대 재생·Blob 을 버린다', async () => {
    const h = playerHarness(() => null, async () => null);
    h.p.setSegments([seg(0)], { complete: true, totalCount: 1, generation: 1 });
    h.p.start(); await h.settle();
    h.p.setSegments([seg(0, 'https://new/0.mp3')], { complete: true, totalCount: 1, generation: 2 });
    expect(h.p.getState().phase).toBe('idle');
    expect(h.audio.paused).toBe(true);
    expect(h.revoked).toContain('blob:https://a/0.mp3');
  });
  it('destroy 는 진행 중 요청을 끊고 Object URL 을 해제한다', async () => {
    const h = playerHarness(() => null, async () => null);
    h.p.setSegments([seg(0), seg(1)], { complete: true, totalCount: 2 });
    h.p.start(); await h.settle();
    h.p.destroy();
    expect(h.revoked.length).toBeGreaterThan(0);
  });
});
