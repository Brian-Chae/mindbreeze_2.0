// [FIX] 리포트 시트 pull-to-dismiss 검증용 하네스(합성 데이터, 실서비스 코드 `UiV2ReportSheet` 그대로 마운트).
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { UiV2ReportSheet } from '../../src/components/ui-v2/ui-v2-report-sheet';

declare global { interface Window { __closed: number } }
window.__closed = 0;

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <div className="ui-v2" style={{ minHeight: '100dvh' }}>
      <button id="opener" type="button" onClick={() => setOpen(true)}>리포트 열기</button>
      {open && <UiV2ReportSheet reportId="synthetic-1" onClose={() => { window.__closed += 1; setOpen(false); }} />}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Harness />);
