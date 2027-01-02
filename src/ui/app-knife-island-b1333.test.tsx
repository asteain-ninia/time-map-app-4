import { screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { sameWorldLand, worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { clickWhenEnabled, expectKept, mountApp, typeInto, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { project, Y } from './fixtures-vanish-shape';
import { box, face, landAt, oneYear } from './fixtures-world-circling';
import { featuresAt } from './live-lookup';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => vi.restoreAllMocks());

const REFUSAL = '分断線で面が 2 つに分かれていません。面の外から中を通って外へ引くか、飛び地を分けるときは最初の点の円をクリックして囲んでください。';
const MAIN = box(-40, -20, -10, 20);
const ISLAND = box(20, -10, 40, 10);
const root = (app: AppBench) => app.store.getState().domain;

async function begin(): Promise<AppBench> {
  const app = await mountApp(latestStore, project([oneYear(face('A', MAIN, [], [ISLAND]))]));
  await app.moveTo(1000);
  await app.click('mode-view');
  await app.click('tool-edit.knife');
  await app.tap('knife-input-layer', -25, 0);
  return app;
}

it('本土と飛び地の間だけを通る線は指定の文で断り、狭い案内欄では全文を地図に出す', async () => {
  const app = await begin();
  const start = root(app);
  // jsdom に実寸はないので、案内欄だけが切れる場合の計測値を与える。
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('option-bar__next-text') ? 160 : 0;
  });
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains('option-bar__next-text') ? 720 : 0;
  });
  await app.tap('knife-input-layer', 5, -25);
  await app.tap('knife-input-layer', 5, 25);
  await clickWhenEnabled(app, 'knife-confirm-cut');
  await waitFor(() => expect(app.text('option-bar-next-step')).toBe(REFUSAL));
  expect(screen.getByTestId('knife-message')).toHaveTextContent(REFUSAL);
  expect(document.querySelector('.option-bar__next-text')).toHaveAttribute('title', REFUSAL);
  expect(screen.getByTestId('clipped-notice')).toHaveTextContent(REFUSAL);
  expect(app.has('knife-confirm-inheritor')).toBe(false);
  expect(root(app)).toBe(start);
});

it('飛び地の外を回って始点を押すと、飛び地と本土を別々の地物にして保存できる', async () => {
  const app = await begin();
  const start = root(app);
  for (const [lon, lat] of [[15, -15], [45, -15], [45, 15], [15, 15], [15, -15]] as const) {
    await app.tap('knife-input-layer', lon, lat);
  }
  await clickWhenEnabled(app, 'knife-confirm-cut');
  await screen.findByTestId('knife-confirm-inheritor');
  await clickWhenEnabled(app, 'knife-confirm-inheritor');
  await screen.findByTestId('add-name');
  await typeInto(app, 'add-name', '飛び地');
  await clickWhenEnabled(app, 'add-save');
  await waitFor(() => expect(app.has('add-name')).toBe(false));

  const parts = featuresAt(root(app), Y(1000));
  expect(parts).toHaveLength(2);
  const lands = parts.map(f => landAt(root(app), String(f.id))!);
  const main = landAt(project([oneYear(face('main', MAIN))]), 'main')!;
  const island = landAt(project([oneYear(face('island', ISLAND))]), 'island')!;
  expect(lands.filter(land => sameWorldLand(land, main))).toHaveLength(1);
  expect(lands.filter(land => sameWorldLand(land, island))).toHaveLength(1);
  expect(worldOverlapDeg2(lands[0]!, lands[1]!)).toBe(0);
  expect(sameWorldLand(lands.flat(), landAt(start, 'A')!)).toBe(true);
  await expectKept(app, start);
});
