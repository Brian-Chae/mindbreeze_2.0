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
  /** SDD-345: 60분을 넘게 말했을 때의 원래 값. */
  requested_minutes?: number | null;
}

export interface AiMedSegment {
  index: number;
  text: string;
  pause_after_s: number;
  audio_url: string | null;
  duration_s: number | null;
  /** SDD-345: silent 는 음원 없이 쉼만 두는 대체 구간. */
  state?: 'pending' | 'ready' | 'silent';
  section?: 'intro' | 'middle' | 'closing' | null;
}

/** SDD-345: 점진 생성 진행 상태. */
export interface AiMedProgress {
  total: number;
  ready: number;
  ready_prefix: number;
  ready_prefix_s: number;
  playable: boolean;
  degraded: boolean;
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
  progress?: AiMedProgress | null;
  audio_url_ttl_s?: number;
  feeling: string | null;
  /** SDD-339: 생성 세대(5↔10분 재생성마다 증가). 서버가 안 내려주면 undefined → 0 취급. */
  generation?: number;
  /** SDD-339: 서버가 시간·날씨 맥락으로 만든 첫 인사. 글 대화의 첫 AI 말풍선에 쓴다(없으면 기존 문구). */
  opening_line?: string | null;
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
  | 'AI_MED_LLM_UNAVAILABLE'
  | 'AI_MED_CRISIS'
  | 'AI_MED_TURN_PENDING'
  | 'AI_MED_SESSION_BUSY'
  | 'AI_MED_DELETE_FAILED'
  | 'AI_MED_REGEN_LIMIT';

const KNOWN_CODES: readonly string[] = [
  'AI_MEDITATION_DISABLED', 'AI_MED_CONSENT_REQUIRED', 'AI_MED_FREE_LIMIT', 'AI_MED_TOKEN_LIMIT',
  'AI_MED_MODE_MISMATCH', 'AI_MED_SESSION_CLOSED', 'AI_MED_EMPTY_TALK', 'AI_MED_LLM_UNAVAILABLE',
  'AI_MED_CRISIS', 'AI_MED_TURN_PENDING', 'AI_MED_SESSION_BUSY', 'AI_MED_DELETE_FAILED', 'AI_MED_REGEN_LIMIT',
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
/** 세션 생성 때 보내는 맥락(로컬 시각·시간대만). 위치는 보내지 않는다 — 서버가 요청 IP 로 대략 지역을 추정한다. */
export interface AiMedContext { local_time: string; tz: string }

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 로컬 ISO 8601 + 오프셋(예: 2026-12-04T21:05:09+09:00). */
export function localIsoWithOffset(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
    + `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

export function buildAiMedContext(now: Date = new Date()): AiMedContext {
  let tz = 'Asia/Seoul';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tz; } catch { /* 기본값 */ }
  return { local_time: localIsoWithOffset(now), tz };
}

export const createAiMedSession = (mode: AiMedMode) =>
  apiClient.post<AiMedSession>(`${BASE}/sessions`, { mode, context: buildAiMedContext() });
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
/** lastTurnId: 마지막으로 저장된 대화 턴의 멱등 키 — 서버가 저장 누락(AI_MED_TURN_PENDING)을 막는 데 쓴다. */
export const planAiMed = (id: string, minutes?: number, lastTurnId?: string) =>
  apiClient.post<AiMedSession>(
    `${BASE}/sessions/${encodeURIComponent(id)}/plan`,
    { ...(minutes ? { minutes } : {}), ...(lastTurnId ? { last_turn_id: lastTurnId } : {}) },
  );
export const getAiMedSession = (id: string) =>
  apiClient.get<AiMedSession>(`${BASE}/sessions/${encodeURIComponent(id)}`);
export const finishAiMed = (id: string, feeling?: string) =>
  apiClient.post<AiMedSession>(`${BASE}/sessions/${encodeURIComponent(id)}/finish`, feeling ? { feeling } : {});

// SDD-343 — 내 명상 기록(목록·삭제). 목록에는 오디오 URL 이 없고, 다시 듣기는 getAiMedSession 으로 서명 URL 을 받는다.
export interface AiMedHistoryItem {
  id: string;
  started_at: string;
  minutes: number;
  title: string;
  line: string;
  tags: string[];
}

export interface AiMedHistoryPage {
  items: AiMedHistoryItem[];
  next_cursor: string | null;
}

export const listAiMedHistory = (limit = 20, cursor?: string) =>
  apiClient.get<AiMedHistoryPage>(`${BASE}/sessions?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
export const deleteAiMed = (id: string) =>
  apiClient.delete<{ deleted: boolean }>(`${BASE}/sessions/${encodeURIComponent(id)}`);
