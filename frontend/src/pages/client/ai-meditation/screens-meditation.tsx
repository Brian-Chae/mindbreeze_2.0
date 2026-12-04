// SDD-338 F5 — 명상 준비·진행 화면(표현 전용).
import { useState } from 'react';
import type { AiMedSession } from '../../../lib/api/ai-meditation';
import { formatClock, type PlayerState } from '../../../lib/ai-meditation/player';
import { Icon } from './icons';
import { WaveCanvas } from './wave-canvas';

export function PrepScreen(props: {
  session: AiMedSession; canStart: boolean; busy: boolean; notice: string | null;
  onStart: () => void; onChangeMinutes: (minutes: 5 | 10) => void; onClose: () => void;
}) {
  const { session } = props;
  const tags = session.summary?.tags ?? [];
  const minutes = session.plan?.minutes ?? 10;
  const total = Math.max(session.segments_total, 1);
  const pct = session.segments_total > 0 ? Math.min(100, Math.round((session.segments_ready / total) * 100)) : 8;
  const other: 5 | 10 = minutes === 5 ? 10 : 5;
  return (
    <>
      <div className="aim-scrim aim-scrim--prep" />
      <div className="aim-bar"><span className="aim-micro">AI 명상 / 명상 준비</span><button type="button" className="aim-ib" aria-label="닫기" onClick={props.onClose}><Icon name="x" /></button></div>
      <WaveCanvas mode="speak" breath scale={0.85} seed={6} height={160} />
      <div className="aim-prep">
        <p className="aim-eye">명상 준비</p>
        <h2>오늘 이야기로<br />명상을 만들고 있어요</h2>
        <div className="aim-heard">{tags.map((t) => <span key={t}>{t}</span>)}</div>
        <div className="aim-mk">
          <div className="aim-mk-row"><b>{session.plan?.title ?? '맞춤 명상'} · {minutes}분</b>
            <span>{props.canStart ? '들을 준비가 됐어요' : '잠시만 기다려 주세요'}</span></div>
          <div className="aim-mk-bar"><i style={{ width: `${pct}%` }} /></div>
          <p>{props.canStart ? '남은 부분은 듣는 동안 이어서 준비해요' : '명상 구성 중'}</p>
        </div>
        <p className="aim-wait">편한 자리를 찾아 앉거나 누워,<br />물결이 퍼질 때 들이쉬고 잦아들 때 내쉬어 보세요.</p>
      </div>
      <div className="aim-spacer" />
      {props.notice && <p className="aim-notice" role="status">{props.notice}</p>}
      <div className="aim-prep-bot aim-prep-bot--row">
        <button type="button" className="aim-cta" onClick={props.onStart} disabled={!props.canStart || props.busy}><b aria-hidden="true"><Icon name="play" small /></b>{props.canStart ? '명상 시작' : '준비하고 있어요'}</button>
        <button type="button" className="aim-ghost aim-ghost--sm" onClick={() => props.onChangeMinutes(other)} disabled={props.busy}>
          {other === 5 ? '5분으로 줄이기' : '10분으로 늘리기'}
        </button>
      </div>
    </>
  );
}

export function PlayerScreen(props: {
  session: AiMedSession; state: PlayerState; getLevel: () => number;
  onToggle: () => void; onSkip: (d: -1 | 1) => void; onClose: () => void;
}) {
  const { session, state } = props;
  const [captions, setCaptions] = useState(true);
  const segs = session.segments;
  const cur = segs[state.index];
  const prev = state.index > 0 ? segs[state.index - 1] : undefined;
  const next = segs[state.index + 1];
  const paused = state.phase === 'paused';
  const waiting = state.phase === 'waiting';
  const pct = state.total > 0 ? Math.min(100, (state.elapsed / state.total) * 100) : 0;
  return (
    <>
      <div className="aim-scrim aim-scrim--med" />
      <div className="aim-bar">
        <button type="button" className="aim-ib" aria-label={captions ? '자막 끄기' : '자막 켜기'} aria-pressed={captions} onClick={() => setCaptions((c) => !c)}><Icon name="cc" /></button>
        <span className="aim-ttl">{session.plan?.title ?? 'AI 맞춤 명상'}</span>
        <button type="button" className="aim-end-btn" onClick={props.onClose}>마치기</button>
      </div>
      {(session.summary?.tags?.length ?? 0) > 0 && <p className="aim-why">{session.summary?.tags.map((t) => <span key={t}>{t}</span>)}</p>}
      <WaveCanvas mode="speak" calm scale={0.9} seed={7} height={130} source={props.getLevel} />
      <div className="aim-spacer" />
      <div className={`aim-lyr${captions ? '' : ' aim-lyr--off'}`} aria-live="polite">
        {prev && <p className="aim-p">{prev.text}</p>}
        {cur && <p className="aim-c">{cur.text}</p>}
        {next && <p className="aim-n">{next.text}</p>}
      </div>
      <div className="aim-prog">
        <p className="aim-nowread"><i aria-hidden="true" />낭독 중{session.plan ? ` · ${session.plan.title} · ${session.plan.minutes}분` : ''}</p>
        {waiting && <p className="aim-waiting" role="status">다음 부분을 준비하고 있어요</p>}
        <div className="aim-pbar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}><i style={{ width: `${pct}%` }} /></div>
        <div className="aim-time"><span>{formatClock(state.elapsed)}</span><span>{formatClock(state.total)}</span></div>
        <div className="aim-ctrl2">
          <button type="button" className="aim-tb" onClick={() => props.onSkip(-1)}>이전 문장</button>
          <button type="button" className="aim-tb aim-tb--main" onClick={props.onToggle}>{paused ? '이어서 듣기' : '일시정지'}</button>
          <button type="button" className="aim-tb" onClick={() => props.onSkip(1)}>다음 문장</button>
        </div>
      </div>
    </>
  );
}

// SDD-339 — 낭독 불러오기 실패 화면(시안 failure). 낭독·배경음악을 함께 멈추고 같은 문장부터 다시 시도한다.
export interface NarrationFailureProps { sentence: string; retrying: boolean; onRetry: () => void; onHome: () => void }
export function NarrationFailureScreen(p: NarrationFailureProps) {
  return (
    <>
      <div className="aim-scrim aim-scrim--med" />
      <div className="aim-bar"><span className="aim-micro">AI 명상 / 낭독 불러오기 실패</span><span /></div>
      <WaveCanvas mode="listen" calm scale={0.85} seed={9} height={150} />
      <div className="aim-mid" data-testid="aim-narration-failure" role="alert">
        <p className="aim-eye">일시정지</p>
        <h1 className="aim-h1">낭독을 불러오지 못했어요</h1>
        <p className="aim-sub">낭독과 배경음악을 함께 멈췄어요. 다시 시도하면 같은 문장부터 이어서 들어요.</p>
        <div className="aim-mk">
          <b className="aim-mk-label">멈춘 문장</b>
          <p className="aim-mk-text">{p.sentence}</p>
        </div>
      </div>
      <div className="aim-spacer" />
      <div className="aim-bot">
        <button type="button" className="aim-cta" onClick={p.onRetry} disabled={p.retrying}>{p.retrying ? '불러오고 있어요' : '다시 시도'}</button>
        <button type="button" className="aim-ghost" onClick={p.onHome}>홈으로</button>
      </div>
    </>
  );
}
