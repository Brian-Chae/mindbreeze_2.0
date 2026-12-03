// SDD-338 — AI 대화형 맞춤 명상 API (계약 정본: specs/sdd-338-mb-ai-meditation/spec.md §4)
import { apiClient, ApiError } from './client';

export type AiMedMode = 'voice' | 'text';
export type AiMedStatus = 'talking' | 'preparing' | 'ready' | 'playing' | 'done' | 'stopped_safety' | 'failed';
export type AiMedTechnique = 'body_scan' | 'breath' | 'loving_kindness' | 'grounding';

export interface AiMedStatusInfo {
  consented: boolean;
  free_total: number;
  free_used: number;
  free_left: number;
}

export interface AiMedSummary {
  tags: string[];
  line: string;
  technique: AiMedTechnique;
}

export interface AiMedPlan {
  minutes: number;
  title: string;
}

export interface AiMedSegment {
  index: number;
  text: string;
  pause_after_s: number;
  audio_url: string | null;
  duration_s: number | null;
}

export interface AiMedSession {
  id: string;
  mode: AiMedMode;
  status: AiMedStatus;
  started_at: string;
  turn_count: number;
  summary: AiMedSummary | null;
  plan: AiMedPlan | null;
  segments: AiMedSegment[];
  segments_total: number;
  segments_ready: number;
  feeling: string | null;
  /** SDD-339: 생성 세대(5↔10분 재생성마다 증가). 서버가 안 내려주면 undefined → 0 취급. */
  generation?: number;
}

export interface AiMedLiveToken {
  token: string;
  model: string;
  ws_url: string;
  expires_at: string;
  voice: string;
}

export interface AiMedUtterance {
  role: 'user' | 'ai';
  text: string;
}

export interface AiMedUtteranceResult {
  stop: boolean;
  crisis: boolean;
}

export interface AiMedMessageResult extends AiMedUtteranceResult {
  reply: string;
  suggest_meditation: boolean;
  /** SDD-339: 서버가 동의를 판정하면 'start_meditation'. 없으면 기존 동작. */
  action?: 'start_meditation' | null;
}

/** 서버가 내려주는 구조화 오류 코드(detail.code). */
export type AiMedErrorCode =
  | 'AI_MEDITATION_DISABLED'
  | 'AI_MED_CONSENT_REQUIRED'
  | 'AI_MED_FREE_LIMIT'
  | 'AI_MED_TOKEN_LIMIT'
  | 'AI_MED_MODE_MISMATCH'
  | 'AI_MED_SESSION_CLOSED'
  | 'AI_MED_EMPTY_TALK'
  | 'AI_MED_LLM_UNAVAILABLE';

const KNOWN_CODES: readonly string[] = [
  'AI_MEDITATION_DISABLED', 'AI_MED_CONSENT_REQUIRED', 'AI_MED_FREE_LIMIT', 'AI_MED_TOKEN_LIMIT',
  'AI_MED_MODE_MISMATCH', 'AI_MED_SESSION_CLOSED', 'AI_MED_EMPTY_TALK', 'AI_MED_LLM_UNAVAILABLE',
];

/** ApiError 에서 detail.code 를 꺼낸다(없거나 모르는 값이면 null). */
export function aiMedErrorCode(error: unknown): AiMedErrorCode | null {
  if (!(error instanceof ApiError)) return null;
  const data = error.data;
  if (!data || typeof data !== 'object') return null;
  const detail = (data as { detail?: unknown }).detail;
  if (!detail || typeof detail !== 'object') return null;
  const code = (detail as { code?: unknown }).code;
  return typeof code === 'string' && KNOWN_CODES.includes(code) ? (code as AiMedErrorCode) : null;
}

const BASE = '/ai-meditation';

export const getAiMedStatus = () => apiClient.get<AiMedStatusInfo>(`${BASE}/status`);
export const agreeAiMed = () => apiClient.post<{ consented: boolean }>(`${BASE}/consent`, { agree: true });
export const createAiMedSession = (mode: AiMedMode) => apiClient.post<AiMedSession>(`${BASE}/sessions`, { mode });
export const getAiMedLiveToken = (id: string) =>
  apiClient.post<AiMedLiveToken>(`${BASE}/sessions/${encodeURIComponent(id)}/live-token`);
/** turnId 는 같은 턴 재전송을 서버가 한 번만 저장하게 하는 멱등 키(선택). */
export const postAiMedUtterances = (id: string, items: AiMedUtterance[], turnId?: string) =>
  apiClient.post<AiMedUtteranceResult>(
    `${BASE}/sessions/${encodeURIComponent(id)}/utterances`,
    turnId ? { items, turn_id: turnId } : { items },
  );
export const postAiMedMessage = (id: string, text: string) =>
  apiClient.post<AiMedMessageResult>(`${BASE}/sessions/${encodeURIComponent(id)}/messages`, { text });
export const planAiMed = (id: string, minutes?: 5 | 10) =>
  apiClient.post<AiMedSession>(`${BASE}/sessions/${encodeURIComponent(id)}/plan`, minutes ? { minutes } : {});
export const getAiMedSession = (id: string) =>
  apiClient.get<AiMedSession>(`${BASE}/sessions/${encodeURIComponent(id)}`);
export const finishAiMed = (id: string, feeling?: string) =>
  apiClient.post<AiMedSession>(`${BASE}/sessions/${encodeURIComponent(id)}/finish`, feeling ? { feeling } : {});
