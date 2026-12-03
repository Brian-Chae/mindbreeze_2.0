// SDD-338 F2 — Gemini Live 직결 클라이언트.
// 흐름: 임시 토큰 → WebSocket → setup → setupComplete → (AI 먼저 말하기 + 마이크 스트리밍).
// 서버 계약(토큰 발급·발화 저장)은 호출부(onTurn/getToken)가 맡고, 이 클래스는 소켓·오디오만 다룬다.
import type { AiMedLiveToken } from '../api/ai-meditation';
import { base64FromBytes } from './pcm';
import {
  buildAudioMessage, buildConnectUrl, buildSetupMessage, buildTextTurnMessage, frameToText, parseServerMessage,
} from './live-protocol';

/** 테스트용으로 바꿀 수 있는 최소 WebSocket 표면. */
export interface LiveSocket {
  readyState: number;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(code?: number): void;
}

export interface LivePlayer {
  enqueue(b64: string): void;
  clear(): void;
  close(): void;
  readonly isPlaying: boolean;
  getLevel: () => number;
  onActiveChange: ((active: boolean) => void) | null;
}

export interface LiveMic {
  start(onChunk: (pcm: Uint8Array) => void): Promise<void>;
  stop(): void;
  getLevel: () => number;
  setMuted(muted: boolean): void;
  readonly isMuted: boolean;
}

export interface LiveTurn {
  user: string;
  ai: string;
}

export type LiveFailReason = 'connect' | 'closed' | 'mic' | 'token_limit';

export interface LiveClientOptions {
  getToken: () => Promise<AiMedLiveToken>;
  player: LivePlayer;
  mic: LiveMic;
  /** 한 턴이 끝날 때마다(전사 확정) 호출. */
  onTurn: (turn: LiveTurn) => void;
  /** 현재 턴의 누적 전사가 바뀔 때마다. */
  onTranscript?: (turn: LiveTurn) => void;
  onReady?: () => void;
  onSpeaker?: (speaker: 'listen' | 'speak') => void;
  /** 재연결까지 모두 실패해 음성 대화를 이어갈 수 없을 때. */
  onFail: (reason: LiveFailReason) => void;
  createSocket?: (url: string) => LiveSocket;
  /** 닫힘 후 재연결 시도 횟수 상한(기본 1). */
  maxReconnects?: number;
}

const WS_OPEN = 1;

export class LiveClient {
  private socket: LiveSocket | null = null;
  private ready = false;
  private stopped = false;
  private reconnects = 0;
  private micStarted = false;
  private turn: LiveTurn = { user: '', ai: '' };
  private history: LiveTurn[] = [];
  private starting = false;

  private readonly o: LiveClientOptions;

  constructor(options: LiveClientOptions) {
    this.o = options;
    this.o.player.onActiveChange = (active) => this.o.onSpeaker?.(active ? 'speak' : 'listen');
  }

  get isReady(): boolean { return this.ready; }
  /** 지금 누가 말하고 있나 — 재생 큐가 비어 있지 않으면 AI. */
  get speaker(): 'listen' | 'speak' { return this.o.player.isPlaying ? 'speak' : 'listen'; }

  async start(): Promise<void> {
    await this.connect(false);
  }

  /** 정상 종료. 이후 콜백은 호출되지 않는다. */
  close(): void {
    this.stopped = true;
    this.ready = false;
    this.o.mic.stop();
    this.o.player.close();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = null; s.onmessage = null; s.onclose = null; s.onerror = null;
      try { s.close(1000); } catch { /* 이미 닫힘 */ }
    }
  }

  private async connect(isReconnect: boolean): Promise<void> {
    if (this.stopped || this.starting) return;
    this.starting = true;
    let token: AiMedLiveToken;
    try {
      token = await this.o.getToken();
    } catch (e) {
      this.starting = false;
      const code = (e as { liveReason?: LiveFailReason } | null)?.liveReason;
      this.fail(code ?? 'connect');
      return;
    }
    this.starting = false;
    if (this.stopped) return;
    const url = buildConnectUrl(token.ws_url, token.token);
    const socket = (this.o.createSocket ?? defaultCreateSocket)(url);
    this.socket = socket;
    this.ready = false;
    socket.onopen = () => socket.send(buildSetupMessage(token.model));
    socket.onmessage = (ev) => { void this.handleFrame(socket, ev.data, isReconnect); };
    socket.onerror = () => { /* onclose 에서 처리 */ };
    socket.onclose = () => this.handleClosed(socket);
  }

  private async handleFrame(socket: LiveSocket, data: unknown, isReconnect: boolean): Promise<void> {
    const text = await frameToText(data);
    if (text === null || this.stopped || socket !== this.socket) return;
    for (const ev of parseServerMessage(text)) {
      switch (ev.type) {
        case 'setupComplete':
          this.ready = true;
          await this.onSetupComplete(socket, isReconnect);
          break;
        case 'audio':
          this.o.player.enqueue(ev.data);
          break;
        case 'interrupted':
          this.o.player.clear();
          break;
        case 'inputText':
          this.turn = { ...this.turn, user: this.turn.user + ev.text };
          this.o.onTranscript?.(this.turn);
          break;
        case 'outputText':
          this.turn = { ...this.turn, ai: this.turn.ai + ev.text };
          this.o.onTranscript?.(this.turn);
          break;
        case 'turnComplete':
          this.finishTurn();
          break;
      }
    }
  }

  private async onSetupComplete(socket: LiveSocket, isReconnect: boolean): Promise<void> {
    // 시작 직후 AI 가 먼저 말하게 한다. 재연결이면 직전 이야기를 한 줄로 알려 이어 가게 한다.
    socket.send(buildTextTurnMessage(isReconnect ? this.resumeNote() : '(대화 시작)'));
    if (!this.micStarted) {
      try {
        await this.o.mic.start((pcm) => this.sendAudio(pcm));
        this.micStarted = true;
      } catch {
        this.fail('mic');
        return;
      }
    }
    this.o.onReady?.();
  }

  private resumeNote(): string {
    const recent = this.history.slice(-3)
      .map((t) => [t.user && `회원: ${t.user}`, t.ai && `AI: ${t.ai}`].filter(Boolean).join(' / '))
      .filter(Boolean)
      .join(' | ');
    return `(연결이 잠시 끊겼다가 이어졌어요. 방금까지 나눈 이야기: ${recent || '없음'}) 한마디로 이어서 말을 걸어 주세요.`;
  }

  private sendAudio(pcm: Uint8Array): void {
    const s = this.socket;
    if (!s || !this.ready || s.readyState !== WS_OPEN || this.o.mic.isMuted) return;
    s.send(buildAudioMessage(base64FromBytes(pcm)));
  }

  private finishTurn(): void {
    const t = { user: this.turn.user.trim(), ai: this.turn.ai.trim() };
    this.turn = { user: '', ai: '' };
    if (!t.user && !t.ai) return;
    this.history = [...this.history, t];
    this.o.onTurn(t);
  }

  private handleClosed(socket: LiveSocket): void {
    if (this.stopped || socket !== this.socket) return;
    this.ready = false;
    this.socket = null;
    this.o.player.clear();
    const max = this.o.maxReconnects ?? 1;
    if (this.reconnects < max) {
      this.reconnects += 1;
      void this.connect(true);
    } else {
      this.fail('closed');
    }
  }

  private fail(reason: LiveFailReason): void {
    if (this.stopped) return;
    this.stopped = true;
    this.ready = false;
    this.o.mic.stop();
    this.o.player.close();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = null; s.onmessage = null; s.onclose = null; s.onerror = null;
      try { s.close(1000); } catch { /* 무시 */ }
    }
    this.o.onFail(reason);
  }
}

function defaultCreateSocket(url: string): LiveSocket {
  return new WebSocket(url) as unknown as LiveSocket;
}
