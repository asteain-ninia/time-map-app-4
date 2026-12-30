// B890/B1287–1289: 点の見た目は歴史の錨にあり、右欄と錨編集が同じ値を使う。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature, createPointFeature, FEATURE_KIND, type PointFeature } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import { pointIconOf, pointSizeOf, type PointAppearance } from '../domain/point-appearance';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { createVertex, getVertex } from '../domain/vertex';
import { timePointYear } from '../domain/time/time-point';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, clientOf, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import { STYLE_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async importActual => {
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const calendar = getCalendar('gregorian');
const color = createColorInfo(false, '#102030', '#405060', '#708090');
const attrs = createBasicAttributes('点の名前', 0, 9999);
const vertex = createVertex(asVertexId('p-v'), { lon: 4, lat: 5 });
const pointHistory = (rows: readonly (readonly [number, PointAppearance])[]) =>
  history('p', rows.map(([year, appearance]) => ({
    year, features: [createPointFeature(fid('p'), attrs, color, vertex.id, {
      ...appearance, kindLabel: '城', referenceName: '資料', detailDocument: 'メモ',
    })], vertices: [vertex],
  })));
const lineVertices = [createVertex(asVertexId('l-v1'), { lon: 20, lat: 5 }), createVertex(asVertexId('l-v2'), { lon: 23, lat: 8 })];
const line = createLineFeature(fid('l'), createBasicAttributes('線', 0, 0), color, lineVertices.map(v => v.id));
const area = leafTile('a', 30, 4, 4, 4);
const project = (rows: Parameters<typeof pointHistory>[0]): DomainProject => ({
  ...buildEmptyProject(),
  histories: [
    pointHistory(rows),
    history('l', [1000, 1300].map(year => ({ year, features: [line], vertices: lineVertices }))),
    history('a', [1000, 1300].map(year => ({ year, features: [area.feature], vertices: area.vertices }))),
  ],
});
const root = (app: AppBench) => app.store.getState().domain;
const entries = (p: DomainProject, id = 'p') => p.histories.find(h => h.featureId === fid(id))!.series.entries;
const point = (p: DomainProject, index: number): PointFeature => {
  const f = entries(p)[index]!.anchor.snapshot.features[0]!;
  if (f.kind !== FEATURE_KIND.Point) throw new Error('not a point');
  return f;
};
const appearances = (p: DomainProject) => entries(p).map((entry, i) =>
  [entry.start.year, pointIconOf(point(p, i)), pointSizeOf(point(p, i))]);
const select = (app: AppBench, id: string) => act(() => app.store.getState().setActiveFeature(fid(id)));
async function start(p: DomainProject, year: number): Promise<AppBench> {
  expect(checkConsistency(p, calendar).inconsistencies).toEqual([]);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, p);
  await app.moveTo(year);
  await app.click('mode-view');
  select(app, 'p');
  await app.flush();
  return app;
}
const iconInput = () => screen.getByLabelText(STYLE_STRINGS.pointIconLabel) as HTMLSelectElement;
const sizeInput = () => screen.getByLabelText(STYLE_STRINGS.pointSizeLabel) as HTMLSelectElement;
function change(icon: PointAppearance['pointIcon'], size: PointAppearance['pointSize']): void {
  act(() => {
    if (icon !== undefined) fireEvent.change(iconInput(), { target: { value: icon } });
    if (size !== undefined) fireEvent.change(sizeInput(), { target: { value: size } });
  });
}
async function shortcut(app: AppBench, key: 'z' | 'y' | 'o'): Promise<void> {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key(key, { ctrlKey: true, code: `Key${key.toUpperCase()}` });
}
async function undoRedoZip(app: AppBench, before: DomainProject): Promise<void> {
  const after = serialize(root(app));
  expect(checkConsistency(root(app), calendar).inconsistencies).toEqual([]);
  await shortcut(app, 'z');
  expect(serialize(root(app))).toEqual(serialize(before));
  await shortcut(app, 'y');
  expect(serialize(root(app))).toEqual(after);
  const loaded = loadTmapBytes('/tmp/b890.gimoza', buildTmap({ manifest: after, baseMapImage: new Uint8Array() }));
  if (!loaded.ok) throw new Error(loaded.reason);
  app.api.next = async () => loaded;
  await shortcut(app, 'o');
  expect(serialize(root(app))).toEqual(after);
}

describe('点情報の見た目を右サイドバーで編集する', () => {
  it('旧記録の既定は丸・中。各項目はその値が変わる次の錨まで独立に引き継ぎ、保存・Undo/Redo・ZIP再開で残る', async () => {
    const app = await start(project([
      [1000, {}], [1200, {}], [1300, { pointSize: 'large' }],
      [1500, { pointIcon: 'square', pointSize: 'large' }],
      [1700, { pointIcon: 'square', pointSize: 'small' }],
    ]), 1100);
    const before = root(app);
    expect(iconInput().value).toBe('circle');
    expect(sizeInput().value).toBe('medium');
    expect([...iconInput().options].map(o => o.value)).toEqual(['circle', 'square', 'triangle', 'star', 'double-circle']);
    expect([...sizeInput().options].map(o => o.value)).toEqual(['small', 'medium', 'large']);
    expect((screen.getByTestId('save-button') as HTMLButtonElement).disabled).toBe(true);
    change('star', 'small');
    expect(iconInput().value).toBe('star');
    expect(sizeInput().value).toBe('small');
    expect(root(app)).toBe(before);
    await app.click('save-button');
    const after = root(app);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.text('app-can-undo')).toBe('1');
    expect(appearances(after)).toEqual([
      [1000, 'circle', 'medium'], [1100, 'star', 'small'], [1200, 'star', 'small'],
      [1300, 'star', 'large'], [1500, 'square', 'large'], [1700, 'square', 'small'],
    ]);
    expect(entries(after)[0]).toBe(entries(before)[0]);
    expect(entries(after).slice(-2)).toEqual(entries(before).slice(-2));
    expect(after.histories.slice(1)).toEqual(before.histories.slice(1));
    for (const entry of entries(after)) {
      expect(entry.anchor.snapshot.features[0]).toMatchObject({
        attributes: attrs, color, vertexId: vertex.id, kindLabel: '城', referenceName: '資料', detailDocument: 'メモ',
      });
      expect(entry.anchor.snapshot.vertices.byId.get(vertex.id)).toEqual(vertex);
    }
    await undoRedoZip(app, before);
    await app.moveTo(1300);
    select(app, 'p');
    await app.flush();
    expect([iconInput().value, sizeInput().value]).toEqual(['star', 'large']);
  });

  it('丸・中に戻した項目は鍵ごと書かない。線と面の欄には出さない', async () => {
    const app = await start(project([[1000, { pointIcon: 'double-circle', pointSize: 'large' }]]), 1000);
    change('circle', 'medium');
    await app.click('save-button');
    expect(point(root(app), 0)).not.toHaveProperty('pointIcon');
    expect(point(root(app), 0)).not.toHaveProperty('pointSize');
    for (const id of ['l', 'a']) {
      select(app, id);
      await app.flush();
      expect(screen.queryByLabelText(STYLE_STRINGS.pointIconLabel)).toBeNull();
      expect(screen.queryByLabelText(STYLE_STRINGS.pointSizeLabel)).toBeNull();
    }
  });

  it('錨編集で異なる側から別々の見た目を写し、選んだ錨以外・位置・他の属性を変えない', async () => {
    const app = await start(project([
      [1000, { pointIcon: 'square', pointSize: 'small' }],
      [1300, {}], [1500, { pointIcon: 'star', pointSize: 'large' }],
    ]), 1300);
    const before = root(app);
    const old = entries(before);
    await app.click(`anchor-edit-open-${old[1]!.anchor.id}`);
    expect(app.text('anchor-edit-row-pointIcon')).toContain('丸');
    expect(app.text('anchor-edit-row-pointSize')).toContain('中');
    await app.click('anchor-edit-pointIcon-older');
    await app.click('anchor-edit-pointSize-newer');
    await app.click('anchor-edit-confirm');
    const after = root(app);
    expect(app.has('anchor-edit')).toBe(false);
    expect(appearances(after)).toEqual([
      [1000, 'square', 'small'], [1300, 'square', 'large'], [1500, 'star', 'large'],
    ]);
    expect(entries(after)[0]).toBe(old[0]);
    expect(entries(after)[2]).toBe(old[2]);
    expect(entries(after).map(e => [e.anchor.id, e.start, e.end])).toEqual(old.map(e => [e.anchor.id, e.start, e.end]));
    expect(point(after, 1)).toEqual({ ...point(before, 1), pointIcon: 'square', pointSize: 'large' });
    expect(entries(after)[1]!.anchor.snapshot.vertices).toEqual(old[1]!.anchor.snapshot.vertices);
    await undoRedoZip(app, before);
  });

  it('等しい既定値を写すことはできず、線と面の錨編集には点の行がない', async () => {
    const app = await start(project([[1000, {}], [1300, {}]]), 1300);
    await app.click(`anchor-edit-open-${entries(root(app))[1]!.anchor.id}`);
    expect(app.has('anchor-edit-row-pointIcon')).toBe(true);
    expect(app.has('anchor-edit-row-pointSize')).toBe(true);
    expect((screen.getByTestId('anchor-edit-pointIcon-older') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('anchor-edit-pointSize-older') as HTMLInputElement).disabled).toBe(true);
    await app.click('anchor-edit-cancel');
    for (const id of ['l', 'a']) {
      select(app, id);
      await app.flush();
      await app.click(`anchor-edit-open-${entries(root(app), id)[1]!.anchor.id}`);
      expect(app.has('anchor-edit-row-pointIcon')).toBe(false);
      expect(app.has('anchor-edit-row-pointSize')).toBe(false);
      await app.click('anchor-edit-cancel');
    }
  });
});
const overlapPoint = (reverse = false): DomainProject => {
  const p = project([
    [1000, { pointSize: 'large' }], // large circle
    [1300, { pointIcon: 'square', pointSize: 'large' }],
    [1500, { pointIcon: 'square', pointSize: 'small' }],
  ]);
  const a = leafTile('a', -15, -15, 45, 45);
  const lv = [
    createVertex(asVertexId('tie-l0'), { lon: -15, lat: 5 }),
    createVertex(asVertexId('tie-l1'), { lon: 24, lat: 5 }),
  ];
  const l = createLineFeature(fid('l'), createBasicAttributes('線', 0, 0), color, lv.map(v => v.id));
  const histories = [
    p.histories[0]!,
    history('l', [{ year: 1000, features: [l], vertices: lv }]),
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
  ];
  return { ...p, histories: reverse ? histories.reverse() : histories };
};
function markerOffset(dx = 7.9, dy = 7.9): readonly [number, number] {
  const { clientX, clientY } = clientOf(4, 5);
  const hook = (window as unknown as {
    __E2E__: { screenToWorld: (x: number, y: number) => { lon: number; lat: number } };
  }).__E2E__;
  // 7.9px fits inside the large square, while hypot(7.9,7.9) > 11px
  // (large circle's 8px radius + 3px allowance). Not tied to map zoom.
  const p = hook.screenToWorld(clientX + dx, clientY + dy);
  return [p.lon, p.lat];
}
const hide = async (app: AppBench, id: string, yes: boolean): Promise<void> => {
  act(() => app.store.getState().setFeatureHidden(fid(id), yes));
  await app.flush();
};
describe('点の印を地図から掴む（B890）', () => {
  it.each([false, true])('円・四角・大きさと、線・面の選択（順序逆=%s）', async reverse => {
    const app = await start(overlapPoint(reverse), 1100);
    const initial = root(app);
    await app.click('tool-edit.select');
    await app.tap('map-input-layer', 4, 5);
    expect(app.text('app-active-feature')).toBe('p');
    await hide(app, 'p', true);
    await app.tap('map-input-layer', 4, 5);
    expect(app.text('app-active-feature')).toBe('l');
    await hide(app, 'l', true);
    await app.tap('map-input-layer', 4, 5);
    expect(app.text('app-active-feature')).toBe('a');
    await hide(app, 'p', false);
    await app.tap('map-input-layer', ...markerOffset());
    expect(app.text('app-active-feature')).toBe('a'); // large circle misses corner
    await app.moveTo(1300);
    await app.tap('map-input-layer', ...markerOffset());
    expect(app.text('app-active-feature')).toBe('p'); // large square hits
    expect(app.text('app-active-vertex')).toBe('');
    await app.moveTo(1500);
    await app.tap('map-input-layer', ...markerOffset());
    expect(app.text('app-active-feature')).toBe('a'); // small square misses
    // 小四角の外側でも、中心から8pxまでは点の領域。すぐ外は下の面を選ぶ。
    await app.tap('map-input-layer', ...markerOffset(0, -7.9));
    expect(app.text('app-active-feature')).toBe('p');
    await app.tap('map-input-layer', ...markerOffset(0, -8.1));
    expect(app.text('app-active-feature')).toBe('a');
    expect(serialize(root(app))).toEqual(serialize(initial));
  });
  it.each(['vertex', 'move'] as const)('四角の角から %s で移動し、見た目と履歴を保つ', async tool => {
    const app = await start(overlapPoint(), 1300);
    await hide(app, 'l', true);
    await app.click(`tool-edit.${tool}`);
    act(() => app.store.getState().setSnapSettings({ enabled: false }));
    await app.flush();
    const before = root(app);
    const from = markerOffset();
    if (tool === 'vertex') {
      await app.tap('map-input-layer', ...from);
      expect([...app.store.getState().selection.vertexIds]).toEqual([vertex.id]);
      await app.drag(from, [11, 10]);
    } else {
      // Whole point movement is a fixed delta, not a jump from the clicked corner.
      await app.drag(from, [from[0] + 7, from[1] + 5]);
    }
    const after = root(app);
    const at = timePointYear(1300);
    const f = featureByIdAt(after, at, fid('p'));
    if (f?.kind !== FEATURE_KIND.Point) throw new Error('点情報がない');
    const c = getVertex(verticesAt(after, at), f.vertexId)?.coordinate;
    expect(c?.lon).toBeCloseTo(11, 6);
    expect(c?.lat).toBeCloseTo(10, 6);
    expect(f.vertexId).not.toBe(vertex.id);
    expect([pointIconOf(f), pointSizeOf(f)]).toEqual(['square', 'large']);
    const later = featureByIdAt(after, timePointYear(1500), fid('p'));
    if (later?.kind !== FEATURE_KIND.Point) throw new Error('点情報がない');
    expect([pointIconOf(later), pointSizeOf(later)]).toEqual(['square', 'small']);
    const lc = getVertex(verticesAt(after, timePointYear(1500)), later.vertexId)?.coordinate;
    expect(lc?.lon).toBeCloseTo(11, 6);
    expect(lc?.lat).toBeCloseTo(10, 6);
    expect(entries(after)[0]).toEqual(entries(before)[0]);
    expect(entries(after, 'l')).toEqual(entries(before, 'l'));
    expect(entries(after, 'a')).toEqual(entries(before, 'a'));
    expect(app.has('conflict-dialog')).toBe(false);
    expect(app.text('app-can-undo')).toBe('1');
    await undoRedoZip(app, before);
  });
});
