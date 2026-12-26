// マニュアルの見本 25（アッピア街道の延伸）の操作を、生成した見本のファイルで App の配線に通す。
// 見本のファイル（`npm run manual:sample -- 25-roman-road`）が無ければ飛ばす。
import { existsSync, readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { FEATURE_KIND } from '../domain/feature';
import { asFeatureId } from '../domain/ids';
import { checkConsistency, manifestToProject, projectsEqual, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import { mountApp } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import type { SessionStore } from './state/store';
import { RAIL_STRINGS } from './timeline/rail-strings';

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

const samplePath = 'manual/out/25-roman-road.gimoza';
type At = readonly [number, number];
const ROME: At = [12.482778, 41.893333], TARRACINA: At = [13.25, 41.283333], FORMIAE: At = [13.616667, 41.266667];
const CAPUA: At = [14.25, 41.083333], BENEVENTUM: At = [14.783333, 41.133333], VENUSIA: At = [15.814786, 40.961769];
const TARENTUM: At = [17.243056, 40.471111], BRUNDISIUM: At = [17.933333, 40.633333];
const CANUSIUM: At = [16.066667, 41.216667], BARIUM: At = [16.866667, 41.125278];
const APPIA = 'via-appia';
const middle = (a: At, b: At): At => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

async function openSample() {
  const file = loadTmapBytes(samplePath, readFileSync(samplePath));
  if (!file.ok) throw new Error(file.reason);
  const original = manifestToProject(file.manifest);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, original);
  const hook = (window as unknown as { readonly __E2E__: { readonly screenToWorld: (x: number, y: number) => { readonly lon: number; readonly lat: number } } }).__E2E__;
  /** 録画に近い縮尺まで、`at` の上でホイールを回して寄る。 */
  const zoomTo = async (at: At, pxPerDeg: number) => {
    const scale = () => 100 / (hook.screenToWorld(100, 0).lon - hook.screenToWorld(0, 0).lon);
    for (let i = 0; i < 80 && scale() < pxPerDeg; i += 1) {
      const origin = hook.screenToWorld(0, 0);
      act(() => { fireEvent.wheel(screen.getByTestId('map-input-layer'), { deltaY: -120, clientX: (at[0] - origin.lon) * scale(), clientY: (origin.lat - at[1]) * scale() }); });
      await app.flush();
    }
    expect(scale()).toBeGreaterThanOrEqual(pxPerDeg);
  };
  /** 時間軸の年の入力欄に打って［ジャンプ］を押す。 */
  const jump = async (text: string) => {
    act(() => { fireEvent.change(screen.getByLabelText(RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle), { exact: true }), { target: { value: text } }); });
    act(() => { fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.jumpLabel })); });
    await app.flush();
    return app.text('timeline-current');
  };
  return { file, original, app, zoomTo, jump, root: () => app.store.getState().domain };
}

function lineAt(root: DomainProject, year: number, id: string) {
  const f = featureByIdAt(root, timePointYear(year), asFeatureId(id));
  if (f === undefined) return undefined;
  if (f.kind !== FEATURE_KIND.Line) throw new Error(`${id} が線ではない`);
  const store = verticesAt(root, timePointYear(year)).byId;
  return f.vertexIds.map((v) => ({ id: String(v), at: [store.get(v)!.coordinate.lon, store.get(v)!.coordinate.lat] as At }));
}
function expectLine(root: DomainProject, year: number, points: readonly At[]) {
  const got = lineAt(root, year, APPIA)!;
  expect(got, `${String(year)} 年の頂点の数`).toHaveLength(points.length);
  points.forEach((p, i) => expect(Math.hypot(got[i]!.at[0] - p[0], got[i]!.at[1] - p[1]), `${String(year)} 年の ${String(i)} 番目`).toBeLessThan(0.001));
}

it.skipIf(!existsSync(samplePath))('25 紀元前の年は負の数で移動でき、紀元前1年と1年の間に0年がある', async () => {
  const { jump } = await openSample();
  expect(await jump('-312')).toBe('紀元前312年');
  expect(await jump('－291')).toBe('紀元前291年');
  expect(await jump('-1')).toBe('紀元前1年');
  fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, RAIL_STRINGS.unitYear) }));
  expect(screen.getByTestId('timeline-current').textContent).toBe('0年');
});

it.skipIf(!existsSync(samplePath))('25 端の頂点を次の町へ動かし、辺の中点を元の端へ戻すと、街道がその年から延びる', async () => {
  const { file, original, app, zoomTo, jump, root } = await openSample();
  await app.click('mode-view');
  await zoomTo([15.2, 41.1], 130);
  await jump('-291');
  await app.tap('map-input-layer', ...middle(ROME, TARRACINA));
  expect(app.text('app-active-feature')).toBe(APPIA);
  await app.click('tool-edit.vertex');
  await app.drag(CAPUA, VENUSIA);
  await app.drag(middle(FORMIAE, VENUSIA), CAPUA);
  await app.drag(middle(CAPUA, VENUSIA), BENEVENTUM);
  const to291 = [ROME, TARRACINA, FORMIAE, CAPUA, BENEVENTUM, VENUSIA];
  expectLine(root(), -291, to291);
  expectLine(root(), -292, [ROME, TARRACINA, FORMIAE, CAPUA]);

  // 3 回の Ctrl+Z で延ばす操作をする前へ戻り、3 回の Ctrl+Y でもう一度延びる。
  const extended = root();
  for (let i = 0; i < 3; i += 1) await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(projectsEqual(root(), original)).toBe(true);
  for (let i = 0; i < 3; i += 1) await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(projectsEqual(root(), extended)).toBe(true);

  await jump('-281');
  await app.drag(VENUSIA, TARENTUM);
  await app.drag(middle(BENEVENTUM, TARENTUM), VENUSIA);
  await jump('-264');
  await app.drag(TARENTUM, BRUNDISIUM);
  await app.drag(middle(VENUSIA, BRUNDISIUM), TARENTUM);

  // トラヤヌス街道: 両端をアッピア街道の頂点の上に配置すると、同じ頂点を使う。
  await jump('109');
  await app.key('Escape');
  await zoomTo([16.4, 41.0], 190);
  await app.click('tool-add.line');
  for (const p of [BENEVENTUM, CANUSIUM, BARIUM, BRUNDISIUM]) await app.tap('add-input-layer', p[0], p[1]);
  await app.click('add-complete');
  act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: 'トラヤヌス街道' } }); });
  await app.click('add-save');
  const saved = root();
  const traiana = app.text('app-active-feature');
  expect(saved.histories.find((h) => String(h.featureId) === APPIA)!.series.entries.map((e) => e.start.year)).toEqual([-312, -291, -281, -264]);
  expectLine(saved, -312, [ROME, TARRACINA, FORMIAE, CAPUA]);
  expectLine(saved, -282, to291);
  expectLine(saved, -265, [...to291, TARENTUM]);
  for (const year of [-264, 109]) expectLine(saved, year, [...to291, TARENTUM, BRUNDISIUM]);
  expect(lineAt(saved, 108, traiana)).toBeUndefined();
  const appia = lineAt(saved, 109, APPIA)!, branch = lineAt(saved, 109, traiana)!;
  expect(branch).toHaveLength(4);
  expect([branch[0]!.id, branch[3]!.id]).toEqual([appia[4]!.id, appia[7]!.id]);

  const reopened = loadTmapBytes('after.gimoza', buildTmap({ manifest: serialize(saved), baseMapImage: file.baseMapImage }));
  if (!reopened.ok) throw new Error(reopened.reason);
  const restored = manifestToProject(reopened.manifest);
  expect(projectsEqual(restored, saved)).toBe(true);
  expect(checkConsistency(restored, getCalendar(restored.settings.calendarId)).ok).toBe(true);
}, 30_000);
