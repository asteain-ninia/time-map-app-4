// 北極から南極まで届く線 2 本で囲む面（技術方針 §6.27）を、App の画面から追加して土地の側を選ぶ。狭いほうが
// 土地になり［反対側にする］で変えられること、極をクリックした経度で結果が変わらないこと、および元に戻す・保存して
// 開き直す操作まで確認する。
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { FEATURE_KIND, referencedVertexIds, type LeafFeature } from '../domain/feature';
import { asFeatureId } from '../domain/ids';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { worldAreaDeg2 } from '../domain/world-ring/world-ring';
import { ADD_STRINGS } from './add/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { aggOf, hist, project } from './fixtures-vanish-shape';
import { box, face, N, oneYear, type Face } from './fixtures-world-circling';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { OUTLINE_STRINGS } from './property/outline-strings';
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
vi.setConfig({ testTimeout: 60_000 });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Point = readonly [number, number];
const YEAR = timePointYear(1000);
const domainOf = (app: AppBench): DomainProject => app.store.getState().domain;

const open = (...faces: readonly Face[]): Promise<AppBench> => openRoot(project(faces.map(oneYear)));
async function openRoot(root: DomainProject): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
}
const leaves = (app: AppBench): LeafFeature[] =>
  featuresAt(domainOf(app), YEAR).flatMap((f) => (f.kind === FEATURE_KIND.Leaf ? [f] : []));
const added = (app: AppBench): LeafFeature => leaves(app).find((f) => f.attributes.name === '新しい国')!;
/** 面の土地が、経度で何度の幅にあたるか。まっすぐな経線 2 本の面では、2 本の間の幅。 */
const widthOf = (app: AppBench, leaf: LeafFeature = added(app)): number =>
  worldAreaDeg2(resolveWorldArea(leaf.shape, verticesAt(domainOf(app), YEAR))!) / 180;
async function saveNamed(app: AppBench): Promise<void> {
  await screen.findByTestId('add-name');
  act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい国' } }); });
  await app.click('add-save');
}
/** 経度 `west` と `east` の 2 本の線。極は経度 `pole` でクリックする。 */
const lines = (west: number, east: number, pole: number): Point[] =>
  [[west, 40], [west, -40], [pole, -96], [east, -40], [east, 40], [pole, 96]];
async function draw(app: AppBench, points: readonly Point[]): Promise<void> {
  await app.click('tool-add.area');
  for (const [lon, lat] of points) await app.tap('add-input-layer', lon, lat);
}
/** 記録に食い違いが無く、元に戻す・やり直す・保存して開き直すで変わらない。 */
async function expectKept(app: AppBench, start: DomainProject): Promise<void> {
  const checked = checkConsistency(domainOf(app), getCalendar('gregorian'));
  expect(checked.inconsistencies).toEqual([]);
  expect(checked.notices ?? []).toEqual([]);
  const after = serialize(domainOf(app));
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(domainOf(app))).toEqual(serialize(start));
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(serialize(domainOf(app))).toEqual(after);
  await app.click('tool-edit.select');
  await app.open(domainOf(app));
  await app.click('unsaved-discard');
  expect(app.has('repair-dialog')).toBe(false);
  expect(serialize(domainOf(app))).toEqual(after);
}

describe('［面を追加］で、北極から南極まで届く線 2 本を描く', () => {
  it.each([0, 180, -100, 150])('極を経度 %d 度でクリックしても、狭いほうが土地になる', async (pole) => {
    const app = await open();
    const start = domainOf(app);
    await draw(app, lines(-100, 100, pole));
    await app.click('add-complete');
    await saveNamed(app);
    await waitFor(() => expect(app.has('add-name')).toBe(false));
    expect(widthOf(app)).toBeCloseTo(160, 6);
    await expectKept(app, start);
  });

  it.each([0, 180])('［反対側にする］を押すと広いほうが土地になり、もう 1 度押すと戻る（極は経度 %d 度）', async (pole) => {
    const app = await open();
    const start = domainOf(app);
    await draw(app, lines(-100, 100, pole));
    expect(app.text('option-bar-target')).toContain(ADD_STRINGS.poleSpanState(true));
    await app.click('add-flip-circling-side');
    expect(app.text('option-bar-target')).toContain(ADD_STRINGS.poleSpanState(false));
    await app.click('add-flip-circling-side');
    expect(app.text('option-bar-target')).toContain(ADD_STRINGS.poleSpanState(true));
    await app.click('add-flip-circling-side');
    await app.click('add-complete');
    await saveNamed(app);
    await waitFor(() => expect(app.has('add-name')).toBe(false));
    expect(widthOf(app)).toBeCloseTo(200, 6);
    await expectKept(app, start);
  });

  it.each([90, -90, 0])('幅がちょうど 180 度なら、極をどの経度でクリックしても断る（%d 度）', async (pole) => {
    const app = await open();
    const start = domainOf(app);
    await draw(app, lines(0, 180, pole));
    expect(app.has('add-flip-circling-side')).toBe(false);
    await app.click('add-complete');
    expect(app.text('option-bar-next-step')).toBe(ADD_STRINGS.polesUnclosedRefused);
    expect(domainOf(app)).toBe(start);
  });

  it('選んだ側は、頂点を追加して狭いほうが入れ替わっても変わらない', async () => {
    const app = await open();
    await draw(app, [[100, 40], [100, -40], [0, -96], [-60, -40], [-60, 40], [0, 96]]);
    expect(app.text('option-bar-target')).toContain(ADD_STRINGS.poleSpanState(true));
    await app.click('add-flip-circling-side');
    expect(app.text('option-bar-target')).toContain(ADD_STRINGS.poleSpanState(false));
    // 最初の頂点へ戻る前に、土地の側へ深い入り江を描く。広いほうだった土地が狭いほうになる。
    await app.tap('add-input-layer', 170, 85);
    await app.tap('add-input-layer', 170, 0);
    expect(app.text('option-bar-target')).toContain(ADD_STRINGS.poleSpanState(true));
    await app.click('add-complete');
    await saveNamed(app);
    await waitFor(() => expect(app.has('add-name')).toBe(false));
    expect(widthOf(app)).toBeLessThan(180);
  });
});

it('世界の全部の国の中に描くと、狭いほうでも広いほうでも、その国が上位領域の既定になる', async () => {
  for (const flip of [false, true]) {
    const app = await open(face('W', { at: [], side: N }));
    await draw(app, lines(-60, 60, 180));
    if (flip) await app.click('add-flip-circling-side');
    await app.click('add-complete');
    await saveNamed(app);
    await waitFor(() => expect(app.has('add-name')).toBe(false));
    expect(added(app).parentId).toBe(asFeatureId('W'));
    expect(widthOf(app)).toBeCloseTo(flip ? 240 : 120, 6);
    expect(checkConsistency(domainOf(app), getCalendar('gregorian')).inconsistencies).toEqual([]);
    cleanup();
  }
});

it('土地が外へ広がる国は、上位領域の既定にしない', async () => {
  const app = await open(face('P', span(-120, 120)));
  await draw(app, lines(-60, 60, 0));
  await app.click('add-flip-circling-side');
  await app.click('add-complete');
  await saveNamed(app);
  await screen.findByTestId('conflict-dialog');
  await app.click('conflict-cancel');
  await app.click('add-flip-circling-side');
  await app.click('add-complete');
  await saveNamed(app);
  await waitFor(() => expect(app.has('add-name')).toBe(false));
  expect(added(app).parentId).toBe(asFeatureId('P'));
});

it('［反対側にする］の後にほかの国と重なれば、残す国を聞く', async () => {
  const app = await open(face('B', box(170, -10, 190, 10)));
  await draw(app, lines(-60, 60, 0));
  await app.click('add-flip-circling-side');
  await app.click('add-complete');
  await saveNamed(app);
  const dialog = await screen.findByTestId('conflict-dialog');
  await app.click(within(dialog).getAllByTestId(/^policy-.*-B$/)[0]!.dataset.testid!);
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
  expect(widthOf(app)).toBeCloseTo(240 - (20 * 20) / 180, 6);
  expect(checkConsistency(domainOf(app), getCalendar('gregorian')).inconsistencies).toEqual([]);
});

/** 経度 `west` から `east` までの、北極から南極まで届く、そろった並びの面。 */
function span(west: number, east: number): { readonly at: readonly Point[] } {
  const between = east - west < 180 ? [] : [(west + east) / 2];
  return { at: [
    [west, 90], [west, 0], [west, -90], ...between.map((lon) => [lon, -90] as const),
    [east, -90], [east, 0], [east, 90], ...between.map((lon) => [lon, 90] as const),
  ] };
}

describe('右サイドバーの［反対側にする］', () => {
  const select = async (app: AppBench, id: string): Promise<void> => {
    act(() => app.store.getState().setActiveFeature(asFeatureId(id)));
    await app.flush();
  };
  const leafAt = (app: AppBench, id: string, year = 1000): LeafFeature => {
    const found = featureByIdAt(domainOf(app), timePointYear(year), asFeatureId(id));
    if (found?.kind !== FEATURE_KIND.Leaf) throw new Error(id);
    return found;
  };

  it.each([[-50, 50], [-100, 100], [0, 180]] as const)('経度 %d〜%d 度の面の土地を入れ替え、もう 1 度押すと元の土地に戻る', async (west, east) => {
    const app = await open(face('A', span(west, east)));
    await select(app, 'A');
    const start = domainOf(app);
    const width = east - west;
    const text = (narrow: boolean): string => (width === 180 ? OUTLINE_STRINGS.poleSpanEven : ADD_STRINGS.poleSpanState(narrow));
    expect(app.text('outline-value')).toBe(text(width < 180));
    await app.click('outline-flip');
    expect(app.text('statusbar-result')).toContain(OUTLINE_STRINGS.flippedSpan('1000年'));
    expect(app.text('outline-value')).toBe(text(width > 180));
    expect(widthOf(app, leafAt(app, 'A'))).toBeCloseTo(360 - width, 6);
    // 2 本の線の頂点と、その真上・真下の極の頂点は、番号ごとそのまま残る。
    expect(referencedVertexIds(leafAt(app, 'A'))).toEqual(expect.arrayContaining(
      [90, 0, -90].flatMap((lat) => [west, east].map((lon) => `v${String(lon)}/${String(lat)}`))));
    await expectKept(app, start);
    await app.moveTo(1000);
    await app.click('mode-view');
    await select(app, 'A');
    await app.click('outline-flip');
    expect(widthOf(app, leafAt(app, 'A'))).toBeCloseTo(width, 6);
  });

  it('直轄領だけが残った国の土地も入れ替えられる', async () => {
    const domain = face('D', span(-50, 50), [], [], { parent: 'A', directDomain: true });
    const app = await openRoot(project([hist('A', [{ year: 1000, features: [aggOf('A')], vertices: [] }]), oneYear(domain)]));
    await select(app, 'A');
    await app.click('outline-flip');
    expect(app.text('statusbar-result')).toContain(OUTLINE_STRINGS.flippedSpan('1000年'));
    expect(widthOf(app, leafAt(app, 'A'))).toBeCloseTo(260, 6);
  });

  it('北極で国境の間が経度 1 目盛りでも、広い側に変えて開き直せる', async () => {
    const gap = 0.0000001;
    const app = await open(face('A', { at: [
      [0, 90], [0, 40], [0, -40], [0, -90], [60, -90], [60, -40], [gap, 40], [gap, 90],
    ] }));
    await select(app, 'A');
    const start = domainOf(app);
    const width = widthOf(app, leafAt(app, 'A'));
    expect(width).toBeCloseTo(30, 6);
    await app.click('outline-flip');
    expect(widthOf(app, leafAt(app, 'A'))).toBeCloseTo(360 - width, 6);
    await expectKept(app, start);
  });

  it('隣の国と共有する頂点と、隣の国の記録は変わらない。重なりは残す国を聞く', async () => {
    const app = await open(face('A', span(-50, 50)), face('B', { at: [[50, 90], [50, 0], [90, 0], [90, 90]] }));
    await select(app, 'A');
    const start = domainOf(app);
    await app.click('outline-flip');
    await app.click('conflict-cancel');
    expect(domainOf(app)).toBe(start);
    await app.click('outline-flip');
    await app.click(within(screen.getByTestId('conflict-dialog')).getAllByTestId(/^policy-.*-B$/)[0]!.dataset.testid!);
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
    expect(leafAt(app, 'B').shape).toEqual(start.histories[1]!.series.entries[0]!.anchor.snapshot.features[0]!.kind === FEATURE_KIND.Leaf
      ? start.histories[1]!.series.entries[0]!.anchor.snapshot.features[0]!.shape : null);
    expect(widthOf(app, leafAt(app, 'A'))).toBeCloseTo(260 - 20, 6);
    await expectKept(app, start);
  });

  it('より新しい歴史の錨は変えず、同じ側の土地が残っているときだけ、変わっていないと言う', async () => {
    const [near, far] = [face('A', span(-50, 50)), face('A', { at: [
      [-50, 90], [-50, 0], [-50, -90], [-180, -90], [50, -90], [50, 0], [50, 90], [-180, 90],
    ] })];
    for (const [newer, told] of [[near, true], [far, false]] as const) {
      const app = await openRoot(project([hist('A', [
        { year: 1000, end: 1500, features: [near.feature], vertices: near.vertices },
        { year: 1500, features: [newer.feature], vertices: newer.vertices },
      ])]));
      await select(app, 'A');
      const before = domainOf(app).histories[0]!.series.entries[1];
      await app.click('outline-flip');
      expect(domainOf(app).histories[0]!.series.entries[1]).toBe(before);
      expect(app.text('statusbar-result').includes('変わっていません')).toBe(told);
      cleanup();
    }
  });

  it('穴を持つ面と、片方の極だけに触れる面には出さない', async () => {
    const app = await open(face('A', span(-50, 50), [box(-10, -10, 10, 10)]), face('B', { at: [[60, 90], [60, 0], [90, 0], [90, 90]] }));
    for (const id of ['A', 'B']) {
      await select(app, id);
      expect(app.has('area-row')).toBe(true);
      expect(app.has('outline-row')).toBe(false);
    }
  });
});
