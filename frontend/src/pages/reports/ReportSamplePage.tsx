import { lazy, Suspense, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import AppShell from '../../components/layout/AppShell';
import '../../components/reports/narrative-sections.css';

const GuideSample = lazy(() => import('../../components/reports/report-guide-sample'));

export function SampleReportContent() {
  return <Suspense fallback={<p role="status">샘플을 여는 중…</p>}><GuideSample /></Suspense>;
}

/** native dialog가 배경 비활성화·포커스 제한·Escape 닫기를 담당한다. */
export function ReportSampleModal({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    dialog?.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      dialog?.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, []);
  return createPortal(
    <dialog ref={dialogRef} className="report-sample-modal" aria-labelledby="sample-report-title" onCancel={onClose}>
      <div className="report-sample-toolbar">
        <h2 id="sample-report-title"><span className="rounded-full bg-purple-100 px-2 py-1 text-sm text-purple-800">샘플</span> 회원 리포트 · {['local-sample', 'dev'].includes(import.meta.env.MODE) ? '실측 기록' : '가상 기록'}</h2>
        <button type="button" onClick={onClose} autoFocus aria-label="샘플 리포트 닫기">닫기 <span aria-hidden="true">×</span></button>
      </div>
      <div className="report-sample-scroll"><SampleReportContent /></div>
    </dialog>, document.body,
  );
}

export default function ReportSamplePage() {
  return (
    <AppShell
      title="샘플 리포트"
      sub="BODY · MIND SAMPLE"
      rightSlot={
        <Link
          to="/reports"
          className="inline-flex min-h-[44px] items-center text-[13px] mobile:text-mb-label font-semibold text-[#5F0080] hover:underline"
        >
          목록으로
        </Link>
      }
    >
      <div className="max-w-[1160px] mx-auto space-y-6">
        {/* 샘플 배지 */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center px-3 py-1 rounded-full text-[12px] mobile:text-mb-caption font-bold bg-[#F5EDFC] text-[#5F0080] border border-[#E8D9F5]">
            샘플 리포트
          </span>
          <span className="text-[12px] mobile:text-mb-caption text-[#6F6F6F]">
            몸돌봄 · {['local-sample', 'dev'].includes(import.meta.env.MODE) ? '실측 기록' : '가상 기록'}
          </span>
        </div>

        <SampleReportContent />
      </div>
    </AppShell>
  );
}
