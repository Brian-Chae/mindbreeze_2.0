// SDD-052 — 메일 토큰 기반 리포트 열람 (로그인 불필요)
// 상담사 ReportDetailPage와 동일한 커버 + NarrativeSections 서사 디자인

import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import NarrativeSections from '../../components/reports/NarrativeSections';
import ReportCoverSection from '../../components/reports/ReportCoverSection';
import MemberReportViewer from '../../components/reports/MemberReportViewer';
import { extractMemberReport } from '../../lib/api/member-report';
import { buildReportSessionInfo } from '../../lib/report/session-info';
import SubjectiveCheckinCard from '../../components/reports/SubjectiveCheckinCard';
import { downloadReportPdf } from '../../lib/report/print-report';
import { ApiError } from '../../lib/api/client';
import { parseSubjectiveState } from '../../lib/api/checkin';
import {
  adaptReportContent,
  getReportView,
  relaxationTrendFromTimeline,
  type ReportDto,
} from '../../lib/api/reports';

function tokenErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401 || err.status === 403) {
      return '링크가 만료되었거나 유효하지 않습니다. 메일의 최신 링크를 확인해 주세요.';
    }
    if (err.status === 404) {
      return '리포트를 찾을 수 없습니다.';
    }
    return err.message;
  }
  return err instanceof Error ? err.message : '리포트를 불러오지 못했습니다.';
}

export default function ReportViewPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token')?.trim() ?? '';

  const [report, setReport] = useState<ReportDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      await downloadReportPdf({ token });
    } catch (err) {
      setDownloadError(tokenErrorMessage(err));
    } finally {
      setDownloading(false);
    }
  };

  useEffect(() => {
    if (!token) {
      setError('유효한 리포트 링크가 아닙니다. 메일에서 다시 열어 주세요.');
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    getReportView(token)
      .then((r) => {
        if (!cancelled) setReport(r);
      })
      .catch((e) => {
        if (!cancelled) setError(tokenErrorMessage(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAFAFA] flex items-center justify-center p-6 mobile:p-4">
        <div className="text-center">
          <div className="inline-block w-8 h-8 border-2 border-[#5F0080] border-t-transparent rounded-full animate-spin mb-3" />
          <p className="text-[#6F6F6F] text-sm mobile:text-mb-body">리포트를 불러오는 중...</p>
        </div>
      </div>
    );
  }

  if (error || !report) {
    return (
      <div className="min-h-screen bg-[#FAFAFA] flex items-center justify-center p-6 mobile:p-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-[#EFEFEF] p-8 mobile:p-4 text-center">
          <p className="text-[12px] mobile:text-mb-caption font-bold tracking-[1.5px] text-[#5F0080] mb-4">
            MIND BREEZE
          </p>
          <div className="w-14 h-14 mx-auto mb-4 rounded-full bg-[#F5EDFC] flex items-center justify-center">
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#5F0080"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          </div>
          <h1 className="mobile:text-mb-title mobile:[overflow-wrap:anywhere] text-[18px] font-bold text-[#1F1F1F] mb-2">
            리포트를 열 수 없습니다
          </h1>
          <p className="text-[15px] mobile:text-mb-body text-[#6F6F6F] leading-relaxed" role="alert">
            {error ?? '리포트 데이터가 없습니다.'}
          </p>
        </div>
      </div>
    );
  }

  const adapted = adaptReportContent(report.content, report.type);
  const { displayNarrative } = adapted;
  // SDD-096 — 셀프 체크인(주관 상태) + EEG 두뇌휴식도 병기 (미착용이면 주관 값만)
  const subjective = parseSubjectiveState(report.subjective_state);
  const relaxationScore = adapted.eeg?.metrics?.relaxation_score ?? null;
  const relaxationTrend = relaxationTrendFromTimeline(adapted.eeg_timeline);
  const eegMeasured = adapted.showEegSection && adapted.eeg?.status !== 'not_measured';

  return (
    <div className="min-h-screen bg-[#FAFAFA]">
      <header className="border-b border-[#EFEFEF] bg-white">
        <div className="max-w-4xl mx-auto px-5 py-4 flex items-center gap-2">
          <span className="text-[13px] mobile:text-mb-caption font-extrabold tracking-wide text-[#5F0080]">
            MIND BREEZE
          </span>
          <span className="text-[12px] mobile:text-mb-caption text-[#9B9B9B]">· 몸·마음 리포트</span>
        </div>
      </header>

      <main className={`${report.type === 'client' && extractMemberReport(report.content) ? 'max-w-[1200px]' : 'max-w-4xl'} mx-auto px-5 py-8 space-y-6`}>
        <div className="flex justify-end">
          <button type="button" onClick={handleDownload} disabled={downloading} aria-busy={downloading}
            className="mobile:min-h-11 mobile:min-w-11 inline-flex items-center min-h-[44px] border border-[#E8D9F5] bg-white text-[#5F0080] font-medium px-5 py-2.5 rounded-xl disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#5F0080]">
            {downloading ? 'PDF 준비 중...' : 'PDF 다운로드'}
          </button>
        </div>
        {downloadError && <p role="alert" className="text-sm mobile:text-mb-body text-red-600">{downloadError}</p>}
        {report.type === 'client' ? (
          // 회원용은 앱의 회원 화면과 같은 본문 컴포넌트를 쓴다.
          <MemberReportViewer report={report} />
        ) : (
          <>
            <ReportCoverSection report={report} adapted={adapted} />
            {displayNarrative && (
              <NarrativeSections narrative={displayNarrative} showCover={false} session={buildReportSessionInfo(report, adapted)} />
            )}
            {subjective && (
              <SubjectiveCheckinCard
                subjective={subjective}
                relaxationScore={relaxationScore}
                relaxationTrend={relaxationTrend}
                eegMeasured={eegMeasured}
              />
            )}
          </>
        )}
        <p className="text-center text-[12px] mobile:text-mb-caption text-[#9B9B9B] pb-8">
          본 리포트는 의료 진단이 아닌 두뇌건강 관리 목적의 참고 자료입니다.
        </p>
      </main>
    </div>
  );
}
