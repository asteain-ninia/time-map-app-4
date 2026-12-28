// 上位領域が終わった後に残った直轄領を、4 つの入口（右サイドバーのボタン・終了年の欄・地図の右クリック・時間軸の右クリック）から
// 終了させても、同じ記録になる。直轄領に戻る年の手前までが終わり、戻る年からの直轄領は残る（要件定義書 原則 12。B644）。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import { timePointYear } from '../domain/time/time-point';

import { readRailObservation } from './e2e/rail-observation';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 国 P（1000〜1700 年、1900 年に戻る）の下に、州 H と直轄領 D。`cut` なら、D は 1850 年にも歴史の錨を持つ。 */
function world(cut: boolean): DomainProject {
  const h = leafTile('H', 0, 0, 10, 10, 'P');
  const d = leafTile('D', 10, 0, 10, 10, 'P', [h]);
  const named = withName(d.feature, '国P 直轄領');
  const direct: Feature = named.kind === 'leaf' ? { ...named, directDomain: true } : named;
  const rec = (id: string, year: number, feature: Feature, vertices: typeof h.vertices, end: number | null = null) => ({
    anchor: anchorOf(`anchor-${id}-${String(year)}`, [feature], vertices),
    start: timePointYear(year),
    end: end === null ? null : timePointYear(end),
  });
  return {
    histories: [
      { featureId: fid('P'), series: { entries: [
        rec('P', 1000, withName(aggregate('P'), '国P'), [], 1700), rec('P', 1900, withName(aggregate('P'), '国P'), []),
      ] } },
      { featureId: fid('H'), series: { entries: [rec('H', 1000, withName(h.feature, '州H'), h.vertices)] } },
      { featureId: fid('D'), series: { entries: [
        rec('D', 1000, direct, d.vertices), ...(cut ? [rec('D', 1850, direct, d.vertices)] : []),
      ] } },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

async function open(cut: boolean): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world(cut));
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(1850);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('D')));
  await app.flush();
  return app;
}

const END = 'anchor-interval-end-anchor-D-1000';
async function pressItem(app: AppBench, selector: string): Promise<void> {
  const item = screen.getByTestId('context-menu').querySelector<HTMLElement>(selector);
  if (item === null) throw new Error(`右クリックのメニューに ${selector} が無い`);
  act(() => { fireEvent.click(item); });
  await app.flush();
}
const ENTRIES = {
  右サイドバーのボタン: (app: AppBench) => app.click('end-here'),
  終了年の欄: async (app: AppBench) => {
    await app.click('anchor-interval-summary-anchor-D-1000');
    if (app.has(`${END}-open`)) await app.click(`${END}-open`);
    act(() => { fireEvent.change(screen.getByTestId(`${END}-year`), { target: { value: '1850' } }); });
    await app.flush();
    await app.click('save-button');
  },
  地図の右クリック: async (app: AppBench) => {
    await app.rightClick('map-input-layer', 15, 5);
    await pressItem(app, '[data-item-kind="endHere"]');
  },
  時間軸の右クリック: async (app: AppBench) => {
    const v = readRailObservation()!.getRailView();
    const px = ((1850 - v.minYear) / (v.maxYear - v.minYear)) * v.pixelLength;
    act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: px, clientY: 10 }); });
    await pressItem(app, '[data-rail-item="endAtAnchor"]');
  },
} as const;

const yearsOf = (root: DomainProject) =>
  existenceIntervals(existenceIndexOf(root.histories, CAL), fid('D')).map((iv) => [iv.start.year, iv.end?.year ?? null]);

// 終了年の欄は、より新しい年の歴史の錨を削除しない。時間軸の右クリックは、歴史の錨の始まる年でだけ押せる。
it.each([
  ['右サイドバーのボタン', false],
  ['終了年の欄', false],
  ['地図の右クリック', false],
  ['右サイドバーのボタン', true],
  ['地図の右クリック', true],
  ['時間軸の右クリック', true],
] as const)('%s から 1850 年で終了させると、1900 年からの直轄領が残る（1850 年に歴史の錨がある: %s）', async (entry, cut) => {
  const app = await open(cut);
  const before = app.store.getState().domain;
  expect(yearsOf(before)).toEqual([[1000, null]]);
  await ENTRIES[entry](app);
  if (app.has('end-here-impact-confirm')) await app.click('end-here-impact-confirm');
  const after = app.store.getState().domain;
  expect(yearsOf(after)).toEqual([[1000, 1850], [1900, null]]);
  expect(after.histories.find((h) => h.featureId === fid('D'))!.series.entries.map((e) => [e.start.year, e.end?.year ?? null]))
    .toEqual([[1000, 1850], [1900, null]]);
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(app.store.getState().domain.histories).toEqual(before.histories);
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(app.store.getState().domain.histories).toEqual(after.histories);
});
