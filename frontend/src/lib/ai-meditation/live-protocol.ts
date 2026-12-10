// SDD-338 F2 — Gemini Live 메시지 파싱·생성(서버 → 앱 / 앱 → 서버). 실측된 프로토콜(plan.md F2) 그대로.
import { MIC_RATE } from './pcm';

export type LiveEvent =
  | { type: 'setupComplete' }
  | { type: 'audio'; data: string }
  | { type: 'interrupted' }
  | { type: 'inputText'; text: string }
  | { type: 'outputText'; text: string }
  | { type: 'turnComplete' }
  | { type: 'toolCall'; calls: LiveToolCall[] }
  | { type: 'toolCancel'; ids: string[] };

/** 모델이 부른 함수(SDD-339: start_meditation 하나뿐). */
export interface LiveToolCall { id: string; name: string; args: unknown }

interface RawServerMessage {
  setupComplete?: unknown;
  toolCall?: { functionCalls?: { id?: unknown; name?: unknown; args?: unknown }[] };
  toolCallCancellation?: { ids?: unknown };
  serverContent?: {
    modelTurn?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] };
    interrupted?: boolean;
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    turnComplete?: boolean;
  };
}

/** 수신 프레임(문자열 또는 Blob/ArrayBuffer)을 JSON 문자열로 바꾼다. */
export async function frameToText(data: unknown): Promise<string | null> {
  if (typeof data === 'string') return data;
  if (typeof Blob !== 'undefined' && data instanceof Blob) return blobToText(data);
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  return null;
}

function blobToText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text();
  // 구형 WebView 폴백
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

/** 서버 JSON 한 건을 이벤트 목록으로 바꾼다. 해석 불가면 빈 배열. */
export function parseServerMessage(text: string): LiveEvent[] {
  let msg: RawServerMessage;
  try {
    msg = JSON.parse(text) as RawServerMessage;
  } catch {
    return [];
  }
  const events: LiveEvent[] = [];
  if (msg.setupComplete !== undefined) events.push({ type: 'setupComplete' });
  // 최상위 toolCall / toolCallCancellation 은 serverContent 와 독립이다(SDD-339).
  const calls: LiveToolCall[] = [];
  for (const fc of msg.toolCall?.functionCalls ?? []) {
    if (typeof fc?.id === 'string' && fc.id && typeof fc.name === 'string') calls.push({ id: fc.id, name: fc.name, args: fc.args });
  }
  if (calls.length > 0) events.push({ type: 'toolCall', calls });
  const cancelIds = msg.toolCallCancellation?.ids;
  if (Array.isArray(cancelIds)) {
    const ids = cancelIds.filter((x): x is string => typeof x === 'string');
    if (ids.length > 0) events.push({ type: 'toolCancel', ids });
  }
  const sc = msg.serverContent;
  if (!sc) return events;
  for (const part of sc.modelTurn?.parts ?? []) {
    const data = part.inlineData?.data;
    if (data) events.push({ type: 'audio', data });
  }
  if (sc.inputTranscription?.text) events.push({ type: 'inputText', text: sc.inputTranscription.text });
  if (sc.outputTranscription?.text) events.push({ type: 'outputText', text: sc.outputTranscription.text });
  if (sc.interrupted) events.push({ type: 'interrupted' });
  if (sc.turnComplete) events.push({ type: 'turnComplete' });
  return events;
}

export const buildSetupMessage = (model: string): string => JSON.stringify({ setup: { model: `models/${model}` } });

export const buildTextTurnMessage = (text: string): string => JSON.stringify({
  clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true },
});

export const buildAudioMessage = (b64: string): string => JSON.stringify({
  realtimeInput: { audio: { data: b64, mimeType: `audio/pcm;rate=${MIC_RATE}` } },
});

export const buildConnectUrl = (wsUrl: string, token: string): string =>
  `${wsUrl}${wsUrl.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`;

/** 도구 호출 응답(수락 접수). id 는 받은 값 그대로. */
export const buildToolResponseMessage = (id: string, name: string, response: Record<string, unknown>): string =>
  JSON.stringify({ toolResponse: { functionResponses: [{ id, name, response }] } });
