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

/** API 오류를 화면 이벤트로 바꾼다. mode 는 동의 시트 뒤에 이어 갈 방식. */
export function eventForApiError(error: unknown, mode: 'voice' | 'text'): FlowEvent {
  const code = aiMedErrorCode(error);
  switch (code) {
    case 'AI_MED_FREE_LIMIT':
      return { type: 'LIMIT' };
    case 'AI_MED_CONSENT_REQUIRED':
      return { type: 'CONSENT_REQUIRED', mode };
    case 'AI_MED_SESSION_CLOSED':
      return { type: 'CRISIS' };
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

const CONSENT_TOKENS: ReadonlySet<string> = new Set([
  '응', '응응', '어', '어어', '네', '넵', '넹', '예', '그래', '그래요', '그러자', '좋아', '좋아요', '좋아용', '좋지', '좋지요', '좋네', '좋네요',
  '좋습니다', '시작', '시작해', '시작해요', '시작하자', '시작할게', '시작할게요', '시작해줘', '시작해주세요', '시작할래', '시작할래요',
  '하자', '해', '해요', '해줘', '해주세요', '해볼게', '해볼게요', '해볼래', '해볼래요', '해보자', '해봐요', '해봅시다', '만들어', '만들어줘',
  '만들어주세요', '오케이', '오케', 'ok', 'okay', 'ㅇㅇ', 'ㅇㅋ', '콜', '부탁해', '부탁해요', '부탁드려요', '바로', '지금', '그럼', '그럼요',
  '당연하죠', '네네', '예예',
]);

/**
 * 직전 명상 제안에 대한 '완결된 동의' 발화인가.
 * 모든 어절이 동의 어휘일 때만 true — '응 근데', '아니 더 얘기할래', '잠깐' 같은 거절·추가 질문은 false.
 */
export function isConsentUtterance(text: string): boolean {
  const tokens = text.toLowerCase().replace(/[.,!?~…"'’“”()]/g, ' ').split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 5) return false;
  return tokens.every((t) => CONSENT_TOKENS.has(t));
}

/** AI 문장이 '명상을 해 볼까요?' 식 제안인가(질문형 + 명상 언급). */
export function isMeditationOffer(aiText: string): boolean {
  const t = aiText.trim();
  if (!t.includes('명상')) return false;
  const lastSentence = t.split(/(?<=[?？.!])\s*/).filter(Boolean).pop() ?? t;
  return /(\?|？|까요|ㄹ래요|할래|괜찮|어때|어떨까)\s*$/.test(lastSentence.trim()) || /(해 ?볼까요|해 ?볼래요|시작해 ?볼까요|만들어 ?드릴까요)/.test(t);
}
