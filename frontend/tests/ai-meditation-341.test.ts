// @vitest-environment jsdom
// SDD-341 — 직접 시작 요청 판정(FE·BE 차이 0)·음성 [명상 시작] 버튼 타이밍·말로 시작(도구 호출/전사). ID: QA341-FE-NN.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDirectStartRequest, nextOfferOpen, voiceSuggestVisible } from '../src/lib/ai-meditation/flow';
import { LiveClient, type LiveMic, type LivePlayer, type LiveSocket } from '../src/lib/ai-meditation/live-client';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

interface Cases { cases: { text: string; expect: 'start' | 'not' }[] }
const table = JSON.parse(readFileSync(resolve(process.cwd(), '../specs/sdd-341-ai-med-natural-talk/start-request-cases.json'), 'utf8')) as Cases;

describe('QA341-FE-01 직접 시작 요청 — BE 와 같은 공용 표', () => {
  it('표 규모', () => { expect(table.cases.length).toBeGreaterThanOrEqual(40); });
  it.each(table.cases)('"$text" → $expect', ({ text, expect: want }) => {
    expect(isDirectStartRequest(text)).toBe(want === 'start');
  });
  it('차이 건수 0', () => {
    expect(table.cases.filter((c) => isDirectStartRequest(c.text) !== (c.expect === 'start')).length).toBe(0);
  });
});

describe('QA341-FE-02 음성 버튼 타이밍', () => {
  const offerTurn = { user: '피곤해요', ai: '그럼 이제 간단히 명상 한번 해볼까요?' };
  it('AI 가 제안한 턴이 끝나면 열린다', () => { expect(nextOfferOpen(false, offerTurn)).toBe(true); });
  it('제안이 아닌 턴은 열지 않는다(옛 4턴 규칙 폐지)', () => {
    let open = false;
    for (let i = 0; i < 6; i += 1) open = nextOfferOpen(open, { user: `이야기 ${i}`, ai: '그랬군요, 요즘 어때요?' });
    expect(open).toBe(false);
    expect(voiceSuggestVisible({ offerOpen: open, speaker: 'listen', status: 'live', overLimit: false })).toBe(false);
  });
  it('제안 뒤 회원이 다른 말을 하면 닫힌다', () => {
    const open = nextOfferOpen(false, offerTurn);
    expect(nextOfferOpen(open, { user: '아니 더 얘기할래', ai: '그럼요, 편하게 말해요.' })).toBe(false);
  });
  it('회원 말 없이 AI 만 이어 말하면 유지', () => {
    expect(nextOfferOpen(true, { user: '', ai: '천천히 생각해 봐요.' })).toBe(true);
  });
  it('멘트가 재생되는 동안(speak)은 숨기고, 재생이 끝나(listen) 때 보인다', () => {
    const base = { offerOpen: true, status: 'live', overLimit: false } as const;
    expect(voiceSuggestVisible({ ...base, speaker: 'speak' })).toBe(false);
    expect(voiceSuggestVisible({ ...base, speaker: 'listen' })).toBe(true);
  });
  it('연결 중·끊김에서는 숨기고, 6분 초과 안내는 항상 보인다', () => {
    expect(voiceSuggestVisible({ offerOpen: true, speaker: 'listen', status: 'connecting', overLimit: false })).toBe(false);
    expect(voiceSuggestVisible({ offerOpen: false, speaker: 'listen', status: 'ended', overLimit: true })).toBe(true);
  });
});

// ── LiveClient: 제안 없이 말로 시작 ─────────────────────────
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
const done = { serverContent: { turnComplete: true } };

async function harness() {
  const sockets: FakeSocket[] = [];
  const player: LivePlayer = { enqueue: vi.fn(), clear: vi.fn(), close: vi.fn(), isPlaying: false, getLevel: () => 0, onActiveChange: null };
  const mic: LiveMic = { start: vi.fn(async () => undefined), stop: vi.fn(), getLevel: () => 0, setMuted: vi.fn(), isMuted: false };
  const onConsent = vi.fn();
  const client = new LiveClient({
    getToken: async () => ({ token: 't', model: 'm', ws_url: 'wss://x/ws', expires_at: '', voice: 'v' }),
    player, mic, onTurn: vi.fn(), onFail: vi.fn(), onConsent, settleMs: 15,
    createSocket: (url) => { const s = new FakeSocket(url); sockets.push(s); return s; },
  });
  await client.start();
  const s = sockets[0]; s.onopen?.(); s.recv({ setupComplete: {} }); await tick();
  return { client, s, player, onConsent };
}

describe('QA341-FE-03 LiveClient — 제안 없이 말로 시작', () => {
  it('"명상 시작해줘" 전사 → 전환 신호 1회, 모델 음성은 비운다', async () => {
    const h = await harness();
    h.s.recv(said('명상 시작해줘')); await new Promise((r) => setTimeout(r, 40));
    expect(h.onConsent).toHaveBeenCalledTimes(1);
    expect(h.onConsent).toHaveBeenCalledWith('transcript', '명상 시작해줘');
    expect(h.player.clear).toHaveBeenCalled();
    h.s.recv(audioMsg('AAAA')); await tick();
    expect(h.player.enqueue).not.toHaveBeenCalled(); // 전환 뒤 모델 음성은 재생하지 않는다
  });
  it('도구 호출: 제안이 없어도 회원이 시작을 청했으면 수락', async () => {
    const h = await harness();
    h.s.recv(said('지금 명상 하고 싶어')); await tick();
    h.s.recv({ toolCall: { functionCalls: [{ id: 'd1', name: 'start_meditation', args: {} }] } }); await tick();
    const resp = h.s.sent.map((x) => JSON.parse(x)).find((m) => m.toolResponse)?.toolResponse.functionResponses[0];
    expect(resp).toEqual({ id: 'd1', name: 'start_meditation', response: { accepted: true } });
    expect(h.onConsent).toHaveBeenCalledTimes(1);
  });
  it('도구 호출: 제안도 시작 요청도 없으면 거절(모델 임의 호출 차단)', async () => {
    const h = await harness();
    h.s.recv(said('오늘 좀 피곤해요')); await tick();
    h.s.recv({ toolCall: { functionCalls: [{ id: 'd2', name: 'start_meditation', args: {} }] } }); await tick();
    const resp = h.s.sent.map((x) => JSON.parse(x)).find((m) => m.toolResponse)?.toolResponse.functionResponses[0];
    expect(resp.response.accepted).toBe(false);
    expect(h.onConsent).not.toHaveBeenCalled();
  });
  it('"명상 시작하기 전에 물 좀" 같은 조건·거절은 전환하지 않는다', async () => {
    const h = await harness();
    h.s.recv(said('명상 시작하기 전에 물 좀 마실게')); h.s.recv(audioMsg('AAAA')); h.s.recv(done); await new Promise((r) => setTimeout(r, 40));
    expect(h.onConsent).not.toHaveBeenCalled();
    expect(h.player.enqueue).toHaveBeenCalledWith('AAAA');
  });
  it('전사가 턴 끝에서야 확정돼도(turnComplete) 전환한다', async () => {
    const h = await harness();
    h.s.recv(said('이제 명상 할래')); h.s.recv(done); await tick();
    expect(h.onConsent).toHaveBeenCalledWith('transcript', '이제 명상 할래');
  });
});
