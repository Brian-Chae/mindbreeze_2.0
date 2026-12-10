// SDD-208 H1 — 상담사 클래스 진행 화면 케이스 모델.
// 케이스를 저장하지 않고 입력(HostCaseInput)에서 순수함수로 파생한다. 키 이름은 시안(counselor.html)의 scn/state 와 같다.
// 지표 정의는 T1 의 PLAYER_METRICS 를 그대로 쓰고, 현행 ClassPlayerPage 의 HostMetricKey 는 키 매핑만 둔다.

import type { MonitorSummaryCounts } from '../../components/session/SessionMonitorSummary';
import { PLAYER_METRICS, type CamUi, type MicUi, type NetUi, type PlayerMetric, type PlayerMetricKey } from './player-case';

export type HostBand = 'on' | 'off' | 'lost' | 'leadoff';
export const HOST_BAND_TEXT: Record<HostBand, string> = { on: '연결됨', off: '밴드 미착용', lost: '연결 끊김', leadoff: '접촉 불량' };
/** 점 모양(색만으로 전달하지 않도록 off 는 빈 원, 끊김·접촉 불량은 코랄 점) */
export const HOST_BAND_DOT: Record<HostBand, 'on' | 'off' | 'lost'> = { on: 'on', off: 'off', lost: 'lost', leadoff: 'lost' };

export type HostLoc = 'online' | 'offline';
export type HostRec = 'rec' | 'paused';
export type HostPhase = 'live' | 'confirm' | 'ending';
export type HostSort = 'join' | 'low' | 'high';

export const HOST_SHEET_KEYS = [
  'metric', 'chat', 'media', 'checkin', 'tools', 'hands', 'signals', 'actions', 'queue', 'alerts', 'myband', 'permcam', 'permmic', 'detail',
] as const;
export type HostSheetKey = (typeof HOST_SHEET_KEYS)[number];

export function isHostSheetKey(value: string | null | undefined): value is HostSheetKey {
  return HOST_SHEET_KEYS.some((key) => key === value);
}

/** [질문, 응답] — 체크인 응답 한 줄 */
export type HostCheckinAnswer = readonly [question: string, answer: string];
export type HostMetricValues = Readonly<Record<PlayerMetricKey, number | null>>;

/** SDD-336: 서버 `measure_issue_reason` 값 */
export type MeasureIssueReason = 'app_update_required' | 'consent_declined' | 'app_not_in_class' | 'not_started';

export interface HostParticipant {
  id: string;
  name: string;
  /** SDD-337: 임시 회원이면 이름 옆에 '임시' 칩을 붙인다 */
  isTemp?: boolean;
  band: HostBand;
  /** band 가 on 이 아니면 전부 null 이어야 한다(화면은 band 로 먼저 분기한다) */
  values: HostMetricValues;
  lowBattery: boolean;
  hand: boolean;
  speaking: boolean;
  /** 끊김 상태일 때 "2분 전" 같은 마지막 수신 경과 */
  agoLabel: string | null;
  checkin: readonly HostCheckinAnswer[];
  checkinState?: "completed" | "not_completed" | "unknown";
  presenceState?: "connected" | "disconnected" | "unknown";
  enteredAt?: string | null;
  /** SDD-334: 입장 후 측정이 시작되지 않은 기준 시각(서버 판정, 데이터 수신 시 null). 없으면 해당 없음 */
  measureNotStartedSince?: string | null;
  /** SDD-334: "N분째" (최소 1) — 측정 미시작이 아니면 null */
  measureNotStartedMin?: number | null;
  /** SDD-336: 측정이 안 되는 원인(서버 판정). 구 서버·해당 없음이면 없음 */
  measureIssueReason?: MeasureIssueReason | null;
  /** 체크인 응답 중 상담사가 살펴볼 만한 한 줄(없으면 null) */
  attention: string | null;
}

/* ───────── 지표 ───────── */

/** 현행 ClassPlayerPage 의 HostMetricKey → PLAYER_METRICS 키 */
export const LEGACY_HOST_METRIC_KEY_MAP = {
  focus: 'focus',
  relaxation: 'relaxation',
  emotionalStability: 'emotional',
  heartRate: 'bpm',
  respiratoryRate: 'respiration',
  hrv: 'hrv',
} as const satisfies Record<string, PlayerMetricKey>;

export type LegacyHostMetricKey = keyof typeof LEGACY_HOST_METRIC_KEY_MAP;

export function toHostMetricValues(legacy: Readonly<Record<LegacyHostMetricKey, number | null>>): HostMetricValues {
  return {
    focus: legacy.focus,
    relaxation: legacy.relaxation,
    emotional: legacy.emotionalStability,
    bpm: legacy.heartRate,
    respiration: legacy.respiratoryRate,
    hrv: legacy.hrv,
  };
}

export const EMPTY_HOST_VALUES: HostMetricValues = {
  focus: null, relaxation: null, emotional: null, bpm: null, respiration: null, hrv: null,
};

export function metricByKey(key: PlayerMetricKey): PlayerMetric {
  return PLAYER_METRICS.find((m) => m.key === key) ?? PLAYER_METRICS[1];
}

export function nextMetricKey(key: PlayerMetricKey): PlayerMetricKey {
  const index = PLAYER_METRICS.findIndex((m) => m.key === key);
  return PLAYER_METRICS[(index + 1) % PLAYER_METRICS.length].key;
}

/** 값이 있는 연결 참가자만 반올림 평균 — 그룹 평균은 상담사 화면에서만 쓴다 */
export function groupAverage(participants: readonly HostParticipant[], metric: PlayerMetricKey): number | null {
  const values = participants
    .map((p) => (p.band === 'on' ? p.values[metric] : null))
    .filter((v): v is number => v !== null);
  if (!values.length) return null;
  return Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
}

export function hostValueOf(participant: HostParticipant, metric: PlayerMetricKey): number | null {
  return participant.band === 'on' ? participant.values[metric] : null;
}

/** 링 호 길이(0.03~1). 표시 범위는 PLAYER_METRICS 의 host 스케일 */
export function metricFraction(metric: PlayerMetric, value: number): number {
  const [min, max] = metric.scale.host;
  return Math.max(0.03, Math.min(1, (value - min) / (max - min)));
}

/** 5분 추이의 처음→마지막 변화량(반올림). 점이 2개 미만이면 null */
export function trendDelta(points: readonly number[]): number | null {
  if (points.length < 2) return null;
  return Math.round(points[points.length - 1] - points[0]);
}

/* ───────── 시간 ───────── */

export function formatClock(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

/* ───────── 필요 조치 필터(기존 SessionMonitorSummary 필터 계승) ───────── */

export type HostFilter = keyof MonitorSummaryCounts;

export const HOST_FILTER_LABEL: Record<HostFilter, string> = {
  participants: '참여자',
  leadOff: '접촉불량',
  connectionFailed: '기기연결 실패',
  lowBattery: '밴드 배터리 부족',
};

export function filterHostParticipants(list: readonly HostParticipant[], filter: HostFilter | null): HostParticipant[] {
  switch (filter) {
    case 'leadOff': return list.filter((p) => p.band === 'leadoff');
    case 'connectionFailed': return list.filter((p) => p.band === 'lost');
    case 'lowBattery': return list.filter((p) => p.lowBattery);
    default: return [...list];
  }
}

/* ───────── 입장자 기본 보기 · 이상 요약(SDD-330) ───────── */

/** 이번 회차에 한 번이라도 입장한 회원 — 입장 시각이 있거나 지금 접속 중이면 입장자다. */
export function hasEntered(p: HostParticipant): boolean {
  return Boolean(p.enteredAt) || p.presenceState === 'connected';
}

/** SDD-334: 입장했는데 측정이 시작되지 않은 회원(끊김이 아니다 — 측정 데이터가 한 번도 없음) */
export function isMeasureNotStarted(p: HostParticipant): boolean {
  return hasEntered(p) && Boolean(p.measureNotStartedSince) && p.band !== 'on';
}

/** 측정 미시작 카드 문구(점수·등급 없음) */
export const MEASURE_NOT_STARTED_TITLE = '측정 시작 안 됨';
export const MEASURE_NOT_STARTED_GUIDE = '앱에서 밴드 다시 연결을 눌러 주세요';

/** SDD-336: 원인별 카드 문구(점수·등급 없음) */
export const MEASURE_ISSUE_TITLE: Record<MeasureIssueReason, string> = {
  app_update_required: '앱 업데이트 필요',
  consent_declined: '측정 거절',
  app_not_in_class: '앱이 수업 화면에 없음',
  not_started: MEASURE_NOT_STARTED_TITLE,
};
export const MEASURE_ISSUE_GUIDE: Record<MeasureIssueReason, string> = {
  app_update_required: '스토어에서 앱 업데이트 후 다시 입장해 주세요',
  consent_declined: '본인이 측정을 원하지 않아요. 밴드 없이 참여해요',
  app_not_in_class: '앱을 열어 수업 화면으로 돌아오도록 안내해 주세요',
  not_started: MEASURE_NOT_STARTED_GUIDE,
};

function issueOf(p: HostParticipant): MeasureIssueReason {
  const r = p.measureIssueReason;
  return r && r in MEASURE_ISSUE_TITLE ? r : 'not_started';
}

/** 측정 미시작 카드 제목 — 원인을 알면 원인 문구, 모르면 기존 문구 */
export function measureIssueTitle(p: HostParticipant): string {
  return MEASURE_ISSUE_TITLE[issueOf(p)];
}

/** 행동 안내 1줄 */
export function measureIssueGuide(p: HostParticipant): string {
  return MEASURE_ISSUE_GUIDE[issueOf(p)];
}

/** 측정 거절 회원(밴드 미사용 — 이상 집계에는 세지 않고 라벨만 보여 준다) */
export function isMeasureDeclined(p: HostParticipant): boolean {
  return hasEntered(p) && p.measureIssueReason === 'consent_declined' && p.band !== 'on' && !isMeasureNotStarted(p);
}

export function measureNotStartedLabel(p: HostParticipant): string {
  return `${measureIssueTitle(p)} · ${p.measureNotStartedMin ?? 1}분째`;
}

/** "N분째" 경과(분, 최소 1) — 시각을 못 읽으면 null */
export function measureNotStartedMinutes(since: string | null | undefined, nowMs: number): number | null {
  if (!since) return null;
  const ts = new Date(since).getTime();
  if (Number.isNaN(ts)) return null;
  return Math.max(1, Math.floor((nowMs - ts) / 60_000));
}

/**
 * 이상 회원 — 입장자 중 코치가 살펴봐야 하는 상태 하나라도 있으면 센다.
 * 연결 끊김(lost) · 접촉 불량(leadoff) · 밴드 배터리 부족 · 입장 후 현재 미접속 · 측정 시작 안 됨(SDD-334).
 * 밴드 미착용(off)은 선택 사항이라 이상으로 세지 않는다.
 */
export function isAbnormal(p: HostParticipant): boolean {
  if (!hasEntered(p)) return false;
  return p.band === 'lost' || p.band === 'leadoff' || p.lowBattery || p.presenceState === 'disconnected' || isMeasureNotStarted(p);
}

export interface HostEntrySummary {
  total: number;
  entered: number;
  abnormal: number;
}

export function summarizeHostEntry(list: readonly HostParticipant[]): HostEntrySummary {
  return { total: list.length, entered: list.filter(hasEntered).length, abnormal: list.filter(isAbnormal).length };
}

export interface HostViewScope {
  /** true 면 미입장 회원도 보인다 */
  showAll: boolean;
  /** true 면 이상 회원만 보인다 */
  abnormalOnly: boolean;
}

export function scopeHostParticipants(list: readonly HostParticipant[], scope: HostViewScope): HostParticipant[] {
  if (scope.abnormalOnly) return list.filter(isAbnormal);
  return scope.showAll ? [...list] : list.filter(hasEntered);
}

export function summarizeMonitorCounts(list: readonly HostParticipant[]): MonitorSummaryCounts {
  return {
    participants: list.length,
    leadOff: list.filter((p) => p.band === 'leadoff').length,
    connectionFailed: list.filter((p) => p.band === 'lost').length,
    lowBattery: list.filter((p) => p.lowBattery).length,
  };
}

/* ───────── 정렬 ───────── */

export interface HostSortOptions {
  metric: PlayerMetricKey;
  sort: HostSort;
  handsFirst: boolean;
}

export function sortHostParticipants(list: readonly HostParticipant[], options: HostSortOptions): HostParticipant[] {
  let out: HostParticipant[] = [...list];
  if (options.sort !== 'join') {
    const dir = options.sort === 'low' ? 1 : -1;
    const withValue = out
      .filter((p) => hostValueOf(p, options.metric) !== null)
      .sort((a, b) => dir * ((hostValueOf(a, options.metric) ?? 0) - (hostValueOf(b, options.metric) ?? 0)));
    out = [...withValue, ...out.filter((p) => hostValueOf(p, options.metric) === null)];
  }
  if (options.handsFirst) {
    out = [...out.filter((p) => p.speaking || p.hand), ...out.filter((p) => !(p.speaking || p.hand))];
  }
  return out;
}

/* ───────── 그리드 레이아웃(균형.md CS1·CS2) ───────── */

/** 열 수: 인원을 균등히 나누는 값을 큰 쪽부터 우선하고, 없으면 마지막 행이 가장 덜 비는 값 */
export function pickGridColumns(count: number, fit: number): number {
  const max = Math.max(2, fit);
  for (let c = max; c >= 2; c -= 1) {
    if (count % c === 0) return c;
  }
  let best = -1;
  let cols = 2;
  for (let c = max; c >= 2; c -= 1) {
    const fill = (count % c || c) / c;
    if (fill > best) {
      best = fill;
      cols = c;
    }
  }
  return cols;
}

export interface HostGridInput {
  /** 그리드 스크롤 영역 안쪽 가용 폭·높이(px). 아직 측정 전이면 0 */
  width: number;
  height: number;
  viewportWidth: number;
  count: number;
}

export interface HostGridLayout {
  cols: number;
  tileWidth: number;
  tileHeight: number;
  ringSize: number;
  gap: number;
  maxWidth: number;
  largeNumber: boolean;
}

export function computeHostGrid({ width, height, viewportWidth, count }: HostGridInput): HostGridLayout {
  const mobile = viewportWidth < 600;
  const baseCols = mobile ? 2 : viewportWidth < 1000 ? 4 : 5;
  const gap = mobile ? 8 : 16;
  const minW = mobile ? 140 : 170;
  const known = width > 0 && height > 0;
  const fit = Math.max(2, Math.min(baseCols, Math.floor((width + gap) / (minW + gap))));
  const cols = pickGridColumns(count, known ? fit : baseCols);
  const designRows = Math.ceil(Math.min(count, 8) / cols);
  const minH = mobile ? 112 : 150;
  const maxH = mobile ? 150 : 240;
  const tileHeight = known
    ? Math.max(minH, Math.min(maxH, Math.floor((height - (designRows - 1) * gap) / designRows)))
    : minH;
  const maxW = mobile ? 400 : 240;
  const tileWidth = known ? Math.max(0, Math.min(maxW, Math.floor((width - (cols - 1) * gap) / cols))) : minW;
  const ringSize = Math.max(56, Math.min(112, tileHeight - 68, tileWidth - 32));
  return {
    cols, tileWidth, tileHeight, ringSize, gap,
    maxWidth: cols * tileWidth + (cols - 1) * gap + 1,
    largeNumber: ringSize >= 100,
  };
}

/* ───────── 칩 줄 넘침(CS4) ───────── */

export interface FitChipInput {
  widths: readonly number[];
  /** 선택 칩(범위 등) — 넘치면 가장 먼저 생략한다 */
  optional: readonly boolean[];
  avail: number;
  gap: number;
  /** "+N" 더보기 칩의 폭 */
  moreWidth: number;
}

export interface FitChipResult {
  visible: number[];
  /** 선택 칩을 뺀 뒤에도 못 들어가 "+N" 으로 접힌 칩 수 */
  hidden: number;
}

export function fitChipCount({ widths, optional, avail, gap, moreWidth }: FitChipInput): FitChipResult {
  const sum = (indexes: readonly number[]): number =>
    indexes.reduce((acc, i) => acc + widths[i], 0) + gap * Math.max(0, indexes.length - 1);
  let kids = widths.map((_, i) => i);
  if (sum(kids) > avail) kids = kids.filter((i) => !optional[i]);
  if (sum(kids) <= avail) return { visible: kids, hidden: 0 };
  let n = kids.length;
  while (n > 1 && sum(kids.slice(0, n)) + gap + moreWidth > avail) n -= 1;
  return { visible: kids.slice(0, n), hidden: kids.length - n };
}

/* ───────── 케이스 파생 ───────── */

export type HostSelfBandState = 'connected' | 'connecting' | 'disconnected' | 'unsupported';

/** 상담사 본인 LINK BAND — 선택 사항이다. 미착용·미지원도 오류가 아니라 정상 상태로 표시한다 */
export interface HostSelfBand {
  state: HostSelfBandState;
  relaxation: number | null;
  battery: number | null;
  signalLabel: string | null;
  contactLabel: string | null;
  error: string | null;
  /** 호스트 참가자 행이 없으면 연결해도 업로드할 곳이 없어 버튼을 막는다 */
  canConnect: boolean;
}

export const HOST_SELF_BAND_NONE: HostSelfBand = {
  state: 'disconnected', relaxation: null, battery: null, signalLabel: null, contactLabel: null, error: null, canConnect: true,
};

export interface HostQueueEntry {
  id: string;
  name: string;
}

export interface HostCaseInput {
  loc: HostLoc;
  /** 온라인·오프라인 1:1 — 그리드 대신 큰 회원 카드 */
  solo: boolean;
  participants: readonly HostParticipant[];
  cam: CamUi;
  mic: MicUi;
  rec: HostRec | null;
  recElapsedSec: number;
  net: NetUi;
  phase: HostPhase;
  /** 정원 초과로 대기 중인 회원(읽기 전용 — 입장 승인 API 없음) */
  queue: readonly HostQueueEntry[];
  /** 칩을 둘 때만 값을 준다(미착용 선택 사항이면 null) */
  selfBand: HostSelfBand | null;
  handsFirst: boolean;
  /** 최근 10초 조용한 신호 응답 수(0이면 칩을 두지 않는다) */
  quietSignalCount: number;
  filter: HostFilter | null;
}

export type HostIconKey = 'wifioff' | 'micoff';

export interface HostBanner {
  tone: 'info' | 'coral';
  icon: HostIconKey;
  title: string;
  detail: string;
  action: { kind: 'sheet'; sheet: HostSheetKey; label: string } | { kind: 'act'; act: 'mic' | 'retry'; label: string } | null;
}

export type HostChip =
  | { key: 'rec'; label: string; paused: boolean; elapsed: string }
  | { key: 'checkin'; label: string; done: number; total: number }
  | { key: 'speak'; label: string; participantId: string; name: string }
  | { key: 'hands'; label: string; count: number }
  | { key: 'actions'; label: string; leadOff: number; lowBattery: number }
  | { key: 'queue'; label: string; count: number }
  | { key: 'signals'; label: string; count: number }
  | { key: 'myband'; label: string; state: HostSelfBandState; relaxation: number | null }
  | { key: 'first'; label: string; on: boolean }
  | { key: 'filter'; label: string; filter: HostFilter }
  | { key: 'band'; label: string; solo: boolean; on: number; off: number; lost: number; soloBand: HostBand | null };

/** 칩을 눌렀을 때 열리는 시트/동작 — 접힌 칩 목록(알림 전체)이 같은 규칙을 쓴다 */
export function chipTarget(chip: HostChip): { sheet: HostSheetKey } | { act: 'handsfirst' } | null {
  switch (chip.key) {
    case 'rec': return { sheet: 'media' };
    case 'checkin': return { sheet: 'checkin' };
    case 'speak': case 'hands': return { sheet: 'hands' };
    case 'actions': return { sheet: 'actions' };
    case 'queue': return { sheet: 'queue' };
    case 'signals': return { sheet: 'signals' };
    case 'myband': return { sheet: 'myband' };
    case 'first': return { act: 'handsfirst' };
    case 'filter': return { sheet: 'actions' };
    case 'band': return null;
  }
}

export interface HostSummary {
  /** 녹음 줄 — paused 면 "정지됨", 아니면 경과 mm:ss */
  recLabel: string;
  recPaused: boolean;
  checkinDone: number;
  checkinTotal: number;
  bandOn: number;
  bandTotal: number;
}

/** SDD-299: 상담사 하단 독 라벨(상수 한 곳). 내부 시트 키는 metric/chat/media/tools 유지 */
export interface HostDockLabels {
  metric: '분석';
  chat: '채팅';
  media: '미디어' | '녹음';
  tools: '설정';
}

export function hostDockLabels(online: boolean): HostDockLabels {
  return { metric: '분석', chat: '채팅', media: online ? '미디어' : '녹음', tools: '설정' };
}

export interface HostCase {
  loc: HostLoc;
  solo: boolean;
  allOff: boolean;
  /** 오프라인은 셀프뷰를 두지 않고 요약 패널로 채운다(CS3) */
  headSlot: 'selfview' | 'summary';
  /** SDD-299: 도크·시트 제목 — 분석 · 채팅 · 미디어(온라인)/녹음(오프라인) · 설정. 라벨은 HOST_DOCK_LABELS 한 곳에서 정의 */
  dockLabels: HostDockLabels;
  /** 미디어 시트 제목(온라인 '미디어', 오프라인 '녹음') */
  mediaDockLabel: '미디어' | '녹음';
  banner: HostBanner | null;
  chips: HostChip[];
  stats: { joined: number; total: number };
  summary: HostSummary | null;
  cam: CamUi;
  mic: MicUi;
  rec: HostRec | null;
  net: NetUi;
  phase: HostPhase;
}

function countBand(list: readonly HostParticipant[], band: HostBand): number {
  return list.filter((p) => p.band === band).length;
}

function deriveBanner(input: HostCaseInput): HostBanner | null {
  if (input.net === 'down') {
    return {
      tone: 'coral', icon: 'wifioff', title: '연결이 끊겼어요',
      detail: '밴드 데이터는 기기에 보관 중이에요. 복구되면 이어서 기록돼요.',
      action: { kind: 'act', act: 'retry', label: '다시 연결' },
    };
  }
  if (input.net === 'reconnecting') {
    return {
      tone: 'coral', icon: 'wifioff', title: '연결이 불안정해요',
      detail: '데이터 수신이 잠시 중단됐어요. 복구되면 이어서 기록돼요.',
      action: null,
    };
  }
  if (input.loc === 'online' && input.mic === 'denied') {
    return {
      tone: 'coral', icon: 'micoff', title: '마이크를 쓸 수 없어요',
      detail: '허용하면 AI 기록이 시작돼요. 허용하지 않아도 수업은 계속돼요.',
      action: { kind: 'sheet', sheet: 'permmic', label: '허용 방법' },
    };
  }
  if (input.loc === 'online' && input.mic === 'off') {
    return {
      tone: 'info', icon: 'micoff', title: '마이크 꺼짐 · 녹음 일시정지',
      detail: '이 구간은 AI 기록에서 빠져요. 뇌파는 계속 기록돼요.',
      action: { kind: 'act', act: 'mic', label: '마이크 켜기' },
    };
  }
  return null;
}

export function deriveHostCase(input: HostCaseInput): HostCase {
  const list = input.participants;
  const online = input.loc === 'online';
  const allOff = list.length > 0 && list.every((p) => p.band === 'off' && !isMeasureNotStarted(p));
  const joinedList = list.filter((p) => p.presenceState === 'connected');
  const chips: HostChip[] = [];

  if (input.rec) {
    const paused = input.rec === 'paused';
    const elapsed = formatClock(input.recElapsedSec);
    chips.push({ key: 'rec', label: paused ? '기록 일시정지' : `녹음 중 ${elapsed}`, paused, elapsed });
  }
  if (allOff) {
    const done = list.filter((p) => p.checkinState === 'completed').length;
    chips.push({ key: 'checkin', label: `체크인 ${done}/${list.length}`, done, total: list.length });
  }
  const speaker = list.find((p) => p.speaking);
  if (online && speaker) {
    chips.push({ key: 'speak', label: `${speaker.name} 말하는 중`, participantId: speaker.id, name: speaker.name });
  }
  const hands = list.filter((p) => p.hand);
  if (online && hands.length) chips.push({ key: 'hands', label: `손든 회원 ${hands.length}`, count: hands.length });
  const leadOff = countBand(list, 'leadoff');
  const lowBattery = list.filter((p) => p.lowBattery).length;
  if (leadOff || lowBattery) {
    chips.push({ key: 'actions', label: `접촉 확인 ${leadOff} · 배터리 ${lowBattery}`, leadOff, lowBattery });
  }
  if (input.queue.length > 0) chips.push({ key: 'queue', label: `입장 대기 ${input.queue.length}`, count: input.queue.length });
  if (input.quietSignalCount > 0) chips.push({ key: 'signals', label: `조용한 신호 ${input.quietSignalCount}`, count: input.quietSignalCount });
  if (input.selfBand) {
    const state = input.selfBand.state;
    const text = state === 'connected' ? '내 밴드 연결됨' : state === 'connecting' ? '내 밴드 연결 중' : state === 'unsupported' ? '내 밴드 미지원' : '내 밴드 미착용';
    chips.push({ key: 'myband', label: text, state, relaxation: input.selfBand.relaxation });
  }
  if (online && hands.length) chips.push({ key: 'first', label: '손든 회원 우선 정렬', on: input.handsFirst });
  if (input.filter && input.filter !== 'participants') {
    chips.push({ key: 'filter', label: `필터 · ${HOST_FILTER_LABEL[input.filter]}`, filter: input.filter });
  }

  // 접촉 불량은 밴드가 연결된 상태라 "연결"에 센다(요약 세 값의 합 = 전체 인원)
  const on = countBand(list, 'on') + leadOff;
  const off = countBand(list, 'off');
  const lost = countBand(list, 'lost');
  chips.push({
    key: 'band',
    label: `밴드 연결 ${on} · 미착용 ${off} · 끊김 ${lost}`,
    solo: input.solo,
    on, off, lost,
    soloBand: input.solo && list[0] ? list[0].band : null,
  });

  const summary: HostSummary | null = online
    ? null
    : {
      recLabel: input.rec === 'paused' ? '정지됨' : formatClock(input.recElapsedSec),
      recPaused: input.rec === 'paused',
      checkinDone: list.filter((p) => p.checkinState === 'completed').length,
      checkinTotal: list.length,
      bandOn: on,
      bandTotal: list.length,
    };

  return {
    loc: input.loc,
    solo: input.solo,
    allOff,
    headSlot: online ? 'selfview' : 'summary',
    dockLabels: hostDockLabels(online),
    mediaDockLabel: online ? '미디어' : '녹음',
    banner: deriveBanner(input),
    chips,
    stats: { joined: joinedList.length, total: list.length },
    summary,
    cam: online ? input.cam : 'none',
    mic: online ? input.mic : 'none',
    rec: input.rec,
    net: input.net,
    phase: input.phase,
  };
}

/* ───────── 체크인 요약 ───────── */

export interface HostCheckinQuestionSummary {
  question: string;
  buckets: readonly { label: string; count: number }[];
}

export interface HostCheckinSummary {
  responded: number;
  total: number;
  questions: readonly HostCheckinQuestionSummary[];
  attention: readonly { id: string; name: string; text: string }[];
}

/** 질문별 응답 분포(질문 등장 순서 유지) + 살펴볼 응답 목록 */
export function summarizeCheckins(participants: readonly HostParticipant[]): HostCheckinSummary {
  const order: string[] = [];
  const counts = new Map<string, Map<string, number>>();
  for (const p of participants) {
    if (p.checkinState !== 'completed') continue;
    for (const [question, answer] of p.checkin) {
      if (!counts.has(question)) {
        counts.set(question, new Map());
        order.push(question);
      }
      const byAnswer = counts.get(question);
      byAnswer?.set(answer, (byAnswer.get(answer) ?? 0) + 1);
    }
  }
  return {
    responded: participants.filter((p) => p.checkinState === 'completed').length,
    total: participants.length,
    questions: order.map((question) => ({
      question,
      buckets: [...(counts.get(question)?.entries() ?? [])].map(([label, count]) => ({ label, count })),
    })),
    attention: participants.filter((p) => p.checkinState === 'completed' && p.attention).map((p) => ({ id: p.id, name: p.name, text: p.attention ?? '' })),
  };
}

/* ───────── 하니스 픽스처 ───────── */

export interface HostChatMessage {
  who: string;
  me?: boolean;
  time: string;
  text: string;
}

/** 입장 전 체크인(기분·전달 말) — 대기실에서 받은 값. 상담사 화면에서만 본다 */
export interface HostPreCheckin {
  id: string;
  name: string;
  arousal: number | null;
  valence: number | null;
  emotion: number | null;
  note: string | null;
}

export interface HostCaseMeta {
  title: string;
  elapsedSec: number;
  durationMin: number;
  accessCode: string;
  chat: readonly HostChatMessage[];
  unread: number;
  preCheckins: readonly HostPreCheckin[];
}

export interface HostCaseSpec {
  id: string;
  input: HostCaseInput;
  ui: HostUiInitial;
  meta: HostCaseMeta;
  /** 하니스 합성 5분 추이 */
  trendOf: (participantId: string, metric: PlayerMetricKey) => readonly number[];
  /** 쿼리 member=video — 회원이 카메라를 켠 상태를 흉내 낸다 */
  memberVideo: boolean;
}

/* ───────── UI 상태 초기값(픽스처·하니스가 쓴다) ───────── */

export interface HostUiInitial {
  metric: PlayerMetricKey;
  rotate: boolean;
  sort: HostSort;
  handsFirst: boolean;
  table: boolean;
  sheet: HostSheetKey | null;
  detailId: string | null;
  camBig: boolean;
}
