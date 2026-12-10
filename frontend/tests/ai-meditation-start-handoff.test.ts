// @vitest-environment jsdom
// fix-aim-start-handoff — 음성: 직접 만들기 요청은 제안 직후에도, 앞 조각이 거절 판정된 뒤에도 전환한다.
import { describe, expect, it, vi } from 'vitest';
import { LiveClient, type LiveMic, type LivePlayer, type LiveSocket } from '../src/lib/ai-meditation/live-client';

const tick = () => new Promise((r) => setTimeout(r, 0));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeSocket implements LiveSocket {
  readyState = 1;
  onopen: (() => void) | null = null; onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null; onerror: (() => void) | null = null;
  send() { /* 무시 */ }
  close() { this.readyState = 3; }
  recv(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) }); }
}
const audio = { serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAAA', mimeType: 'audio/pcm;rate=24000' } }] } } };
const said = (text: string) => ({ serverContent: { inputTranscription: { text } } });
const modelSaid = (text: string) => ({ serverContent: { outputTranscription: { text } } });
const done = { serverContent: { turnComplete: true } };

async function harness() {
  let s!: FakeSocket;
  const player: LivePlayer = { enqueue: vi.fn(), clear: vi.fn(), close: vi.fn(), isPlaying: false, getLevel: () => 0, onActiveChange: null };
  const mic: LiveMic = { start: vi.fn(async () => undefined), stop: vi.fn(), getLevel: () => 0, setMuted: vi.fn(), isMuted: false };
  const onConsent = vi.fn();
  const client = new LiveClient({
    getToken: async () => ({ token: 't', model: 'm', ws_url: 'wss://x/ws', expires_at: '', voice: 'v' }),
    player, mic, onTurn: vi.fn(), onFail: vi.fn(), onConsent, settleMs: 25,
    createSocket: () => { s = new FakeSocket(); return s; },
  });
  await client.start();
  s.onopen?.(); s.recv({ setupComplete: {} }); await tick();
  s.recv(modelSaid('오늘 이야기로 짧은 명상 해 볼까요?')); s.recv(done); await tick();
  return { s, onConsent };
}

describe('제안 직후 직접 만들기 요청', () => {
  it.each(['방금 명상 만들어줘', '명상 만들어 줄래?', '방금 만들어줘'])('"%s" → 전환 1회', async (text) => {
    const h = await harness();
    h.s.recv(said(text)); h.s.recv(modelSaid('네')); h.s.recv(done); await tick();
    expect(h.onConsent).toHaveBeenCalledTimes(1);
  });
  it('앞 조각이 거절 판정된 뒤 이어진 요청도 턴 끝에 전환', async () => {
    const h = await harness();
    h.s.recv(audio); h.s.recv(said('음 방금')); await wait(50);
    expect(h.onConsent).not.toHaveBeenCalled();
    h.s.recv(said(' 말한 거. 명상 만들어줘')); h.s.recv(done); await tick();
    expect(h.onConsent).toHaveBeenCalledTimes(1);
  });
  it.each(['응 근데 잠깐만', '명상 만들지 마', '아니 더 얘기할래'])('"%s" → 전환 없음', async (text) => {
    const h = await harness();
    h.s.recv(said(text)); h.s.recv(modelSaid('네')); h.s.recv(done); await tick();
    expect(h.onConsent).not.toHaveBeenCalled();
  });
});
