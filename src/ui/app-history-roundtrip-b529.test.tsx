// B529・Q96: 実際の画面で編集し、元に戻す／やり直す前後の保存記録・状態行・選択・一覧を照合する。
import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { withAutoColorEnabled } from '../domain/attributes';
import { createVertex, getVertex } from '../domain/vertex';
import { serialize, type DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from './shell/command-result-strings';
import { APP_STRINGS } from './shell/strings';
import { ANCHOR_EDIT_STRINGS } from './property/anchor-edit-strings';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const slice = (year: number, name: string, changed = false) => {
  const tile = leafTile('a', 0, 0, 40, 40);
  return {
    year,
    features: [withName({ ...tile.feature, color: withAutoColorEnabled(tile.feature.color, false) }, name)],
    vertices: tile.vertices.map((v, i) => changed && i === 2 ? createVertex(v.id, { lon: 45, lat: 45 }) : v),
  };
};
const world = (later: 'carry' | 'stop' | 'none' = 'carry'): DomainProject => ({
  ...buildEmptyProject(),
  histories: [history('a', [slice(1000, '甲'), ...(later === 'none' ? [] : [slice(1300, '乙', later === 'stop')])])],
});
const root = (app: AppBench) => app.store.getState().domain;
const fAt = (app: AppBench, y: number) => featureByIdAt(root(app), timePointYear(y), fid('a'));
const shapes = (app: AppBench, y: number): string[] => {
  const feature = fAt(app, y);
  if (feature?.kind !== 'leaf') throw new Error('missing leaf');
  const vertices = verticesAt(root(app), timePointYear(y));
  return feature.shape.rings.map(r => r.vertexIds.map(id => {
    const c = getVertex(vertices, id)!.coordinate;
    return `${c.lon},${c.lat}`;
  }).join(' '));
};

async function start(later: 'carry' | 'stop' | 'none', year = 1150): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as never, world(later));
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(year);
  await app.click('mode-view');
  await app.click('feature-list-item-a');
  return app;
}
async function assertView(app: AppBench): Promise<void> {
  const s = app.store.getState();
  const at = s.currentTime;
  const feature = fAt(app, at.year);
  const selected = s.selection;
  const ledger = screen.getByTestId('ledger-row-a');
  expect(ledger.getAttribute('aria-selected')).toBe(String(selected.activeFeature === fid('a')));
  expect(screen.getByTestId('feature-list-item-a').querySelector('.ledger__name-text')?.textContent).toBe(feature?.attributes.name);
  expect(app.text('app-active-feature')).toBe(selected.activeFeature ?? '');
  expect(selected.activeFeature).toBe(fid('a'));
  expect(app.text('app-active-vertex-owner')).toBe(selected.vertexOwner ?? '');
  expect(app.text('app-active-vertex')).toBe([...selected.vertexIds][0] ?? '');
  expect(selected.vertexOwner === null).toBe(selected.vertexIds.size === 0);
  if (selected.vertexIds.size > 0) {
    expect(selected.vertexOwner).toBe(fid('a'));
    expect(feature?.kind).toBe('leaf');
    if (feature?.kind !== 'leaf') throw new Error('selected leaf absent');
    const owned = new Set(feature.shape.rings.flatMap(r => [...r.vertexIds]));
    for (const id of selected.vertexIds) {
      expect(owned.has(id)).toBe(true);
      expect(getVertex(verticesAt(root(app), at), id)).toBeDefined();
    }
  }
}
const shortcut = async (app: AppBench, key: 'z' | 'y') => {
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key(key, { ctrlKey: true, code: key === 'z' ? 'KeyZ' : 'KeyY' });
};
async function roundtrip(app: AppBench, before: ReturnType<typeof serialize>, label: string, year: number) {
  const after = serialize(root(app));
  expect(after).not.toEqual(before);
  await assertView(app);
  const expectedLabel = RESULT_STRINGS.undoTarget(label, fAt(app, app.store.getState().currentTime.year)?.attributes.name ?? null);
  expect(screen.getByTestId('statusbar-undo').getAttribute('title')).toContain(expectedLabel);
  if (app.store.getState().currentTime.year !== year) await app.moveTo(year);
  await assertView(app);
  const pickedBeforeUndo = [...app.store.getState().selection.vertexIds];
  const selectedCoordinates = () => [...app.store.getState().selection.vertexIds].map(id =>
    getVertex(verticesAt(root(app), app.store.getState().currentTime), id)!.coordinate);
  const coordsAfter = selectedCoordinates();
  await shortcut(app, 'z');
  expect(app.store.getState().selection.vertexIds.size).toBe(pickedBeforeUndo.length);
  if (label === COMMAND_LABEL_TEXT.vertexMove) {
    expect([...app.store.getState().selection.vertexIds]).toEqual(['v-a-2']);
  }
  expect(serialize(root(app))).toEqual(before);
  expect(app.store.getState().currentTime.year).toBe(year);
  expect(app.text('statusbar-result')).toContain(RESULT_STRINGS.undone(expectedLabel));
  await assertView(app);
  await shortcut(app, 'y');
  expect(app.store.getState().selection.vertexIds.size).toBe(pickedBeforeUndo.length);
  expect(serialize(root(app))).toEqual(after);
  expect(app.store.getState().currentTime.year).toBe(year);
  expect(app.text('statusbar-result')).toContain(RESULT_STRINGS.redone(expectedLabel));
  await assertView(app);
  expect([...app.store.getState().selection.vertexIds]).toEqual(pickedBeforeUndo);
  expect(selectedCoordinates()).toEqual(coordsAfter);
}

const HOLE = [[15, 15], [25, 15], [25, 25], [15, 25]] as const;
const ENCLAVE = [[50, 10], [55, 10], [55, 15], [50, 15]] as const;
async function addRing(app: AppBench, points: readonly (readonly [number, number])[]) {
  await app.click('tool-edit.ring');
  await app.tap('ring-edit-input-layer', 5, 35);
  for (const [lon, lat] of points) await app.tap('ring-edit-input-layer', lon, lat);
  await app.click('ring-edit-confirm');
}
async function delRing(app: AppBench, point: readonly [number, number]) {
  if (!app.has('ring-edit-submode')) await app.click('tool-edit.ring');
  await app.click('ring-edit-submode');
  await app.tap('ring-edit-input-layer', 5, 35);
  await app.tap('ring-edit-input-layer', ...point);
  await app.click('ring-delete-impact-confirm');
}

describe('設定した履歴の件数は、使っている途中の履歴にも効く（FR-74）', () => {
  it('件数を減らすと古い操作から戻せなくなり、増やすとまた貯まる', async () => {
    const app = await start('none');
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer', 40, 40);
    await app.drag([40, 40], [36, 36]);
    await app.drag([36, 36], [34, 34]);
    await app.drag([34, 34], [32, 32]);
    const corner = () => shapes(app, 1150)[0]!.split(' ')[2];
    expect(corner()).toBe('32,32');
    act(() => { app.store.getState().updateAppSetting('undoStackSize', 2); });
    for (let i = 0; i < 3; i += 1) await shortcut(app, 'z');
    expect(corner()).toBe('36,36'); // 1 回目の操作は履歴から外れた
    act(() => { app.store.getState().updateAppSetting('undoStackSize', 3); });
    await app.drag([36, 36], [35, 35]);
    await app.drag([35, 35], [34, 34]);
    await app.drag([34, 34], [33, 33]);
    for (let i = 0; i < 4; i += 1) await shortcut(app, 'z');
    expect(corner()).toBe('36,36');
  });
});

describe('B529: 記録と表示の取り消し・やり直し', () => {
  for (const later of ['carry', 'stop'] as const) {
    for (const year of [1000, 1150, 1300]) {
      it(`vertex delete ${later} undo at ${year}`, async () => {
        const app = await start(later);
        const before = serialize(root(app));
        const beforeLater = shapes(app, 1300);
        await app.click('tool-edit.vertex');
        await app.tap('map-input-layer', 40, 40);
        await app.key('Delete', { code: 'Delete' });
        await app.click('vertex-delete-impact-confirm');
        expect(shapes(app, 1150)).toEqual(['0,0 40,0 0,40']);
        expect(shapes(app, 1300)).toEqual(later === 'carry' ? ['0,0 40,0 0,40'] : beforeLater);
        expect(app.text('statusbar-result').includes(APP_STRINGS.vertexDeleteCarriedForward('1150年','1300年',1))).toBe(later === 'carry');
        await roundtrip(app, before, COMMAND_LABEL_TEXT.vertexDelete, year);
      });
      it(`vertex move ${later} undo at ${year}`, async () => {
        const app = await start(later);
        const before = serialize(root(app));
        const beforeLater = shapes(app, 1300);
        await app.click('tool-edit.vertex');
        await app.tap('map-input-layer',40,40);
        expect(app.store.getState().selection.vertexIds.size).toBe(1);
        await app.drag([40,40], [36,36]);
        expect(app.store.getState().selection.vertexIds.size).toBe(1);
        expect(shapes(app, 1150)).toEqual(['0,0 40,0 36,36 0,40']);
        expect(shapes(app, 1300)).toEqual(later === 'carry' ? ['0,0 40,0 36,36 0,40'] : beforeLater);
        expect(app.text('statusbar-result').includes(APP_STRINGS.vertexCarriedForwardSentence('1150年','1300年',1).slice(0,-1))).toBe(later === 'carry');
        await roundtrip(app, before, COMMAND_LABEL_TEXT.vertexMove, year);
      });
    }
  }
  for (const later of ['none', 'carry'] as const) {
    for (const kind of ['hole', 'enclave'] as const) {
      for (const year of [1150, 1300]) {
        it(`${kind} add ${later} undo at ${year}`, async () => {
          const app = await start(later);
          const before = serialize(root(app));
          await addRing(app, kind === 'hole' ? HOLE : ENCLAVE);
          expect([1000,1150,1300].map(y => shapes(app,y).length)).toEqual([1,2,later === 'none' ? 2 : 1]);
          if (later === 'carry') expect(app.text('statusbar-result')).toContain(APP_STRINGS.ringEditNotInNewer('1150年', '1300年', 1, ANCHOR_EDIT_STRINGS.openButton));
          await roundtrip(app, before, COMMAND_LABEL_TEXT.ringAdd, year);
        });
        it(`${kind} delete ${later} undo at ${year}`, async () => {
          // Prepare the added ring in the first anchor, then copy that shape into
          // the newer anchor only if the scenario is meant to have a boundary.
          const app = await start(later, 1000);
          await addRing(app, kind === 'hole' ? HOLE : ENCLAVE);
          if (later === 'carry') {
            await app.click('tool-edit.select');
            await app.moveTo(1300);
            await app.click('feature-list-item-a');
            await app.click('anchor-edit-open-anchor-a-1');
            await app.click('anchor-edit-shape-older');
            await app.click('anchor-edit-confirm');
          }
          await app.moveTo(1150);
          expect([1000,1150,1300].map(y => shapes(app,y).length)).toEqual([2,2,2]);
          const before = serialize(root(app));
          await delRing(app, kind === 'hole' ? [20,20] : [52,12]);
          expect([1000,1150,1300].map(y => shapes(app,y).length)).toEqual([2,1,later === 'none' ? 1 : 2]);
          await roundtrip(app, before, COMMAND_LABEL_TEXT.ringDelete, year);
        });
      }
    }
  }
  for (const later of ['none', 'stop'] as const) {
    for (const year of [1300, 1500]) {
      for (const field of ['shape','name'] as const) {
        it(`anchor ${field} ${later} undo at ${year}`, async () => {
          const project = { ...world(), histories: [history('a', [slice(1000,'甲'), slice(1300,'乙',true), ...(later === 'stop' ? [slice(1500,'丙',true)] : [])])] };
          const app = await mountApp(() => harness.stores.at(-1) as never, project);
          await app.moveTo(1300);
          await app.click('mode-view');
          await app.click('feature-list-item-a');
          const before = serialize(root(app));
          await app.click('anchor-edit-open-anchor-a-1');
          await app.click(`anchor-edit-${field}-older`);
          await app.click('anchor-edit-confirm');
          if (field === 'name') expect([1000,1300,1500].map(y => fAt(app,y)?.attributes.name)).toEqual(['甲','甲',later === 'stop'?'丙':'甲']);
          else expect([1000,1300,1500].map(y => shapes(app,y)[0])).toEqual(['0,0 40,0 40,40 0,40','0,0 40,0 40,40 0,40',later === 'stop'?'0,0 40,0 45,45 0,40':'0,0 40,0 40,40 0,40']);
          await roundtrip(app, before, COMMAND_LABEL_TEXT.anchorEdit, year);
        });
      }
    }
  }
});
