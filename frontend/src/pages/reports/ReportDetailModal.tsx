// 리포트 상세 팝업 모달 — SDD-064
// ESC / 오버레이 클릭 / 닫기 버튼으로 닫힘. 모바일 전체 · 데스크톱 큰 모달.

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ReportGuide } from '../../components/reports/report-guide';
import ReportDetailView from '../../components/reports/ReportDetailView';
import { getReport, type ReportDto } from '../../lib/api/reports';
import '../../components/reports/narrative-sections.css';

interface ReportDetailModalProps {
  reportId: string;
  onClose: () => void;
  /** 승인·코멘트 저장 등으로 리포트가 갱신될 때 목록에 전파 */
  onReportChange?: (report: ReportDto) => void;
}

export function ReportDetailModal({ reportId, onClose, onReportChange }: ReportDetailModalProps) {
  const [actionContainer, setActionContainer] = useState<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [report, setReport] = useState<ReportDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setReport(null);
    getReport(reportId)
      .then((r) => {
        if (!cancelled) setReport(r);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : '리포트 조회 실패');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reportId]);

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

  const title =
    (report?.content?.headline as string | undefined) ||
    report?.session_title ||
    '리포트 상세';

  return createPortal(
    <dialog
      ref={dialogRef}
      className="report-sample-modal"
      aria-labelledby="report-detail-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="report-sample-toolbar">
        <h2 id="report-detail-modal-title" className="mobile:[overflow-wrap:anywhere] truncate">
          {title}
        </h2>
        <button type="button" onClick={onClose} autoFocus aria-label="리포트 닫기">
          닫기 <span aria-hidden="true">×</span>
        </button>
      </div>
      <div className="report-sample-scroll">
        {loading && (
          <div className="p-8 mobile:p-4 text-[#6F6F6F] text-sm mobile:text-mb-body" role="status">
            불러오는 중...
          </div>
        )}
        {!loading && error && !report && (
          <div className="p-6 mobile:p-4 space-y-4">
            <div className="p-3 rounded-xl bg-red-50 text-red-700 text-sm mobile:text-mb-body">{error}</div>
            <button
              type="button"
              onClick={onClose}
              className="mobile:min-h-11 mobile:min-w-11 mb-btn mb-btn-secondary text-[15px] mobile:text-mb-label px-5 py-2.5 rounded-xl"
            >
              닫기
            </button>
          </div>
        )}
        {!loading && report && (
          <div className="px-4 py-5 sm:px-6 md:px-8">
            <ReportGuide audience="coach" />
            <ReportDetailView
              report={report}
              onReportChange={(next) => {
                setReport(next);
                onReportChange?.(next);
              }}
              error={error}
              actionContainer={actionContainer}
            />
          </div>
        )}
      </div>
      <div ref={setActionContainer} className={report && !loading ? "shrink-0 border-t border-[#E8D9F5] bg-white px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6" : "hidden"} />
    </dialog>,
    document.body,
  );
}
