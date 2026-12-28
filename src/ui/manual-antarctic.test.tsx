// マニュアルの見本 22 と 06 のシナリオを、App を通して検証する。22 は極まで届く分断線での分割、06 は南緯 60 度の円の
// 面と、重なりの解決・所属変更を扱う。22 の初期状態は `manual/samples/22-antarctic-claims/sample.json` から組む（元
// データの層を使わない見本なので、取得が不要）。06 の大陸は小さく作る。地図の縮尺と実マウスの操作は録画で検証する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import claims from '../../manual/samples/22-antarctic-claims/sample.json';
import { buildSampleProject } from '../../manual/tools/build';
import { parseSampleDefinition } from '../../manual/tools/definition';
import { checkSampleTopology } from '../../manual/tools/topology';
import { FEATURE_KIND } from '../domain/feature';
import { checkConsistency, type DomainProject } from '../domain/persistence';
import { POLE_SIDE } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { featuresAt, verticesAt } from './live-lookup';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options); captured.stores.push(store); return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });

const open = (definition: unknown): Promise<AppBench> =>
  mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, buildSampleProject(parseSampleDefinition(definition), {}).project);
const rootOf = (app: AppBench): DomainProject => app.store.getState().domain;
function expectClean(root: DomainProject): void {
  expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
  expect(checkSampleTopology(root)).toEqual([]);
}
async function saveNew(app: AppBench, name: string): Promise<void> {
  fireEvent.change(await screen.findByTestId('add-name'), { target: { value: name } });
  await app.click('add-save');
}

/** その歴上点の面の、名前 → 西の端と東の端（経度。整数に丸める）。 */
function zones(root: DomainProject, at: TimePoint): Record<string, readonly [number, number]> {
  const byId = verticesAt(root, at).byId;
  return Object.fromEntries(featuresAt(root, at).flatMap((f) => {
    if (f.kind !== FEATURE_KIND.Leaf) return [];
    const lons = f.shape.rings.flatMap((r) => r.vertexIds.map((v) => Math.round(byId.get(v)!.coordinate.lon)));
    return [[f.attributes.name, [Math.min(...lons), Math.max(...lons)] as const]];
  }));
}

const START = timePointYearMonthDay(1939, 1, 14);
const CHILE = timePointYearMonthDay(1940, 11, 6);
const ARGENTINA = timePointYearMonthDay(1946, 9, 2);
async function moveToDate(app: AppBench, at: TimePoint): Promise<void> {
  act(() => app.store.getState().setCurrentTime(at, TIME_CHANGE_SOURCE.NumericJump));
  await app.flush();
  expect(app.store.getState().currentTime).toEqual(at);
}

it('見本 22: 1940 年と 1946 年に、主張の重なる所の区画を極まで切り分けられる', async () => {
  const app = await open(claims);
  await app.click('option-depth-button');
  fireEvent.change(screen.getByTestId('global-depth-slider'), { target: { value: '1' } });
  await app.click('option-depth-button');
  await moveToDate(app, CHILE);
  await app.click('mode-view');
  // 歴上点・分断線の経度・残す側の経度・新しい片の名前（録画と同じ順）。
  for (const [at, lon, keep, name] of [
    [CHILE, -90, -120, 'チリ'],
    [CHILE, -53, -40, '英国・チリ'],
    [ARGENTINA, -74, -77, '3 か国'],
    [ARGENTINA, -25, -22, '英国・アルゼンチン'],
  ] as const) {
    await moveToDate(app, at);
    await app.click('tool-edit.select');
    await app.key('Escape');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', keep, -75);
    await app.tap('knife-input-layer', lon, -55);
    await app.tap('knife-input-layer', lon, -92);
    await app.click('knife-confirm-cut');
    await waitFor(() => expect(app.has('knife-confirm-inheritor')).toBe(true));
    // 片は西から東の順に並ぶ。残す側が西なら 0 番。
    await app.click(`knife-choose-${keep < lon ? '0' : '1'}`);
    await app.click('knife-confirm-inheritor');
    await saveNew(app, name);
    await waitFor(() => expect(app.has('add-property-form')).toBe(false));
    expect(app.has('conflict-modal-root')).toBe(false);
  }
  const unchanged = {
    'ニュージーランドが主張する区画': [-150, 160],
    'ノルウェーが主張する区画': [-20, 45],
    'オーストラリアが主張する区画（西）': [45, 136],
    'フランスが主張する区画': [136, 142],
    'オーストラリアが主張する区画（東）': [142, 160],
  };
  const [none, britain] = ['どの国も主張していない区画', '英国が主張する区画'];
  const initialZones = { ...unchanged, [none]: [-150, -80], [britain]: [-80, -20] };
  const afterChile = { ...unchanged, [none]: [-150, -90], チリ: [-90, -80], '英国・チリ': [-80, -53], [britain]: [-53, -20] };
  expect(zones(rootOf(app), timePointYearMonthDay(1939, 1, 13))).toEqual({});
  expect(zones(rootOf(app), START)).toEqual(initialZones);
  expect(zones(rootOf(app), timePointYearMonthDay(1940, 11, 5))).toEqual(initialZones);
  expect(zones(rootOf(app), CHILE)).toEqual(afterChile);
  expect(zones(rootOf(app), timePointYearMonthDay(1946, 9, 1))).toEqual(afterChile);
  expect(zones(rootOf(app), ARGENTINA)).toEqual({
    ...unchanged, [none]: [-150, -90], チリ: [-90, -80], '英国・チリ': [-80, -74], '3 か国': [-74, -53], '英国・アルゼンチン': [-53, -25], [britain]: [-25, -20],
  });
  // 新しい片も、範囲の全体を表す上位領域の下に入る。
  const leaves = featuresAt(rootOf(app), ARGENTINA).filter((f) => f.kind === FEATURE_KIND.Leaf);
  expect(new Set(leaves.map((f) => String(f.parentId)))).toEqual(new Set(['antarctic-region']));
  expectClean(rootOf(app));
}, 60_000);

it('見本 06: 南緯 60 度の円で描いた面から大陸を除き、2 つを合わせた適用範囲を上位領域にできる', async () => {
  const app = await open({
    id: 't', title: 't', projectName: 't', timeline: { min: 1900, max: 2000 }, sources: {},
    features: [{
      kind: 'area', id: 'antarctica', name: '南極大陸', from: 1900,
      outline: [[-180, -78], [-120, -73], [-60, -65], [0, -70], [60, -67], [120, -67], [180, -78], [180, -90], [-180, -90]],
    }],
  });
  await app.moveTo(1961);
  await app.click('mode-view');
  await app.click('tool-add.area');
  await app.tap('add-input-layer', 20, -60);
  await app.click('add-circle-world');
  await app.click('add-complete');
  await saveNew(app, '海と棚氷');
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
  fireEvent.click(document.querySelector<HTMLElement>('[data-testid^="policy-"][data-testid$="-antarctica"]')!);
  await app.flush();
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
  await app.click('tool-edit.select');
  await app.key('Escape');
  const at = timePointYear(1961);
  for (const f of featuresAt(rootOf(app), at)) await app.click(`ledger-mark-${String(f.id)}`);
  await app.click('tool-edit.reparent');
  await app.click('reparent-confirm');
  await app.click('reparent-parent-create');
  fireEvent.change(screen.getByTestId('reparent-parent-create-name'), { target: { value: '適用範囲' } });
  await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>('reparent-options-confirm').disabled).toBe(false));
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));

  const features = featuresAt(rootOf(app), at);
  const byName = (name: string) => features.find((f) => f.attributes.name === name)!;
  const [land, sea, region] = [byName('南極大陸'), byName('海と棚氷'), byName('適用範囲')];
  expect(features).toHaveLength(3);
  expect(region.kind).toBe(FEATURE_KIND.Aggregate);
  expect([land.parentId, sea.parentId]).toEqual([region.id, region.id]);
  if (land.kind !== FEATURE_KIND.Leaf || sea.kind !== FEATURE_KIND.Leaf) throw new Error('面ではない');
  // 大陸は、地図の端の辺が無い一周の輪郭のまま。海の面の穴の縁は、大陸の海岸線と同じ頂点を使う。
  expect(land.shape.rings.map((r) => r.circlingSide)).toEqual([POLE_SIDE.South]);
  expect(new Set(sea.shape.rings[1]!.vertexIds)).toEqual(new Set(land.shape.rings[0]!.vertexIds));
  expect(featuresAt(rootOf(app), timePointYear(1960)).map((f) => f.parentId)).toEqual([undefined]);
  expectClean(rootOf(app));
}, 60_000);
