import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { SHAPE_REJECT } from '../domain/add/shape-draft';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { history } from '../domain/deletion/fixtures';
import { createLeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { serialize, type DomainProject } from '../domain/persistence';
import { createShape, createTerritoryRing } from '../domain/ring';
import { createVertex, getVertex } from '../domain/vertex';
import { timePointYear } from '../domain/time/time-point';
import { ringFlaws } from '../domain/geometry/ring-flaws';
import { featureByIdAt, verticesAt } from './live-lookup';
import { shapeRejectionMessage } from './add/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { REPAIR_STRINGS } from './file-ops/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';
import { RING_BREAK_PHRASE_TEXT } from './strings';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

type Pt = readonly [number, number];
const touching: readonly Pt[] = [
  [0.240007, 0.0852845], [33.395087, 27.8209339], [47.2629117, 11.2433939],
  [16.817547, 13.9531092], [14.1078317, -16.4922555],
];
const clean: readonly Pt[] = touching.map((p, i) => i === 3 ? [20.817547, 9.9531092] : p);

function project(points: readonly Pt[]): DomainProject {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId('v-' + i), { lon, lat }));
  const feature = createLeafFeature(asFeatureId('A'), createBasicAttributes('国A', 0, 1),
    createColorInfo(false, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId('r'), vertices.map(v => v.id))]));
  return { ...buildEmptyProject(), histories: [history('A', [{ year: 1000, features: [feature], vertices }])] };
}
const open = (root: DomainProject) => mountApp(
  () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root,
);
async function disableSnap(app: AppBench) {
  await app.click('option-snap-button');
  if ((screen.getByTestId('snap-enabled') as HTMLInputElement).checked) await app.click('snap-enabled');
  if (screen.getByTestId('option-snap-button').getAttribute('aria-expanded') === 'true') await app.click('option-snap-button');
  expect(app.store.getState().snapSettings.enabled).toBe(false);
}

it.each([['自己接触', touching, true], ['内側へ離した角', clean, false]] as const)(
  'B643: 面の追加 %s', async (_label, points, rejected) => {
    const app = await open(buildEmptyProject());
    await app.moveTo(1200);
    await app.click('mode-view');
    await app.click('tool-add.area');
    await disableSnap(app);
    const before = app.store.getState().domain;
    for (const p of points) await app.tap('add-input-layer', ...p);
    expect(app.text('add-vertex-count')).toBe('5');
    await app.click('add-complete');
    expect(app.store.getState().domain).toBe(before);
    if (rejected) {
      expect(app.has('add-property-form')).toBe(false);
      expect(app.text('add-message')).toContain(shapeRejectionMessage({ kind: SHAPE_REJECT.SelfIntersecting }));
    } else {
      expect(app.has('add-property-form')).toBe(true);
      fireEvent.change(screen.getByTestId('add-name'), { target: { value: '国B' } });
      await app.click('add-save');
      expect(app.store.getState().domain.histories).toHaveLength(1);
    }
  },
);

it('B643: 頂点を自分の斜めの辺に動かすと確定せず、元の記録を保つ', async () => {
  const app = await open(project(clean));
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('feature-list-item-A');
  await app.click('tool-edit.vertex');
  act(() => app.store.getState().setSnapSettings({ enabled: false }));
  await app.flush();
  const before = serialize(app.store.getState().domain);
  await app.tap('map-input-layer', ...clean[3]!);
  expect([...app.store.getState().selection.vertexIds]).toEqual(['v-3']);
  await app.drag(clean[3]!, touching[3]!);
  expect(serialize(app.store.getState().domain)).toEqual(before);
  expect(app.text('statusbar-result')).toContain(RING_BREAK_PHRASE_TEXT.selfCross);
});

it('B643: 既存の壊れた輪は修復せず読み込みの知らせだけを出す', async () => {
  const root = project(touching);
  const app = await open(root);
  expect(app.has('repair-dialog')).toBe(false);
  expect(app.text('statusbar-result')).toContain(REPAIR_STRINGS.brokenTerritoryRings(1));
  expect(serialize(app.store.getState().domain)).toEqual(serialize(root));
  await app.open(project(clean));
  expect(app.has('repair-dialog')).toBe(false);
  expect(app.text('statusbar-result')).not.toContain(REPAIR_STRINGS.brokenTerritoryRings(1));
});

it('B643: 保存済みの自己接触が増えなければ、ほかの頂点の編集を確定できる', async () => {
  const app = await open(project(touching));
  await app.moveTo(1200);
  await app.click('mode-view');
  await app.click('feature-list-item-A');
  await app.click('tool-edit.vertex');
  act(() => app.store.getState().setSnapSettings({ enabled: false }));
  await app.flush();
  const before = serialize(app.store.getState().domain);
  await app.tap('map-input-layer', ...touching[2]!);
  expect([...app.store.getState().selection.vertexIds]).toEqual(['v-2']);
  const end: Pt = [touching[2]![0] + 2, touching[2]![1] - 2];
  await app.drag(touching[2]!, end);
  const after = app.store.getState().domain;
  expect(serialize(after)).not.toEqual(before);
  const feature = featureByIdAt(after, timePointYear(1200), asFeatureId('A'));
  if (feature?.kind !== 'leaf') throw new Error('国Aの記録がない');
  const points = feature.shape.rings[0]!.vertexIds.map(id => getVertex(verticesAt(after, timePointYear(1200)), id)!.coordinate);
  expect(points).toHaveLength(touching.length);
  expect(points.filter((_, i) => i !== 2)).toEqual(touching.filter((_, i) => i !== 2).map(([lon, lat]) => ({ lon, lat })));
  expect(points[2]).toEqual({ lon: end[0], lat: end[1] });
  expect(ringFlaws(points).crossings).toBe(2);
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(app.store.getState().domain)).toEqual(before);
});
