// SDD-339 — AI 명상 화면 배치. 모바일 단열 / 태블릿(세로: 본문 + 하단 패널) / 데스크톱 2단(무대 + 오늘의 명상 패널) + 회원 셸(왼쪽 메뉴·하단 메뉴) 통합.
// 승인 시안: designs/ai-meditation-v2. 표현층만 담당하며 데이터는 props(AimSideInfo)로만 받는다.
import type { ReactNode } from 'react';
import { UiV2BottomNav } from '../../../components/ui-v2/ui-v2-bottom-nav';
import { UiV2MemberSidebar } from '../../../components/ui-v2/ui-v2-member-sidebar';
import { isAiEnabled } from '../../../lib/feature-flags';
import { useAgentStore } from '../../../stores/agent-store';
import { useChatStore } from '../../../stores/chatStore';
import { useNotificationStore } from '../../../stores/notificationStore';
import { useReportStore } from '../../../stores/reportStore';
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
  minutes?: 5 | 10;
  /** 명상 구성 6단계 중 현재(0~5), 모르면 undefined */
  stepIndex?: number;
  /** 재생 중 자막 */
  captions?: { prev?: string; current?: string; next?: string };
  /** 남은 무료 횟수 */
  freeLeft?: number | null;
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

function SidePanel({ stage, side }: { stage: AimStage; side: AimSideInfo }) {
  const { captions } = side;
  const showCaptions = stage === 'playing' && captions && (captions.prev || captions.current || captions.next);
  return (
    <aside className="aim-panel" aria-label="오늘의 명상" data-testid="aim-panel">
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
      {showCaptions && (
        <section className="aim-panel__cap" aria-hidden="true" data-testid="aim-panel-captions">
          <h3>지금 낭독</h3>
          {captions.prev && <p className="aim-cp">{captions.prev}</p>}
          {captions.current && <p className="aim-cc">{captions.current}</p>}
          {captions.next && <p className="aim-cn">{captions.next}</p>}
        </section>
      )}
      <footer>
        <h3>안전 안내</h3>
        <p>대화는 글로만 저장하고, 내 목소리 원본은 저장하지 않아요.</p>
      </footer>
    </aside>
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
  return (
    <div className="aim-shell h-full w-full md:grid md:grid-cols-[240px_1fr] flex flex-col" data-shell-variant="ui-v2" data-stage={stage}>
      <aside className="hidden md:flex bg-[#F5EDFC] border-r border-[#EFEFEF] flex-col">
        <UiV2MemberSidebar notificationBadge={unread} chatBadge={chatUnread + agentUnread} reportBadge={reportUnread} sessionBadge={sessionInvites.length} />
      </aside>
      <div className="ui-v2 aim-main">
        <header className="aim-head">
          <span className="aim-brand"><img src="/images/ai-meditation/logo-white.svg" alt="" /><strong>MIND BREEZE</strong><em>AI 대화형 맞춤 명상</em></span>
          {typeof free === 'number' && <span className="aim-free" data-testid="aim-free"><i aria-hidden="true" />무료 명상 {free}회 남음</span>}
        </header>
        <div className="aim-wrap" data-nav={nav ? 'on' : 'off'}>
          <article className="aim-stage" data-testid="aim-stage" data-stage={stage}>
            <div className="aim-inner">{children}</div>
          </article>
          <SidePanel stage={stage} side={side} />
        </div>
        {nav && <UiV2BottomNav />}
      </div>
    </div>
  );
}
