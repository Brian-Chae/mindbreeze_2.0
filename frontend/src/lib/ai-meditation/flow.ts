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

/** 동의 어휘(핵심). 이 중 하나는 있어야 '동의'로 본다. */
const CONSENT_TOKENS: ReadonlySet<string> = new Set([
  '응', '응응', '어', '어어', '네', '넵', '넹', '예', '그래', '그래요', '그러자', '좋아', '좋아요', '좋아용', '좋지', '좋지요', '좋네', '좋네요',
  '좋습니다', '시작', '시작해', '시작해요', '시작하자', '시작할게', '시작할게요', '시작해줘', '시작해주세요', '시작할래', '시작할래요',
  '하자', '해', '해요', '해줘', '해주세요', '해볼게', '해볼게요', '해볼래', '해볼래요', '해보자', '해봐요', '해봅시다', '만들어', '만들어줘',
  '만들어주세요', '오케이', '오케', 'ok', 'okay', 'ㅇㅇ', 'ㅇㅋ', '콜', '부탁해', '부탁해요', '부탁드려요', '그럼요', '당연하죠', '네네', '예예',
]);
/** 단독으로는 동의가 아닌 보조 어휘('지금', '바로' 등). 동의 어휘와 함께일 때만 허용. */
const FILLER_TOKENS: ReadonlySet<string> = new Set(['바로', '지금', '그럼', '한번', '좀', '그냥', '명상', '명상을', '명상해', '이제', '그거', '그걸', '이걸', '줘', '주세요']);
/**
 * 동의 어휘 바로 뒤(보조 어휘만 건너뜀)에 와야 '행동 요청'으로 보는 낱말. 부분 문자열 일치가 아니라 낱말 전체 일치.
 * '해요'·'해'는 평서문('요가 매일 해요')과 구분되지 않아 뒤따르는 행동 요청에서는 제외한다.
 */
const ACTION_WORDS: ReadonlySet<string> = new Set([
  '시작', '시작해', '시작해요', '시작하자', '시작할게', '시작할게요', '시작해줘', '시작해주세요', '시작할래', '시작할래요',
  '하자', '해볼게', '해볼게요', '해볼래', '해볼래요', '해볼까', '해볼까요', '해보자', '해봐요', '해봅시다', '해줘', '해주세요',
  '만들어', '만들어줘', '만들어주세요', '부탁해', '부탁해요', '부탁드려요', '가자', '가요', '가볼까', '가볼까요',
]);
/** 거절·보류·추가 질문 표지. 하나라도 있으면 동의가 아니다. */
const REFUSAL_STEMS = ['근데', '그런데', '그치만', '하지만', '말고', '잠깐', '잠시', '더 얘기', '더 이야기', '싫', '글쎄', '나중', '아직', '다음에', '하지 마', '하지마', '안 할', '안할', '안 해', '안해', '됐어', '됐고', '못 하', '못하'];

function normalizeUtterance(text: string): string {
  return text.toLowerCase().replace(/[.,!~…"'’“”()]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 거절·보류·되묻기 표지가 있는가(도구 호출 수락 판정에도 쓴다). */
export function hasRefusalMarker(text: string): boolean {
  const t = normalizeUtterance(text);
  if (/[?？]/.test(t)) return true; // '네?' '지금?' 같은 되묻기·추가 질문
  if (REFUSAL_STEMS.some((m) => t.includes(m))) return true;
  return t.split(' ').some((tok) => tok === '아니' || tok.startsWith('아니요') || tok.startsWith('아니야') || tok === '아냐' || tok === '노');
}

/**
 * 직전 명상 제안에 대한 '완결된 동의' 발화인가(FE·BE 공용 표: specs/sdd-339-ai-meditation-v2/consent-cases.json).
 * 되묻기(물음표)·거절·보류 표지가 있으면 false. 동의 어휘만 있거나, 동의 어휘로 시작하고 행동 요청이 이어지면 true.
 */
export function isConsentUtterance(text: string): boolean {
  const t = normalizeUtterance(text);
  if (!t || hasRefusalMarker(t)) return false;
  const tokens = t.split(' ');
  if (tokens.length > 10) return false;
  // 낱말 단위 판정: '그래서'⊃'그래', '응급실'⊃'응', '시작이'⊃'시작' 같은 부분 일치는 동의가 아니다.
  const strong = tokens.filter((x) => CONSENT_TOKENS.has(x));
  if (strong.length > 0 && tokens.every((x) => CONSENT_TOKENS.has(x) || FILLER_TOKENS.has(x))) return true;
  // '그래, 한번 해볼래. 마음 좀 가라앉혀 줘' · '그럼 해볼까' — 동의(또는 '그럼')로 시작하고 바로 이어 행동 요청
  if (!CONSENT_TOKENS.has(tokens[0]) && tokens[0] !== '그럼') return false;
  const next = tokens.slice(1).find((x) => !FILLER_TOKENS.has(x));
  return next !== undefined && ACTION_WORDS.has(next);
}

/** AI 문장이 '명상을 해 볼까요?' 식 제안인가 — 마지막 문장이 권유 어미이고 명상을 말할 때만(일반 질문은 제외). */
export function isMeditationOffer(aiText: string): boolean {
  const t = aiText.trim();
  if (!t.includes('명상')) return false;
  const last = (t.split(/(?<=[?？.!])\s*/).filter(Boolean).pop() ?? t).trim();
  if (!last.includes('명상') && !/(만들어|해 ?볼|시작)/.test(last)) return false;
  // '명상을 해 볼까요, 아니면 이야기를 더 할까요?' — 쉼표로 나뉜 절 중 하나가 권유로 끝나면 제안
  return last.split(/[,，]/).some((clause) => OFFER_END.test(clause.trim()));
}
const OFFER_END = /(해 ?볼까요|해 ?볼래요|해 ?볼래|해 ?보실래요|해 ?보시겠어요|시작해 ?볼까요|만들어 ?볼까요|만들어 ?드릴까요|해 ?드릴까요|해도 ?될까요|어떠세요)\s*[?？]?\s*$/;
