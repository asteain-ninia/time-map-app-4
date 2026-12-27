// B669: 穴・飛び地の追加・削除は、同じ地物のより新しい年の歴史の錨へ反映しない（所有者の裁定 2026-12-26）。反映して
// いないことをステータスバーで知らせ、利用者は「ほかの錨から項目を写す」で反映できる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withAutoColorEnabled } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND } from '../domain/feature';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { hist, project as projectOf } from './fixtures-vanish-shape';
import { box, face, N, type RingSpec } from './fixtures-world-circling';
import { featureByIdAt, featuresAt } from './live-lookup';
import { ANCHOR_EDIT_STRINGS } from './property/anchor-edit-strings';
import { APP_STRINGS } from './shell/strings';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** a は 1000 年からの面で、1300 年に改名（`renamed` が偽なら改名しない）。b は離れた隣の面。 */
async function start(renamed = true): Promise<AppBench> {
  const plain = (id: string, x: number, name: string) => {
    const tile = leafTile(id, x, 0, 40, 40);
    return { features: [withName({ ...tile.feature, color: withAutoColorEnabled(tile.feature.color, false) }, name)], vertices: tile.vertices };
  };
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, ...plain('a', 0, 'エー') }, ...(renamed ? [{ year: 1300, ...plain('a', 0, '後の名') }] : [])]),
      history('b', [{ year: 1000, ...plain('b', 60, 'ビー') }]),
    ],
  };
  const app = await mountApp(() => harness.stores.at(-1) as never, project);
  await app.moveTo(1150);
  await app.click('mode-view');
  await app.click('tool-edit.ring');
  return app;
}

async function draw(app: AppBench, points: readonly (readonly [number, number])[]): Promise<void> {
  await app.tap('ring-edit-input-layer', 5, 35);
  for (const [lon, lat] of points) await app.tap('ring-edit-input-layer', lon, lat);
  await app.click('ring-edit-confirm');
}
const HOLE = [[15, 15], [25, 15], [25, 25], [15, 25]] as const;
/** b に食い込む飛び地。 */
const ENCLAVE = [[50, 10], [70, 10], [70, 20], [50, 20]] as const;

const rings = (app: AppBench, year: number): number => {
  const f = featureByIdAt(app.store.getState().domain, timePointYear(year), fid('a'));
  return f?.kind === 'leaf' ? f.shape.rings.length : -1;
};
const NOTICE = APP_STRINGS.ringEditNotInNewer('1150年', '1300年', 1, ANCHOR_EDIT_STRINGS.openButton);

/** 重なりの全部の行で `index` 番目の地物を残す側に選んで［適用］を押す。 */
async function resolve(app: AppBench, index: number): Promise<void> {
  expect(app.has('conflict-dialog')).toBe(true);
  for (const row of document.querySelectorAll('[data-testid^="conflict-row-"][data-state]')) {
    act(() => { fireEvent.click(row.querySelectorAll('input[data-testid^="policy-"]')[index]!); });
    await app.flush();
  }
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
}

describe('穴・飛び地の変更が、より新しい年の歴史の錨に反映されていないことを知らせる（B669）', () => {
  it('穴の追加: 1300 年の記録は変わらず、そう知らせる。1300 年の錨に形を写すと反映される', async () => {
    const app = await start();
    await draw(app, HOLE);
    expect([1000, 1150, 1300].map((y) => rings(app, y))).toEqual([1, 2, 1]);
    expect(app.text('statusbar-result')).toContain(NOTICE);

    await app.click('tool-edit.select');
    await app.moveTo(1300);
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    await app.click(document.querySelector('[data-testid^="anchor-edit-open-"]')!.getAttribute('data-testid')!);
    await app.click('anchor-edit-shape-older');
    await app.click('anchor-edit-confirm');
    expect([1000, 1150, 1300].map((y) => rings(app, y))).toEqual([1, 2, 2]);
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1300), fid('a'))?.attributes.name).toBe('後の名');
  });

  it('穴の削除: 1300 年に残る穴を知らせる', async () => {
    const app = await start(false);
    await draw(app, HOLE);
    // 穴のある 1150 年の記録から 1300 年の歴史の錨を作ってから、1150 年の穴を削除する。
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.click('tool-edit.select');
    await app.moveTo(1300);
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('k', { ctrlKey: true, code: 'KeyK' });
    await app.moveTo(1150);
    await app.click('tool-edit.ring');
    await app.click('ring-edit-submode');
    await app.tap('ring-edit-input-layer', 5, 35);
    await app.tap('ring-edit-input-layer', 20, 20);
    await app.click('ring-delete-impact-confirm');
    expect([1150, 1300].map((y) => rings(app, y))).toEqual([1, 2]);
    expect(app.text('statusbar-result')).toContain(NOTICE);
  });

  it('より新しい年の歴史の錨が無ければ、知らせない', async () => {
    const app = await start(false);
    await draw(app, HOLE);
    expect(rings(app, 1150)).toBe(2);
    expect(app.text('statusbar-result')).not.toContain('［');
  });

  it('重なりを解決して確定した飛び地でも知らせる。解決で飛び地が残らなければ知らせない', async () => {
    const app = await start();
    await draw(app, ENCLAVE);
    await resolve(app, 0);
    expect([1150, 1300].map((y) => rings(app, y))).toEqual([2, 1]);
    expect(app.text('statusbar-result')).toContain(NOTICE);
    cleanup();

    const other = await start();
    await draw(other, [[65, 10], [75, 10], [75, 20], [65, 20]]);
    await resolve(other, 1);
    expect([1150, 1300].map((y) => rings(other, y))).toEqual([1, 1]);
    expect(other.text('statusbar-result')).not.toContain(NOTICE);
    expect(other.text('statusbar-result')).not.toBe('');
  });
});

// B727: 直轄領の穴は、その年に国のほかの下位領域が埋めていれば、穴のまま残っているとは言わない。
describe('下位領域を追加した国の直轄領でも、反映していないことを知らせる（B727）', () => {
  type Rings = { readonly outer?: RingSpec; readonly holes?: readonly RingSpec[]; readonly more?: readonly RingSpec[] };
  const LAKE = box(-20, 0, 0, 20);
  /** 右下の角を (8,-5) へ動かした穴。 */
  const MOVED_LAKE: RingSpec = { at: [[-20, 0], [8, -5], [0, 20], [-20, 20]] };
  const STATE = [[20, 0], [40, 0], [40, 20], [20, 20]] as const;
  const land = ({ outer = box(-60, -20, 60, 40), holes = [], more = [] }: Rings) => {
    const { feature, vertices } = face('K', outer, holes, more);
    return { features: [withName({ ...feature, color: withAutoColorEnabled(feature.color, false) }, '国')], vertices };
  };

  /** 国は 1000 年からあり、1200 年に形が変わる。`state` を渡すと、1100 年に国の下位領域を描く。1100 年で止まる。 */
  async function open(older: Rings, newer: Rings, state?: readonly (readonly [number, number])[]): Promise<AppBench> {
    const app = await mountApp(() => harness.stores.at(-1) as never, projectOf([
      hist('K', [{ year: 1000, end: 1200, ...land(older) }, { year: 1200, ...land(newer) }]),
    ]));
    await app.click('mode-view');
    await app.moveTo(1100);
    if (state !== undefined) await addState(app, state);
    return app;
  }
  async function addState(app: AppBench, points: readonly (readonly [number, number])[]): Promise<void> {
    await app.click('tool-edit.select');
    await app.click('tool-add.area');
    for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
    await app.click('add-complete');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '州' } }); });
    act(() => { fireEvent.change(screen.getByTestId('add-parent'), { target: { value: 'K' } }); });
    await app.click('add-save');
    await app.flush();
  }
  /** 国の土地 `target` を押してから、`ring` にある穴・飛び地を削除する。 */
  async function remove(app: AppBench, target: readonly [number, number], ring: readonly [number, number]): Promise<void> {
    await app.click('tool-edit.ring');
    await app.click('ring-edit-submode');
    await app.tap('ring-edit-input-layer', ...target);
    await app.tap('ring-edit-input-layer', ...ring);
    if (app.has('ring-delete-impact-confirm')) await app.click('ring-delete-impact-confirm');
  }
  /** その年の、国か直轄領の輪の数。 */
  const ringsAt = (app: AppBench, year: number): number[] =>
    featuresAt(app.store.getState().domain, timePointYear(year)).flatMap((f) =>
      f.kind === FEATURE_KIND.Leaf && (f.directDomain === true || f.id === fid('K')) ? [f.shape.rings.length] : []);
  const NOTICE_1200 = APP_STRINGS.ringEditNotInNewer('1100年', '1200年', 1, ANCHOR_EDIT_STRINGS.openButton);
  const PLAIN = '［';

  it.each([['下位領域が無い国', undefined, [1, 2]], ['直轄領', STATE, [2, 3]]] as const)('%sの、1200 年に角を動かしてある穴を削除する', async (_, state, counts) => {
    const app = await open({ holes: [LAKE] }, { holes: [MOVED_LAKE] }, state);
    await remove(app, [50, 30], [-10, 10]);
    expect([1100, 1200].flatMap((y) => ringsAt(app, y))).toEqual(counts);
    expect(app.text('statusbar-result')).toContain(NOTICE_1200);
  });

  it('直轄領の、1200 年に角を動かしてある飛び地を削除する', async () => {
    const app = await open({ more: [box(80, 0, 100, 20)] }, { more: [{ at: [[80, 0], [108, -5], [100, 20], [80, 20]] }] }, STATE);
    await remove(app, [50, 30], [90, 10]);
    expect([1100, 1200].flatMap((y) => ringsAt(app, y))).toEqual([2, 3]);
    expect(app.text('statusbar-result')).toContain(NOTICE_1200);
  });

  it('世界を一周する国の直轄領の、日付変更線をまたぐ穴を削除する', async () => {
    const outer: RingSpec = { at: [[0, -20], [120, -20], [-120, -20]], side: N };
    const seamLake = (corner: readonly [number, number]): RingSpec => ({ at: [[170, 0], corner, [-170, 20], [170, 20]] });
    const app = await open({ outer, holes: [seamLake([-170, 0])] }, { outer, holes: [seamLake([-162, -5])] }, STATE);
    await remove(app, [50, 30], [175, 10]);
    expect([1100, 1200].flatMap((y) => ringsAt(app, y))).toEqual([2, 3]);
    expect(app.text('statusbar-result')).toContain(NOTICE_1200);
  });

  it('直轄領の、1200 年に 2 つに分かれている穴を削除する', async () => {
    const app = await open({ holes: [LAKE] }, { holes: [box(-18, 2, -12, 18), box(-8, 2, -2, 18)] }, STATE);
    await remove(app, [50, 30], [-10, 10]);
    expect([1100, 1200].flatMap((y) => ringsAt(app, y))).toEqual([2, 4]);
    expect(app.text('statusbar-result')).toContain(NOTICE_1200);
  });

  it('1200 年の直轄領に、別の場所の穴しか無ければ知らせない', async () => {
    const app = await open({ holes: [LAKE] }, { holes: [box(-50, 0, -30, 20)] }, STATE);
    await remove(app, [50, 30], [-10, 10]);
    expect([1100, 1200].flatMap((y) => ringsAt(app, y))).toEqual([2, 3]);
    expect(app.text('statusbar-result')).not.toContain(PLAIN);
  });

  it('1200 年に、国の別の下位領域が穴をちょうど埋めているなら、直轄領の穴が同じ形で続いていても知らせない', async () => {
    const app = await open({ holes: [LAKE] }, {}, STATE);
    await app.moveTo(1200);
    await addState(app, [[-20, 0], [0, 0], [0, 20], [-20, 20]]);
    await app.moveTo(1100);
    await remove(app, [50, 30], [-10, 10]);
    expect([1100, 1200].flatMap((y) => ringsAt(app, y))).toEqual([2, 3]);
    expect(app.text('statusbar-result')).not.toContain(PLAIN);
  });

  it('1200 年に同じ場所が国の別の下位領域の土地なら、直轄領がそこを含まなくても知らせない', async () => {
    const app = await open({ holes: [LAKE] }, {}, STATE);
    await app.moveTo(1200);
    await addState(app, [[-24, -4], [4, -4], [4, 24], [-24, 24]]);
    await app.moveTo(1100);
    await remove(app, [50, 30], [-10, 10]);
    expect([1100, 1200].flatMap((y) => ringsAt(app, y))).toEqual([2, 3]);
    expect(app.text('statusbar-result')).not.toContain(PLAIN);
  });
});
