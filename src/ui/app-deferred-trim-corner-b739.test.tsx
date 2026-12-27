// B739: 先の削りで入れられなかった切り口が、後の削りで別番号になっていた。App の追加・頂点削除・
// 重なりの画面・共有頂点の移動・ZIP の読み戻し・Undo/Redo を通して確認する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { fid, history } from '../domain/deletion/fixtures';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createLineFeature, createPointFeature, referencedVertexIds } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence';
import { timePointYear as y } from '../domain/time/time-point';
import { getCalendar } from '../domain/time/calendar';
import { createVertex } from '../domain/vertex';
import { checkVertexCoordinateInvariant } from '../domain/vertex-coordinate-invariant';
import { worldOverlapDeg2 } from '../domain/world-ring/world-land';
import { buildTmap } from '../shell/io/tmap';
import { loadTmapBytes } from '../shell/io/load';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { hist } from './fixtures-vanish-shape';
import { box, face, landAt } from './fixtures-world-circling';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });
vi.setConfig({ testTimeout: 30_000 });
const CAL = getCalendar('gregorian');
const root = (app: AppBench) => app.store.getState().domain;
const rec = (app: AppBench) => serialize(root(app));
type P = readonly [number, number];

function otherHistories(): DomainProject['histories'] {
  // 同座標の無関係な点と線も、同じ番号に寄せない（FR-30）。
  const c = createColorInfo(false, '#102030', '#405060', '#708090');
  const p = createVertex(asVertexId('v-unrelated-point'), { lon: 31, lat: 6.75 });
  const a = createVertex(asVertexId('v-unrelated-line-a'), { lon: 31, lat: 6.75 });
  const b = createVertex(asVertexId('v-unrelated-line-b'), { lon: 45, lat: 6.75 });
  return [
    history('point', [{ year: 1000, features: [createPointFeature(fid('point'), createBasicAttributes('点', 0, 1), c, p.id)], vertices: [p] }]),
    history('line', [{ year: 1000, features: [createLineFeature(fid('line'), createBasicAttributes('線', 0, 1), c, [a.id, b.id])], vertices: [a, b] }]),
  ];
}

async function start(future: 'same' | 'different' | 'none' = 'same', reverse = false, withOthers = false) {
  const a = face('K', box(0, 0, 40, 30));
  const b = future === 'different' ? face('K', { at: [[0, 0], [40, 0], [40, 30], [0, 40]] }) : a;
  const tile = (t: typeof a) => ({ features: [withName(t.feature, '国')], vertices: t.vertices });
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: [hist('K', [{ year: 1000, ...tile(a) }, ...(future === 'none' ? [] : [{ year: 1300, ...tile(b) }])]),
      ...(withOthers ? otherHistories() : [])],
  };
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  await app.click('mode-view'); await app.moveTo(1100); await app.click('tool-add.area');
  const points: P[] = [[16, 26], [31, 26], [31, -8], [18, -8]];
  for (const [lon, lat] of reverse ? [points[0]!, points[3]!, points[2]!, points[1]!] : points) {
    await app.tap('add-input-layer', lon, lat);
  }
  await app.click('add-complete');
  act(() => {
    fireEvent.change(screen.getByTestId('add-name'), { target: { value: '州' } });
    fireEvent.change(screen.getByTestId('add-parent'), { target: { value: 'K' } });
  });
  await app.flush();
  const before = root(app);
  await app.click('add-save');
  await waitFor(() => expect(root(app)).not.toBe(before));
  const dd = featuresAt(root(app), y(1100)).find(f => f.directDomain === true)!;
  const child = featuresAt(root(app), y(1100)).find(f => f.attributes.name === '州')!;
  expect(dd).toBeDefined(); expect(child).toBeDefined();
  return { app, dd: dd.id, child: child.id };
}

async function undoRedo(app: AppBench, before: ReturnType<typeof rec>) {
  const after = rec(app);
  await app.click('tool-edit.select'); act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' }); expect(rec(app)).toEqual(before);
  await app.key('y', { ctrlKey: true, code: 'KeyY' }); expect(rec(app)).toEqual(after);
}

async function remove(app: AppBench, dd: string, child: string, year = 1200) {
  await app.moveTo(year); await app.click('tool-edit.select');
  act(() => app.store.getState().setActiveFeature(fid(dd))); await app.flush();
  await app.click('tool-edit.vertex'); await app.tap('map-input-layer', 40, 30);
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  const before = root(app);
  await app.key('Delete', { code: 'Delete' });
  if (app.has('vertex-delete-impact-confirm')) await app.click('vertex-delete-impact-confirm');
  await waitFor(() => expect(app.has('conflict-dialog') || root(app) !== before).toBe(true));
  // 競合行の全てで州を優先する。元の入力と同じ確定入口を通す。
  for (let i = 0; i < 8 && app.has('conflict-dialog'); i++) {
    const radios = [...screen.getByTestId('conflict-dialog').querySelectorAll<HTMLInputElement>('input[type=radio][data-testid^="policy-"]')];
    const groups = new Map<string, HTMLInputElement[]>();
    for (const el of radios) groups.set(el.name, [...(groups.get(el.name) ?? []), el]);
    for (const choices of groups.values()) {
      const choice = choices.find(el => el.dataset.testid?.endsWith('-' + child));
      expect(choice).toBeDefined(); act(() => fireEvent.click(choice!)); await app.flush();
    }
    expect(screen.getByTestId('conflict-apply')).not.toBeDisabled();
    await app.click('conflict-apply');
    await waitFor(() => {
      if (!app.has('conflict-dialog')) return;
      expect(screen.getByTestId('conflict-apply')).toHaveAttribute('aria-busy', 'false');
      expect(app.has('conflict-rejection'), app.text('conflict-rejection')).toBe(false);
      expect(document.querySelector('[data-testid^="conflict-row-"][data-state="unresolved"]')).not.toBeNull();
    });
    if (root(app) !== before) break;
  }
  expect(root(app)).not.toBe(before);
  expect(app.has('conflict-dialog')).toBe(false);
  return serialize(before);
}

function idsAt(app: AppBench, owner: string, year: number, [lon, lat]: P) {
  const feature = featureByIdAt(root(app), y(year), fid(owner));
  if (feature?.kind !== 'leaf') return [];
  const store = verticesAt(root(app), y(year));
  return referencedVertexIds(feature).filter(id => {
    const c = store.byId.get(id)!.coordinate;
    return Math.abs(c.lon - lon) < 1e-6 && Math.abs(c.lat - lat) < 1e-6;
  });
}

function ringPlaces(app: AppBench, owner: string, year: number) {
  const feature = featureByIdAt(root(app), y(year), fid(owner));
  if (feature?.kind !== 'leaf') throw new Error('面が無い');
  const store = verticesAt(root(app), y(year));
  return feature.shape.rings.map(r => r.vertexIds.map(id => {
    const p = store.byId.get(id)!.coordinate;
    return [p.lon, p.lat];
  }));
}

function sound(app: AppBench) {
  const check = checkConsistency(root(app), CAL);
  expect(check.inconsistencies).toEqual([]);
  expect(check.notices ?? []).toEqual([]);
  expect(checkVertexCoordinateInvariant(root(app).histories).divergences).toEqual([]);
}

function occupants(app: AppBench, year: number, [lon, lat]: P): string[] {
  const inRing = (points: readonly P[]) => {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [ax, ay] = points[i]!, [bx, by] = points[j]!;
      if ((ay > lat) !== (by > lat) && lon < (bx - ax) * (lat - ay) / (by - ay) + ax) inside = !inside;
    }
    return inside;
  };
  return featuresAt(root(app), y(year)).flatMap(f => f.kind === 'leaf' &&
    ringPlaces(app, f.id, year).filter(r => inRing(r.map(p => [p[0]!, p[1]!] as const))).length % 2 === 1 ? [f.id] : []);
}

describe('B739: 後の年を削り終えてから見送った共有角を揃える', () => {
  it('両年の直轄領・州で右の角を共有し、土地・錨は従来の削りのまま', async () => {
    const { app, dd, child } = await start();
    const before = await remove(app, dd, child);
    const right = idsAt(app, child, 1200, [31, 6.75]);
    expect(right).toHaveLength(1);
    for (const year of [1200, 1300]) {
      expect(idsAt(app, dd, year, [31, 6.75])).toEqual(right);
      expect(idsAt(app, child, year, [31, 6.75])).toEqual(right);
      expect(ringPlaces(app, dd, year)).toEqual([
        [[0, 0], [17.5294118, 0], [16.4923077, 17.6307692], [0, 30]],
        [[31, 0], [40, 0], [31, 6.75]],
      ]);
      expect(worldOverlapDeg2(landAt(root(app), dd, year)!, landAt(root(app), child, year)!)).toBe(0);
    }
    expect(root(app).histories.map(h => [h.featureId, h.series.entries.map(e => e.start.year)]))
      .toEqual([[fid('K'), [1000, 1100, 1300]], [child, [1100]], [dd, [1100, 1200, 1300]]]);
    sound(app);
    await undoRedo(app, before);
  });

  it('同じ材料をZIPへ保存し新たに開き、1200年の角を引いても土地に穴が開かない', async () => {
    const material = await start();
    await remove(material.app, material.dd, material.child);
    const manifest = rec(material.app);
    const zip = buildTmap({ manifest, baseMapImage: new Uint8Array() });
    const response = loadTmapBytes('/tmp/b739.gimoza', zip);
    expect(response.ok).toBe(true);
    if (!response.ok) throw new Error('ZIP');
    expect(response.manifest).toEqual(manifest);
    const app = material.app, beforeOpen = root(app);
    await app.click('tool-edit.select'); act(() => (document.activeElement as HTMLElement | null)?.blur());
    app.api.next = async () => response;
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    if (app.has('unsaved-dialog')) await app.click('unsaved-discard');
    await waitFor(() => expect(root(app)).not.toBe(beforeOpen));
    expect(rec(app)).toEqual(manifest);
    if (app.text('app-mode') === 'view') await app.click('mode-view');
    await app.moveTo(1200);
    if (app.text('app-active-tool') !== 'edit.select') await app.click('tool-edit.select');
    act(() => {
      app.store.getState().setActiveFeature(material.child);
      app.store.getState().updateAppSetting('snapDistancePx', 0);
    }); await app.flush();
    expect(occupants(app, 1200, [30, 3])).toEqual([material.child]);
    await app.click('tool-edit.vertex'); await app.drag([31, 6.75], [27, 6.75]);
    for (const year of [1200, 1300]) {
      const moved = idsAt(app, material.child, year, [27, 6.75]);
      expect(moved).toHaveLength(1);
      expect(idsAt(app, material.dd, year, [27, 6.75])).toEqual(moved);
      expect(occupants(app, year, [30, 3])).toEqual([material.dd]);
      expect(worldOverlapDeg2(landAt(root(app), material.dd, year)!, landAt(root(app), material.child, year)!)).toBe(0);
    }
    sound(app); await undoRedo(app, manifest);
  });

  it.each(['none', 'different', 'at-anchor', 'reverse'] as const)('対照: %s', async geometry => {
    const { app, dd, child } = await start(geometry === 'none' ? 'none' : geometry === 'different' ? 'different' : 'same', geometry === 'reverse');
    const year = geometry === 'at-anchor' ? 1300 : 1200;
    await remove(app, dd, child, year);
    if (geometry === 'reverse') {
      // 逆順に打つと原版から右の切り口の座標が異なる。近くに並ぶ二つの角の共有を比べる。
      const at: P = [21.2747253, 14.043956];
      const ids = idsAt(app, dd, year, at);
      expect(ids).toHaveLength(2);
      expect(idsAt(app, child, year, at).slice().sort()).toEqual(ids.slice().sort());
    } else {
      const id = idsAt(app, dd, year, [31, 6.75]);
      expect(id).toHaveLength(1); expect(idsAt(app, child, year, [31, 6.75])).toEqual(id);
    }
    if (geometry === 'different') {
      const id = idsAt(app, dd, year, [31, 6.75]);
      const later = idsAt(app, dd, 1300, [31, 9]);
      expect(later).toHaveLength(1); expect(later).not.toEqual(id);
    }
    sound(app);
  });

  it('同じ座標にある無関係な点・線の錨を変更しない', async () => {
    const { app, dd, child } = await start('same', false, true);
    const unrelated = root(app).histories.filter(h => h.featureId === fid('point') || h.featureId === fid('line'));
    await remove(app, dd, child);
    expect(root(app).histories.filter(h => h.featureId === fid('point') || h.featureId === fid('line'))).toEqual(unrelated);
    expect(idsAt(app, dd, 1200, [31, 6.75])).toEqual(idsAt(app, child, 1200, [31, 6.75]));
    sound(app);
  });
});
