// SDD-343 — 내 명상 기록 화면 조각: 오른쪽 패널 목록 · 상세 시트 · 다시 듣기 마침 화면. 데이터는 props 로만 받는다(표현층).
// 승인 시안: designs/ai-meditation-history/index.html
import { useEffect, useRef, useState } from 'react';
import type { AiMedHistoryItem } from '../../../lib/api/ai-meditation';
import { formatHistoryWhen, historyNarrative, HISTORY_PANEL_LIMIT } from '../../../lib/ai-meditation/history';
import { Icon } from './icons';
import { WaveCanvas } from './wave-canvas';

export interface HistoryView {
  status: 'loading' | 'ready' | 'error';
  items: AiMedHistoryItem[];
  hasMore: boolean;
  /** 다시 듣기 준비 중인 항목 id */
  busyId: string | null;
  /** 오디오를 불러올 수 없다고 확인된 항목 id */
  unplayable: ReadonlySet<string>;
  onReplay: (id: string) => void;
  onOpen: (item: AiMedHistoryItem) => void;
  onRetry: () => void;
  onMore: () => void;
}

export const UNPLAYABLE_TEXT = '재생할 수 없어요';

function Card({ item, view }: { item: AiMedHistoryItem; view: HistoryView }) {
  const bad = view.unplayable.has(item.id);
  const busy = view.busyId === item.id;
  return (
    <li className="aim-hist-card" data-testid="aim-hist-card">
      <button type="button" className="aim-hist-open" onClick={() => view.onOpen(item)} aria-label={`${item.title} 자세히 보기`}>
        <span className="aim-hist-top"><span>{formatHistoryWhen(item.started_at)}</span><span>{item.minutes}분</span></span>
        <strong>{item.title}</strong>
        {item.line && <span className="aim-hist-line">{item.line}</span>}
        {item.tags.length > 0 && <span className="aim-hist-tags">{item.tags.map((t) => <i key={t}>{t}</i>)}</span>}
      </button>
      {bad
        ? <p className="aim-hist-bad" role="status">{UNPLAYABLE_TEXT}</p>
        : (
          <button type="button" className="aim-hist-play" onClick={() => view.onReplay(item.id)} disabled={view.busyId !== null}>
            <Icon name="play" small />{busy ? '불러오는 중' : '다시 듣기'}
          </button>
        )}
    </li>
  );
}

/** 시작 화면 오른쪽 패널 본문(모바일은 '내 명상 기록' 시트에서 같은 본문을 쓴다). */
export function HistoryPanelBody({ view, freeLeft }: { view: HistoryView; freeLeft?: number | null }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? view.items : view.items.slice(0, HISTORY_PANEL_LIMIT);
  const narrative = historyNarrative(view.items);
  const canExpand = !expanded && (view.items.length > HISTORY_PANEL_LIMIT || view.hasMore);
  return (
    <>
      <div className="aim-panel__head">
        <h2>내 명상 기록</h2>
        {view.status === 'ready' && view.items.length > 0 && !view.hasMore && <span className="aim-hist-count">총 {view.items.length}번</span>}
      </div>
      {narrative && <p className="aim-hist-narr">{narrative}</p>}
      {view.status === 'loading' && <p className="aim-panel__hint" role="status">기록을 불러오고 있어요</p>}
      {view.status === 'error' && (
        <div className="aim-hist-empty" role="alert">
          <p>기록을 불러오지 못했어요.</p>
          <button type="button" className="aim-ghost aim-ghost--sm" onClick={view.onRetry}>다시 시도</button>
        </div>
      )}
      {view.status === 'ready' && view.items.length === 0 && (
        <div className="aim-hist-empty">
          <p><b>아직 기록이 없어요.</b><br />오늘 첫 명상을 만들어 보세요.</p>
          <p className="aim-hist-flow">대화 → 맞춤 명상 만들기 → 듣기, 세 단계로 진행돼요.</p>
        </div>
      )}
      {view.status === 'ready' && view.items.length > 0 && (
        <ul className="aim-hist-list" aria-label="내 명상 기록">{shown.map((it) => <Card key={it.id} item={it} view={view} />)}</ul>
      )}
      {canExpand && (
        <button type="button" className="aim-hist-all" onClick={() => { setExpanded(true); if (view.hasMore) view.onMore(); }}>전체 기록 보기</button>
      )}
      <footer>
        {typeof freeLeft === 'number' && <p className="aim-panel__free"><i aria-hidden="true" />무료 명상 {freeLeft}회 남음</p>}
        <h3>안전 안내</h3>
        <p>대화는 글로만 저장하고, 내 목소리 원본은 저장하지 않아요. 기록은 언제든 삭제할 수 있어요.</p>
      </footer>
    </>
  );
}

/** 기록 상세 — 요약·태그·다시 듣기·삭제(확인 1회). Esc·바깥 누르기로 닫는다. */
export function HistoryDetailSheet(props: {
  item: AiMedHistoryItem; busy: boolean; unplayable: boolean; error: string | null;
  onReplay: () => void; onDelete: () => void; onClose: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => { if (opener && opener.isConnected) opener.focus(); };
  }, []);
  const { item } = props;
  return (
    <div className="aim-hist-bg" role="dialog" aria-modal="true" aria-label="명상 기록" data-testid="aim-hist-sheet"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); props.onClose(); } }}
      onClick={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="aim-cfg aim-hist-sheet">
        <button type="button" className="aim-cfg__close" ref={closeRef} onClick={props.onClose}>닫기</button>
        <p className="aim-hist-top"><span>{formatHistoryWhen(item.started_at)}</span><span>{item.minutes}분</span></p>
        <h2 className="aim-hist-title">{item.title}</h2>
        {item.line && <p className="aim-hist-sum">{item.line}</p>}
        {item.tags.length > 0 && <p className="aim-hist-tags">{item.tags.map((t) => <i key={t}>{t}</i>)}</p>}
        {props.error && <p className="aim-notice" role="alert">{props.error}</p>}
        {props.unplayable && <p className="aim-hist-bad" role="status">{UNPLAYABLE_TEXT}</p>}
        {confirming ? (
          <div className="aim-hist-confirm" role="alertdialog" aria-label="기록 삭제 확인">
            <p>이 기록을 지울까요?<br /><small>이야기와 요약, 만든 명상 오디오가 모두 삭제되고 되돌릴 수 없어요.</small></p>
            <div>
              <button type="button" className="aim-hist-danger" onClick={props.onDelete} disabled={props.busy}>지우기</button>
              <button type="button" className="aim-ghost aim-ghost--sm" onClick={() => setConfirming(false)} disabled={props.busy}>취소</button>
            </div>
          </div>
        ) : (
          <div className="aim-hist-acts">
            {!props.unplayable && <button type="button" className="aim-cta" onClick={props.onReplay} disabled={props.busy}><b aria-hidden="true"><Icon name="play" small /></b>{props.busy ? '불러오는 중' : '다시 듣기'}</button>}
            <button type="button" className="aim-hist-danger" onClick={() => setConfirming(true)} disabled={props.busy}>삭제</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** 다시 듣기가 끝난 뒤 — 소감 입력 없이 이어갈 길만 보인다(finish 를 부르지 않는다). */
export function ReplayDoneScreen(props: { title?: string; onAgain: () => void; onNew: () => void; onHome: () => void }) {
  return (
    <>
      <div className="aim-scrim aim-scrim--end" />
      <div className="aim-bar">
        <span className="aim-micro">AI 명상 / 다시 듣기</span>
        <button type="button" className="aim-ib" aria-label="닫기" onClick={props.onHome}><Icon name="x" /></button>
      </div>
      <WaveCanvas mode="speak" breath scale={1} seed={4} />
      <div className="aim-lower">
        <div className="aim-end">
          <p className="aim-eye">다시 들었어요</p>
          <h2>{props.title ?? '오늘의 명상'}</h2>
        </div>
        <div className="aim-bot aim-bot--row">
          <button type="button" className="aim-cta" onClick={props.onAgain}><b aria-hidden="true"><Icon name="play" small /></b>다시 듣기</button>
          <button type="button" className="aim-ghost" onClick={props.onNew}>새 명상 시작</button>
          <button type="button" className="aim-ghost" onClick={props.onHome}>홈으로</button>
        </div>
      </div>
    </>
  );
}
