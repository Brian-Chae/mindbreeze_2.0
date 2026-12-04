// SDD-338 F4 — 화면 단계 상태기계(순수 함수)와 API 오류 → 화면 매핑.
import { aiMedErrorCode } from '../api/ai-meditation';

export type Stage =
  | 'start' | 'consent' | 'voice' | 'text' | 'transition' | 'preparing' | 'playing' | 'failed' | 'done'
  | 'crisis' | 'limit' | 'error';

export interface FlowState {
  stage: Stage;
  /** 동의 후 이어 갈 대화 방식. */
  pendingMode: 'voice' | 'text' | null;
  /** 안내 문구(마이크 거부 → 글 대화 등). */
  notice: string | null;
  errorMessage: string | null;
}

export type FlowEvent =
  | { type: 'REQUEST_START'; mode: 'voice' | 'text'; consented: boolean }
  | { type: 'CONSENT_REQUIRED'; mode: 'voice' | 'text' }
  | { type: 'CONSENTED' }
  | { type: 'CONSENT_CANCEL' }
  | { type: 'MIC_UNAVAILABLE'; notice: string }
  | { type: 'SWITCH_TO_TEXT'; notice?: string }
  | { type: 'TRANSITION_STARTED' }
  | { type: 'PLAN_STARTED' }
  | { type: 'NARRATION_FAILED' }
  | { type: 'NARRATION_RESUMED' }
  | { type: 'PLAY' }
  | { type: 'PLAY_ENDED' }
  | { type: 'CRISIS' }
  | { type: 'LIMIT' }
  | { type: 'ERROR'; message: string }
  | { type: 'RESET' };

export const initialFlow: FlowState = { stage: 'start', pendingMode: null, notice: null, errorMessage: null };

export function flowReducer(state: FlowState, event: FlowEvent): FlowState {
  switch (event.type) {
    case 'REQUEST_START':
      return event.consented
        ? { ...state, stage: event.mode, pendingMode: null, notice: null }
        : { ...state, stage: 'consent', pendingMode: event.mode };
    case 'CONSENT_REQUIRED':
      return { ...state, stage: 'consent', pendingMode: event.mode };
    case 'CONSENTED':
      return { ...state, stage: state.pendingMode ?? 'voice', pendingMode: null, notice: null };
    case 'CONSENT_CANCEL':
      return { ...state, stage: 'start', pendingMode: null };
    case 'MIC_UNAVAILABLE':
      return { ...state, stage: 'text', pendingMode: null, notice: event.notice };
    case 'SWITCH_TO_TEXT':
      return { ...state, stage: 'text', notice: event.notice ?? null };
    case 'TRANSITION_STARTED':
      return state.stage === 'voice' || state.stage === 'text' || state.stage === 'transition'
        ? { ...state, stage: 'transition', notice: null } : state;
    case 'NARRATION_FAILED':
      return state.stage === 'playing' ? { ...state, stage: 'failed' } : state;
    case 'NARRATION_RESUMED':
      return state.stage === 'failed' ? { ...state, stage: 'playing' } : state;
    case 'PLAN_STARTED':
      return { ...state, stage: 'preparing', notice: null };
    case 'PLAY':
      return state.stage === 'preparing' ? { ...state, stage: 'playing' } : state;
    case 'PLAY_ENDED':
      return state.stage === 'playing' || state.stage === 'preparing' ? { ...state, stage: 'done' } : state;
    case 'CRISIS':
      return { ...state, stage: 'crisis', notice: null };
    case 'LIMIT':
      return { ...state, stage: 'limit', notice: null };
    case 'ERROR':
      return { ...state, stage: 'error', errorMessage: event.message };
    case 'RESET':
      return initialFlow;
    default:
      return state;
  }
}

/** mode 는 동의 시트 뒤에 이어 갈 방식. */
export const SESSION_CLOSED_MESSAGE = '이 명상은 이미 닫혔어요. 처음으로 돌아가 다시 시작해 주세요.';

/** API 오류를 화면 이벤트로 바꾼다(아래 주석 참조). */
export function eventForApiError(error: unknown, mode: 'voice' | 'text'): FlowEvent {
  const code = aiMedErrorCode(error);
  switch (code) {
    case 'AI_MED_FREE_LIMIT':
      return { type: 'LIMIT' };
    case 'AI_MED_CONSENT_REQUIRED':
      return { type: 'CONSENT_REQUIRED', mode };
    case 'AI_MED_CRISIS':
      return { type: 'CRISIS' };
    case 'AI_MED_SESSION_CLOSED':
      // 닫힌 이유가 안전 중단인지는 세션 상태를 읽어야 안다(페이지가 확인). 기본은 일반 안내.
      return { type: 'ERROR', message: SESSION_CLOSED_MESSAGE };
    case 'AI_MED_TOKEN_LIMIT':
    case 'AI_MED_MODE_MISMATCH':
      return { type: 'SWITCH_TO_TEXT', notice: '음성 연결이 어려워 글로 이어가요.' };
    case 'AI_MEDITATION_DISABLED':
      return { type: 'ERROR', message: '지금은 AI 명상을 쓸 수 없어요.' };
    case 'AI_MED_LLM_UNAVAILABLE':
      return { type: 'ERROR', message: '지금 AI 응답이 늦어지고 있어요. 잠시 뒤에 다시 시도해 주세요.' };
    case 'AI_MED_EMPTY_TALK':
      return { type: 'ERROR', message: '아직 나눈 이야기가 없어요. 조금만 이야기해 주세요.' };
    default:
      return { type: 'ERROR', message: '연결이 원활하지 않아요. 잠시 뒤에 다시 시도해 주세요.' };
  }
}

const ORDINALS = ['', '첫', '두', '세', '네', '다섯'];
/** "무료 3회 중 첫 번째" 문구. */
export function freeCountLabel(total: number, used: number): string {
  const nth = used + 1;
  const word = nth < ORDINALS.length ? ORDINALS[nth] : String(nth);
  return `무료 ${total}회 중 ${word} 번째`;
}

export const FEELING_CHIPS = ['조금 가벼워졌어요', '그대로예요', '졸려요'] as const;
export const FEELING_MAX = 40;
export const VOICE_LIMIT_SECONDS = 6 * 60;
/** AI 가 명상을 권하는 시점(완료된 대화 턴 수). */
export const SUGGEST_AFTER_TURNS = 4;

/** 전환 안내 고정 문구 — 백엔드 프롬프트(TRANSITION_LINE)와 같은 문장. */
export const TRANSITION_LINE = '좋아요, 지금 이야기로 명상을 만들어 볼게요';

// ── 동의 판정: BE(`ai_meditation_service.py`)가 원본이다. 목록·규칙을 글자 그대로 맞춘다 ──
// 차등 테스트(tests/ai-meditation-339-consent-parity.test.ts)가 consent-cases(-extra).json 으로 FE·BE 결과 차이 0 을 고정한다.
// 정규화: 소문자화 후 공백·구두점·'ㅎㅋㅠㅜ' 를 구분자로 낱말 분리(BE `_PUNCT`).
const PUNCT = /[\s.,!?…~·"'“”‘’()\[\]{}<>:;\-–—/^ㅎㅋㅠㅜ]+/g;
/** 완결 동의에 쓰이는 낱말 — 문장의 모든 낱말이 여기에 속할 때만 동의(BE `_AFFIRM_WORDS`). */
const AFFIRM_WORDS: ReadonlySet<string> = new Set([
  '좋아', '좋아요', '좋죠', '좋습니다', '좋아좋아', '응', '응응', '웅', '네', '넵', '넹', '예', '어', '그래', '그래요',
  '그러자', '그럼', '시작하자', '시작해', '시작해요', '시작해줘', '시작할래', '시작할게', '시작해볼래', '시작해볼게',
  '해볼래', '해볼래요', '해볼게', '해볼게요', '해보자', '해봐요', '해요', '해줘', '해주세요', '하자', '할래', '할래요',
  '할게', '할게요', '부탁해', '부탁해요', '오케이', 'ok', 'okay', '콜', '물론', '물론이죠', '당연하지', '당연하죠',
  '명상', '명상을', '명상해', '명상할래', '명상하자', '지금', '바로', '이제', '한번', '한', '번', '같이', '그렇게', '좋은데',
]);
/** 군더더기만으로는 동의가 아니다(BE `_AFFIRM_FILLERS`). */
const AFFIRM_FILLERS: ReadonlySet<string> = new Set(['명상', '명상을', '지금', '바로', '이제', '한번', '한', '번', '같이', '그렇게']);
/** 거절·보류 표지 — 하나라도 있으면 동의가 아니다(BE `_REFUSE_MARKERS`, 부분 문자열 포함). */
const REFUSE_MARKERS = [
  '아니', '싫', '말고', '안할', '안 할', '안해', '안 해', '더 얘기', '더 이야기', '얘기 더', '이야기 더', '나중', '다음에',
  '그만', '잠깐', '잠시', '아직', '괜찮', '됐', '별로', '못', 'no',
];
/** 대조·선행 조건 표지(BE `_CONTRAST_MARKERS`). */
const CONTRAST_MARKERS = ['근데', '그런데', '하지만', '그치만', '먼저', '우선', '그전에', '그 전에'];
/** BE `CONSENT_HEADS` — 첫 낱말 동의 어휘. */
const CONSENT_HEADS: ReadonlySet<string> = new Set([
  '좋아', '좋아요', '좋죠', '좋습니다', '좋은데', '응', '응응', '웅', '네', '넵', '넹', '예', '어', '그래', '그래요', '그럼', '그러자',
  '오케이', 'ok', 'okay', '콜', '물론', '물론이죠', '당연하지', '당연하죠', '부탁해', '부탁해요',
]);
/** BE `CONSENT_ACTIONS` — 동의 뒤 행동 요청 낱말(낱말 전체 일치). */
const CONSENT_ACTIONS: ReadonlySet<string> = new Set([
  '시작하자', '시작해', '시작해요', '시작해줘', '시작해줄래', '시작할래', '시작할게', '시작할게요', '시작해볼래', '시작해볼게', '시작해볼까',
  '해볼래', '해볼래요', '해볼게', '해볼게요', '해볼까', '해볼까요', '해보자', '해봐요', '해봐', '해줘', '해주세요', '하자', '할래', '할래요',
  '할게', '할게요', '가자', '가볼까', '갈래', '부탁해', '부탁해요', '만들어줘', '만들어줄래', '만들어봐',
]);
/** BE `CONSENT_FILLERS` — 동의와 행동 낱말 사이의 지시어·군더더기. */
const CONSENT_FILLERS: ReadonlySet<string> = new Set([
  '명상', '명상을', '명상이', '명상도', '그거', '그걸', '그것', '그럼', '지금', '바로', '이제', '한번', '한', '번', '같이', '그렇게', '좀', '일단',
]);
const CLEAR_CONSENT_LIMIT = 30;
const CONSENT_LIMIT = 80;

function splitWords(text: string): string[] {
  return text.trim().toLowerCase().replace(PUNCT, ' ').split(' ').filter(Boolean);
}

/** 거절·대조·되묻기('?') 표지가 있는가(BE `_has_blocker`; 도구 호출 수락 판정에도 쓴다). */
export function hasRefusalMarker(text: string): boolean {
  const raw = text.trim().toLowerCase();
  return REFUSE_MARKERS.some((m) => raw.includes(m)) || CONTRAST_MARKERS.some((m) => raw.includes(m)) || /[?？]/.test(raw);
}

/** BE `is_clear_consent` — 30자 이하, 거절·'?' 없고, 모든 낱말이 동의 어휘이며 군더더기만이 아닐 때. */
function isClearConsent(text: string): boolean {
  const raw = text.trim().toLowerCase();
  if (!raw || raw.length > CLEAR_CONSENT_LIMIT) return false;
  if (REFUSE_MARKERS.some((m) => raw.includes(m)) || /[?？]/.test(raw)) return false;
  const words = splitWords(raw);
  return words.length > 0 && words.every((w) => AFFIRM_WORDS.has(w)) && words.some((w) => !AFFIRM_FILLERS.has(w));
}

/** BE `_head_then_action` — 첫 낱말이 동의 어휘, 군더더기·겹친 동의를 건너뛴 다음이 행동 어휘(또는 끝). */
function headThenAction(words: string[]): boolean {
  if (words.length === 0 || !CONSENT_HEADS.has(words[0])) return false;
  const rest = words.slice(1);
  let i = 0;
  while (i < rest.length && (CONSENT_FILLERS.has(rest[i]) || CONSENT_HEADS.has(rest[i]))) i += 1;
  if (i === rest.length) return true;
  return CONSENT_ACTIONS.has(rest[i]);
}

/**
 * 직전 명상 제안에 대한 '완결된 동의' 발화인가 — BE `is_consent_to_pending_offer` 와 같은 알고리즘·어휘.
 * 공용 표: specs/sdd-339-ai-meditation-v2/consent-cases.json · consent-cases-extra.json.
 */
export function isConsentUtterance(text: string): boolean {
  if (isClearConsent(text)) return true;
  const raw = text.trim().toLowerCase();
  if (!raw || raw.length > CONSENT_LIMIT || hasRefusalMarker(raw)) return false;
  return headThenAction(splitWords(raw));
}

const OFFER_HINTS = ['명상'];
const OFFER_ASKS = ['볼까요', '할까요', '해볼래', '해 볼래', '해볼까', '해 볼까', '어때요', '어떠세요'];
/** '명상 해 보신 적 있어요?' 같은 경험·취향 질문은 제안이 아니다. */
const NOT_OFFER_HINTS = ['보신 적', '해 보셨', '해보셨', '처음이세요', '처음이에요', '처음인가요', '처음이신가요', '처음 해', '해본 적', '해 본 적', '경험', '알고', '뭐예요', '뭔가요'];

/** AI 문장이 명상을 권하는 말인가 — BE `_looks_like_offer` 와 같은 규칙(한 문장 안에 명상 + 권유 어미, 경험 질문 제외). */
export function isMeditationOffer(aiText: string): boolean {
  return aiText.split(/(?<=[.!?…])\s+/).some((sent) =>
    OFFER_HINTS.some((h) => sent.includes(h)) && OFFER_ASKS.some((a) => sent.includes(a)) && !NOT_OFFER_HINTS.some((n) => sent.includes(n)));
}
