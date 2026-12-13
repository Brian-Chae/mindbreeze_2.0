// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { downloadReportPdf } from '../src/lib/report/print-report';

const { getBlob } = vi.hoisted(() => ({ getBlob: vi.fn() }));
vi.mock('../src/lib/api/client', () => ({ BASE_URL: '/api/v1', apiClient: { getBlob } }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

it.each(['Android Chrome', 'Windows Chrome', 'Macintosh Safari'])('%s: 기존 다운로드 경로 유지', async (ua) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(ua);
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 });
  const open = vi.spyOn(window, 'open');
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  URL.createObjectURL = vi.fn(() => 'blob:pdf');
  getBlob.mockResolvedValue(new Blob(['pdf']));
  await downloadReportPdf({ reportId: 'example' });
  expect(open).not.toHaveBeenCalled();
  expect(click).toHaveBeenCalledOnce();
});

it('인증 오류가 나면 준비 탭을 닫고 원래 오류를 전달한다', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone');
  const close = vi.fn();
  vi.spyOn(window, 'open').mockReturnValue({ close, document: document.implementation.createHTMLDocument() } as unknown as Window);
  getBlob.mockRejectedValue(new Error('만료'));
  await expect(downloadReportPdf({ token: 'expired' })).rejects.toThrow('만료');
  expect(close).toHaveBeenCalledOnce();
  expect(document.querySelector('dialog')).toBeNull();
});

it('팝업 차단 → 다시 눌러 파일 공유 → 실패하면 토큰 검증 PDF 링크 제공', async () => {
  const share = vi.fn().mockRejectedValue(new DOMException('차단', 'NotAllowedError'));
  vi.stubGlobal('navigator', { userAgent: 'iPhone', share, canShare: () => true });
  vi.spyOn(window, 'open').mockReturnValue(null);
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value() { this.dispatchEvent(new Event('close')); } });
  getBlob.mockResolvedValue(new Blob(['pdf']));
  const done = downloadReportPdf({ token: 'example' });
  await vi.waitFor(() => expect(document.querySelector('dialog')).not.toBeNull());
  expect(share).not.toHaveBeenCalled();
  document.querySelector('dialog button')?.dispatchEvent(new MouseEvent('click'));
  await vi.waitFor(() => expect(document.body.textContent).toContain('공유할 수 없습니다'));
  expect(share.mock.calls[0][0].files[0]).toBeInstanceOf(File);
  expect(document.querySelector('dialog a')?.getAttribute('href')).toBe('/api/v1/reports/view/pdf?token=example');
  document.querySelector('dialog')?.close();
  await done;
});

it.each([['iPhone Safari', 5], ['iPhone CriOS', 5], ['Macintosh Safari', 5], ['iPad AppleWebKit', 5]])('%s: 응답 전에 탭을 확보하고 PDF로 이동', async (ua, touch) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(String(ua));
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: touch });
  const replace = vi.fn();
  const open = vi.spyOn(window, 'open').mockReturnValue({ location: { replace }, document: document.implementation.createHTMLDocument() } as unknown as Window);
  URL.createObjectURL = vi.fn(() => 'blob:pdf');
  getBlob.mockImplementation(async () => { expect(open).toHaveBeenCalledTimes(1); return new Blob(['pdf']); });
  await downloadReportPdf({ reportId: 'example' });
  expect(replace).toHaveBeenCalledWith('blob:pdf');
});
