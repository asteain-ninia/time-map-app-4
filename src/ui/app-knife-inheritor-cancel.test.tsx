// 分割の「引き継ぎ先を選択」の画面で［キャンセル］を押すと、分断線ごと分割をやめる。黙って線が
// 消えると、画面だけを閉じたつもりの人には何が起きたか分からないので、状態行でやめたことを知らせる
// （B1512）。
//
//   npx vitest run src/ui/app-knife-inheritor-cancel.test.tsx

import { screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { mountApp, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { F, project } from './fixtures-vanish-shape';
import { box, face, oneYear } from './fixtures-world-circling';
import { KNIFE_STRINGS } from './knife/strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => {
  vi.restoreAllMocks();
});

/** 四角の面 A を東西に横切る分断線を確定し、引き継ぎ先を選ぶ画面を出す。 */
async function openInheritorModal(): Promise<AppBench> {
  const app = await mountApp(latestStore, project([oneYear(face('A', box(0, 0, 20, 20)))]));
  await app.moveTo(1000);
  await app.click('mode-view');
  await app.click('tool-edit.knife');
  await app.tap('knife-input-layer', 10, 5);
  expect(app.store.getState().activeFeature).toBe(F('A'));
  await app.tap('knife-input-layer', -5, 10);
  await app.tap('knife-input-layer', 25, 10);
  await app.click('knife-confirm-cut');
  await screen.findByTestId('knife-confirm-inheritor');
  return app;
}

it('引き継ぎ先の画面の［キャンセル］は、分割をやめたことと記録していないことを状態行に出す', async () => {
  const app = await openInheritorModal();
  const before = app.store.getState().domain;
  await app.click('knife-modal-cancel');
  await app.flush();
  expect(app.has('knife-inheritor-dialog')).toBe(false);
  // 道具を降り、分断線は残らない（今までどおり）。
  expect(app.store.getState().activeTool).toBeNull();
  expect(app.has('knife-tool')).toBe(false);
  expect(app.store.getState().domain).toBe(before);
  // 道具を降りた後の片付けが流れ切った後も、この文が残っている。
  expect(app.text('statusbar-result')).toContain(KNIFE_STRINGS.cancelledAtInheritor);
});

it('Esc で画面だけを閉じて分断線へ戻るときは、何も知らせない（やめていない）', async () => {
  const app = await openInheritorModal();
  await app.key('Escape');
  await app.flush();
  expect(app.has('knife-inheritor-dialog')).toBe(false);
  expect(app.has('knife-tool')).toBe(true);
  expect(app.text('knife-cut-count')).toBe('2');
  expect(app.text('statusbar-result')).not.toContain(KNIFE_STRINGS.cancelledAtInheritor);
});
