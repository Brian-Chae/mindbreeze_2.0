import { useState, type ReactNode } from 'react';
import { isNativeApp } from '../../lib/native/platform';
import { openAppSettings } from '../../lib/native/app-settings';
import { permissionGuideText, type PermissionGuideKind } from './permission-guide-text';
import './mb-dialog.css';
interface PermissionGuideProps {
  kind: PermissionGuideKind;
  /** SDD-303: 설명은 화면에 직접 두고 시트 없이 버튼 1탭으로 곧바로 계속한다(OS 권한은 이 탭의 제스처에서 요청) */
  inline?: boolean;
  onContinue: () => void;
  children: (request: () => void) => ReactNode;
}
/**
 * 기능을 선택한 뒤 안내하고, 확인 전에는 OS 권한을 요청하지 않는다. inline 이면 설명을 호출부가 화면에 두고 시트를 거치지 않는다.
 * FIX: 클래스 화면 톤으로 통일, 앱에서는 [설정 열기] 보조 버튼으로 OS 설정 화면(iOS 앱 설정 / Android 앱 정보)에 바로 간다.
 * 이 안내는 권한 요청 전이라 거부 여부를 알 수 없다 — iOS 는 한 번 거부하면 OS 창이 다시 뜨지 않으므로 앱에서는 항상 보조로 둔다(웹·구버전 앱 제외).
 */
export function PermissionGuide({ kind, inline = false, onContinue, children }: PermissionGuideProps) {
  const [open, setOpen] = useState(false);
  const text = permissionGuideText(kind);
  if (inline) return <>{children(onContinue)}</>;
  return <>
    {children(() => setOpen(true))}
    {open && <div role="dialog" aria-modal="true" aria-label="권한 사용 안내" className="mb-dialog-scrim">
      <div className="mb-dialog">
        <h2 className="mb-dialog__title">권한 사용 안내</h2>
        <p className="mb-dialog__text">{text}</p>
        <div className="mb-dialog__actions">
          <button type="button" className="mb-dialog__btn mb-dialog__btn--primary" onClick={() => { setOpen(false); onContinue(); }}>확인하고 계속</button>
          <button type="button" className="mb-dialog__btn" onClick={() => setOpen(false)}>나중에</button>
          {isNativeApp() && <button type="button" data-testid="perm-guide-open-settings" className="mb-dialog__btn mb-dialog__btn--link" onClick={() => { void openAppSettings(); }}>설정 열기</button>}
        </div>
      </div>
    </div>}
  </>;
}
