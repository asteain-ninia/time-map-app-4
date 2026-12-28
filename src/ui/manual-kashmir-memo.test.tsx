// B434: 生成した実際の見本を App を通して検証する。jsdom 環境のため、巻く位置の確認と実マウス操作の
// 録画は別のテストで行う。見本のファイル（`npm run manual:sample -- 20-kashmir`）が無ければ
// スキップする。
import { existsSync, readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { asFeatureId } from '../domain/ids';
import { checkConsistency, manifestToProject, projectsEqual, serialize, type DomainProject } from '../domain/persistence/index';
import { featuresEqual } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { FEATURE_KIND } from '../domain/feature';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const samplePath = 'manual/out/20-kashmir.gimoza';
const START = timePointYearMonthDay(1963, 3, 2);
const SIMLA = timePointYearMonthDay(1972, 7, 2);
const SIACHEN_CHANGE = timePointYearMonthDay(1984, 4, 13);
async function moveToDate(app: AppBench, at: TimePoint): Promise<void> {
  act(() => app.store.getState().setCurrentTime(at, TIME_CHANGE_SOURCE.NumericJump));
  await app.flush();
  expect(app.store.getState().currentTime).toEqual(at);
}
const JAMMU = asFeatureId('jammu-kashmir'), AZAD = asFeatureId('azad-kashmir'), GILGIT = asFeatureId('gilgit-baltistan'), SIACHEN = asFeatureId('siachen');

async function openSample() {
  const file = loadTmapBytes(samplePath, readFileSync(samplePath));
  if (!file.ok) throw new Error(file.reason);
  const original = manifestToProject(file.manifest);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, original);
  return { file, original, app, root: () => app.store.getState().domain };
}
function ringIds(root: DomainProject, at: TimePoint, id: typeof JAMMU): readonly string[] {
  const f = featureByIdAt(root, at, id);
  if (f?.kind !== FEATURE_KIND.Leaf) throw new Error(`${id} が面ではない`);
  return f.shape.rings.flatMap((r) => r.vertexIds.map(String));
}

it.skipIf(!existsSync(samplePath))('20 カシミールの1972年・1984年の作業メモが保存され以前の年は変わらない', async () => {
  const { file, original, app, root } = await openSample();
  const agreement = '1972-07-02 に署名されたシムラ協定で、実効支配線を尊重することを取り決めた。';
  const siachenText = '1984-04-13 の出来事を節目として、1984 年 4 月からシアチェン氷河では両国の実効支配が対峙する。境は確定していない。';
  const write = async (id: typeof JAMMU, at: TimePoint, extra: string) => {
    await app.click(`feature-list-item-${id}`);
    expect(app.text('app-active-feature')).toBe(id);
    const details = screen.getByTestId('detail-document-section') as HTMLDetailsElement;
    if (!details.open) await app.click('detail-document-summary');
    const memo = screen.getByTestId('detail-doc-textarea') as HTMLTextAreaElement;
    const initialMemo = memo.value;
    act(() => { fireEvent.change(memo, { target: { value: initialMemo + extra } }); });
    await app.click('save-button');
    expect(featureByIdAt(root(), at, id)!.detailDocument).toBe(initialMemo + extra);
    expect((screen.getByTestId('save-button') as HTMLButtonElement).disabled).toBe(true);
    await app.key('Escape');
  };
  await moveToDate(app, SIMLA);
  await app.click('mode-view');
  for (const parent of ['india', 'pakistan']) if (screen.getByTestId(`ledger-row-${parent}`).getAttribute('aria-expanded') === 'false') await app.click(`ledger-expand-${parent}`);
  for (const id of [JAMMU, AZAD, GILGIT]) await write(id, SIMLA, agreement);
  await moveToDate(app, SIACHEN_CHANGE);
  await write(SIACHEN, SIACHEN_CHANGE, siachenText);
  const saved = root();
  const starts = (id: typeof JAMMU) => saved.histories.find((h) => h.featureId === id)?.series.entries.map((e) => e.start);
  for (const id of [JAMMU, AZAD, GILGIT]) expect(starts(id)).toEqual([START, SIMLA]);
  expect(starts(SIACHEN)).toEqual([START, SIACHEN_CHANGE]);
  const before = featuresAt(original, START);
  const after = featuresAt(saved, START);
  expect(before).toHaveLength(9);
  expect(after).toHaveLength(before.length);
  for (const f of before) expect(featuresEqual(f, after.find((g) => g.id === f.id)!)).toBe(true);
  for (const at of [START, SIMLA, SIACHEN_CHANGE]) {
    expect(featuresAt(saved, at)).toHaveLength(9);
    const originalVertices = verticesAt(original, at).byId;
    expect(originalVertices.size).toBeGreaterThan(0);
    expect(verticesAt(saved, at).byId).toEqual(originalVertices);
  }
  for (const id of [JAMMU, AZAD, GILGIT]) {
    expect(featureByIdAt(saved, timePointYearMonthDay(1972, 7, 1), id)?.detailDocument)
      .toBe(featureByIdAt(original, START, id)?.detailDocument);
  }
  expect(featureByIdAt(saved, timePointYearMonthDay(1984, 4, 12), SIACHEN)?.detailDocument)
    .toBe(featureByIdAt(original, START, SIACHEN)?.detailDocument);
  expect(featureByIdAt(saved, SIACHEN_CHANGE, SIACHEN)?.parentId).toBeUndefined();
  const reopened = loadTmapBytes('after.gimoza', buildTmap({ manifest: serialize(saved), baseMapImage: file.baseMapImage }));
  if (!reopened.ok) throw new Error(reopened.reason);
  const restored = manifestToProject(reopened.manifest);
  expect(projectsEqual(restored, saved)).toBe(true);
  expect(checkConsistency(restored, getCalendar(restored.settings.calendarId)).ok).toBe(true);
}, 30_000);

it.skipIf(!existsSync(samplePath))('20 カシミールの停戦線（2 つの面の境）の頂点を動かすと両側の面が一緒に変わり、元に戻せる', async () => {
  const { original, app, root } = await openSample();
  const from = [74.66493, 34.688323] as const;
  const to = [74.68, 34.8] as const;
  await moveToDate(app, START);
  await app.click('mode-view');
  await app.click('option-depth-button');
  fireEvent.change(screen.getByTestId('global-depth-slider'), { target: { value: '1' } });
  await app.click('option-depth-button');
  // 録画と同じ、1 度あたり 300 画素ほどまで寄る。
  const layer = screen.getByTestId('map-input-layer');
  const hook = (window as unknown as { readonly __E2E__: { readonly screenToWorld: (x: number, y: number) => { readonly lon: number; readonly lat: number } } }).__E2E__;
  const scale = () => 100 / (hook.screenToWorld(100, 0).lon - hook.screenToWorld(0, 0).lon);
  for (let i = 0; i < 80 && scale() < 280; i += 1) {
    const origin = hook.screenToWorld(0, 0);
    act(() => { fireEvent.wheel(layer, { deltaY: -120, clientX: (from[0] - origin.lon) * scale(), clientY: (origin.lat - from[1]) * scale() }); });
    await app.flush();
  }
  expect(scale()).toBeGreaterThan(280);
  const near = (at: readonly [number, number], root_: DomainProject) =>
    [...verticesAt(root_, START).byId.values()].filter((v) => Math.hypot(v.coordinate.lon - at[0], v.coordinate.lat - at[1]) < 0.001).map((v) => String(v.id));
  const [vertex, ...rest] = near(from, original);
  expect(rest).toEqual([]);
  const holders = (root_: DomainProject, id: string) => [JAMMU, AZAD].map((f) => ringIds(root_, START, f).includes(id));
  expect(holders(original, vertex!)).toEqual([true, true]);
  await app.tap('map-input-layer', 74.85, 34.45);
  expect(app.text('app-active-feature')).toBe(JAMMU);
  await app.click('tool-edit.vertex');
  await app.drag(from, to);
  expect(app.has('conflict-modal-root')).toBe(false);
  const moved = near(to, root());
  expect(moved).toHaveLength(1);
  expect(holders(root(), moved[0]!)).toEqual([true, true]);
  expect(near(from, root())).toEqual([]);
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(projectsEqual(root(), original)).toBe(true);
}, 30_000);
