// SDD-338 F4 — 음성 대화·글 대화 화면(표현 전용).
import { useEffect, useRef, useState } from 'react';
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
  const speaking = voice.speaker === 'speak' && voice.status === 'live';
  const mode = speaking ? 'speak' : 'listen';
  const stateClass = connecting || voice.status === 'ended' || failed ? 'wait' : speaking ? 'speak' : 'listen';
  const stateLabel = connecting ? '연결하고 있어요'
    : voice.status === 'ended' ? '대화를 마쳤어요'
      : failed ? '연결이 끊겼어요'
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
      <WaveCanvas mode={mode} seed={2} height={280} source={voice.getLevel} />
      <p className={`aim-state aim-state--${stateClass}`} role="status"><i />{stateLabel}</p>
      <div className="aim-cap">
        {voice.caption.prev && <p className="aim-prev">{speaking ? `“${voice.caption.prev}”` : voice.caption.prev}</p>}
        {voice.caption.live && <p className={`aim-live${speaking ? ' aim-live--ai' : ''}`}>{speaking ? voice.caption.live : `“${voice.caption.live}”`}</p>}
        {speaking && <p className="aim-hint">말을 걸면 바로 멈추고 들어요</p>}
      </div>
      {failed && (
        <div className="aim-fail" role="alert">
          <p>연결이 끊겼어요. 글로 이어서 이야기할 수 있어요.</p>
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
    </>
  );
}

export interface ChatMessage { id: number; role: 'ai' | 'me' | 'err'; text: string }

export function TextScreen(props: {
  messages: ChatMessage[]; sending: boolean; suggest: boolean; notice: string | null; busy: boolean;
  onSend: (text: string) => void; onPlan: (minutes?: 5 | 10) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { endRef.current?.scrollIntoView?.({ block: 'end' }); }, [props.messages.length, props.suggest]);
  const submit = (): void => {
    const text = draft.trim();
    if (!text || props.sending) return;
    setDraft('');
    props.onSend(text);
  };
  return (
    <>
      <div className="aim-scrim aim-scrim--text" />
      <div className="aim-bar">
        <span className="aim-pill">대화 중</span>
        <button type="button" className="aim-ib" aria-label="닫기" onClick={props.onClose}><Icon name="x" /></button>
      </div>
      <WaveCanvas mode={props.sending ? 'speak' : 'listen'} breath scale={0.9} seed={3} height={76} />
      {props.notice && <p className="aim-notice" role="status">{props.notice}</p>}
      <div className="aim-thread" aria-live="polite">
        {props.messages.map((m) => (
          <div key={m.id} className={`aim-msg aim-msg--${m.role}`}>{m.text}</div>
        ))}
        {props.suggest && (
          <div className="aim-ready">
            <b>오늘 이야기로 만든 명상</b>
            <small>이야기를 바탕으로 맞춤 명상을 만들어 드려요</small>
            <div>
              <button type="button" className="aim-go" onClick={() => props.onPlan()} disabled={props.busy}>시작하기</button>
              <button type="button" className="aim-alt" onClick={() => props.onPlan(5)} disabled={props.busy}>5분만</button>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>
      <form className="aim-inp" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <input value={draft} maxLength={500} placeholder="하고 싶은 이야기를 적어 보세요" aria-label="메시지 입력"
          onChange={(e) => setDraft(e.target.value)} disabled={props.sending} />
        <button type="submit" className="aim-send" aria-label="보내기" disabled={props.sending || !draft.trim()}><Icon name="send" /></button>
      </form>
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
      <WaveCanvas mode="speak" breath scale={0.85} seed={8} height={160} />
      <div className="aim-mid" data-testid="aim-transition" data-status={p.status}>
        <p className="aim-eye">대화를 마쳤어요</p>
        <h1 className="aim-h1">명상으로 이어갈게요</h1>
        <div className="aim-chat">
          {p.userLine && <div className="aim-bub aim-bub--me"><b>나</b><p>{p.userLine}</p></div>}
          <div className="aim-bub"><b>AI 명상 친구</b><p>{p.aiLine}</p></div>
        </div>
      </div>
      <div className="aim-spacer" />
      <div className="aim-bot">
        <p className="aim-wait" role="status">{TRANSITION_STATUS[p.status]}</p>
        {p.status === 'blocked' && p.onManualStart && (
          <button type="button" className="aim-cta" onClick={p.onManualStart}>명상 시작</button>
        )}
      </div>
    </>
  );
}
