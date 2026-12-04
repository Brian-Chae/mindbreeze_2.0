// SDD-339 F4 — 구간 음원 로더. presigned URL 을 fetch(cors, no-store) → Blob → Object URL 로 바꿔 재생한다.
// 공유 미디어 캐시·crossOrigin 미디어 경로에 의존하지 않으므로 '캐시에 CORS 없는 응답이 남아 재생 실패'가 생기지 않는다.

export type LoadFailReason = 'http' | 'media' | 'network';

export class LoadError extends Error {
  readonly reason: LoadFailReason;
  constructor(reason: LoadFailReason, message: string) {
    super(message);
    this.name = 'LoadError';
    this.reason = reason;
  }
}

/** 테스트에서 바꿔 끼우는 입출력 표면. */
export interface LoaderIO {
  fetchBlob(url: string, signal: AbortSignal): Promise<Blob>;
  createUrl(blob: Blob): string;
  revokeUrl(url: string): void;
  /** Object URL 이 실제로 디코딩 가능한지(canplay) 확인. 실패면 reject. */
  probe?(objectUrl: string): Promise<void>;
}

const PROBE_TIMEOUT_MS = 4000;

export const defaultLoaderIO: LoaderIO = {
  async fetchBlob(url, signal) {
    let res: Response;
    try {
      res = await fetch(url, { mode: 'cors', cache: 'no-store', signal });
    } catch (e) {
      if ((e as { name?: string } | null)?.name === 'AbortError') throw e;
      throw new LoadError('network', 'fetch failed');
    }
    if (!res.ok) throw new LoadError('http', `HTTP ${res.status}`);
    const blob = await res.blob();
    if (blob.size === 0) throw new LoadError('media', 'empty blob');
    return blob;
  },
  createUrl: (blob) => URL.createObjectURL(blob),
  revokeUrl: (url) => { try { URL.revokeObjectURL(url); } catch { /* 무시 */ } },
  probe(objectUrl) {
    return new Promise<void>((resolve, reject) => {
      const a = new Audio();
      let done = false;
      const finish = (err?: LoadError): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        a.onerror = null; a.oncanplay = null; a.onloadedmetadata = null;
        try { a.removeAttribute('src'); a.load(); } catch { /* 무시 */ }
        if (err) reject(err); else resolve();
      };
      // iOS Safari 는 사용자 조작 전에는 canplay 를 내지 않는다 → 오류가 없으면 시간 초과도 통과로 본다.
      const timer = setTimeout(() => finish(), PROBE_TIMEOUT_MS);
      a.preload = 'auto';
      a.oncanplay = () => finish();
      a.onloadedmetadata = () => finish();
      a.onerror = () => finish(new LoadError('media', 'decode failed'));
      a.src = objectUrl;
    });
  },
};

interface Entry { url: string; promise: Promise<string>; objectUrl: string | null }

export class SegmentLoader {
  private readonly cache = new Map<number, Entry>();
  private readonly controllers = new Set<AbortController>();
  private readonly io: LoaderIO;

  constructor(io: LoaderIO = defaultLoaderIO) { this.io = io; }

  /** 이미 받아 둔 Object URL(동기 재생 시작용). */
  peek(index: number): string | null { return this.cache.get(index)?.objectUrl ?? null; }

  /**
   * 구간 음원을 받아 Object URL 을 돌려준다. 같은 구간은 URL 이 달라도(폴링마다 다시 서명됨) 한 번만 받는다.
   * 실패한 항목은 캐시에서 빠지므로 복구 때는 새 URL 로 다시 받는다.
   */
  load(index: number, url: string, opts: { probe?: boolean } = {}): Promise<string> {
    const hit = this.cache.get(index);
    if (hit) return hit.promise;
    const ctrl = new AbortController();
    this.controllers.add(ctrl);
    const entry: Entry = { url, objectUrl: null, promise: Promise.resolve('') };
    entry.promise = (async (): Promise<string> => {
      try {
        const blob = await this.io.fetchBlob(url, ctrl.signal);
        if (ctrl.signal.aborted) throw new DOMException('aborted', 'AbortError');
        const objectUrl = this.io.createUrl(blob);
        // 받는 동안 항목이 해제됐다면(abortAll·release) 만든 Object URL 을 바로 돌려준다 — 누수 방지.
        if (this.cache.get(index) !== entry) { this.io.revokeUrl(objectUrl); throw new DOMException('released', 'AbortError'); }
        entry.objectUrl = objectUrl;
        if (opts.probe && this.io.probe) await this.io.probe(objectUrl);
        if (ctrl.signal.aborted) throw new DOMException('aborted', 'AbortError');
        return objectUrl;
      } catch (e) {
        // 실패한 항목은 캐시에서 빼 다음 호출이 새로 받게 한다.
        if (this.cache.get(index) === entry) this.release(index);
        throw e;
      } finally {
        this.controllers.delete(ctrl);
      }
    })();
    this.cache.set(index, entry);
    return entry.promise;
  }

  release(index: number): void {
    const e = this.cache.get(index);
    if (!e) return;
    this.cache.delete(index);
    if (e.objectUrl) this.io.revokeUrl(e.objectUrl);
  }

  /** keep 에 없는 구간은 모두 해제(현재·다음 구간만 메모리에 둔다). */
  releaseExcept(keep: number[]): void {
    for (const idx of [...this.cache.keys()]) if (!keep.includes(idx)) this.release(idx);
  }

  /** 진행 중인 요청을 모두 끊고 Object URL 을 해제한다. */
  abortAll(): void {
    for (const c of this.controllers) c.abort();
    this.controllers.clear();
    for (const idx of [...this.cache.keys()]) this.release(idx);
  }
}
