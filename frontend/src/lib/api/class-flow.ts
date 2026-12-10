// SDD-209 M0 — 로그인 없는 4자리 코드 입장 + 입장 자격 기반 참가자 API 어댑터.
// 구 by-code 경로는 제거되었고 폴백도 없다.
// 코드는 입장 요청에만 쓰고 이후 요청의 인증 수단은 입장 자격(X-Entry-Credential)이다.
import { apiClient, refreshAccessToken, tokenStorage } from './client';
import { liveDiagCode } from '../session-live/live-diag';
import { ppgDiagCode } from '../measurement-web/ppg-diag';
import { eegDiagCode } from '../measurement-web/eeg-diag';
import { isAccessTokenExpiring } from './token-expiry';
import type { EegFeatureBatchPayload, EegFeatureBatchResponse, SessionDto } from './session';
import type {
  EegRawAckRequest, EegRawAckResponse, EegRawPresignRequest, EegRawPresignResponse,
} from './eeg-raw';

export const ENTRY_HEADER = 'X-Entry-Credential';

export type EntryGender = 'male' | 'female' | 'other';

export interface EntryVerifyResult {
  title: string | null;
  scheduled_at: string | null;
  host_name: string | null;
}

export interface EnterPayload {
  code: string;
  name?: string;
  gender?: EntryGender;
  /** 기존 클라이언트 요청 호환용 YYYY-MM-DD */
  birth_date?: string;
  /** 비회원 신규 입력: YYYY-MM, 일자는 수집하지 않는다 */
  birth_year_month?: string;
  email?: string;
  /** SDD-220 F1 — 회차 녹음·녹화 필수 동의. 없으면 서버가 403 RECORDING_CONSENT_REQUIRED 로 거부한다 */
  recording_consent?: boolean;
  recording_notice_version?: string;
  /** 뇌파 수집 선택(밴드 연결 사전 선택). 생략하면 회원은 계정 설정, 비회원은 미동의 */
  eeg_collection_consent?: boolean;
  eeg_notice_version?: string;
}

export type EntrySessionDto = SessionDto & { host_name?: string | null };

export interface EnterResult {
  entry_credential: string | null;
  expires_at: string | null;
  participant_id: string | null;
  is_guest: boolean;
  is_waitlisted: boolean;
  /** SDD-220 — 뇌파 수집 선택 현황(true 동의 · false 거부 · null 미확인). 필드가 없으면 구 응답. */
  eeg_collection_consented?: boolean | null;
  session: EntrySessionDto;
}

export interface EntryStateDto {
  session_id: string;
  status: SessionDto['status'];
  guest_state: 'waiting' | 'meditation' | 'complete' | 'cancelled';
  in_progress: boolean;
  ended: boolean;
  participant_id: string;
  is_waitlisted: boolean;
  /** 본인의 리포트 반영 선택(기본 제외) */
  report_included: boolean;
  report_choice_acknowledged?: boolean;
  /** 서버 기준 시작·종료 시각(없으면 null) — 종료 화면의 `함께한 시간` 계산에 쓴다 */
  started_at: string | null;
  ended_at: string | null;
  chat_enabled: boolean;
  band_connected: boolean;
}

export interface ReportChoiceResult {
  participant_id: string;
  report_included: boolean;
  changed: boolean;
}

export interface ResearchConsentResult {
  participant_id: string;
  consented: boolean;
  changed: boolean;
}

export interface WaitlistCancelResult {
  participant_id: string;
  cancelled: boolean;
  changed: boolean;
}

export interface EntryLiveKitToken {
  livekit_token: string;
  webrtc_room_id: string;
  can_publish: boolean;
}

export interface EntryRequestOptions {
  skipAuth: boolean;
  headers: Record<string, string>;
}

/**
 * 요청 옵션. 로그인하지 않은 참가자는 skipAuth 로 보내 401 시 로그인 화면 이동·세션 폐기 경로를 타지 않게 한다.
 * 로그인 회원은 Authorization 이 함께 가서 서버가 계정과 참여자를 연결한다.
 */
export function entryRequestOptions(credential: string | null): EntryRequestOptions {
  return {
    skipAuth: !tokenStorage.getAccess(),
    headers: credential ? { [ENTRY_HEADER]: credential } : {},
  };
}

/** 만료 임박 토큰만 1회 선제 갱신한다(실패해도 던지지 않는다 — 이어지는 요청의 401 경로가 처리) */
async function prepareMemberToken(): Promise<void> {
  const accessToken = tokenStorage.getAccess();
  if (accessToken && isAccessTokenExpiring(accessToken)) await refreshAccessToken();
}

export async function verifyEntryCode(code: string): Promise<EntryVerifyResult> {
  return apiClient.post<EntryVerifyResult>('/sessions/enter/verify', { code }, { skipAuth: true });
}

export async function enterByCode(payload: EnterPayload): Promise<EnterResult> {
  await prepareMemberToken();
  return apiClient.post<EnterResult>('/sessions/enter', payload, entryRequestOptions(null));
}

/** 초대받은 로그인 회원의 편의 입장 — 코드 없이 초대 행으로 같은 자격을 받는다 */
export async function enterInvitedSession(
  sessionId: string,
  consent?: { recordingConsent: boolean; recordingNoticeVersion?: string },
): Promise<EnterResult> {
  await prepareMemberToken();
  const body = consent
    ? { recording_consent: consent.recordingConsent, recording_notice_version: consent.recordingNoticeVersion }
    : undefined;
  return apiClient.post<EnterResult>(`/sessions/${encodeURIComponent(sessionId)}/enter`, body, { skipAuth: false });
}

/** SDD-220 — 입장 후 뇌파 수집 선택 저장(리포트 반영·연구 선택과 별개). 실패하면 던진다(성공으로 표시하지 않는다). */
export async function setEegCollectionConsent(
  sessionId: string,
  credential: string | null,
  body: { consented: boolean; noticeVersion?: string },
): Promise<void> {
  await prepareMemberToken();
  await apiClient.put(
    `/sessions/${encodeURIComponent(sessionId)}/entry/eeg-consent`,
    { consented: body.consented, notice_version: body.noticeVersion },
    entryRequestOptions(credential),
  );
}

/** SDD-326 — 밴드 시리얼 보고 본문(계약: backend/app/schemas/band_device.py). firmware 는 읽기에 성공했을 때만 보낸다. */
export interface PutBandDeviceBody {
  serial: string;
  firmware?: string;
  platform: 'web' | 'android' | 'ios';
  /** SDD-332: 측정에 쓴 앱 빌드·기기 정보(선택, 구 서버는 무시). */
  app_version?: string;
  app_build?: string;
  os_name?: string;
  os_version?: string;
  device_model?: string;
}

/** SDD-326 — 연결한 밴드의 시리얼(+펌웨어)을 저장한다. 호출부가 실패를 무시한다(측정 흐름 차단 금지). */
export async function putBandDevice(
  sessionId: string,
  credential: string | null,
  body: PutBandDeviceBody,
): Promise<{ ok: boolean }> {
  await prepareMemberToken();
  return apiClient.put<{ ok: boolean }>(
    `/sessions/${encodeURIComponent(sessionId)}/entry/band-device`,
    body,
    entryRequestOptions(credential),
  );
}

export async function getEntryState(sessionId: string, credential: string | null): Promise<EntryStateDto> {
  await prepareMemberToken();
  // ld: 라이브 소켓 진단 코드(서버 접근 로그에서 게스트 소켓 미개설 사유 확정용, 서버는 무시한다)
  return apiClient.get<EntryStateDto>(`/sessions/${encodeURIComponent(sessionId)}/entry-state?ld=${encodeURIComponent(liveDiagCode())}&pd=${encodeURIComponent(ppgDiagCode())}&ed=${encodeURIComponent(eegDiagCode())}`, entryRequestOptions(credential));
}

export async function setReportChoice(
  sessionId: string,
  credential: string | null,
  body: { participantId: string; reportIncluded: boolean; noticeAcknowledged: boolean; noticeVersion?: string },
): Promise<ReportChoiceResult> {
  await prepareMemberToken();
  return apiClient.put<ReportChoiceResult>(
    `/sessions/${encodeURIComponent(sessionId)}/report-choice`,
    {
      participant_id: body.participantId,
      report_included: body.reportIncluded,
      notice_acknowledged: body.noticeAcknowledged,
      notice_version: body.noticeVersion ?? null,
    },
    entryRequestOptions(credential),
  );
}

export async function setResearchConsent(
  sessionId: string,
  credential: string | null,
  body: { participantId: string; consented: boolean; noticeVersion?: string },
): Promise<ResearchConsentResult> {
  await prepareMemberToken();
  return apiClient.put<ResearchConsentResult>(
    `/sessions/${encodeURIComponent(sessionId)}/research-consent`,
    { consented: body.consented, notice_version: body.noticeVersion ?? null, participant_id: body.participantId },
    entryRequestOptions(credential),
  );
}

export async function cancelWaitlist(sessionId: string, credential: string | null): Promise<WaitlistCancelResult> {
  await prepareMemberToken();
  return apiClient.post<WaitlistCancelResult>(
    `/sessions/${encodeURIComponent(sessionId)}/waitlist/cancel`,
    undefined,
    entryRequestOptions(credential),
  );
}

export async function getEntryLiveKitToken(sessionId: string, credential: string | null): Promise<EntryLiveKitToken> {
  await prepareMemberToken();
  return apiClient.post<EntryLiveKitToken>(
    `/sessions/${encodeURIComponent(sessionId)}/entry/livekit-token`,
    undefined,
    entryRequestOptions(credential),
  );
}

export interface EntryCheckinPayload {
  phase: 'before' | 'after';
  arousal: number | null;
  valence: number | null;
  emotion: number | null;
  note: string | null;
  participant_id: string;
}

/** 입장 전·후 오늘의 상태 저장 — 참여자 토큰이 아니라 입장 자격으로 소유권을 증명한다 */
export async function submitEntryCheckin(sessionId: string, credential: string | null, payload: EntryCheckinPayload): Promise<void> {
  await prepareMemberToken();
  await apiClient.post<unknown>(`/sessions/${encodeURIComponent(sessionId)}/checkin`, payload, entryRequestOptions(credential));
}

/** 5초 배치 EEG feature 업로드 — 입장 자격으로 소유를 증명한다 */
export async function postEntryFeatures(sessionId: string, credential: string | null, payload: EegFeatureBatchPayload): Promise<EegFeatureBatchResponse> {
  await prepareMemberToken();
  return apiClient.post<EegFeatureBatchResponse>(`/sessions/${encodeURIComponent(sessionId)}/features`, payload, entryRequestOptions(credential));
}

export async function requestEntryEegRawPresign(sessionId: string, credential: string | null, body: EegRawPresignRequest): Promise<EegRawPresignResponse> {
  await prepareMemberToken();
  return apiClient.post<EegRawPresignResponse>(`/sessions/${encodeURIComponent(sessionId)}/eeg-raw/presign`, body, entryRequestOptions(credential));
}

export async function ackEntryEegRawChunks(sessionId: string, credential: string | null, body: EegRawAckRequest): Promise<EegRawAckResponse> {
  await prepareMemberToken();
  return apiClient.post<EegRawAckResponse>(`/sessions/${encodeURIComponent(sessionId)}/eeg-raw/ack`, body, entryRequestOptions(credential));
}

/** 손들기 — 입장 자격(또는 로그인)으로 본인 참여자임을 증명한다 */
export async function raiseEntryHand(sessionId: string, participantId: string, credential: string | null): Promise<void> {
  await prepareMemberToken();
  await apiClient.post<unknown>(
    `/sessions/${encodeURIComponent(sessionId)}/participants/${encodeURIComponent(participantId)}/raise-hand`,
    undefined,
    entryRequestOptions(credential),
  );
}

/** 손 내리기(손들기 취소) — 손들기와 같은 인가. 이미 내려가 있어도 성공(멱등) */
export async function lowerEntryHand(sessionId: string, participantId: string, credential: string | null): Promise<void> {
  await prepareMemberToken();
  await apiClient.post<unknown>(
    `/sessions/${encodeURIComponent(sessionId)}/participants/${encodeURIComponent(participantId)}/lower-hand`,
    undefined,
    entryRequestOptions(credential),
  );
}

/* ───────────────────────── 입장 자격 저장 (탭 단위) ───────────────────────── */

/** 새로고침 뒤 화면을 다시 그리기 위한 클래스 요약 — 개인정보가 아니다(제목·시각·방식 설정) */
export interface EntryClassInfo {
  sessionType?: SessionDto['type'];
  title: string | null;
  hostName: string | null;
  scheduledAt: string | null;
  startedAt: string | null;
  durationMin: number;
  locationType: 'online' | 'offline';
  locationAddress: string | null;
  participantMode: 'one_on_one' | 'group';
  linkbandMode: SessionDto['linkband_mode'];
  maxParticipants: number;
  recordAudio: boolean;
  recordVideo: boolean;
}

export interface StoredEntry {
  sessionId: string;
  credential: string;
  expiresAt: string | null;
  participantId: string | null;
  isGuest: boolean;
  classInfo?: EntryClassInfo;
  /** SDD-220 — 입장 시점의 뇌파 수집 선택. 없으면(구 응답) 사전 선택 화면을 띄우지 않는다. */
  eegCollectionConsented?: boolean | null;
}

const ENTRY_KEY_PREFIX = 'mb_entry_';

function entryKey(sessionId: string): string {
  return `${ENTRY_KEY_PREFIX}${sessionId}`;
}

function isStoredEntry(value: unknown): value is StoredEntry {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.sessionId === 'string' &&
    typeof v.credential === 'string' &&
    (v.expiresAt === null || typeof v.expiresAt === 'string') &&
    (v.participantId === null || typeof v.participantId === 'string') &&
    typeof v.isGuest === 'boolean' &&
    (v.classInfo === undefined || (typeof v.classInfo === 'object' && v.classInfo !== null))
  );
}

/** sessionStorage 에만 저장한다. 코드·이름·성별·생년월일·이메일은 어디에도 저장하지 않는다 */
export function saveEntry(entry: StoredEntry): void {
  try {
    window.sessionStorage.setItem(entryKey(entry.sessionId), JSON.stringify(entry));
  } catch {
    // 저장소를 쓸 수 없으면 메모리 상태만으로 진행한다(새로고침 복원만 포기)
  }
}

export function loadEntry(sessionId: string, now: number = Date.now()): StoredEntry | null {
  try {
    const raw = window.sessionStorage.getItem(entryKey(sessionId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isStoredEntry(parsed)) return null;
    if (parsed.expiresAt && new Date(parsed.expiresAt).getTime() <= now) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearEntry(sessionId: string): void {
  try {
    window.sessionStorage.removeItem(entryKey(sessionId));
  } catch {
    // 무시
  }
}

export function classInfoFromSession(session: EntrySessionDto): EntryClassInfo {
  return {
    sessionType: session.type,
    title: session.title,
    hostName: session.host_name ?? null,
    scheduledAt: session.scheduled_at,
    startedAt: session.started_at,
    durationMin: session.duration_min,
    locationType: session.location_type,
    locationAddress: session.location_address,
    participantMode: session.participant_mode,
    linkbandMode: session.linkband_mode,
    maxParticipants: session.max_participants,
    recordAudio: session.record_audio,
    recordVideo: session.record_video,
  };
}

/** 입장 응답 → 저장 레코드. 자격이 없는 응답(로그인 회원 편의 경로 등)은 null */
export function entryFromResult(result: EnterResult): StoredEntry | null {
  if (!result.entry_credential) return null;
  return {
    classInfo: classInfoFromSession(result.session),
    sessionId: result.session.id,
    credential: result.entry_credential,
    expiresAt: result.expires_at,
    participantId: result.participant_id,
    isGuest: result.is_guest,
    ...(result.eeg_collection_consented !== undefined ? { eegCollectionConsented: result.eeg_collection_consented } : {}),
  };
}
