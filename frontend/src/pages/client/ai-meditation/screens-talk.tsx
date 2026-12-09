// SDD-338 F4 — 음성 대화·글 대화 화면(표현 전용).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { formatClock } from '../../../lib/ai-meditation/player';
import type { LiveVoiceView } from './use-live-voice';
import { Icon } from './icons';
import { WaveCanvas } from './wave-canvas';

export function VoiceScreen(props: {
  voice: LiveVoiceView; onText: () => void; onFinish: () => void; onClose: () => void; busy: boolean;
}) {
  const { voice } = props;
  const connecting = voice.status === 'connecting';
  const failed = voice.status === 'failed';
  const failText = voice.failReason === 'mic' ? '마이크를 쓸 수 없어요' : '연결이 끊겼어요';
  const speaking = voice.speaker === 'speak' && voice.status === 'live';
  const mode = speaking ? 'speak' : 'listen';
  const stateClass = connecting || voice.status === 'ended' || failed ? 'wait' : speaking ? 'speak' : 'listen';
  const stateLabel = connecting ? '연결하고 있어요'
    : voice.status === 'ended' ? '대화를 마쳤어요'
      : failed ? failText
        : voice.muted ? '마이크가 꺼져 있어요'
          : speaking ? '이야기하는 중' : '듣고 있어요';
  const micLabel = voice.muted ? '마이크 켜기' : speaking ? 'AI가 말하는 중' : '말해 주세요';
  return (
    <>
      <div className="aim-scrim aim-scrim--talk" />
      <div className="aim-bar">
        <span className="aim-pill">대화 중 · {formatClock(voice.seconds)}</span>
        <button type="button" className="aim-ib" aria-label="닫기" onClick={props.onClose}><Icon name="x" /></button>
      </div>
      <WaveCanvas mode={mode} scale={1} seed={2} source={voice.getLevel} />
      <div className="aim-lower">
        <div className="aim-read">
          <p className={`aim-state aim-state--${stateClass}`} role="status"><i />{stateLabel}</p>
          <div className="aim-cap">
            {voice.caption.prev && <p className="aim-prev">{speaking ? `“${voice.caption.prev}”` : voice.caption.prev}</p>}
            {voice.caption.live && <p className={`aim-live${speaking ? ' aim-live--ai' : ''}`}>{speaking ? voice.caption.live : `“${voice.caption.live}”`}</p>}
            {speaking && <p className="aim-hint">말을 걸면 바로 멈추고 들어요</p>}
          </div>
        </div>
        <div className="aim-dock aim-dock--voice">
          {failed && (
            <div className="aim-fail" role="alert">
              <p>{failText}. 글로 이어서 이야기할 수 있어요.</p>
              <button type="button" className="aim-ghost" onClick={props.onText} disabled={props.busy}>글로 이어가기</button>
            </div>
          )}
          {!failed && voice.suggest && (
            <div className="aim-suggest">
              <button type="button" className="aim-cta" onClick={props.onFinish} disabled={props.busy}>명상 시작</button>
            </div>
          )}
          <div className="aim-ctrl">
            <button type="button" className="aim-rb" onClick={props.onText} disabled={props.busy}><Icon name="kbd" /><em>글로</em></button>
            <button type="button" className={`aim-rb aim-rb--big${!voice.muted && !speaking && voice.status === 'live' ? ' aim-rb--on' : ''}${voice.muted ? ' aim-rb--off' : ''}`}
              onClick={voice.toggleMute} disabled={connecting || failed || voice.status === 'ended'} aria-pressed={voice.muted}
              aria-label={voice.muted ? '마이크 켜기' : '마이크 끄기'}>
              <Icon name={voice.muted ? 'micOff' : 'mic'} /><em>{micLabel}</em>
            </button>
            <button type="button" className="aim-rb" onClick={props.onFinish} disabled={props.busy}><Icon name="stop" /><em>끝내기</em></button>
          </div>
        </div>
      </div>
    </>
  );
}

export interface ChatMessage { id: number; role: 'ai' | 'me' | 'err'; text: string }

/** 글자 하나씩 보이는 간격(ms). 긴 답도 TYPE_MAX_MS 안에 끝나도록 간격을 줄인다. */
const TYPE_STEP_MS = 34;
const TYPE_MAX_MS = 2600;
const INPUT_MAX_PX = 168; // 약 6줄 — 넘으면 입력칸 안에서 스크롤

/** 움직임 줄이기 설정이거나 matchMedia 가 없는 환경(jsdom 등)에서는 타이핑 효과 없이 바로 보인다. */
function typingEnabled(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** AI 답을 말하듯 한 글자씩 보여 준다. 화면 읽기 프로그램에는 전체 문장을 한 번에 준다. */
function TypingText(props: { text: string; onProgress: () => void; onDone: () => void }) {
  const { text, onProgress, onDone } = props;
  const chars = Array.from(text);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const step = Math.max(12, Math.min(TYPE_STEP_MS, Math.floor(TYPE_MAX_MS / Math.max(chars.length, 1))));
    let n = 0;
    const timer = window.setInterval(() => {
      n += chars[n] === ' ' ? 2 : 1; // 띄어쓰기는 다음 글자와 함께
      if (n >= chars.length) { window.clearInterval(timer); setShown(chars.length); onDone(); return; }
      setShown(n);
    }, step);
    return () => window.clearInterval(timer);
    // 문장이 같으면 다시 시작하지 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  useEffect(() => { onProgress(); }, [shown, onProgress]);
  return (
    <>
      <span className="aim-sr">{text}</span>
      <span aria-hidden="true">{chars.slice(0, shown).join('')}<i className="aim-caret" /></span>
    </>
  );
}

export function TextScreen(props: {
  messages: ChatMessage[]; sending: boolean; suggest: boolean; notice: string | null; busy: boolean;
  onSend: (text: string) => void; onPlan: (minutes?: 5 | 10) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  // 화면에 들어올 때 이미 있던 메시지는 바로 보이고, 그 뒤 새로 온 AI 답만 타이핑한다.
  const seenRef = useRef<number>(props.messages.reduce((m, x) => Math.max(m, x.id), 0));
  const [typingId, setTypingId] = useState<number | null>(null);
  const last = props.messages[props.messages.length - 1];
  useEffect(() => {
    if (!last || last.id <= seenRef.current) return;
    seenRef.current = last.id;
    if (last.role === 'ai' && typingEnabled()) setTypingId(last.id);
  }, [last]);
  const scrollEnd = useCallback((): void => { endRef.current?.scrollIntoView?.({ block: 'end' }); }, []);
  const typingDone = useCallback((): void => { setTypingId(null); }, []);
  useEffect(scrollEnd, [props.messages.length, props.suggest, props.sending, typingId, scrollEnd]);
  // 입력칸은 글이 길어지면 위아래로 늘어난다(최대 약 6줄, 그 뒤는 칸 안 스크롤).
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, INPUT_MAX_PX)}px`;
    el.style.overflowY = el.scrollHeight > INPUT_MAX_PX ? 'auto' : 'hidden';
  }, [draft]);
  const submit = (): void => {
    const text = draft.trim();
    if (!text || props.sending) return;
    setDraft('');
    props.onSend(text);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    // 한글 조합 중 Enter 는 글자 확정용이라 보내지 않는다. Shift+Enter·터치 기기의 Enter 는 줄바꿈.
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
    if (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault();
    submit();
  };
  const typing = typingId !== null;
  return (
    <>
      <div className="aim-scrim aim-scrim--text" />
      <div className="aim-bar">
        <span className="aim-pill">대화 중</span>
        <button type="button" className="aim-ib" aria-label="닫기" onClick={props.onClose}><Icon name="x" /></button>
      </div>
      <WaveCanvas mode={props.sending || typing ? 'speak' : 'listen'} breath scale={1} seed={3} />
      <div className="aim-lower aim-lower--text">
        <div className="aim-read aim-read--thread">
          {props.notice && <p className="aim-notice" role="status">{props.notice}</p>}
          <div className="aim-thread" aria-live="polite">
            {props.messages.map((m) => (
              <div key={m.id} className={`aim-msg aim-msg--${m.role}`}>
                {m.id === typingId ? <TypingText text={m.text} onProgress={scrollEnd} onDone={typingDone} /> : m.text}
              </div>
            ))}
            {props.sending && (
              <div className="aim-msg aim-msg--ai aim-msg--dots" role="status" aria-label="AI가 답을 쓰는 중"><i /><i /><i /></div>
            )}
            <div ref={endRef} />
          </div>
          {props.suggest && !typing && (
            <div className="aim-ready">
              <b>오늘 이야기로 만든 명상</b>
              <small>이야기를 바탕으로 맞춤 명상을 만들어 드려요</small>
              <div>
                <button type="button" className="aim-go" onClick={() => props.onPlan()} disabled={props.busy}>시작하기</button>
                <button type="button" className="aim-alt" onClick={() => props.onPlan(5)} disabled={props.busy}>5분만</button>
              </div>
            </div>
          )}
        </div>
        <form className="aim-inp" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <textarea ref={inputRef} rows={1} value={draft} maxLength={500} placeholder="하고 싶은 이야기를 적어 보세요" aria-label="메시지 입력"
            onChange={(e) => setDraft(e.target.value)} onKeyDown={onKeyDown} disabled={props.sending} />
          <button type="submit" className="aim-send" aria-label="보내기" disabled={props.sending || !draft.trim()}><Icon name="send" /></button>
        </form>
      </div>
    </>
  );
}

// SDD-339 — 명상 전환 화면(시안 transition). 동의 발화를 받은 뒤 plan 요청이 나가는 동안 보인다.
export interface TransitionScreenProps { userLine: string; aiLine: string; status: 'saving' | 'creating' | 'blocked'; onManualStart?: () => void; /** 닫기(홈). 주면 오른쪽 위에 닫기 버튼을 보인다. */ onClose?: () => void }

const TRANSITION_STATUS: Record<TransitionScreenProps['status'], string> = {
  saving: '이야기를 저장하고 있어요',
  creating: '명상을 만들고 있어요. 잠시 후 준비 화면으로 이동해요',
  blocked: '자동으로 넘어가지 못했어요. 아래 버튼으로 이어가 주세요',
};

export function TransitionScreen(p: TransitionScreenProps) {
  return (
    <>
      <div className="aim-scrim aim-scrim--talk" />
      <div className="aim-bar"><span className="aim-micro">AI 명상 / 명상 전환</span>{p.onClose ? <button type="button" className="aim-ib" aria-label="닫기" onClick={p.onClose}><Icon name="x" /></button> : <span />}</div>
      <WaveCanvas mode="speak" breath scale={1} seed={8} />
      <div className="aim-lower">
        <div className="aim-mid" data-testid="aim-transition" data-status={p.status}>
          <p className="aim-eye">대화를 마쳤어요</p>
          <h1 className="aim-h1">명상으로 이어갈게요</h1>
          <div className="aim-chat">
            {p.userLine && <div className="aim-bub aim-bub--me"><b>나</b><p>{p.userLine}</p></div>}
            <div className="aim-bub"><b>AI 명상 친구</b><p>{p.aiLine}</p></div>
          </div>
        </div>
        <div className="aim-bot">
          <p className="aim-wait" role="status">{TRANSITION_STATUS[p.status]}</p>
          {p.status === 'blocked' && p.onManualStart && (
            <button type="button" className="aim-cta" onClick={p.onManualStart}>명상 시작</button>
          )}
        </div>
      </div>
    </>
  );
}
