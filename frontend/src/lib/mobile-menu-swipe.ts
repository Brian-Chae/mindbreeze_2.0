import { isCounselingEnabled } from './feature-flags';
import type { UserRole } from './api/auth';
import { isAiMeditationEnabled } from './ai-meditation/flag';

export interface MobileMenuTab { to: string; label: string; icon: 'home' | 'calendar' | 'users' | 'report' | 'message' | 'settings' | 'sparkle' }
export interface SwipeSample { x: number; time: number }

/** 실제 pill과 제스처가 공유하는 메뉴 순서. 설정까지 다섯 탭(AI 명상 플래그가 켜지면 여섯 탭)을 같은 순서로 이동한다. */
export function getMobileMenuTabs(role: UserRole | null | undefined, counseling = isCounselingEnabled()): MobileMenuTab[] {
  // SDD-339: 'AI 명상'은 정식 메뉴(플래그가 켜진 경우만). 순서: 홈 · 내 클래스 · AI 명상 · 대화/상담 · 리포트 · 설정
  if (role === 'client') return [
    { to: '/app', label: '홈', icon: 'home' },
    { to: '/app/classes', label: '내 클래스', icon: 'calendar' },
    ...(isAiMeditationEnabled() ? [{ to: '/app/ai', label: 'AI 명상', icon: 'sparkle' as const }] : []),
    counseling ? { to: '/app/counseling', label: '상담', icon: 'users' } : { to: '/app/chat', label: '대화', icon: 'message' },
    { to: '/app/reports', label: '리포트', icon: 'report' },
    { to: '/app/profile', label: '설정', icon: 'settings' },
  ];
  if (role !== 'counselor' && role !== 'org_admin') return [];
  return [
    { to: role === 'org_admin' ? '/dashboard/org' : '/dashboard', label: '홈', icon: 'home' },
    { to: '/classes', label: '클래스', icon: 'calendar' },
    counseling ? { to: '/counseling', label: '상담', icon: 'users' } : { to: '/reports', label: '리포트', icon: 'report' },
    { to: '/chat', label: '대화', icon: 'message' },
    { to: '/settings', label: '설정', icon: 'settings' },
  ];
}
export function getSwipeRootIndex(path: string, tabs: MobileMenuTab[]): number {
  return tabs.findIndex(tab => tab.to === (path.replace(/\/+$/, '') || '/'));
}
export function getSwipeAxis(dx: number, dy: number, elapsed: number): 'pending' | 'horizontal' | 'cancel' {
  if (elapsed > 500) return 'cancel';
  if (Math.hypot(dx, dy) < 12) return 'pending';
  return Math.abs(dx) >= Math.abs(dy) * 1.5 ? 'horizontal' : 'cancel';
}
export function shouldCommitSwipe(dx: number, width: number, samples: SwipeSample[]): boolean {
  if (Math.abs(dx) >= Math.max(64, width * 0.2)) return true;
  if (Math.abs(dx) < 40 || samples.length < 2) return false;
  const last = samples[samples.length - 1];
  const first = samples.find(sample => last.time - sample.time <= 80 && last.time - sample.time >= 16);
  if (!first) return false;
  const velocity = (last.x - first.x) / (last.time - first.time);
  return Math.sign(velocity) === Math.sign(dx) && Math.abs(velocity) >= 0.5;
}
/** 메뉴 끝에서 이어서 넘기면 반대쪽 끝으로 순환한다(설정 → 홈, 홈 → 설정). */
export function getSwipeTargetIndex(index: number, dx: number, length: number): number {
  if (length < 2 || index < 0) return -1;
  return (index + (dx < 0 ? 1 : -1) + length) % length;
}
export function resistSwipe(dx: number): number { return Math.sign(dx) * Math.min(32, Math.abs(dx) * 0.22); }
