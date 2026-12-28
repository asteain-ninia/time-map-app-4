// 地図の上端より外と上端のすぐ近くを押すと北極、下端は南極として扱う。面の追加・穴と飛び地・分断線を App の画面で
// 確認する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { asFeatureId } from '../domain/ids';
import { FEATURE_KIND, referencedVertexIds } from '../domain/feature';
import { createGeoParams } from '../domain/geo/geo-params';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';
import { shapeAreaKm2 } from '../domain/world-ring/recorded-shape';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { project } from './fixtures-vanish-shape';
import { box, circle, face, N, oneYear, S, type Face } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';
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
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Point = readonly [number, number];
const GEO = createGeoParams(40_000, 0);
const YEAR = timePointYear(1000);
const domainOf = (app: AppBench): DomainProject => app.store.getState().domain;

async function open(...faces: readonly Face[]): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project(faces.map(oneYear)));
  await app.moveTo(1000);
  await app.click('mode-view');
  return app;
}
const tap = async (app: AppBench, layer: string, points: readonly Point[]): Promise<void> => {
  for (const [lon, lat] of points) await app.tap(layer, lon, lat);
};
const facesOf = (app: AppBench) => featuresAt(domainOf(app), YEAR).flatMap((f) => (f.kind === FEATURE_KIND.Leaf ? [f] : []));
/** 地物 `id` の頂点のうち、緯度 85 度より極に近いもの。 */
const polarPoints = (app: AppBench, id: string): Point[] => {
  const store = verticesAt(domainOf(app), YEAR);
  return referencedVertexIds(facesOf(app).find((f) => f.id === asFeatureId(id))!)
    .map((v) => getVertex(store, v)!.coordinate).filter(({ lat }) => Math.abs(lat) > 85).map(({ lon, lat }) => [Math.round(lon), lat] as const);
};
const areasOf = (app: AppBench): number[] => {
  const store = verticesAt(domainOf(app), YEAR);
  return facesOf(app).map((f) => shapeAreaKm2(f.shape, (id) => getVertex(store, id)?.coordinate, GEO));
};
const newId = (app: AppBench, known: readonly string[]): string => facesOf(app).map((f) => String(f.id)).find((id) => !known.includes(id))!;
async function saveNamed(app: AppBench): Promise<void> {
  await screen.findByTestId('add-name');
  act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい国' } }); });
  await app.click('add-save');
  await waitFor(() => expect(app.has('add-name')).toBe(false));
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

describe('［面を追加］', () => {
  it.each([
    ['上の端より外', 96, 90], ['上の端のすぐ近く', 89.5, 90], ['下の端より外', -96, -90], ['下の端のすぐ近く', -89.5, -90],
  ] as const)('%sを押すと極の頂点になり、国境線がまっすぐ極へ届く', async (_, pressed, pole) => {
    const app = await open();
    const start = domainOf(app);
    await app.click('tool-add.area');
    await tap(app, 'add-input-layer', [[0, pole * 0.6], [40, pole * 0.6], [110, pressed]]);
    expect(app.text('add-vertex-count')).toBe('3');
    await app.click('add-complete');
    await saveNamed(app);
    expect(polarPoints(app, newId(app, [])).sort()).toEqual([[0, pole], [40, pole]].sort());
    await expectKept(app, start);
  });

  it('線情報と点情報は、地図の外には配置できないと今までどおり断る', async () => {
    const app = await open();
    for (const tool of ['tool-add.line', 'tool-add.point']) {
      await app.click(tool);
      await app.tap('add-input-layer', 0, 96);
      expect(app.text('option-bar-next-step')).toContain('世界の外には配置できません');
    }
  });

  it('カーソルの下見も、押したときと同じ極の点になる', async () => {
    const app = await open();
    await app.click('tool-add.area');
    await tap(app, 'add-input-layer', [[0, 50]]);
    await app.hover('add-input-layer', 30, 96);
    expect(app.text('option-bar-next-step')).not.toContain('世界の外');
  });
});

it('隣の面の極の頂点のそばを押すと、その頂点を共有する', async () => {
  const app = await open(face('B', { at: [[0, 60], [40, 60], [40, 90], [0, 90]] }));
  await app.click('tool-add.area');
  await tap(app, 'add-input-layer', [[40, 60], [80, 60], [40, 96]]);
  await app.click('add-complete');
  await saveNamed(app);
  const added = facesOf(app).find((f) => f.id === asFeatureId(newId(app, ['B'])))!;
  const store = verticesAt(domainOf(app), YEAR);
  const shared = referencedVertexIds(facesOf(app).find((f) => f.id === asFeatureId('B'))!)
    .find((id) => getVertex(store, id)!.coordinate.lat === 90 && getVertex(store, id)!.coordinate.lon === 40)!;
  expect(referencedVertexIds(added)).toContain(shared);
  expect(checkConsistency(domainOf(app), getCalendar('gregorian')).inconsistencies).toEqual([]);
});

it('吸着を切ると、端のすぐ近くは押した所に置き、地図の外は極のままである', async () => {
  const app = await open();
  act(() => app.store.getState().setSnapSettings({ enabled: false }));
  await app.click('tool-add.area');
  await tap(app, 'add-input-layer', [[0, 50], [40, 89.5], [80, 96]]);
  await app.click('add-complete');
  await saveNamed(app);
  expect(polarPoints(app, newId(app, [])).map(([, lat]) => Math.round(lat * 10) / 10).sort()).toEqual([89.5, 90, 90]);
});

describe('［穴・飛び地］', () => {
  it.each([
    ['穴', face('A', circle(20, N)), [10, 40], [[0, 60], [40, 60], [20, 96]], 'hole'],
    ['1 点目が極の穴', face('A', circle(20, N)), [10, 40], [[20, 89.5], [0, 60], [40, 60]], 'hole'],
    ['飛び地', face('A', box(-50, 0, 50, 30)), [10, 10], [[0, -60], [40, -60], [20, -96]], 'territory'],
    ['1 点目が極の飛び地', face('A', box(-50, 0, 50, 30)), [10, 10], [[20, -96], [0, -60], [40, -60]], 'territory'],
  ] as const)('%sも、極の頂点からまっすぐ下ろせる', async (_, a, target, points, kind) => {
    const app = await open(a);
    const start = domainOf(app);
    await app.click('tool-edit.ring');
    await tap(app, 'ring-edit-input-layer', [target, ...points]);
    expect(app.text('ring-edit-vertex-count')).toBe('3');
    await app.click('ring-edit-confirm');
    expect(app.text('ring-edit-message')).toBe('');
    expect(facesOf(app)[0]!.shape.rings.map((r) => r.kind)).toEqual(['territory', kind]);
    expect(polarPoints(app, 'A').map(([lon]) => lon).sort()).toEqual([0, 40]);
    await expectKept(app, start);
  });
});

describe('［分割］', () => {
  const cut = async (app: AppBench, target: Point, line: readonly Point[]): Promise<void> => {
    await app.click('tool-edit.knife');
    await tap(app, 'knife-input-layer', [target, ...line]);
    await app.click('knife-confirm-cut');
  };
  it.each([
    ['地図の外', 96], ['端のすぐ近く', 89.5],
  ] as const)('海岸から%sを押して別の海岸へ出ると、極を囲む土地が半分に割れる', async (_, pressed) => {
    const app = await open(face('A', circle(60, N)), face('B', { at: circle(60, N).at, side: S }));
    const start = domainOf(app);
    await cut(app, [10, 70], [[-30, 50], [70, pressed], [150, 50]]);
    await screen.findByTestId('knife-confirm-inheritor');
    await app.click('knife-confirm-inheritor');
    await saveNamed(app);
    expect(facesOf(app)).toHaveLength(3);
    const areas = areasOf(app).sort((a, b) => a - b);
    expect(areas[0]! / areas[1]!).toBeCloseTo(1, 2);
    await expectKept(app, start);
  });

  it('普通の面でも、地図の外を押した線はまっすぐ極へ向かう', async () => {
    const app = await open(face('A', { at: [[-85, 60], [0, 60], [85, 60], [85, 90], [0, 90], [-85, 90]] }));
    const start = domainOf(app);
    await cut(app, [10, 70], [[17, 40], [-60, 96]]);
    await screen.findByTestId('knife-confirm-inheritor');
    await app.click('knife-confirm-inheritor');
    await saveNamed(app);
    const areas = areasOf(app).sort((a, b) => a - b);
    expect(areas[0]! / (areas[0]! + areas[1]!)).toBeCloseTo((85 - 17) / 170, 2);
    await expectKept(app, start);
  });

  it('海岸から極までの 1 本だけでは、理由を言って断る', async () => {
    const app = await open(face('A', circle(60, N)));
    const start = domainOf(app);
    await cut(app, [10, 70], [[0, 50], [0, 96]]);
    await waitFor(() => expect(app.text('option-bar-next-step')).toContain('極で終わっている'));
    expect(domainOf(app)).toBe(start);
  });
});
