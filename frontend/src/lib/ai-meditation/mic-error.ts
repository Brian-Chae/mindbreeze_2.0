// 마이크 실패 분류·안내 문구·기록용 이름. 장치 라벨·ID·예외 메시지는 다루지 않는다.
export type MicErrorKind = 'unsupported' | 'denied' | 'notfound' | 'busy' | 'failed';

const KIND_BY_NAME: Readonly<Record<string, MicErrorKind>> = {
  NotAllowedError: 'denied', SecurityError: 'denied', PermissionDeniedError: 'denied',
  NotFoundError: 'notfound', DevicesNotFoundError: 'notfound',
  NotReadableError: 'busy', TrackStartError: 'busy',
};

export const MIC_FAIL_NOTICE: Readonly<Record<MicErrorKind, string>> = {
  denied: '마이크가 차단되어 있어요. 브라우저나 기기 설정에서 마이크를 허용한 뒤 다시 시도해 주세요.',
  notfound: '마이크를 찾지 못했어요. 마이크나 이어폰을 연결한 뒤 다시 시도해 주세요.',
  busy: '다른 앱이 마이크를 쓰고 있을 수 있어요. 통화·녹음 앱을 끄고 다시 시도해 주세요.',
  unsupported: '이 브라우저에서는 마이크를 쓸 수 없어요. Chrome이나 Edge에서 열거나 글로 해 주세요.',
  failed: '마이크를 열지 못했어요. 잠시 뒤에 다시 시도해 주세요.',
};

export function micKindOf(domName: string): MicErrorKind {
  return KIND_BY_NAME[domName] ?? 'failed';
}

/** 로그에 남길 오류 이름. MicError 는 보존해 둔 DOMException 이름을 쓴다. */
export function micErrorName(error: unknown): string {
  const e = error as { domName?: unknown; name?: unknown } | null | undefined;
  const name = e?.domName || e?.name;
  return typeof name === 'string' && /^[A-Za-z]{1,40}$/.test(name) ? name : 'Unknown';
}

export function micErrorKind(error: unknown): MicErrorKind {
  const kind = (error as { kind?: unknown } | null | undefined)?.kind;
  return typeof kind === 'string' && kind in MIC_FAIL_NOTICE ? (kind as MicErrorKind) : micKindOf(micErrorName(error));
}
