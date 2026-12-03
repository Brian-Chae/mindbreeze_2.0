// SDD-338 F4 — 시작·동의·마침·위기·한도·오류 화면(표현 전용).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { AiMedSession } from '../../../lib/api/ai-meditation';
import { FEELING_CHIPS, FEELING_MAX } from '../../../lib/ai-meditation/flow';
import { Icon } from './icons';
import { WaveCanvas } from './wave-canvas';

export function StartScreen(props: {
  name: string; freeLabel: string; notice: string | null; busy: boolean;
  onVoice: () => void; onText: () => void; onClose: () => void;
}) {
  return (
    <>
      <div className="aim-scrim aim-scrim--start" />
      <div className="aim-bar">
        <span className="aim-micro">AI 명상 / 시작</span>
        <button type="button" className="aim-ib" aria-label="닫기" onClick={props.onClose}><Icon name="x" /></button>
      </div>
      <WaveCanvas mode="speak" breath scale={0.8} seed={1} height={220} />
      <div className="aim-mid">
        <p className="aim-eye">AI 명상 친구</p>
        <h1 className="aim-h1">{props.name}님,<br />오늘 하루 어땠어요?</h1>
        <p className="aim-sub">편하게 몇 마디 나누면<br />지금 몸과 마음에 맞는 명상을 만들어 드려요.</p>
      </div>
      <div className="aim-spacer" />
      {props.notice && <p className="aim-notice" role="status">{props.notice}</p>}
      <div className="aim-bot">
        <button type="button" className="aim-cta" onClick={props.onVoice} disabled={props.busy}><b><Icon name="mic" /></b>말로 시작하기</button>
        <button type="button" className="aim-ghost" onClick={props.onText} disabled={props.busy}><b><Icon name="kbd" /></b>글로 할게요</button>
        <p className="aim-note"><b><Icon name="shield" small /></b>AI와 나누는 대화예요 · {props.freeLabel}</p>
      </div>
    </>
  );
}

export function ConsentSheet(props: { busy: boolean; error: string | null; onAgree: () => void; onCancel: () => void }) {
  return (
    <div className="aim-sheet-bg" role="dialog" aria-modal="true" aria-label="AI 대화 동의">
      <div className="aim-sheet">
        <h2>AI와 나누는 대화예요</h2>
        <ul>
          <li>사람이 아닌 AI가 듣고 답해요. 의료적인 판단이나 처방은 하지 않아요.</li>
          <li>대화는 글로만 저장하고, 내 목소리 원본은 저장하지 않아요.</li>
          <li>마음이 많이 힘든 이야기가 나오면 대화를 멈추고 자살예방 상담전화 109를 안내해 드려요.</li>
        </ul>
        {props.error && <p className="aim-notice" role="alert">{props.error}</p>}
        <button type="button" className="aim-cta" onClick={props.onAgree} disabled={props.busy}>동의하고 시작</button>
        <button type="button" className="aim-ghost" onClick={props.onCancel} disabled={props.busy}>다음에 할게요</button>
      </div>
    </div>
  );
}

export function DoneScreen(props: {
  session: AiMedSession | null; freeLeft: number | null; busy: boolean;
  onHome: (feeling: string) => void;
}) {
  const [chip, setChip] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [typing, setTyping] = useState(false);
  const minutes = props.session?.plan?.minutes;
  const tags = props.session?.summary?.tags ?? [];
  const feeling = (typing ? custom : chip ?? '').trim();
  return (
    <>
      <div className="aim-scrim aim-scrim--end" />
      <div className="aim-bar">
        <span className="aim-micro">AI 명상 / 마침</span>
        <button type="button" className="aim-ib" aria-label="닫기" onClick={() => props.onHome(feeling)}><Icon name="x" /></button>
      </div>
      <WaveCanvas mode="speak" breath scale={0.8} seed={4} height={190} />
      <div className="aim-end">
        <p className="aim-eye">{minutes ? `${minutes}분 함께했어요` : '함께했어요'}</p>
        <h2>지금은 어때요?</h2>
        <div className="aim-feel">
          {FEELING_CHIPS.map((label) => (
            <button key={label} type="button" aria-pressed={!typing && chip === label}
              onClick={() => { setChip(label); setTyping(false); }}>{label}</button>
          ))}
          <button type="button" aria-pressed={typing} onClick={() => setTyping(true)}>직접 쓸게요</button>
        </div>
        {typing && (
          <div className="aim-feel-in">
            <input value={custom} maxLength={FEELING_MAX} placeholder="한 마디로 적어 보세요" aria-label="지금 느낌 한 마디"
              onChange={(e) => setCustom(e.target.value.slice(0, FEELING_MAX))} />
          </div>
        )}
        <div className="aim-rec">
          <b>오늘의 기록</b>
          {tags.length > 0 && <p>“{tags.join(' · ')}”</p>}
          {props.session?.plan && <span>{props.session.plan.title} · {props.session.plan.minutes}분</span>}
        </div>
      </div>
      <div className="aim-spacer" />
      <div className="aim-bot">
        <button type="button" className="aim-cta" disabled={props.busy} onClick={() => props.onHome(feeling)}>홈으로</button>
        {props.freeLeft !== null && <p className="aim-note">{props.freeLeft > 0 ? `무료 명상이 ${props.freeLeft}회 남았어요` : '무료 명상을 모두 사용했어요'}</p>}
      </div>
    </>
  );
}

export function CrisisScreen(props: { onHome: () => void }) {
  return (
    <>
      <div className="aim-scrim aim-scrim--end" />
      <div className="aim-bar"><span className="aim-micro">AI 명상 / 안전 안내</span><button type="button" className="aim-ib" aria-label="닫기" onClick={props.onHome}><Icon name="x" /></button></div>
      <div className="aim-spacer" />
      <div className="aim-info">
        <p className="aim-eye">안전 안내</p>
        <h2>지금은 대화를 멈출게요</h2>
        <p>이야기해 주셔서 고마워요. 혼자 견디지 말고, 지금 바로 사람과 이야기해 보세요. 자살예방 상담전화는 24시간 받아요.</p>
        <a className="aim-tel" href="tel:109">109 전화하기</a>
        <Link className="aim-link" to="/crisis-help">도움받을 수 있는 곳 더 보기</Link>
      </div>
      <div className="aim-spacer" />
      <div className="aim-bot"><button type="button" className="aim-ghost" onClick={props.onHome}>홈으로</button></div>
    </>
  );
}

export function LimitScreen(props: { onHome: () => void }) {
  return (
    <>
      <div className="aim-scrim aim-scrim--end" />
      <div className="aim-bar"><span className="aim-micro">AI 명상</span><button type="button" className="aim-ib" aria-label="닫기" onClick={props.onHome}><Icon name="x" /></button></div>
      <WaveCanvas mode="speak" breath scale={0.8} seed={5} height={190} />
      <div className="aim-info">
        <p className="aim-eye">무료 체험</p>
        <h2>무료 체험을 모두 쓰셨어요</h2>
        <p>함께해 주셔서 고마워요. 이어서 쓸 수 있는 방법은 곧 안내해 드릴게요.</p>
      </div>
      <div className="aim-spacer" />
      <div className="aim-bot"><button type="button" className="aim-cta" onClick={props.onHome}>홈으로</button></div>
    </>
  );
}

export function ErrorScreen(props: { message: string; onRetry: () => void; onHome: () => void }) {
  return (
    <>
      <div className="aim-scrim aim-scrim--end" />
      <div className="aim-bar"><span className="aim-micro">AI 명상</span><button type="button" className="aim-ib" aria-label="닫기" onClick={props.onHome}><Icon name="x" /></button></div>
      <div className="aim-spacer" />
      <div className="aim-info" role="alert">
        <p className="aim-eye">AI 명상</p>
        <h2>잠시 문제가 생겼어요</h2>
        <p>{props.message}</p>
      </div>
      <div className="aim-spacer" />
      <div className="aim-bot">
        <button type="button" className="aim-cta" onClick={props.onRetry}>처음으로</button>
        <button type="button" className="aim-ghost" onClick={props.onHome}>홈으로</button>
      </div>
    </>
  );
}
