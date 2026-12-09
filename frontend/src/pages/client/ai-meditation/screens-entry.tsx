// SDD-338 F4 — 시작·동의·마침·위기·한도·오류 화면(표현 전용).
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AiMedSession } from '../../../lib/api/ai-meditation';
import { FEELING_CHIPS, FEELING_MAX } from '../../../lib/ai-meditation/flow';
import { Icon } from './icons';
import { WaveCanvas } from './wave-canvas';

export function StartScreen(props: {
  name: string; freeLabel: string; notice: string | null; busy: boolean; micNotice?: string | null;
  onVoice: () => void; onText: () => void; onClose: () => void;
}) {
  return (
    <>
      <div className="aim-scrim aim-scrim--start" />
      <div className="aim-bar">
        <span className="aim-micro">AI 명상 / 시작</span>
        <button type="button" className="aim-ib" aria-label="닫기" onClick={props.onClose}><Icon name="x" /></button>
      </div>
      <WaveCanvas mode="speak" breath scale={1} seed={1} />
      <div className="aim-lower">
        <div className="aim-mid">
          <p className="aim-eye">AI 명상 친구</p>
          <h1 className="aim-h1">{props.name}님, 오늘 하루 어땠어요?</h1>
          <p className="aim-sub">편하게 몇 마디 나누면<br />지금 몸과 마음에 맞는 명상을 만들어 드려요.</p>
        </div>
        <div className="aim-bot aim-bot--row">
          {props.notice && <p className="aim-notice" role="status">{props.notice}</p>}
          {props.micNotice && <p className="aim-notice" role="alert">{props.micNotice}</p>}
          <button type="button" className="aim-cta" data-start-voice onClick={props.onVoice} disabled={props.busy}><b><Icon name="mic" /></b>{props.micNotice ? '다시 시도' : '말로 시작하기'}</button>
          <button type="button" className="aim-ghost" onClick={props.onText} disabled={props.busy}><b><Icon name="kbd" /></b>{props.micNotice ? '글로 하기' : '글로 할게요'}</button>
          <p className="aim-note"><b><Icon name="shield" small /></b>AI와 나누는 대화예요 · {props.freeLabel}</p>
        </div>
      </div>
    </>
  );
}

/** 시트 밖 모든 요소를 inert 로 만들고 닫을 때 되돌린다(포커스 가둠). 반환 함수가 복구. */
function lockOutside(sheet: HTMLElement): () => void {
  const locked: HTMLElement[] = [];
  let node: HTMLElement | null = sheet;
  while (node && node !== document.body) {
    const parent: HTMLElement | null = node.parentElement;
    if (!parent) break;
    for (const sib of Array.from(parent.children)) {
      if (sib !== node && sib instanceof HTMLElement && !sib.hasAttribute('inert')) { sib.setAttribute('inert', ''); locked.push(sib); }
    }
    node = parent;
  }
  return () => { locked.forEach((el) => el.removeAttribute('inert')); };
}

export function ConsentSheet(props: { busy: boolean; error: string | null; onAgree: () => void; onCancel: () => void }) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef(props.onCancel);
  cancelRef.current = props.onCancel;
  // 열릴 때 첫 버튼으로 포커스, 배경 inert, 닫으면 열기 전 포커스(시작 버튼)로 복귀.
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return undefined;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unlock = lockOutside(sheet);
    sheet.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    // 시작 버튼은 시트가 열린 동안 비활성이라, 닫힌 뒤 다음 틱(활성화 후)에 복귀한다.
    // L2-15: 닫힘 후 `[data-start-voice]` 로 포커스(없으면 열기 전 요소).
    return () => {
      unlock();
      window.setTimeout(() => {
        const start = document.querySelector<HTMLElement>('[data-start-voice]');
        if (start) start.focus(); else if (opener && opener.isConnected) opener.focus();
      }, 0);
    };
  }, []);
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') { e.stopPropagation(); if (!props.busy) cancelRef.current(); return; }
    if (e.key !== 'Tab') return;
    const items = Array.from(sheetRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled)') ?? []);
    if (items.length === 0) { e.preventDefault(); return; }
    const first = items[0]; const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !sheetRef.current?.contains(active))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (active === last || !sheetRef.current?.contains(active))) { e.preventDefault(); first.focus(); }
  };
  return (
    <div className="aim-sheet-bg" role="dialog" aria-modal="true" aria-label="AI 대화 동의" onKeyDown={onKeyDown}>
      <div className="aim-sheet" ref={sheetRef}>
        <h2>AI와 나누는 대화예요</h2>
        <ul>
          <li>사람이 아닌 AI가 듣고 답해요. 의료적인 판단이나 처방은 하지 않아요.</li>
          <li>대화는 글로만 저장하고, 내 목소리 원본은 저장하지 않아요.</li>
          <li>마음이 많이 힘든 이야기가 나오면 대화를 멈추고 자살예방 상담전화 109를 안내해 드려요.</li>
        </ul>
        {props.error && <p className="aim-notice" role="alert">{props.error}</p>}
        <button type="button" className="aim-cta" onClick={props.onAgree} disabled={props.busy}>동의하고 시작</button>
        <button type="button" className="aim-ghost" onClick={props.onCancel} disabled={props.busy}>다음에 할게요</button>
        <p className="aim-credit">지역 추정: <a href="https://db-ip.com" target="_blank" rel="noopener noreferrer">IP Geolocation by DB-IP (db-ip.com)</a></p>
      </div>
    </div>
  );
}

export function DoneScreen(props: {
  listenedMinutes?: number | null; session: AiMedSession | null; freeLeft: number | null; busy: boolean;
  onHome: (feeling: string) => void;
  /** 소감 저장 실패 안내(있으면 '홈으로' 바로 위에 표시). */
  saveError?: string;
  /** 저장하지 않고 홈으로(저장 실패 시에만 노출되는 두 번째 동작). */
  onLeaveWithoutSave?: () => void;
}) {
  const [chip, setChip] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [typing, setTyping] = useState(false);
  const minutes = props.listenedMinutes ?? props.session?.plan?.minutes;
  const tags = props.session?.summary?.tags ?? [];
  const feeling = (typing ? custom : chip ?? '').trim();
  return (
    <>
      <div className="aim-scrim aim-scrim--end" />
      <div className="aim-bar">
        <span className="aim-micro">AI 명상 / 마침</span>
        <button type="button" className="aim-ib" aria-label="닫기" onClick={() => props.onHome(feeling)}><Icon name="x" /></button>
      </div>
      {tags.length > 0 && <p className="aim-tagrow aim-rec-tags">{tags.map((t) => <span key={t}>{t}</span>)}</p>}
      <WaveCanvas mode="speak" breath scale={1} seed={4} />
      <div className="aim-lower">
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
        </div>
        <div className="aim-bot">
          {props.saveError && <p className="aim-savefail" role="alert">{props.saveError}</p>}
          <button type="button" className="aim-cta" disabled={props.busy} onClick={() => props.onHome(feeling)}>홈으로</button>
          {props.saveError && props.onLeaveWithoutSave && (
            <button type="button" className="aim-ghost" disabled={props.busy} onClick={props.onLeaveWithoutSave}>저장하지 않고 홈으로</button>
          )}
          {props.freeLeft !== null && <p className="aim-note">{props.freeLeft > 0 ? `무료 명상이 ${props.freeLeft}회 남았어요` : '무료 명상을 모두 사용했어요'}</p>}
        </div>
      </div>
    </>
  );
}

export function CrisisScreen(props: { onHome: () => void }) {
  return (
    <>
      <div className="aim-scrim aim-scrim--end" />
      <div className="aim-bar"><span className="aim-micro">AI 명상 / 안전 안내</span><button type="button" className="aim-ib" aria-label="닫기" onClick={props.onHome}><Icon name="x" /></button></div>
      <div className="aim-lower aim-lower--info">
        <div className="aim-info">
          <p className="aim-eye">안전 안내</p>
          <h2>지금은 대화를 멈출게요</h2>
          <p>이야기해 주셔서 고마워요. 혼자 견디지 말고, 지금 바로 사람과 이야기해 보세요. 자살예방 상담전화는 24시간 받아요.</p>
          <a className="aim-tel" href="tel:109">109 전화하기</a>
          <Link className="aim-link" to="/crisis-help">도움받을 수 있는 곳 더 보기</Link>
        </div>
        <div className="aim-bot"><button type="button" className="aim-ghost" onClick={props.onHome}>홈으로</button></div>
      </div>
    </>
  );
}

export function LimitScreen(props: { onHome: () => void }) {
  return (
    <>
      <div className="aim-scrim aim-scrim--end" />
      <div className="aim-bar"><span className="aim-micro">AI 명상</span><button type="button" className="aim-ib" aria-label="닫기" onClick={props.onHome}><Icon name="x" /></button></div>
      <WaveCanvas mode="speak" breath scale={1} seed={5} />
      <div className="aim-lower">
        <div className="aim-info">
          <p className="aim-eye">무료 체험</p>
          <h2>무료 체험을 모두 쓰셨어요</h2>
          <p>함께해 주셔서 고마워요. 이어서 쓸 수 있는 방법은 곧 안내해 드릴게요.</p>
        </div>
        <div className="aim-bot"><button type="button" className="aim-cta" onClick={props.onHome}>홈으로</button></div>
      </div>
    </>
  );
}

export function ErrorScreen(props: { message: string; onRetry: () => void; onHome: () => void }) {
  return (
    <>
      <div className="aim-scrim aim-scrim--end" />
      <div className="aim-bar"><span className="aim-micro">AI 명상</span><button type="button" className="aim-ib" aria-label="닫기" onClick={props.onHome}><Icon name="x" /></button></div>
      <div className="aim-lower aim-lower--info">
        <div className="aim-info" role="alert">
          <p className="aim-eye">AI 명상</p>
          <h2>잠시 문제가 생겼어요</h2>
          <p>{props.message}</p>
        </div>
        <div className="aim-bot">
          <button type="button" className="aim-cta" onClick={props.onRetry}>처음으로</button>
          <button type="button" className="aim-ghost" onClick={props.onHome}>홈으로</button>
        </div>
      </div>
    </>
  );
}
