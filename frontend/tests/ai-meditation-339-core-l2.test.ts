// @vitest-environment jsdom
// SDD-339 루프 2 W-CORE — 결함별 재현 테스트(L1-03·04·06·10·13·14·15·16, 전환 컨트롤러 P0, 맥락 전송).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiMedSegment } from '../src/lib/api/ai-meditation';
import { buildAiMedContext, localIsoWithOffset } from '../src/lib/api/ai-meditation';
import { hasRefusalMarker, isConsentUtterance, isMeditationOffer } from '../src/lib/ai-meditation/flow';
import { LiveClient, type LiveMic, type LivePlayer, type LiveSocket } from '../src/lib/ai-meditation/live-client';
import { MeditationPlayer, type PlayerAudio, type RefreshedSegments } from '../src/lib/ai-meditation/player';
import { LoadError, SegmentLoader, type LoaderIO } from '../src/lib/ai-meditation/segment-loader';
import { TransitionController, type TransitionSteps } from '../src/lib/ai-meditation/transition';
import { aimLog } from '../src/lib/ai-meditation/aim-log';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── 공용 동의 표(FE·BE 가 같은 파일을 읽는다) ───────────────
interface CaseTable {
  consent_cases: { text: string; expect: 'consent' | 'not' }[];
  offer_cases: { text: string; expect: boolean }[];
}
const table = JSON.parse(readFileSync(resolve(process.cwd(), '../specs/sdd-339-ai-meditation-v2/consent-cases.json'), 'utf8')) as CaseTable;

describe('L1-04 공용 동의 표', () => {
  it.each(table.consent_cases)('동의 판정: "$text" → $expect', ({ text, expect: want }) => {
    expect(isConsentUtterance(text)).toBe(want === 'consent');
  });
  it.each(table.offer_cases)('제안 판정: "$text" → $expect', ({ text, expect: want }) => {
    expect(isMeditationOffer(text)).toBe(want);
  });
  it('되묻기·보류 표지', () => {
    expect(hasRefusalMarker('네?')).toBe(true);
    expect(hasRefusalMarker('응 근데')).toBe(true);
    expect(hasRefusalMarker('그래 한번 해보자')).toBe(false);
  });
});

// ── LiveClient ───────────────────────────────────────────
class FakeSocket implements LiveSocket {
  readyState = 1; sent: string[] = [];
  onopen: (() => void) | null = null; onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null; onerror: (() => void) | null = null;
  constructor(public url: string) {}
  send(d: string) { this.sent.push(d); }
  close() { this.readyState = 3; }
  recv(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}
const audioMsg = (d: string) => ({ serverContent: { modelTurn: { parts: [{ inlineData: { data: d, mimeType: 'audio/pcm;rate=24000' } }] } } });
const said = (text: string) => ({ serverContent: { inputTranscription: { text } } });
const modelSaid = (text: string) => ({ serverContent: { outputTranscription: { text } } });
const done = { serverContent: { turnComplete: true } };
const toolCall = (id: string) => ({ toolCall: { functionCalls: [{ id, name: 'start_meditation', args: {} }] } });

async function liveHarness() {
  const sockets: FakeSocket[] = [];
  const player: LivePlayer = { enqueue: vi.fn(), clear: vi.fn(), close: vi.fn(), isPlaying: false, getLevel: () => 0, onActiveChange: null };
  const mic: LiveMic = { start: vi.fn(async () => undefined), stop: vi.fn(), getLevel: () => 0, setMuted: vi.fn(), isMuted: false };
  const onConsent = vi.fn();
  const client = new LiveClient({
    getToken: async () => ({ token: 't', model: 'm', ws_url: 'wss://x/ws', expires_at: '', voice: 'v' }),
    player, mic, onTurn: vi.fn(), onFail: vi.fn(), onConsent, settleMs: 25,
    createSocket: (url) => { const s = new FakeSocket(url); sockets.push(s); return s; },
  });
  await client.start();
  const s = sockets[0]; s.onopen?.(); s.recv({ setupComplete: {} }); await tick();
  const offer = async () => { s.recv(modelSaid('오늘 이야기로 짧은 명상 해 볼까요?')); s.recv(done); await tick(); };
  const accepted = (): boolean => JSON.parse(s.sent.at(-1) as string).toolResponse.functionResponses[0].response.accepted;
  return { client, s, player, onConsent, offer, accepted };
}

describe('L1-03 도구 호출은 거절 표지가 없으면 수락', () => {
  it.each(['그래 한번 해보자', '응 시작해 줘', '네 명상 해볼게요'])('"%s" → 수락', async (text) => {
    const h = await liveHarness();
    await h.offer();
    h.s.recv(said(text)); h.s.recv(toolCall('c1')); await tick();
    expect(h.accepted()).toBe(true);
    expect(h.onConsent).toHaveBeenCalledTimes(1);
    expect(h.onConsent).toHaveBeenCalledWith('tool', text);
  });
  it.each(['네?', '응 근데 잠깐만', '아니 더 얘기할래', '좋은데 오늘은 말고'])('"%s" → 거절', async (text) => {
    const h = await liveHarness();
    await h.offer();
    h.s.recv(said(text)); h.s.recv(toolCall('c1')); await tick();
    expect(h.accepted()).toBe(false);
    expect(h.onConsent).not.toHaveBeenCalled();
  });
  it('제안이 열려 있지 않으면 전사가 동의여도 도구는 거절', async () => {
    const h = await liveHarness();
    h.s.recv(said('좋아')); h.s.recv(toolCall('c1')); await tick();
    expect(h.accepted()).toBe(false);
  });
});

describe('L1-10 부분 전사 조각으로 커밋하지 않는다', () => {
  it('"응" 조각 뒤 "…근데 잠깐만" 이 이어지면 동의가 아니고 버퍼 음성은 재생된다', async () => {
    const h = await liveHarness();
    await h.offer();
    h.s.recv(audioMsg('AAAA')); await tick();            // 모델 음성이 먼저 와서 버퍼
    h.s.recv(said('응')); await tick();                   // 첫 조각 — 아직 판정하지 않는다
    expect(h.onConsent).not.toHaveBeenCalled();
    h.s.recv(said(' 근데 잠깐만')); await wait(60);       // 이어진 조각 — 정착 뒤 판정: 거절
    expect(h.onConsent).not.toHaveBeenCalled();
    expect(h.player.enqueue).toHaveBeenCalledWith('AAAA');
  });
  it('조각이 멈추면(정착) 동의로 판정하고 음성은 버린다', async () => {
    const h = await liveHarness();
    await h.offer();
    h.s.recv(audioMsg('AAAA')); h.s.recv(said('좋')); h.s.recv(said('아')); await wait(60);
    expect(h.onConsent).toHaveBeenCalledWith('transcript', '좋아');
    expect(h.player.enqueue).not.toHaveBeenCalled();
  });
});

// ── 전환 컨트롤러 ────────────────────────────────────────
function steps(over: Partial<TransitionSteps<string>> = {}) {
  const log: string[] = [];
  const base: TransitionSteps<string> = {
    enter: (p) => { log.push(`enter:${p}`); },
    teardown: () => { log.push('teardown'); },
    flush: async () => { log.push('flush'); return { stop: false, failed: false, lastTurnId: 'T9' }; },
    plan: async (m, last) => { log.push(`plan:${m ?? '-'}:${last ?? '-'}`); return 'S'; },
    onStatus: (s) => { log.push(`status:${s}`); },
    onPlanned: (s) => { log.push(`planned:${s}`); },
    onCrisis: () => { log.push('crisis'); },
    onFailed: () => { log.push('failed'); return false; },
    isTurnPending: (e) => (e as { pending?: boolean } | null)?.pending === true,
  };
  return { log, steps: { ...base, ...over } };
}

describe('L1-01/02 전환 컨트롤러 — 저장 확인·last_turn_id', () => {
  it('저장 확인된 마지막 턴 ID 를 plan 에 전달한다', async () => {
    const { log, steps: st } = steps();
    await new TransitionController(st).run('tool');
    expect(log).toContain('plan:-:T9');
  });
  it('저장 실패 → plan 0회·blocked, 재시도에서 저장이 성공해야만 plan', async () => {
    let n = 0;
    const { log, steps: st } = steps({ flush: async () => { n += 1; return n === 1 ? { stop: false, failed: true } : { stop: false, failed: false, lastTurnId: 'T2' }; } });
    const c = new TransitionController(st);
    await c.run('button');
    expect(log.some((l) => l.startsWith('plan:'))).toBe(false);
    expect(log.at(-1)).toBe('status:blocked');
    expect(await c.retry()).toBe(true);
    expect(log).toContain('plan:-:T2');
    expect(log.at(-1)).toBe('planned:S');
  });
  it('저장은 됐고 안전 stop 이면 위기 화면(plan 없음)', async () => {
    const { log, steps: st } = steps({ flush: async () => ({ stop: true, failed: false }) });
    await new TransitionController(st).run('button');
    expect(log).toContain('crisis');
    expect(log.some((l) => l.startsWith('plan:'))).toBe(false);
  });
  it('AI_MED_TURN_PENDING 은 저장을 다시 확인하고 한 번만 재시도, 그래도 막히면 수동 버튼', async () => {
    let calls = 0;
    const { log, steps: st } = steps({ plan: async (_m, last) => { calls += 1; log.push(`plan:${last}`); if (calls === 1) throw { pending: true }; return 'S'; } });
    await new TransitionController(st).run('tool');
    expect(log.filter((l) => l === 'flush')).toHaveLength(2);
    expect(log.at(-1)).toBe('planned:S');

    const second = steps({ plan: async () => { throw { pending: true }; } });
    const c = new TransitionController(second.steps);
    await c.run('tool');
    expect(second.log.filter((l) => l === 'flush')).toHaveLength(2);
    expect(second.log.at(-1)).toBe('status:blocked'); // onFailed(false) → 수동 버튼
  });
});

describe('L1-06 EMPTY_TALK 뒤 잠금 해제', () => {
  it("onFailed 가 'reset' 이면 같은 세션에서 다시 전환할 수 있다", async () => {
    let n = 0;
    const { log, steps: st } = steps({ plan: async () => { n += 1; if (n === 1) throw new Error('empty'); return 'S'; }, onFailed: () => 'reset' });
    const c = new TransitionController(st);
    await c.run('text');
    expect(c.isLocked).toBe(false);
    expect(await c.run('text')).toBe(true);
    expect(log.at(-1)).toBe('planned:S');
    expect(await c.run('text')).toBe(false); // 성공 뒤에는 잠금
  });
});

// ── 맥락 전송 ────────────────────────────────────────────
describe('세션 생성 맥락(local_time·tz)', () => {
  it('로컬 ISO + 오프셋 형식', () => {
    const d = new Date(2026, 11, 4, 21, 5, 9);
    expect(localIsoWithOffset(d)).toMatch(/^2026-12-04T21:05:09[+-]\d{2}:\d{2}$/);
  });
  it('tz 는 Intl 시간대, 위치(lat/lon)는 없다', () => {
    const c = buildAiMedContext(new Date());
    expect(typeof c.tz).toBe('string');
    expect(Object.keys(c).sort()).toEqual(['local_time', 'tz']);
  });
});

// ── 계측(L1-15) ──────────────────────────────────────────
describe('L1-15 aimLog — dev 배포(MODE=dev)에서도 기록', () => {
  const ev = { event: 'transition', path: 'tool', result: 'accepted' } as const;
  it('prod(DEV=false, MODE=production)는 기록하지 않는다', () => {
    vi.stubEnv('DEV', false); vi.stubEnv('MODE', 'production');
    const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    aimLog(ev);
    expect(spy).not.toHaveBeenCalled();
  });
  it('dev 배포(DEV=false, MODE=dev)는 기록한다', () => {
    vi.stubEnv('DEV', false); vi.stubEnv('MODE', 'dev');
    const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    aimLog(ev);
    expect(spy).toHaveBeenCalledTimes(1);
  });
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
const seg = (i: number, url: string | null = `https://a/${i}.mp3`): AiMedSegment => ({ index: i, text: `문장${i}`, pause_after_s: 0, audio_url: url, duration_s: 4 });
function ioWith(fail: (url: string) => LoadError | null = () => null, gate?: () => Promise<void>) {
  const revoked: string[] = []; const fetched: string[] = [];
  const io: LoaderIO = {
    fetchBlob: async (url) => { fetched.push(url); if (gate) await gate(); const e = fail(url); if (e) throw e; return { size: 1, u: url } as unknown as Blob; },
    createUrl: (b) => `blob:${(b as unknown as { u: string }).u}`,
    revokeUrl: (u) => { revoked.push(u); },
  };
  return { io, revoked, fetched };
}
const settle = async (): Promise<void> => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); await tick(); };

describe('L1-13 첫 구간은 URL 이 바뀌어도(폴링 재서명) 한 번만 받는다', () => {
  it('같은 구간을 다른 URL 로 불러도 다시 받지 않고, 실패 뒤에는 새 URL 로 받는다', async () => {
    const { io, fetched } = ioWith();
    const l = new SegmentLoader(io);
    const a = await l.load(0, 'https://s/0?sig=1');
    const b = await l.load(0, 'https://s/0?sig=2');
    expect(b).toBe(a);
    expect(fetched).toEqual(['https://s/0?sig=1']);
    l.release(0); // 실패·복구 경로
    await l.load(0, 'https://s/0?sig=3');
    expect(fetched).toEqual(['https://s/0?sig=1', 'https://s/0?sig=3']);
  });
  it('받는 도중 release 로 해제되면 늦게 만들어진 Object URL 도 해제한다(누수 없음)', async () => {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const { io, revoked } = ioWith(() => null, () => gate);
    const l = new SegmentLoader(io);
    const p = l.load(0, 'u0').catch((e: unknown) => e);
    l.release(0); open();
    const err = await p;
    expect((err as { name?: string }).name).toBe('AbortError');
    expect(revoked).toContain('blob:u0');
  });
});

function playerHarness(fail: (url: string) => LoadError | null, refreshed: () => Promise<RefreshedSegments | null>) {
  const { io } = ioWith(fail);
  const audio = new FakeAudio(); const bgm = new FakeAudio();
  const p = new MeditationPlayer({ audio, bgm, loader: new SegmentLoader(io), refreshSegments: vi.fn(refreshed) });
  return { p, audio, bgm };
}

describe('L1-16 BGM 은 낭독 play 성공 뒤에만', () => {
  it('낭독 play() 가 NotAllowedError 면 BGM 은 한 번도 재생되지 않는다', async () => {
    const h = playerHarness(() => null, async () => null);
    h.audio.playError = { name: 'NotAllowedError' };
    h.p.setSegments([seg(0)], { complete: true, totalCount: 1 });
    h.p.start(); await settle();
    expect(h.bgm.plays).toHaveLength(0);
    expect(h.p.getState().needsGesture).toBe(true);
  });
  it('낭독 play() 가 성공하면 그때 BGM 을 튼다', async () => {
    const h = playerHarness(() => null, async () => null);
    h.p.setSegments([seg(0)], { complete: true, totalCount: 1 });
    h.p.start(); await settle();
    expect(h.audio.plays).toHaveLength(1);
    expect(h.bgm.plays).toHaveLength(1);
  });
  it('눌러서 이어 듣기 → 낭독이 시작된 뒤에 BGM', async () => {
    const h = playerHarness(() => null, async () => null);
    h.audio.playError = { name: 'NotAllowedError' };
    h.p.setSegments([seg(0)], { complete: true, totalCount: 1 });
    h.p.start(); await settle();
    h.audio.playError = null;
    h.p.resume(); await settle();
    expect(h.audio.plays.length).toBeGreaterThan(1);
    expect(h.bgm.plays).toHaveLength(1);
  });
});

describe('L1-14 일시정지 중 복구가 끝나도 재생하지 않는다', () => {
  it('복구(재조회) 중 pause → 응답이 와도 paused 유지, resume 하면 복구부터 이어 재생', async () => {
    let release!: (v: RefreshedSegments) => void;
    let broken = true;
    const h = playerHarness((u) => (broken && u === 'https://a/0.mp3' ? new LoadError('http', '403') : null),
      () => new Promise<RefreshedSegments>((r) => { release = r; }));
    h.p.setSegments([seg(0)], { complete: true, totalCount: 1 });
    h.p.start(); await settle();
    expect(h.p.getState().recovering).toBe(true);
    h.p.pause();                                   // 탭 숨김
    broken = false;
    release({ segments: [seg(0, 'https://b/0.mp3')], complete: true, totalCount: 1 }); await settle();
    expect(h.p.getState().phase).toBe('paused');   // 덮어쓰지 않는다
    expect(h.audio.plays).toHaveLength(0);
    h.p.resume(); await settle();
    // 두 번째 재조회 응답도 열어 준다
    release({ segments: [seg(0, 'https://b/0.mp3')], complete: true, totalCount: 1 }); await settle();
    expect(h.p.getState().phase).toBe('playing');
    expect(h.audio.plays).toEqual(['blob:https://b/0.mp3']);
  });
});
