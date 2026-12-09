// SDD-338 F5 — 명상 준비·진행 화면(표현 전용).
import { useState, type CSSProperties } from 'react';
import type { AiMedSession } from '../../../lib/api/ai-meditation';
import { formatClock, type PlayerState } from '../../../lib/ai-meditation/player';
import { Icon } from './icons';
import type { BgmControls } from './use-meditation-player';
import { WaveCanvas } from './wave-canvas';

const LENGTH_CHOICES = [5, 10, 20, 30, 45, 60];

export function PrepScreen(props: {
  session: AiMedSession; canStart: boolean; busy: boolean; notice: string | null;
  onStart: () => void; onChangeMinutes: (minutes: number) => void; onClose: () => void;
  /** SDD-343: 저장된 명상 다시 듣기 — 만드는 중 문구·길이 변경 버튼을 숨긴다. */
  replay?: boolean;
}) {
  const { session } = props;
  const tags = session.summary?.tags ?? [];
  const minutes = session.plan?.minutes ?? 10;
  const total = Math.max(session.segments_total, 1);
  const pct = session.segments_total > 0 ? Math.min(100, Math.round((session.segments_ready / total) * 100)) : 8;
  const choices = [...new Set([...LENGTH_CHOICES, minutes])].sort((a, b) => a - b);
  const requested = session.plan?.requested_minutes;
  return (
    <>
      <div className="aim-scrim aim-scrim--prep" />
      <div className="aim-bar"><span className="aim-micro">{props.replay ? 'AI 명상 / 다시 듣기' : 'AI 명상 / 명상 준비'}</span><button type="button" className="aim-ib" aria-label="닫기" onClick={props.onClose}><Icon name="x" /></button></div>
      {tags.length > 0 && <div className="aim-tagrow aim-heard">{tags.map((t) => <span key={t}>{t}</span>)}</div>}
      <WaveCanvas mode="speak" breath scale={1} seed={6} />
      <div className="aim-lower">
        <div className="aim-prep">
          <p className="aim-eye">{props.replay ? '다시 듣기' : '명상 준비'}</p>
          <h2>{props.replay ? '다시 듣는 명상' : '오늘 이야기로 명상을 만들고 있어요'}</h2>
          <p className="aim-wait">지금 자리에서 하던 대로 계셔도 괜찮아요.<br />자연스럽게 숨 쉬며 잠시 기다려 주세요.</p>
        </div>
        <div className="aim-prep-bot">
          {props.notice && <p className="aim-notice" role="status">{props.notice}</p>}
          {!props.replay && requested && requested > minutes ? <p className="aim-notice">한 번에 60분까지라 {minutes}분으로 만들었어요</p> : null}
          <div className="aim-mk">
            <div className="aim-mk-row"><b>{session.plan?.title ?? '맞춤 명상'} · {minutes}분</b>
              <span>{props.canStart ? '들을 준비가 됐어요' : '잠시만 기다려 주세요'}</span></div>
            <div className="aim-mk-bar"><i style={{ width: `${pct}%` }} /></div>
            <p>{props.canStart ? (props.replay ? '저장해 둔 명상이에요' : '남은 부분은 듣는 동안 이어서 준비해요') : (props.replay ? '불러오는 중' : '명상 구성 중')}
              {!props.replay && session.segments_total > 0 ? ` · ${session.segments_ready}/${session.segments_total} 준비` : ''}</p>
          </div>
          {!props.replay && (
            <div className="aim-len" role="group" aria-label="명상 길이">
              {choices.map((m) => (
                <button key={m} type="button" className="aim-snd-chip" aria-pressed={m === minutes} disabled={props.busy}
                  onClick={() => { if (m !== minutes) props.onChangeMinutes(m); }}>{m}분</button>
              ))}
            </div>
          )}
          <div className="aim-prep-bot--row">
            <button type="button" className="aim-cta" onClick={props.onStart} disabled={!props.canStart || props.busy}><b aria-hidden="true"><Icon name="play" small /></b>{props.canStart ? '명상 시작' : '준비하고 있어요'}</button>
          </div>
        </div>
      </div>
    </>
  );
}

export function PlayerScreen(props: {
  session: AiMedSession; state: PlayerState; getLevel: () => number;
  onToggle: () => void; onSkip: (d: -1 | 1) => void; onClose: () => void;
  onKeepWaiting?: () => void; onFinishEarly?: () => void;
  /** 배경음 음량·음원 조절(없으면 버튼을 숨긴다). */
  bgm?: BgmControls;
}) {
  const { session, state, bgm } = props;
  const [captions, setCaptions] = useState(true);
  const [soundOpen, setSoundOpen] = useState(false);
  const segs = session.segments;
  const idx = state.index;
  const cur = segs[idx];
  const prev = idx > 0 ? segs[idx - 1] : undefined;
  const next = segs[idx + 1];
  const paused = state.phase === 'paused';
  const waiting = state.phase === 'waiting';
  const pct = state.total > 0 ? Math.min(100, (state.elapsed / state.total) * 100) : 0;
  return (
    <>
      <div className="aim-scrim aim-scrim--med" />
      <div className="aim-bar">
        <span className="aim-bar-l">
          <button type="button" className="aim-ib" aria-label={captions ? '자막 끄기' : '자막 켜기'} aria-pressed={captions} onClick={() => setCaptions((c) => !c)}><Icon name="cc" /></button>
          {bgm && (
            <button type="button" className="aim-ib" aria-label="배경음 조절" aria-expanded={soundOpen} aria-controls="aim-snd" onClick={() => setSoundOpen((o) => !o)}><Icon name="music" /></button>
          )}
        </span>
        <span className="aim-ttl">{session.plan?.title ?? 'AI 맞춤 명상'}</span>
        <button type="button" className="aim-end-btn" onClick={props.onClose}>마치기</button>
        {bgm && soundOpen && <SoundPanel bgm={bgm} onClose={() => setSoundOpen(false)} />}
      </div>
      {(session.summary?.tags?.length ?? 0) > 0 && <p className="aim-tagrow aim-why">{session.summary?.tags.map((t) => <span key={t}>{t}</span>)}</p>}
      <WaveCanvas mode="speak" calm scale={1} seed={7} source={props.getLevel} />
      <div className="aim-lower">
        <div className={`aim-lyr${captions ? '' : ' aim-lyr--off'}`}>
          {/* 지금 문장만 또렷하게. 앞뒤 문장은 흐름만 느껴지도록 아주 옅게 두고 낭독기에는 읽히지 않게 한다. */}
          <p key={`p${idx}`} className="aim-p" aria-hidden="true">{prev?.text ?? '\u00a0'}</p>
          <p key={`c${idx}`} className="aim-c" aria-live="polite">{cur?.text ?? ''}</p>
          <p key={`n${idx}`} className="aim-n" aria-hidden="true">{next?.text ?? '\u00a0'}</p>
        </div>
        <div className="aim-prog">
          <div className="aim-prog-row">
            <p className="aim-nowread"><i aria-hidden="true" />낭독 중{session.plan ? ` · ${session.plan.title} · ${session.plan.minutes}분` : ''}</p>
            <div className="aim-time"><span>{formatClock(state.elapsed)}</span><span aria-hidden="true">/</span><span>{formatClock(state.total)}</span></div>
          </div>
          {waiting && <p className="aim-waiting" role="status">다음 부분을 준비하고 있어요</p>}
          {waiting && state.waitingLong && (
            <div className="aim-len">
              <button type="button" className="aim-snd-chip" onClick={props.onKeepWaiting}>기다리기</button>
              <button type="button" className="aim-snd-chip" onClick={props.onFinishEarly}>마무리하고 끝내기</button>
            </div>
          )}
          <div className="aim-pbar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}><i style={{ width: `${pct}%` }} /></div>
          <div className="aim-ctrl2">
            <button type="button" className="aim-tb" onClick={() => props.onSkip(-1)}>이전 문장</button>
            <button type="button" className="aim-tb aim-tb--main" onClick={props.onToggle}>{paused ? '이어서 듣기' : '일시정지'}</button>
            <button type="button" className="aim-tb" onClick={() => props.onSkip(1)}>다음 문장</button>
          </div>
        </div>
      </div>
    </>
  );
}

/** 배경음 패널 — 음량 슬라이더 + 소리 고르기. Esc 로 닫는다. */
function SoundPanel({ bgm, onClose }: { bgm: BgmControls; onClose: () => void }) {
  const pct = Math.round(bgm.volume * 100);
  return (
    <div id="aim-snd" className="aim-snd" role="group" aria-label="배경음"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className="aim-snd-row">
        <b>배경음</b>
        <span>{pct === 0 ? '끔' : `${pct}%`}</span>
      </div>
      <input type="range" className="aim-snd-vol" min={0} max={100} step={1} value={pct} aria-label="배경음 음량"
        style={{ ['--aim-vol' as string]: `${pct}%` } as CSSProperties}
        onChange={(e) => bgm.setVolume(Number(e.target.value) / 100)} />
      <div className="aim-snd-tracks">
        {bgm.tracks.map((t) => (
          <button key={t.id} type="button" className="aim-snd-chip" aria-pressed={t.id === bgm.track.id} onClick={() => bgm.setTrack(t.id)}>{t.label}</button>
        ))}
      </div>
    </div>
  );
}

// SDD-339 — 낭독 불러오기 실패 화면(시안 failure). 낭독·배경음악을 함께 멈추고 같은 문장부터 다시 시도한다.
export interface NarrationFailureProps { sentence: string; retrying: boolean; onRetry: () => void; onHome: () => void }
export function NarrationFailureScreen(p: NarrationFailureProps) {
  return (
    <>
      <div className="aim-scrim aim-scrim--med" />
      <div className="aim-bar"><span className="aim-micro">AI 명상 / 낭독 불러오기 실패</span><span /></div>
      <WaveCanvas mode="listen" calm scale={1} seed={9} />
      <div className="aim-lower">
        <div className="aim-mid" data-testid="aim-narration-failure" role="alert">
          <p className="aim-eye">일시정지</p>
          <h1 className="aim-h1">낭독을 불러오지 못했어요</h1>
          <p className="aim-sub">낭독과 배경음악을 함께 멈췄어요. 다시 시도하면 같은 문장부터 이어서 들어요.</p>
          <div className="aim-mk">
            <b className="aim-mk-label">멈춘 문장</b>
            <p className="aim-mk-text">{p.sentence}</p>
          </div>
        </div>
        <div className="aim-bot">
          <button type="button" className="aim-cta" onClick={p.onRetry} disabled={p.retrying}>{p.retrying ? '불러오고 있어요' : '다시 시도'}</button>
          <button type="button" className="aim-ghost" onClick={p.onHome}>홈으로</button>
        </div>
      </div>
    </>
  );
}
