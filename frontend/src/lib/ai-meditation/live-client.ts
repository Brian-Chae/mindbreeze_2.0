// SDD-338 F2 — Gemini Live 직결 클라이언트.
// 흐름: 임시 토큰 → WebSocket → setup → setupComplete → (AI 먼저 말하기 + 마이크 스트리밍).
// 서버 계약(토큰 발급·발화 저장)은 호출부(onTurn/getToken)가 맡고, 이 클래스는 소켓·오디오만 다룬다.
import type { AiMedLiveToken } from '../api/ai-meditation';
import { aimLog } from './aim-log';
import { micErrorName } from './mic-error';
import { base64FromBytes } from './pcm';
import { hasRefusalMarker, isConsentUtterance, isDirectStartRequest, isMeditationOffer } from './flow';
import {
  buildAudioMessage, buildConnectUrl, buildSetupMessage, buildTextTurnMessage, buildToolResponseMessage, frameToText,
  parseServerMessage, type LiveToolCall,
} from './live-protocol';

/** 서버가 잠가 둔 전환 도구 이름(SDD-339). */
export const START_MEDITATION_TOOL = 'start_meditation';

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
  /** 같은 턴 재전송을 서버가 한 번만 저장하게 하는 멱등 키. */
  id?: string;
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
  /**
   * 회원이 명상 제안에 동의했다(도구 호출 또는 완결 동의 전사). 호출 시점에 이미 모델 음성은 차단·비움 상태.
   * 중복 호출될 수 있으므로 받는 쪽이 한 번만 실행해야 한다.
   */
  onConsent?: (path: 'tool' | 'transcript', userText: string) => void;
  createSocket?: (url: string) => LiveSocket;
  /** 닫힘 후 재연결 시도 횟수 상한(기본 1). */
  maxReconnects?: number;
  /** 입력 전사 조각이 이 시간 동안 더 오지 않으면 '말이 끝났다'고 보고 동의를 판정한다(기본 400ms). */
  settleMs?: number;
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
  // SDD-339: 명상 제안 → 동의 감지
  private offerPending = false;
  private judged = false;
  private suppress = false;
  private buffered: string[] = [];
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly consumedToolIds = new Set<string>();
  private readonly cancelledToolIds = new Set<string>();
  private readonly runId = newRunId();
  private turnSeq = 0;
  private turnId: string | null = null;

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
    this.buffered = [];
    this.clearSettle();
    this.o.mic.stop();
    this.o.player.close();
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onopen = null; s.onmessage = null; s.onclose = null; s.onerror = null;
      try { s.close(1000); } catch { /* 이미 닫힘 */ }
    }
  }

  private clearSettle(): void {
    if (this.settleTimer !== null) { clearTimeout(this.settleTimer); this.settleTimer = null; }
  }

  /** 전사 조각이 잠시 멈추면 동의를 판정한다(첫 조각 '응' 만으로 커밋하지 않는다 — 뒤이어 '…근데 잠깐만' 이 올 수 있다). */
  private scheduleSettle(): void {
    this.clearSettle();
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      if (this.stopped || this.suppress || !this.turn.user) return;
      if (this.offerPending && !this.judged) { this.judgeConsent(); return; }
      this.judgeDirectStart(); // SDD-341: 제안 없이 '명상 시작해줘'
    }, this.o.settleMs ?? 400);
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
          this.handleModelAudio(ev.data);
          break;
        case 'interrupted':
          this.buffered = [];
          this.o.player.clear();
          break;
        case 'inputText':
          this.turn = { ...this.turn, user: this.turn.user + ev.text };
          this.o.onTranscript?.(this.turn);
          // 모델 음성이 이미 버퍼에 있다면 전사가 잠시 멈춘 뒤 동의 여부를 판정한다(조각 단위로 커밋 금지).
          if (this.buffered.length > 0 && this.offerPending && !this.judged) this.scheduleSettle();
          else if (!this.offerPending && !this.suppress && isDirectStartRequest(this.turn.user)) this.scheduleSettle(); // SDD-341
          break;
        case 'outputText':
          // 동의 수락 뒤 모델이 이어 말하는 내용은 화면·저장에 쓰지 않는다.
          if (this.suppress) break;
          if (this.offerPending && !this.judged && this.turn.user) this.judgeConsent();
          if (this.suppress) break;
          this.turn = { ...this.turn, ai: this.turn.ai + ev.text };
          this.o.onTranscript?.(this.turn);
          break;
        case 'turnComplete':
          this.clearSettle();
          // 회원 전사가 끝났는데 아직 판정 전이면 지금 판정한다(동의면 버퍼 음성은 버려진다).
          if (this.offerPending && !this.judged && this.turn.user) this.judgeConsent();
          // 앞 조각을 '동의 아님'으로 판정한 뒤 이어진 직접 요청도 턴 끝에서 다시 본다.
          if (!this.suppress && this.turn.user) this.judgeDirectStart(); // SDD-341
          this.releaseBuffered();
          this.finishTurn();
          break;
        case 'toolCall':
          this.handleToolCalls(socket, ev.calls);
          break;
        case 'toolCancel':
          for (const id of ev.ids) if (!this.consumedToolIds.has(id)) this.cancelledToolIds.add(id);
          break;
      }
    }
  }

  /** 모델 음성. 제안 직후 회원 턴에서는 동의로 판정되면 버리고, 아니면 그대로 재생한다. */
  private handleModelAudio(data: string): void {
    if (this.suppress) return;
    if (this.offerPending && !this.judged) {
      if (this.turn.user) {
        if (this.judgeConsent()) return;
      } else {
        this.buffered.push(data); // 전사가 늦게 올 수 있어 잠시 쥐고 있는다.
        return;
      }
    }
    this.o.player.enqueue(data);
  }

  /** 제안 직후 회원 전사로 동의를 판정한다. 동의면 true(음성 차단·전환 시작). */
  private judgeConsent(): boolean {
    this.clearSettle();
    this.judged = true;
    const user = this.turn.user.trim();
    if (isConsentUtterance(user) || isDirectStartRequest(user)) {
      this.acceptConsent('transcript', user);
      return true;
    }
    // 동의가 아니면(거절·추가 질문) 제안을 닫고 버퍼를 풀어 정상 대화로 돌아간다.
    this.offerPending = false;
    this.releaseBuffered();
    return false;
  }

  /** SDD-341: 제안이 없어도 회원이 분명히 시작을 청했다면('명상 시작해줘') 전환을 시작한다. 맞으면 true. */
  private judgeDirectStart(): boolean {
    this.clearSettle();
    const user = this.turn.user.trim();
    if (!isDirectStartRequest(user)) return false;
    this.judged = true;
    this.acceptConsent('transcript', user);
    return true;
  }

  private releaseBuffered(): void {
    const pending = this.buffered;
    this.buffered = [];
    if (this.suppress) return;
    for (const b of pending) this.o.player.enqueue(b);
  }

  private acceptConsent(path: 'tool' | 'transcript', user: string): void {
    this.buffered = [];
    if (!this.suppress) {
      this.suppress = true;
      this.o.player.clear();
    }
    this.offerPending = false;
    this.o.onConsent?.(path, user);
  }

  private handleToolCalls(socket: LiveSocket, calls: LiveToolCall[]): void {
    for (const call of calls) {
      if (this.consumedToolIds.has(call.id)) continue; // 같은 id 는 한 번만
      this.consumedToolIds.add(call.id);
      if (call.name !== START_MEDITATION_TOOL) {
        this.respondTool(socket, call, { accepted: false, error: 'unknown_function' });
        continue;
      }
      if (this.cancelledToolIds.has(call.id)) continue; // 실행 전 취소는 폐기
      const user = this.turn.user.trim();
      // 도구 호출이 주 경로다: 직전 제안이 열려 있고(offerPending) 회원 발화에 거절·보류·되묻기 표지가 없으면 수락한다.
      // 어휘 목록에 정확히 맞아야 한다는 조건은 전사 단독 경로에만 쓴다('그래 한번 해보자'를 거절하지 않기 위해).
      // SDD-341: 제안이 없어도 회원이 분명히 시작을 청한 발화('명상 시작해줘')면 수락한다.
      const ok = isDirectStartRequest(user) || (this.offerPending && !hasRefusalMarker(user));
      if (!ok) {
        this.respondTool(socket, call, { accepted: false, reason: 'not_consented' });
        continue;
      }
      // 소켓을 닫기 전에 접수 응답을 보낸다.
      this.respondTool(socket, call, { accepted: true });
      this.judged = true;
      this.acceptConsent('tool', user);
    }
  }

  private respondTool(socket: LiveSocket, call: LiveToolCall, response: Record<string, unknown>): void {
    if (socket.readyState !== WS_OPEN) return;
    try { socket.send(buildToolResponseMessage(call.id, call.name, response)); } catch { /* 무시 */ }
  }

  /** 아직 끝나지 않은 현재 턴을 꺼낸다(전환 때 미저장 발화 저장용). 이후 같은 턴은 다시 보고되지 않는다. */
  consumeTurn(): LiveTurn | null {
    const t = { user: this.turn.user.trim(), ai: this.turn.ai.trim() };
    if (!t.user && !t.ai) return null;
    const id = this.currentTurnId();
    this.turn = { user: '', ai: '' };
    this.turnId = null;
    return { ...t, id };
  }

  private currentTurnId(): string {
    if (!this.turnId) { this.turnSeq += 1; this.turnId = `${this.runId}-${this.turnSeq}`; }
    return this.turnId;
  }

  private async onSetupComplete(socket: LiveSocket, isReconnect: boolean): Promise<void> {
    // 시작 직후 AI 가 먼저 말하게 한다. 재연결이면 직전 이야기를 한 줄로 알려 이어 가게 한다.
    socket.send(buildTextTurnMessage(isReconnect ? this.resumeNote() : '(대화 시작)'));
    if (!this.micStarted) {
      try {
        await this.o.mic.start((pcm) => this.sendAudio(pcm));
        this.micStarted = true;
      } catch (e) {
        aimLog({ event: 'mic', stage: 'start', name: micErrorName(e) });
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
    const text = { user: this.turn.user.trim(), ai: this.turn.ai.trim() };
    this.turn = { user: '', ai: '' };
    this.judged = false;
    if (!text.user && !text.ai) { this.turnId = null; return; }
    const t: LiveTurn = { ...text, id: this.currentTurnId() };
    this.turnId = null;
    // 이 턴에서 AI 가 명상을 제안했다면 다음 회원 턴의 동의를 기다린다. 회원이 말했는데 제안이 아니면 닫는다.
    if (t.ai && isMeditationOffer(t.ai)) this.offerPending = true;
    else if (t.user) this.offerPending = false;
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
    this.clearSettle();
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

function newRunId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
}

function defaultCreateSocket(url: string): LiveSocket {
  return new WebSocket(url) as unknown as LiveSocket;
}
