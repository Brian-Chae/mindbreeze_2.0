// SDD-343 — 내 명상 기록: 목록 불러오기·더 보기·삭제·다시 듣기 준비. 화면 전환(세션 설정·단계 이동)은 onReady 로 페이지에 맡긴다.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api/client';
import { deleteAiMed, getAiMedSession, listAiMedHistory, type AiMedHistoryItem, type AiMedSession } from '../../../lib/api/ai-meditation';
import { isReplayable } from '../../../lib/ai-meditation/history';
import type { HistoryView } from './history-ui';

const PAGE = 20;
export const DELETE_FAILED_TEXT = '삭제하지 못했어요. 잠시 뒤에 다시 시도해 주세요.';
export const REPLAY_FAILED_TEXT = '명상을 불러오지 못했어요. 잠시 뒤에 다시 시도해 주세요.';
const BUSY_TEXT = '진행 중인 명상은 지울 수 없어요.';

export interface AiMedHistoryApi {
  view: HistoryView;
  detail: AiMedHistoryItem | null;
  detailBusy: boolean;
  detailError: string | null;
  closeDetail: () => void;
  deleteDetail: () => void;
  replayDetail: () => void;
}

/** active: 시작 화면일 때만 목록을 (다시) 읽는다. onReady: 재생 가능한 세션을 받았을 때 호출(다시 듣기 화면으로 이동). */
export function useAiMedHistory(active: boolean, onReady: (session: AiMedSession) => void): AiMedHistoryApi {
  const [status, setStatus] = useState<HistoryView['status']>('loading');
  const [items, setItems] = useState<AiMedHistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [unplayable, setUnplayable] = useState<ReadonlySet<string>>(new Set());
  const [detail, setDetail] = useState<AiMedHistoryItem | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const mounted = useRef(true);
  const loading = useRef(false);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async (after?: string): Promise<void> => {
    if (loading.current) return;
    loading.current = true;
    if (!after) setStatus('loading');
    try {
      const page = await listAiMedHistory(PAGE, after);
      if (!mounted.current) return;
      setItems((prev) => (after ? [...prev, ...page.items.filter((n) => !prev.some((p) => p.id === n.id))] : page.items));
      setCursor(page.next_cursor);
      setStatus('ready');
    } catch {
      if (mounted.current) setStatus('error');
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => { if (active) void load(); }, [active, load]);

  const markBad = useCallback((id: string): void => { setUnplayable((prev) => new Set(prev).add(id)); }, []);

  const replay = useCallback(async (id: string): Promise<boolean> => {
    setBusyId(id);
    try {
      const s = await getAiMedSession(id);
      if (!mounted.current) return false;
      if (!isReplayable(s)) { markBad(id); return false; }
      readyRef.current(s);
      return true;
    } catch (e) {
      if (!mounted.current) return false;
      if (e instanceof ApiError && e.status === 404) setItems((prev) => prev.filter((i) => i.id !== id)); // 이미 지워진 기록
      else markBad(id);
      return false;
    } finally {
      if (mounted.current) setBusyId(null);
    }
  }, [markBad]);

  const view: HistoryView = {
    status, items, hasMore: cursor !== null, busyId, unplayable,
    onReplay: (id) => { void replay(id); },
    onOpen: (item) => { setDetail(item); setDetailError(null); },
    onRetry: () => { void load(); },
    onMore: () => { if (cursor) void load(cursor); },
  };

  const replayDetail = useCallback((): void => {
    if (!detail) return;
    setDetailBusy(true);
    void replay(detail.id).then((ok) => {
      if (!mounted.current) return;
      setDetailBusy(false);
      if (ok) setDetail(null); else setDetailError(REPLAY_FAILED_TEXT);
    });
  }, [detail, replay]);

  const deleteDetail = useCallback((): void => {
    if (!detail) return;
    const target = detail;
    setDetailBusy(true);
    setDetailError(null);
    void deleteAiMed(target.id).then(() => true, (e: unknown) => {
      if (e instanceof ApiError && e.status === 404) return true; // 이미 없음 = 지워진 것
      if (mounted.current) setDetailError(e instanceof ApiError && e.status === 409 ? BUSY_TEXT : DELETE_FAILED_TEXT);
      return false;
    }).then((ok) => {
      if (!mounted.current) return;
      setDetailBusy(false);
      if (!ok) return;
      setItems((prev) => prev.filter((i) => i.id !== target.id));
      setDetail(null);
    });
  }, [detail]);

  return {
    view, detail, detailBusy, detailError,
    closeDetail: () => { if (!detailBusy) setDetail(null); },
    deleteDetail, replayDetail,
  };
}
