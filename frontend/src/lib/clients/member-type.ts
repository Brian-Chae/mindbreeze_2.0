import type { MemberType } from '../api/clients';

// 기관관리자 회원 목록의 회원/비회원 라벨 (비전문가용 문구)
export const MEMBER_TYPE_LABEL: Record<MemberType, string> = { member: '회원', non_member: '비회원' };
export const MEMBER_TYPE_HELP: Record<MemberType, string> = {
  member: '기관 클래스 또는 기관 상담에 등록된 회원',
  non_member: '기관 코치와 연결만 되어 있고 기관에는 아직 등록되지 않은 사람',
};

/** SDD-337 — 기관 회원 목록의 임시 회원 표시 */
export const TEMP_MEMBER_LABEL = '비회원(임시)';

/** 보관 기간 열: 임시는 만료일까지 남은 일수, 정식은 상시 */
export function retentionLabel(kind: string | null | undefined, expiresAt: string | null | undefined, now: Date = new Date()): string {
  if (kind !== 'temp') return '상시';
  if (!expiresAt) return '참여 후 30일';
  const days = Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / 86_400_000);
  return days <= 0 ? '곧 삭제' : `${days}일 남음`;
}
