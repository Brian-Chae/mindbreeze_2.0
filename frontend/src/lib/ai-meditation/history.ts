// SDD-343 — 내 명상 기록 표시용 순수 함수(날짜 표기·변화량 한 줄·재생 가능 판정). 점수·종합점수는 만들지 않는다.
import type { AiMedHistoryItem, AiMedSession } from '../api/ai-meditation';

export const HISTORY_PANEL_LIMIT = 5;
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;

export type Daypart = '아침' | '낮' | '저녁' | '밤';

export function daypartOf(hour: number): Daypart {
  if (hour >= 5 && hour < 11) return '아침';
  if (hour >= 11 && hour < 17) return '낮';
  if (hour >= 17 && hour < 21) return '저녁';
  return '밤';
}

/** "12/7 (일) 저녁" — 기기 시간대 기준. */
export function formatHistoryWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}/${d.getDate()} (${WEEKDAYS[d.getDay()]}) ${daypartOf(d.getHours())}`;
}

/**
 * 이번 달 기록이 3개 이상일 때만 서사 한 줄: "이번 달 4번 · 평균 7분. 저녁에 자주 찾았어요."
 * 가장 많은 시간대가 2번 이상일 때만 시간대 문장을 붙인다. 숫자 점수는 쓰지 않는다.
 */
export function historyNarrative(items: readonly AiMedHistoryItem[], now: Date = new Date()): string | null {
  const month = items.filter((i) => {
    const d = new Date(i.started_at);
    return !Number.isNaN(d.getTime()) && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  });
  if (month.length < 3) return null;
  const avg = Math.round(month.reduce((sum, i) => sum + i.minutes, 0) / month.length);
  const counts = new Map<Daypart, number>();
  for (const i of month) {
    const part = daypartOf(new Date(i.started_at).getHours());
    counts.set(part, (counts.get(part) ?? 0) + 1);
  }
  const [top, topN] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return `이번 달 ${month.length}번 · 평균 ${avg}분.${topN >= 2 ? ` ${top}에 자주 찾았어요.` : ''}`;
}

/** 모든 구간에 서명된 오디오 URL 이 있어야 다시 들을 수 있다. */
export function isReplayable(session: Pick<AiMedSession, 'segments'>): boolean {
  return session.segments.length > 0 && session.segments.every((s) => Boolean(s.audio_url));
}
