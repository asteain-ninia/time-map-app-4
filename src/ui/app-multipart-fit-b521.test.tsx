// B521: 実際の結合・穴あけの確定後、一覧から飛び地のある面へ寄る。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import { checkConsistency, type DomainProject } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { wrapLonDeg } from '../domain/geo/longitude';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { hist, leafOf, verts } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import { LONGITUDE_SHIFT_TEXT } from './map/strings';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); captured.stores.length = 0; vi.restoreAllMocks(); });
const Y = timePointYear(1200);
const WAIT = { interval: 10, timeout: 3000 };

/** 170..178 と 182..190 の離れた面。対照は両方を170度西に移す。 */
function world(shift: number): DomainProject {
  return { ...buildEmptyProject(), histories: [['a', 170, 178], ['b', 182, 190]].map(([id, w, e]) => {
    const name = String(id);
    const points = [[w, -20], [e, -20], [e, 20], [w, 20]].map(([lon, lat], i) => [`${name}${String(i)}`, wrapLonDeg(Number(lon) - shift), Number(lat)] as const);
    return hist(name, [{ year: 1000, features: [leafOf(name, points.map(p=>p[0]))], vertices: verts(points) }]);
  }) };
}
async function start(shift: number): Promise<AppBench> {
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world(shift));
  await app.moveTo(1200);
  await app.click('mode-view');
  act(() => fireEvent.click(screen.getByRole('button', { name: shift === 0 ? LONGITUDE_SHIFT_TEXT.presetPacific : LONGITUDE_SHIFT_TEXT.presetPrimeMeridian })));
  await app.flush();
  return app;
}
async function merge(app: AppBench, shift: number): Promise<string> {
  const before = app.store.getState().domain;
  await app.click('tool-edit.merge');
  await app.tap('merge-input-layer', 174 - shift, 0);
  await app.tap('merge-input-layer', 186 - shift, 0);
  await app.click('merge-confirm');
  await app.click('merge-parent-none');
  await app.click('merge-options-confirm');
  await waitFor(() => expect(app.store.getState().domain).not.toBe(before), WAIT);
  const after = featuresAt(app.store.getState().domain, Y);
  expect(after).toHaveLength(1);
  return String(after[0]!.id);
}
async function drill(app: AppBench, shift: number): Promise<void> {
  const before = app.store.getState().domain;
  await app.click('tool-edit.drill');
  await app.tap('drill-input-layer', 172 - shift, 0);
  for (const [lon, lat] of [[171,-8],[177,-8],[177,8],[171,8]] as const) await app.tap('drill-input-layer', lon - shift, lat);
  await app.click('drill-confirm');
  const input = await screen.findByTestId('add-name', undefined, WAIT);
  fireEvent.change(input, { target: { value: '新しい片' } });
  await app.click('add-save');
  await waitFor(() => expect(app.store.getState().domain).not.toBe(before), WAIT);
  expect(featuresAt(app.store.getState().domain, Y)).toHaveLength(2);
}
const cameraMatches = (app: AppBench, center: number, zoom: number): void => {
  const cam = app.store.getState().camera;
  expect(wrapLonDeg(cam.centerLon - center)).toBeCloseTo(0, 6);
  expect(cam.centerLat).toBeCloseTo(0, 6);
  expect(cam.zoom).toBeCloseTo(zoom, 6);
};
/** 球面積は矩形の経度幅と緯度の正弦差から別に求める。 */
const boxArea = (width: number, latitude: number): number => (40075 / (2*Math.PI)) ** 2 * width * Math.PI / 180 * 2 * Math.sin(latitude * Math.PI / 180);
const readArea = (app: AppBench): number => Number.parseFloat(app.text('area-value').replaceAll(',', ''));
const worldZoom = 600 / (40 * 1.4);
async function choose(app: AppBench, id: string): Promise<void> {
  await app.click(`feature-list-item-${id}`);
  expect(String(app.store.getState().activeFeature)).toBe(id);
  expect(screen.getByTestId(`ledger-row-${id}`)).toHaveAttribute('aria-selected', 'true');
}
describe('B521: 複数の外周を持つ地物へ寄る', () => {
  it.each([0,170])('結合してから一覧の行と全体表示を押しても、180度の反対側へ飛ばない（西への移動 %d 度）', async shift => {
    const app = await start(shift);
    const id = await merge(app,shift);
    const after = app.store.getState().domain;
    await choose(app,id);
    expect(readArea(app)).toBeCloseTo(boxArea(16,20),1);
    cameraMatches(app,180-shift,worldZoom);
    await app.click('map-fit-all');
    cameraMatches(app,180-shift,worldZoom);
    expect(app.store.getState().domain).toBe(after);
    expect(checkConsistency(after,getCalendar('gregorian')).inconsistencies).toEqual([]);
  });
  it.each([0,170])('片方に穴をあけても、残りの飛び地も含む幅へ寄り、新しい片だけにも寄れる（西への移動 %d 度）', async shift => {
    const app = await start(shift);
    const id = await merge(app,shift);
    await drill(app,shift);
    const after = app.store.getState().domain;
    const newId = String(featuresAt(after,Y).find(f=>String(f.id)!==id)!.id);
    await choose(app,id);
    expect(readArea(app)).toBeCloseTo(boxArea(16,20)-boxArea(6,8),1);
    cameraMatches(app,180-shift,worldZoom);
    await choose(app,newId);
    expect(readArea(app)).toBeCloseTo(boxArea(6,8),1);
    cameraMatches(app,174-shift,600/(16*1.4));
    await app.click('map-fit-all');
    cameraMatches(app,180-shift,worldZoom);
    expect(app.store.getState().domain).toBe(after);
    expect(checkConsistency(after,getCalendar('gregorian')).inconsistencies).toEqual([]);
  });
  it('集約地物を一覧から選んでも、全体表示と同じ日付変更線側に寄る', async () => {
    Element.prototype.scrollIntoView = () => {};
    const a=leafTile('a',170,-20,8,40,'p');
    const b=leafTile('b',-178,-20,8,40,'p');
    const app=await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
      ...buildEmptyProject(), histories: [
        history('a',[{year:1000,features:[a.feature],vertices:a.vertices}]),
        history('b',[{year:1000,features:[b.feature],vertices:b.vertices}]),
        history('p',[{year:1000,features:[aggregate('p',['a','b'])],vertices:[]}]),
      ],
    });
    await app.moveTo(1200);
    await choose(app,'p');
    expect(readArea(app)).toBeCloseTo(boxArea(16,20),1);
    cameraMatches(app,180,worldZoom);
    await app.click('map-fit-all');
    cameraMatches(app,180,worldZoom);
  });

});
