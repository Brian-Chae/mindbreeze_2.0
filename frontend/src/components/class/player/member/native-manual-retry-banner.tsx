// SDD-347 — 네이티브 자동 재시도 한도 도달 시: 측정을 멈췄다는 안내와 [다시 시도] 버튼(웹 경로로 내려가지 않는다)
// FIX: 클래스 화면 톤(글래스 카드·알약 버튼)으로 통일 — 스타일은 native/mb-dialog.css.
import '../../../native/mb-dialog.css';
import { NATIVE_MANUAL_RETRY_GUIDE } from '../../../../lib/native-measurement/device-status';

export function NativeManualRetryBanner({ visible, onRetry }: { visible: boolean; onRetry: () => void }) {
  if (!visible) return null;
  return (
    <div role="alert" className="mb-retry-banner">
      <p>{NATIVE_MANUAL_RETRY_GUIDE}</p>
      <button type="button" onClick={onRetry} className="mb-dialog__btn mb-dialog__btn--primary">다시 시도</button>
    </div>
  );
}
