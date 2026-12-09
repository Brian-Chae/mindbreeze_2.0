// @vitest-environment jsdom
// SDD-346 V22 — 미동의 리포트 고지 표시(그룹 서사 위)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import GroupStoryV2 from '../src/components/member-report-v2/GroupStoryV2';
import type { GroupStoryV2 as Story } from '../src/lib/member-report/types-v2';

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

const story = (reason?: 'no_consent' | null): Story => ({
  label: '그룹 기록', title: '그룹 기록으로 돌아보는 수업', paragraphs: ['본문'], n_people: null,
  charts: [], chart_hidden_reason: 'min_n', chart_note: null, ...(reason !== undefined ? { reason } : {}),
});

it('reason=no_consent 면 고지가 보인다', async () => {
  await act(async () => root.render(<GroupStoryV2 story={story('no_consent')} />));
  expect(container.querySelector('[data-testid="mr2-no-consent-notice"]')?.textContent).toContain('동의하지 않아');
});
it('reason 없음/null 이면 고지가 없다', async () => {
  await act(async () => root.render(<GroupStoryV2 story={story()} />));
  expect(container.querySelector('[data-testid="mr2-no-consent-notice"]')).toBeNull();
  await act(async () => root.render(<GroupStoryV2 story={story(null)} />));
  expect(container.querySelector('[data-testid="mr2-no-consent-notice"]')).toBeNull();
});
