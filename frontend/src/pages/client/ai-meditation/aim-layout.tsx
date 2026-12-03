// SDD-339 — AI 명상 화면 배치(모바일 단열 / 태블릿 / 데스크톱 2단) + 회원 셸 통합. (스텁: W-UI 가 구현)
import type { ReactNode } from 'react';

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

export function AimLayout(props: AimLayoutProps) {
  return <div className="aim-layout" data-stage={props.stage}>{props.children}</div>;
}
