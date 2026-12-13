import { isNativeApp } from '../native/platform';

export function isIosWeb(): boolean {
  return !isNativeApp() && (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
}

const HELP = 'PDF가 열리지 않으면 Safari에서 이 페이지를 열고 팝업을 허용한 뒤 다시 눌러 주세요.';

/** 비동기 생성 후에는 공유 시트를 새 사용자 탭으로 연다. 인증 헤더가 필요한 API 주소는 노출하지 않는다. */
function offerSave(file: File, directUrl?: string): Promise<void> {
  const dialog = document.createElement('dialog');
  if (typeof dialog.showModal !== 'function') throw new Error(HELP);
  dialog.className = 'm-auto max-w-[90vw] rounded-xl bg-white p-5 text-black';
  dialog.setAttribute('aria-label', 'PDF 저장');
  const info = document.createElement('p');
  info.textContent = 'PDF가 준비되었습니다. 공유 메뉴에서 ‘파일에 저장’을 선택하세요.';
  const share = document.createElement('button');
  share.textContent = 'PDF 공유';
  const data = { files: [file] };
  share.hidden = !(typeof navigator.share === 'function' && navigator.canShare?.(data));
  const link = document.createElement('a');
  const blobUrl = directUrl ? undefined : URL.createObjectURL(file);
  link.href = directUrl ?? blobUrl!;
  link.referrerPolicy = 'no-referrer';
  link.textContent = '이 화면에서 PDF 열기';
  const close = document.createElement('button');
  close.textContent = '닫기';
  for (const action of [share, link, close]) action.className = 'mr-3 mt-3 inline-block underline';
  if (share.hidden) info.textContent = `아래에서 PDF를 직접 연 뒤 ‘파일에 저장’을 선택하세요. ${HELP}`;
  dialog.append(info);
  if (!share.hidden) dialog.append(share);
  dialog.append(link, close);
  document.body.append(dialog);
  return new Promise<void>((resolve) => {
    dialog.onclose = () => {
      dialog.remove();
      if (blobUrl) window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
      resolve();
    };
    close.onclick = link.onclick = () => dialog.close();
    share.onclick = async () => {
      try { await navigator.share(data); }
      catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          share.remove();
          info.textContent = '공유할 수 없습니다. 아래에서 PDF를 직접 열어 주세요.';
          link.focus();
          return;
        }
      }
      dialog.close();
    };
    dialog.showModal();
  });
}

/** 반드시 클릭 핸들러에서 첫 await 전에 호출한다. */
export async function openIosPdf(load: () => Promise<Blob>, filename: string, directUrl?: string): Promise<void> {
  let tab: Window | null = null;
  try {
    tab = window.open('about:blank', '_blank');
    if (tab) {
      tab.opener = null;
      tab.document.body.textContent = 'PDF 준비 중…';
    }
  } catch { tab?.close(); tab = null; }
  let blob: Blob;
  try { blob = await load(); }
  catch (err) { tab?.close(); throw err; }
  if (tab && !tab.closed) {
    const url = URL.createObjectURL(blob);
    try {
      tab.location.replace(url);
      const preview = tab;
      const timer = window.setInterval(() => {
        if (preview.closed) { window.clearInterval(timer); URL.revokeObjectURL(url); }
      }, 2000);
      return;
    } catch { URL.revokeObjectURL(url); tab.close(); }
  }
  await offerSave(new File([blob], filename, { type: 'application/pdf' }), directUrl);
}
