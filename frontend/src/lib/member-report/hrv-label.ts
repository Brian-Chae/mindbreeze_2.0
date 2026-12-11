/** 저장된 제목이 없는 경우에만 실제 지표 키로 표시명을 복원한다. */
export function hrvLabel(key: 'rmssd' | 'sdnn'): string {
  return `심박 변이도(${key.toUpperCase()})`;
}
