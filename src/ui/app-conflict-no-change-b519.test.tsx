// B519: 重なりを解決した結果が元の記録と同じになる［適用］は、記録も「元に戻す」の履歴も増やさず、変更がなかった旨を
// 表示して確定を押す前の状態へ戻る。右サイドバーの存続期間・追加・輪郭（穴・飛び地）・頂点の削除で確認する（どの
// 操作の［適用］も同じ処理を通る）。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { createCoordinate } from '../domain/coordinate';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { LeafFeature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { RESOLVED_STRINGS } from './conflict/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Tile = ReturnType<typeof leafTile>;
type History = DomainProject['histories'][number];
const lived = ({ feature, vertices }: Tile, year = 1000, end?: number): History =>
  history(String(feature.id), [{ year, ...(end === undefined ? {} : { end }), features: [feature], vertices }]);
/** `far` は重なりと関わらない面。先に 1 手動かして戻し、やり直しの列を作っておく。 */
const world = (...histories: readonly History[]): DomainProject =>
  ({ ...buildEmptyProject(), histories: [...histories, lived(leafTile('far', 60, 40, 10, 10))] });

function typed(testId: string, text: string): void {
  act(() => { fireEvent.change(screen.getByTestId(testId), { target: { value: text } }); });
}
const value = (testId: string): string => (screen.getByTestId(testId) as HTMLInputElement).value;
const select = async (app: AppBench, id: string): Promise<void> => {
  act(() => app.store.getState().setActiveFeature(fid(id)));
  await app.flush();
};
const END = 'anchor-interval-end-anchor-b-0';
const START = 'anchor-interval-start-anchor-b-0';

interface Case {
  readonly world: DomainProject;
  readonly year: number;
  /** 確定を押す手前まで。 */
  readonly prepare: (app: AppBench) => Promise<void>;
  /** 確定を押す。戻った後にもう一度押せば、同じ重なりで止まる。 */
  readonly confirm: (app: AppBench) => Promise<void>;
  /** 確定を押す前の姿（道具の局面・点の数・選んでいるもの・入力）。 */
  readonly draft: (app: AppBench) => unknown;
  readonly said: string;
}

const B = leafTile('b', 10, 0, 10, 10);
const COVER = leafTile('c', 5, -5, 30, 30);

/** a の上の辺の切れ込みの先（v-n）を、切れ込みを埋める b と共有している。 */
function notched(): DomainProject {
  const a = leafTile('a', 0, 0, 20, 20);
  const b = leafTile('b', 0, 20, 20, 10, undefined, [a]);
  const notch = createVertex(asVertexId('v-n'), createCoordinate(10, 8));
  const withNotch = (tile: Tile, at: number): Tile => {
    const ids = tile.vertices.map((v) => v.id);
    ids.splice(at, 0, notch.id);
    const shape = createShape([createTerritoryRing(asRingId(`r-${String(tile.feature.id)}`), ids)]);
    return { feature: { ...(tile.feature as LeafFeature), shape }, vertices: [...tile.vertices, notch] };
  };
  return world(lived(withNotch(a, 3)), lived(withNotch(b, 1)));
}

/** a の穴を、縁の頂点を共有する b が埋めている。 */
function holed(): DomainProject {
  const a = leafTile('a', 0, 0, 40, 40);
  const b = leafTile('b', 10, 10, 10, 10);
  const shape = createShape([
    createTerritoryRing(asRingId('r-a'), a.vertices.map((v) => v.id)),
    createHoleRing(asRingId('r-hole'), b.vertices.map((v) => v.id), asRingId('r-a')),
  ]);
  return world(lived({ feature: { ...(a.feature as LeafFeature), shape }, vertices: [...a.vertices, ...b.vertices] }), lived(b));
}

/** 始まりの頂点と回る向きが、削って作り直した輪と違う a。 */
function clockwise(): Tile {
  const a = leafTile('a', 0, 0, 10, 10);
  const ids = a.vertices.map((v) => v.id);
  const ring = createTerritoryRing(asRingId('r-a'), [ids[2]!, ids[1]!, ids[0]!, ids[3]!]);
  return { ...a, feature: { ...(a.feature as LeafFeature), shape: createShape([ring]) } };
}

const CASES: Record<string, Case> = {
  '存続期間の終わりを外す': {
    world: world(lived(B, 1000, 1200), lived(COVER, 1200)),
    year: 1150,
    prepare: async (app) => { await select(app, 'b'); await app.click(`${END}-clear`); },
    confirm: (app) => app.click('save-button'),
    draft: (app) => [app.store.getState().selection.activeFeature, app.has(`${END}-open`)],
    said: RESOLVED_STRINGS.unchanged,
  },
  '開始を古い年へ動かす': {
    world: world(lived(B), lived(COVER, 800, 1000)),
    year: 1150,
    prepare: async (app) => { await select(app, 'b'); typed(`${START}-year`, '900'); },
    confirm: (app) => app.click('save-button'),
    draft: (app) => [app.store.getState().selection.activeFeature, value(`${START}-year`)],
    said: RESOLVED_STRINGS.unchanged,
  },
  '面の追加': {
    world: world(lived(leafTile('a', 0, 0, 10, 10)), lived(leafTile('b', 10, 0, 10, 10, undefined, [leafTile('a', 0, 0, 10, 10)]))),
    year: 1150,
    prepare: async (app) => {
      await app.click('tool-add.area');
      for (const [x, y] of [[5, 2], [15, 2], [15, 8], [5, 8]] as const) await app.tap('add-input-layer', x, y);
    },
    // 4 点は吸着で a の角に重なり、上位領域の初期値は a になる。重なりを起こすために、最上位を選ぶ。
    confirm: async (app) => {
      await app.click('add-complete');
      typed('add-name', '新しい面');
      typed('add-parent', '');
      await app.click('add-save');
    },
    draft: (app) => [screen.getByTestId('add-tool').getAttribute('data-phase'), app.text('add-vertex-count')],
    said: RESOLVED_STRINGS.unchangedBackToDrawing,
  },
  '飛び地の追加': {
    world: world(lived(clockwise()), lived(leafTile('b', 30, 0, 20, 20))),
    year: 1000,
    prepare: async (app) => {
      await app.click('tool-edit.ring');
      await app.tap('ring-edit-input-layer', 5, 5);
      for (const [x, y] of [[33, 3], [40, 3], [40, 7], [33, 7]] as const) await app.tap('ring-edit-input-layer', x, y);
    },
    confirm: (app) => app.click('ring-edit-confirm'),
    draft: (app) => [screen.getByTestId('ring-edit-tool').getAttribute('data-flow'), app.text('ring-edit-vertex-count')],
    said: RESOLVED_STRINGS.unchangedBackToTool,
  },
  '穴の削除': {
    world: holed(),
    year: 1000,
    prepare: async (app) => {
      await app.click('tool-edit.ring');
      await app.click('ring-edit-submode');
      await app.tap('ring-edit-input-layer', 5, 5);
    },
    confirm: async (app) => { await app.tap('ring-edit-input-layer', 15, 15); await app.click('ring-delete-impact-confirm'); },
    draft: (app) => [app.store.getState().selection.activeFeature, screen.getByTestId('ring-edit-tool').getAttribute('data-flow')],
    said: RESOLVED_STRINGS.unchangedBackToTool,
  },
  '頂点の削除': {
    world: notched(),
    year: 1000,
    prepare: async (app) => {
      await select(app, 'a');
      await app.click('tool-edit.vertex');
      act(() => app.store.getState().replaceVertexSelection(fid('a'), [asVertexId('v-n')]));
      await app.flush();
    },
    confirm: async (app) => { await app.key('Delete', { code: 'Delete' }); await app.click('vertex-delete-impact-confirm'); },
    draft: (app) => [...app.store.getState().selection.vertexIds],
    said: RESOLVED_STRINGS.unchanged,
  },
};
const ALL = Object.entries(CASES);

async function mount(project: DomainProject, year: number): Promise<AppBench> {
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  expect(app.has('repair-dialog')).toBe(false);
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}

/** 重なりの全部の行で、編集した地物（`edited`）か相手（`other`）を残す側に選んで［適用］を押す。 */
async function resolve(app: AppBench, keep: 'edited' | 'other'): Promise<void> {
  expect(app.has('conflict-dialog')).toBe(true);
  for (const row of document.querySelectorAll('[data-testid^="conflict-row-"][data-state]')) {
    const choices = row.querySelectorAll('input[data-testid^="policy-"]');
    expect(choices).toHaveLength(2);
    act(() => { fireEvent.click(choices[(keep === 'edited') === editedFirst(row) ? 0 : 1]!); });
    await app.flush();
  }
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
}
/** 編集した地物が行の先に出るか。追加だけは、新しい面が後に出る。 */
const editedFirst = (row: Element): boolean =>
  !(row.querySelector('[data-testid="conflict-row-features"]')?.textContent ?? '').endsWith('新しい面');

const undoRedo = (app: AppBench): string[] => [app.text('app-can-undo'), app.text('app-can-redo')];

describe('B519: 重なりを解決した結果が元の記録と同じ', () => {
  it.each(ALL)('%s: 相手を残すと記録は増えず、変わらなかったと言って確定を押す前へ戻る。もう一度確定して残せば 1 手で記録される', async (_name, c) => {
    const app = await mount(c.world, c.year);
    await select(app, 'far');
    await app.click('tool-edit.move');
    await app.drag([65, 45], [80, 50]);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    const redo = undoRedo(app);
    expect(redo).toEqual(['0', '1']);

    await c.prepare(app);
    const before = app.store.getState().domain;
    const tool = app.store.getState().activeTool;
    const draft = c.draft(app);
    for (let round = 0; round < 2; round += 1) {
      await c.confirm(app);
      await resolve(app, 'other');
      expect(app.store.getState().domain).toBe(before);
      expect(undoRedo(app)).toEqual(redo);
      expect(app.text('statusbar-result')).toBe(`${c.said}×`);
      expect(app.store.getState().activeTool).toBe(tool);
      expect(c.draft(app)).toEqual(draft);
    }

    await c.confirm(app);
    await resolve(app, 'edited');
    expect(app.store.getState().domain).not.toBe(before);
    expect(undoRedo(app)).toEqual(['1', '0']);
    expect(app.text('statusbar-result')).toContain('重なりを解消しました');
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toBe(before);
  });

  it('名前と終わりを一緒に保存し、終わりだけが元に戻っても、名前は 1 手で記録される', async () => {
    const c = CASES['存続期間の終わりを外す']!;
    const app = await mount(c.world, c.year);
    await c.prepare(app);
    act(() => { fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '改名したビー' } }); });
    await c.confirm(app);
    await resolve(app, 'other');
    const { domain } = app.store.getState();
    expect(featureByIdAt(domain, timePointYear(1199), fid('b'))?.attributes.name).toBe('改名したビー');
    expect(featureByIdAt(domain, timePointYear(1200), fid('b'))).toBeUndefined();
    expect(app.text('app-can-undo')).toBe('1');
    expect(app.text('statusbar-result')).toContain('重なりを解消しました');
  });

  it('相手を残しても延ばした分が一部でも残れば、今までどおり 1 手で記録される', async () => {
    // c は 1300 年から在るので、1200〜1300 年は延びたまま残る。
    const app = await mount(world(lived(B, 1000, 1200), lived(COVER, 1300)), 1150);
    await CASES['存続期間の終わりを外す']!.prepare(app);
    await app.click('save-button');
    await resolve(app, 'other');
    const { domain } = app.store.getState();
    expect(featureByIdAt(domain, timePointYear(1299), fid('b'))).toBeDefined();
    expect(featureByIdAt(domain, timePointYear(1300), fid('b'))).toBeUndefined();
    expect(app.text('app-can-undo')).toBe('1');
  });
});
