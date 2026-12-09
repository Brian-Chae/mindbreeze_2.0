// SDD-339 — AI 명상 화면 배치(구조 v3). 한 화면에 무대 하나: 데스크톱·태블릿 가로는 무대 + 오늘의 명상 패널(재생 중에도 유지),
// 태블릿 세로·모바일은 패널 대신 상단 '명상 구성' 버튼 → 시트. 태블릿 가로는 왼쪽 메뉴를 72px 아이콘 레일로 줄인다.
// 승인 시안: ~/.hermes/share/aim-layout-v3. 표현층만 담당하며 데이터는 props(AimSideInfo)로만 받는다.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { UiV2BottomNav } from '../../../components/ui-v2/ui-v2-bottom-nav';
import { UiV2MemberSidebar } from '../../../components/ui-v2/ui-v2-member-sidebar';
import { isAiEnabled } from '../../../lib/feature-flags';
import { useAgentStore } from '../../../stores/agent-store';
import { useChatStore } from '../../../stores/chatStore';
import { useNotificationStore } from '../../../stores/notificationStore';
import { useReportStore } from '../../../stores/reportStore';
import { HistoryPanelBody, type HistoryView } from './history-ui';
import { Icon } from './icons';
import '../../../styles/ui-v2.css';
import '../../../styles/ui-v2-elevation.css';
import '../../../styles/ui-v2-brand.css';
import '../../../styles/ui-v2-pc.css';
import '../../../styles/ui-v2-mid.css';

export type AimStage =
  | 'start' | 'consent' | 'voice' | 'text' | 'transition' | 'preparing'
  | 'playing' | 'failed' | 'done' | 'crisis' | 'limit' | 'error';

export interface AimSideInfo {
  /** 오늘 이야기 태그(없으면 빈 배열) */
  tags: string[];
  title?: string;
  minutes?: number;
  /** 명상 구성 6단계 중 현재(0~5), 모르면 undefined */
  stepIndex?: number;
  /** 재생 중 자막(본문 무대에서만 보이고 패널에는 중복 표시하지 않는다) */
  captions?: { prev?: string; current?: string; next?: string };
  /** 남은 무료 횟수 */
  freeLeft?: number | null;
  /** SDD-343: 시작 화면에서 '명상 구성' 대신 보이는 내 명상 기록(없으면 기존 패널) */
  history?: HistoryView;
}

export interface AimLayoutProps { stage: AimStage; side: AimSideInfo; children: ReactNode }

/** 명상 구성 6단계(시안). */
// eslint-disable-next-line react-refresh/only-export-components -- 시험에서 구성 단계를 직접 검증
export const AIM_STEPS = ['도입', '호흡 안정', '몸의 감각 살피기', '돌아오기', '짧은 마무리', '일상으로 돌아오기'] as const;

/** 하단 메뉴가 입력·재생 조작을 가리는 몰입 단계. 이 단계에서는 모바일 하단 메뉴를 숨긴다. */
const IMMERSIVE: readonly AimStage[] = ['consent', 'voice', 'text', 'transition', 'playing'];
/** 아직 이야기가 모이기 전이라 태그 대신 안내 문장을 보이는 단계. */
const NO_TAG_STAGES: readonly AimStage[] = ['start', 'consent', 'crisis', 'limit', 'error'];

function stepState(stage: AimStage, index: number, stepIndex: number | undefined): 'done' | 'active' | 'todo' {
  if (stage === 'done') return 'done';
  const current = stepIndex ?? (stage === 'playing' || stage === 'failed' ? 0 : undefined);
  if (current === undefined) return 'todo';
  if (index < current) return 'done';
  return index === current ? 'active' : 'todo';
}

/** 오늘의 명상 내용(패널·구성 시트 공용). */
function PanelBody({ stage, side, withFree }: { stage: AimStage; side: AimSideInfo; withFree?: boolean }) {
  return (
    <>
      <div className="aim-panel__head">
        <h2>오늘의 명상</h2>
        <span aria-hidden="true"><Icon name="shield" /></span>
      </div>
      <section>
        <h3>오늘 이야기</h3>
        {NO_TAG_STAGES.includes(stage) || side.tags.length === 0
          ? <p className="aim-panel__hint">대화에서 나눈 이야기가 여기에 모여요.</p>
          : <div className="aim-tags">{side.tags.map((t) => <span key={t} className="aim-tag">{t}</span>)}</div>}
        {side.title && <p className="aim-panel__title">{side.title}{side.minutes ? ` · ${side.minutes}분` : ''}</p>}
      </section>
      <section>
        <h3>명상 구성</h3>
        <ol className="aim-steps">
          {AIM_STEPS.map((label, i) => {
            const state = stepState(stage, i, side.stepIndex);
            return (
              <li key={label} data-state={state} aria-current={state === 'active' ? 'step' : undefined}>
                <span className="aim-step" aria-hidden="true">{state === 'done' ? '✓' : i + 1}</span>{label}
              </li>
            );
          })}
        </ol>
      </section>
      <footer>
        {withFree && typeof side.freeLeft === 'number' && <p className="aim-panel__free"><i aria-hidden="true" />무료 명상 {side.freeLeft}회 남음</p>}
        <h3>안전 안내</h3>
        <p>대화는 글로만 저장하고, 내 목소리 원본은 저장하지 않아요.</p>
      </footer>
    </>
  );
}

/** SDD-343: 시작 화면(동의 포함)에서만 내 명상 기록을 보인다. 만드는 중·재생 중에는 기존 '명상 구성'. */
function showsHistory(stage: AimStage, side: AimSideInfo): side is AimSideInfo & { history: HistoryView } {
  return (stage === 'start' || stage === 'consent') && Boolean(side.history);
}

function SidePanel({ stage, side }: { stage: AimStage; side: AimSideInfo }) {
  if (showsHistory(stage, side)) {
    return (
      <aside className="aim-panel aim-panel--history" aria-label="내 명상 기록" data-testid="aim-panel">
        <HistoryPanelBody view={side.history} freeLeft={side.freeLeft} />
      </aside>
    );
  }
  return (
    <aside className="aim-panel" aria-label="오늘의 명상" data-testid="aim-panel">
      <PanelBody stage={stage} side={side} />
    </aside>
  );
}

/** 태블릿 세로·모바일: 패널 대신 아래에서 올라오는 '명상 구성' 시트. Esc·바깥 누르기·닫기로 닫고 포커스를 가둔다. */
function ConfigSheet({ stage, side, onClose }: { stage: AimStage; side: AimSideInfo; onClose: () => void }) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    return () => { if (opener && opener.isConnected) opener.focus(); };
  }, []);
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
    if (e.key !== 'Tab') return;
    const items = Array.from(sheetRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? []);
    if (items.length === 0) { e.preventDefault(); return; }
    const first = items[0]; const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  return (
    <div className="aim-cfg-bg" role="dialog" aria-modal="true" aria-label={showsHistory(stage, side) ? '내 명상 기록' : '명상 구성'} data-testid="aim-config-sheet"
      onKeyDown={onKeyDown} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="aim-cfg" ref={sheetRef}>
        <button type="button" className="aim-cfg__close" ref={closeRef} onClick={onClose}>닫기</button>
        {showsHistory(stage, side) ? <HistoryPanelBody view={side.history} freeLeft={side.freeLeft} /> : <PanelBody stage={stage} side={side} withFree />}
      </div>
    </div>
  );
}

export function AimLayout({ stage, side, children }: AimLayoutProps) {
  const chatUnread = useChatStore((s) => s.rooms.reduce((sum, r) => sum + (r.unread_count ?? 0), 0));
  const agentUnread = useAgentStore((s) => (isAiEnabled() ? s.unread : 0));
  const reportUnread = useReportStore((s) => s.unread);
  const unread = useNotificationStore((s) => s.unread);
  const sessionInvites = useNotificationStore((s) => s.sessionInvites);
  const nav = !IMMERSIVE.includes(stage);
  const free = side.freeLeft;
  const [sheetOpen, setSheetOpen] = useState(false);
  return (
    <div className="aim-shell h-full w-full flex flex-col" data-shell-variant="ui-v2" data-stage={stage}>
      <aside className="hidden md:flex bg-[#F5EDFC] border-r border-[#EFEFEF] flex-col">
        <UiV2MemberSidebar notificationBadge={unread} chatBadge={chatUnread + agentUnread} reportBadge={reportUnread} sessionBadge={sessionInvites.length} />
      </aside>
      <div className="ui-v2 aim-main">
        <header className="aim-head">
          <span className="aim-brand"><img src="/images/ai-meditation/logo-white.svg" alt="" /><strong>MIND BREEZE</strong><em>AI 대화형 맞춤 명상</em></span>
          {typeof free === 'number' && <span className="aim-free" data-testid="aim-free"><i aria-hidden="true" />무료 명상 {free}회 남음</span>}
          <button type="button" className="aim-cfg-btn" aria-haspopup="dialog" aria-expanded={sheetOpen} onClick={() => setSheetOpen(true)}>{showsHistory(stage, side) ? '내 명상 기록' : '명상 구성'}</button>
        </header>
        <div className="aim-wrap" data-nav={nav ? 'on' : 'off'}>
          <article className="aim-stage" data-testid="aim-stage" data-stage={stage}>
            <div className="aim-inner">{children}</div>
          </article>
          <SidePanel stage={stage} side={side} />
        </div>
        {nav && <UiV2BottomNav />}
        {sheetOpen && <ConfigSheet stage={stage} side={side} onClose={() => setSheetOpen(false)} />}
      </div>
    </div>
  );
}
