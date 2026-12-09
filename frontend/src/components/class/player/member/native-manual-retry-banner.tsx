// SDD-347 — 네이티브 자동 재시도 한도 도달 시: 측정을 멈췄다는 안내와 [다시 시도] 버튼(웹 경로로 내려가지 않는다)
import { NATIVE_MANUAL_RETRY_GUIDE } from '../../../../lib/native-measurement/device-status';

export function NativeManualRetryBanner({ visible, onRetry }: { visible: boolean; onRetry: () => void }) {
  if (!visible) return null;
  return (
    <div role="alert" className="fixed inset-x-3 top-3 z-50 rounded-xl bg-neutral-900/95 p-3 text-sm text-white shadow-lg">
      <p>{NATIVE_MANUAL_RETRY_GUIDE}</p>
      <button type="button" onClick={onRetry} className="mt-2 w-full rounded-lg bg-white py-2 font-semibold text-neutral-900">다시 시도</button>
    </div>
  );
}
