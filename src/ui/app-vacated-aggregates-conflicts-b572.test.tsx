// B572〜B575: 重なりの解決や重なりの無い確定で最後の下位領域が消え、上位領域がどの年にも存在しなくなったら、どの
// 道具の確定でも残った空の記録を一緒に削除し、画面下の結果に表示する。削除すると他の地物に影響が出る記録は残し、
// 残した旨を表示する。App 全体を描画し、画面の操作から確認する（存続期間の編集は
// `app-vacated-aggregates-b374.test.tsx`）。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { settleVacatedAggregates } from '../domain/affiliation/vacated-aggregates';
import { withAutoColorEnabled } from '../domain/attributes';
import { createCoordinate } from '../domain/coordinate';
import { aggregate, fid, history, leafTile, type EntrySpec } from '../domain/deletion/fixtures';
import { createLeafFeature, createLineFeature, createPointFeature, FEATURE_KIND, withParentId, type Feature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, neverExistingRecords } from '../domain/persistence/consistency';
import { CAL } from '../domain/persistence/fixtures';
import { serialize, type DomainProject } from '../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { createVertex } from '../domain/vertex';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { PROPERTY_STRINGS } from './property/messages';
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

// 画面を丸ごと描くので、PC が混んでいると 1 件が既定の 5 秒を超える。
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Tile = ReturnType<typeof leafTile>;
type History = DomainProject['histories'][number];

const country = (id: string, parent?: string): Feature =>
  withName(aggregate(id, parent), `国 ${id}`);
const single = (tile: Tile, year: number): History =>
  history(String(tile.feature.id), [{ year, features: [tile.feature], vertices: tile.vertices }]);

/**
 * 国 N の記録の残り方。`empty` は `year` 年より前に空の歴史の錨がある形、`plain` は無い形、`domain` は空の歴史の錨に
 * 加えて、N が存在しない年に N の直轄領の記録がある形（N の記録を落とすと、その直轄領がふつうの面として現れる）。
 * `apart` は、`empty` の b をどの操作とも重ならない所へ離した形。
 */
type Shell = 'empty' | 'plain' | 'domain' | 'apart';

/** 国 N と、`year` 年から N の下にいる b。前からどの年にも存在しない国 O と、離れた面 w も置く。 */
function world(shell: Shell, year: number, near: Tile, others: readonly History[]): DomainProject {
  const b = shell === 'apart' ? leafTile('b', -60, -40, 2, 2) : near;
  const inN: Feature = { ...b.feature, parentId: fid('N') };
  const entries: EntrySpec[] = [
    ...(shell === 'plain' ? [] : [{ year: 1050, features: [country('N')], vertices: [] }]),
    { year, features: [country('N')], vertices: [] },
  ];
  const d = leafTile('d', -60, 40, 5, 5);
  if (d.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  const { id, attributes, color, shape } = d.feature;
  const domain = createLeafFeature(id, attributes, color, shape, { parentId: fid('N'), directDomain: true });
  const histories = [
    ...others,
    history('b', [{ year, features: [inN], vertices: b.vertices }]),
    history('N', entries),
    history('O', [{ year: 900, features: [country('O')], vertices: [] }]),
    single(leafTile('w', 100, 0, 8, 8), 900),
    ...(shell === 'domain' ? [history('d', [{ year: 1000, end: 1050, features: [domain], vertices: d.vertices }])] : []),
  ];
  // 自動配色は、編集と関わりの無い地物の色も書き換える。記録をそのまま比べるために切っておく。
  return {
    ...buildEmptyProject(),
    histories: histories.map((h) => ({
      ...h,
      series: {
        entries: h.series.entries.map((e) => ({
          ...e,
          anchor: {
            ...e.anchor,
            snapshot: {
              ...e.anchor.snapshot,
              features: e.anchor.snapshot.features.map((f) => ({ ...f, color: withAutoColorEnabled(f.color, false) })),
            },
          },
        })),
      },
    })),
  };
}

/** a の上の辺に切れ込みがあり、その先は (10,8)。 */
function notched(): Tile {
  const a = leafTile('a', 0, 0, 20, 20);
  if (a.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  const notch = createVertex(asVertexId('v-a-notch'), createCoordinate(10, 8));
  const [p, q, r, s] = a.vertices.map((v) => v.id);
  return {
    feature: { ...a.feature, shape: createShape([createTerritoryRing(asRingId('r-a'), [p!, q!, r!, notch.id, s!])]) },
    vertices: [...a.vertices, notch],
  };
}

/** a の真ん中に穴 (5,5)〜(15,15) がある。 */
function holed(): Tile {
  const a = leafTile('a', 0, 0, 20, 20);
  if (a.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  const hole = ([[5, 5], [5, 15], [15, 15], [15, 5]] as const).map(([x, y], i) =>
    createVertex(asVertexId(`v-a-hole-${String(i)}`), createCoordinate(x, y)));
  const outer = createTerritoryRing(asRingId('r-a'), a.vertices.map((v) => v.id));
  return {
    feature: { ...a.feature, shape: createShape([outer, createHoleRing(asRingId('r-a-hole'), hole.map((v) => v.id), outer.id)]) },
    vertices: [...a.vertices, ...hole],
  };
}

/** t は 2000 年に東半分へ縮み、空いた西側に b ができる。西側を切り離す・くり抜くと、新しい地物が 2000 年の b と重なる。 */
const shrinking = (shell: Shell): DomainProject => {
  const whole = leafTile('t', 0, 0, 30, 20);
  const east = leafTile('t', 15, 0, 15, 20);
  return world(shell, 2000, leafTile('b', 4, 6, 2, 2), [
    history('t', [
      { year: 1000, features: [whole.feature], vertices: whole.vertices },
      { year: 2000, features: [east.feature], vertices: east.vertices },
    ]),
  ]);
};

const taps = async (app: AppBench, layer: string, points: readonly (readonly [number, number])[]): Promise<void> => {
  for (const [x, y] of points) await app.tap(layer, x, y);
};
async function select(app: AppBench, id: string, vertices: readonly string[] = []): Promise<void> {
  act(() => app.store.getState().setActiveFeature(fid(id)));
  await app.flush();
  if (vertices.length === 0) return;
  act(() => app.store.getState().replaceVertexSelection(fid(id), vertices.map(asVertexId)));
  await app.flush();
}
async function saveNew(app: AppBench): Promise<void> {
  fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい片' } });
  await app.flush();
  await app.click('add-save');
}
async function confirmWhenReady(app: AppBench, testId: string): Promise<void> {
  await waitFor(() => expect(screen.getByTestId(testId)).not.toBeDisabled());
  await app.click(testId);
}

interface ToolCase {
  readonly world: (shell: Shell) => DomainProject;
  /** 操作する年。 */
  readonly at: number;
  readonly run: (app: AppBench) => Promise<void>;
}

const A = leafTile('a', 0, 0, 10, 10);
/** b の上へ形を変える・動かす世界（b は 1200 年から）。 */
const beside = (b: Tile, a: Tile = A) => (shell: Shell): DomainProject => world(shell, 1200, b, [single(a, 1000)]);

const TOOLS: Record<string, ToolCase> = {
  面の追加: {
    world: beside(leafTile('b', 30, 0, 8, 8)),
    at: 1200,
    run: async (app) => {
      await app.click('tool-add.area');
      await taps(app, 'add-input-layer', [[25, -5], [45, -5], [45, 15], [25, 15]]);
      await app.click('add-complete');
      await saveNew(app);
    },
  },
  面の移動: {
    world: beside(leafTile('b', 32, 2, 4, 4)),
    at: 1200,
    run: async (app) => {
      await select(app, 'a');
      await app.click('tool-edit.move');
      await app.drag([5, 5], [34, 5]);
    },
  },
  '面の移動（後の年にできた b と重なる）': {
    world: beside(leafTile('b', 32, 2, 4, 4)),
    at: 1020,
    run: async (app) => {
      await select(app, 'a');
      await app.click('tool-edit.move');
      await app.drag([5, 5], [34, 5]);
    },
  },
  集約地物の移動: {
    world: (shell) => world(shell, 1200, leafTile('b', 32, 2, 4, 4), [
      single(leafTile('a', 0, 0, 10, 10, 'R'), 1000),
      history('R', [{ year: 1000, features: [country('R')], vertices: [] }]),
    ]),
    at: 1200,
    run: async (app) => {
      await select(app, 'R');
      await app.click('tool-edit.move');
      await app.drag([5, 5], [34, 5]);
    },
  },
  頂点の移動: {
    world: beside(leafTile('b', 20, 10, 2, 2)),
    at: 1200,
    run: async (app) => {
      await select(app, 'a');
      await app.click('tool-edit.vertex');
      await select(app, 'a', ['v-a-2']);
      await app.drag([10, 10], [45, 25]);
    },
  },
  '辺からの頂点の追加': {
    // 引き出した頂点は b の上を通らず、できる辺が b を覆う。頂点が b に当たると、その縁で止まる（FR-28・FR-89）。
    world: beside(leafTile('b', 12, 1.5, 2, 2)),
    at: 1200,
    run: async (app) => {
      await select(app, 'a');
      await app.click('tool-edit.vertex');
      await app.drag([10, 5], [40, 5]);
    },
  },
  頂点の削除: {
    world: beside(leafTile('b', 9, 15, 2, 2), notched()),
    at: 1200,
    run: async (app) => {
      await select(app, 'a');
      await app.click('tool-edit.vertex');
      await select(app, 'a', ['v-a-notch']);
      await app.key('Delete', { code: 'Delete' });
      await app.click('vertex-delete-impact-confirm');
    },
  },
  飛び地の追加: {
    world: beside(leafTile('b', 30, 2, 4, 4)),
    at: 1200,
    run: async (app) => {
      await app.click('tool-edit.ring');
      await app.tap('ring-edit-input-layer', 5, 5);
      await taps(app, 'ring-edit-input-layer', [[25, 0], [40, 0], [40, 9], [25, 9]]);
      await app.click('ring-edit-confirm');
    },
  },
  穴の削除: {
    world: beside(leafTile('b', 8, 8, 4, 4), holed()),
    at: 1200,
    run: async (app) => {
      await app.click('tool-edit.ring');
      await app.click('ring-edit-submode');
      await taps(app, 'ring-edit-input-layer', [[2, 2], [6, 10]]);
      await app.click('ring-delete-impact-confirm');
    },
  },
  分割: {
    world: shrinking,
    at: 1150,
    run: async (app) => {
      await app.click('tool-edit.knife');
      await taps(app, 'knife-input-layer', [[5, 10], [10, 25], [10, -5]]);
      await app.click('knife-confirm-cut');
      await waitFor(() => expect(app.has('knife-confirm-inheritor')).toBe(true));
      await app.click('knife-confirm-inheritor');
      await saveNew(app);
    },
  },
  穴あけ: {
    world: shrinking,
    at: 1150,
    run: async (app) => {
      await app.click('tool-edit.drill');
      await app.tap('drill-input-layer', 5, 10);
      await taps(app, 'drill-input-layer', [[2, 4], [10, 4], [10, 12], [2, 12]]);
      await app.click('drill-confirm');
      await saveNew(app);
    },
  },
  所属変更: {
    // b は p の東の端に重なっている（開くときの修復で「重なりを残す」）。x を p の下へ移すと、p の土地が新しい直轄領に
    // なって b と重なる。
    world: (shell) => {
      const p = leafTile('p', 0, 0, 40, 40);
      return world(shell, 1200, leafTile('b', 30, 10, 5, 5), [
        single(p, 1000), single(leafTile('x', -10, 0, 10, 40, undefined, [p]), 1000),
      ]);
    },
    at: 1200,
    run: async (app) => {
      await app.click('tool-edit.reparent');
      await taps(app, 'reparent-input-layer', [[-5, 5], [5, 5]]);
      await app.click('reparent-confirm');
      await confirmWhenReady(app, 'reparent-options-confirm');
    },
  },
  '合体（結合）': {
    // b2 の場所に 1300 年から b ができる（開くときの修復で「重なりを残す」）。
    world: (shell) => world(shell, 1300, leafTile('b', 12, 2, 4, 4), [
      single(A, 1000), single(leafTile('a2', 10, 0, 10, 10, undefined, [A]), 1000),
    ]),
    at: 1200,
    run: async (app) => {
      await app.click('tool-edit.merge');
      await taps(app, 'merge-input-layer', [[5, 5], [15, 5]]);
      await app.click('merge-confirm');
      await confirmWhenReady(app, 'merge-options-confirm');
    },
  },
};

async function mount(project: DomainProject, at: number): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  if (app.has('repair-dialog')) await app.click('repair-apply'); // 既定の「そのまま残す」。
  await app.moveTo(at);
  await app.click('mode-view');
  return app;
}
/**
 * 全部の行で、`loser` でない方（`loser` を含まない行では先の方）を残して［適用］する。無くなる上位領域の確認が
 * 出たら、まだ何も記録していないことを確認してから確定し、確認に表示された行を返す（出なければ null。B576）。
 */
async function resolveAgainst(app: AppBench, loser: string): Promise<readonly string[] | null> {
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('statusbar-result')).toBe(true));
  const before = rootOf(app);
  const inputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')];
  for (const name of new Set(inputs.map((input) => input.name))) {
    const kept = inputs.find((input) => input.name === name && !input.dataset['testid']!.endsWith(`-${loser}`));
    act(() => { fireEvent.click(kept!); });
  }
  await app.flush();
  await app.click('conflict-apply');
  await waitFor(() => expect(!app.has('conflict-dialog') || app.has('conflict-vanish'), app.text('conflict-dialog')).toBe(true));
  if (!app.has('conflict-vanish')) return null;
  expect(rootOf(app)).toBe(before);
  const lines = [...screen.getByTestId('conflict-vanish').querySelectorAll('li')].map((li) => li.textContent ?? '');
  await app.click('conflict-vanish-confirm');
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
  return lines;
}
const rootOf = (app: AppBench): DomainProject => app.store.getState().domain;
const recordOf = (root: DomainProject, id: string): History | undefined => root.histories.find((h) => h.featureId === fid(id));
const never = (root: DomainProject): readonly string[] => neverExistingRecords(root.histories, CAL).map((r) => String(r.featureId));

const statusOf = (app: AppBench): string => app.text('statusbar-result');
const whole = PROPERTY_STRINGS.endHereDoneCascadedWhole;
const kept = PROPERTY_STRINGS.endHereDoneCascadedRecordKept;
/** ［適用］の後、記録する前の確認が言う文（B576）。 */
const askWhole = PROPERTY_STRINGS.endHereImpactCascadedWhole;
const askKept = PROPERTY_STRINGS.endHereImpactCascadedRecordKept;

async function undoRedo(app: AppBench, before: DomainProject): Promise<void> {
  const after = rootOf(app);
  expect(app.text('app-can-undo')).toBe('1');
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(rootOf(app))).toEqual(serialize(before));
  expect(app.text('app-can-undo')).toBe('0');
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(serialize(rootOf(app))).toEqual(serialize(after));
}

const ALL = Object.entries(TOOLS);

/** 重なりを解決して確定したとき、解消の文の前に出る操作名（B85）。 */
const OPERATION: Readonly<Record<string, string>> = {
  面の追加: '地物の追加',
  面の移動: '地物の移動',
  '面の移動（後の年にできた b と重なる）': '地物の移動',
  頂点の移動: '頂点の移動',
  辺からの頂点の追加: '頂点の追加',
  頂点の削除: '頂点の削除',
  飛び地の追加: '穴・飛び地の追加',
  穴の削除: '穴・飛び地の削除',
  分割: '分割',
  穴あけ: '穴あけ',
  所属変更: '所属変更',
  '合体（結合）': '結合',
};

describe('重なりの解決で、国 N の最後の下位領域 b が消える', () => {
  it.each(ALL.flatMap(([name, c]) => (['empty', 'plain', 'domain'] as const).map((shell) => [name, shell, c] as const)))(
    '%s（%s）: 残った記録を片付け、無くなったことを 1 回だけ言う',
    async (name, shell, c) => {
      const app = await mount(c.world(shell), c.at);
      const before = rootOf(app);
      const broken = checkConsistency(before, CAL).inconsistencies.length;
      await c.run(app);
      expect(await resolveAgainst(app, 'b')).toEqual([shell === 'domain' ? askKept('国 N') : askWhole('国 N')]);
      const after = rootOf(app);
      expect(recordOf(after, 'b')).toBeUndefined();
      expect(recordOf(after, 'N') !== undefined).toBe(shell === 'domain');
      expect(statusOf(app)).toMatch(/の重なりを解消しました（\d+年）。下位領域/);
      const operation = OPERATION[name];
      expect(statusOf(app).startsWith(operation === undefined
        ? '下位領域 1 件を移動しました。' : `${operation}を実行しました。`), statusOf(app)).toBe(true);
      expect(statusOf(app)).toContain(shell === 'domain' ? kept('国 N') : whole('国 N'));
      expect(statusOf(app).split('国 N')).toHaveLength(2);
      // 前からどの年にも存在しない国・関わりの無い面・隠れた直轄領には触らない。
      expect(never(after)).toEqual(shell === 'domain' ? never(before).concat('N').sort() : never(before));
      expect(statusOf(app)).not.toContain('国 O');
      for (const id of ['O', 'w', 'd']) expect(recordOf(after, id)).toBe(recordOf(before, id));
      expect(checkConsistency(after, CAL).inconsistencies.length).toBeLessThanOrEqual(broken + (shell === 'domain' ? 1 : 0));
      await undoRedo(app, before);
    },
  );

  it.each(ALL)('%s: b と重ならない確定は、N の空の記録も含めて関わりの無い記録を変えない', async (_name, c) => {
    const app = await mount(c.world('apart'), c.at);
    const before = rootOf(app);
    await c.run(app);
    await waitFor(() => expect(rootOf(app)).not.toBe(before));
    expect(app.has('conflict-dialog')).toBe(false);
    const after = rootOf(app);
    for (const id of ['b', 'N', 'O', 'w']) expect(recordOf(after, id)).toBe(recordOf(before, id));
    expect(statusOf(app)).not.toMatch(/下位領域が(すべて)?なくなった/);
  });
});

/** b を線・点に置き換える。N の歴史の錨はそのまま。 */
const asLineOrPoint = (project: DomainProject, kind: 'line' | 'point'): DomainProject => ({
  ...project,
  histories: project.histories.map((h) => {
    if (h.featureId !== fid('b')) return h;
    const tile = leafTile('b', 30, 0, 8, 8);
    const { id, attributes, color } = tile.feature;
    const vertices = tile.vertices.slice(0, kind === 'line' ? 2 : 1);
    const parent = { parentId: fid('N') };
    const feature = kind === 'line'
      ? createLineFeature(id, attributes, color, vertices.map((v) => v.id), parent)
      : createPointFeature(id, attributes, color, vertices[0]!.id, parent);
    return history('b', [{ year: 1200, features: [feature], vertices }]);
  }),
});

const deleteVertices = (...ids: readonly string[]) => async (app: AppBench): Promise<void> => {
  await select(app, 'b');
  await app.click('tool-edit.vertex');
  await select(app, 'b', ids);
  await app.key('Delete', { code: 'Delete' });
  await app.click('vertex-delete-impact-confirm');
};
const alone = beside(leafTile('b', 30, 0, 8, 8));

/** 重なりの無い確定で、国 N の最後の下位領域 b が無くなる・N から離れる操作。 */
const LOSING: Record<string, ToolCase> = {
  輪郭の削除: {
    world: alone,
    at: 1200,
    run: async (app) => {
      await app.click('tool-edit.ring');
      await app.click('ring-edit-submode');
      await taps(app, 'ring-edit-input-layer', [[34, 4], [34, 4]]);
      await app.click('ring-delete-impact-confirm');
    },
  },
  '頂点の削除（面）': { world: alone, at: 1200, run: deleteVertices('v-b-0', 'v-b-1') },
  '頂点の削除（線）': { world: (shell) => asLineOrPoint(alone(shell), 'line'), at: 1200, run: deleteVertices('v-b-0') },
  '頂点の削除（点）': { world: (shell) => asLineOrPoint(alone(shell), 'point'), at: 1200, run: deleteVertices('v-b-0') },
  所属変更: {
    world: alone,
    at: 1200,
    run: async (app) => {
      await app.click('tool-edit.reparent');
      // 地図では描かれている地物が選ばれるので、下位領域 b を押せる深さにする。
      act(() => app.store.getState().setGlobalDepth(1));
      await app.flush();
      await taps(app, 'reparent-input-layer', [[34, 4], [5, 5]]);
      await app.click('reparent-confirm');
      await confirmWhenReady(app, 'reparent-options-confirm');
    },
  },
  '合体（結合）': {
    world: beside(leafTile('b', 10, 0, 10, 10, undefined, [A])),
    at: 1200,
    run: async (app) => {
      // 地図では描かれている地物が選ばれるので、下位領域 b を押せる深さにする。
      act(() => app.store.getState().setGlobalDepth(1));
      await app.flush();
      await TOOLS['合体（結合）']!.run(app);
    },
  },
};

describe('重なりの無い確定で、国 N が最後の下位領域 b を失う', () => {
  it.each(Object.entries(LOSING).flatMap(([name, c]) =>
    (['empty', 'plain', 'domain'] as const).map((shell) => [name, shell, c] as const)))(
    '%s（%s）: 残った記録を片付け、無くなったことを 1 回だけ言う',
    async (_name, shell, c) => {
      const app = await mount(c.world(shell), c.at);
      const before = rootOf(app);
      const broken = checkConsistency(before, CAL).inconsistencies.length;
      await c.run(app);
      await waitFor(() => expect(rootOf(app)).not.toBe(before));
      await app.flush(); // 確かめのダイアログが閉じきるまで待つ（閉じる前の Ctrl+Z は効かない）。
      expect(app.has('conflict-dialog')).toBe(false);
      const after = rootOf(app);
      expect(recordOf(after, 'N') !== undefined).toBe(shell === 'domain');
      expect(statusOf(app)).toMatch(/を実行しました。下位領域/);
      expect(statusOf(app)).toContain(shell === 'domain' ? kept('国 N') : whole('国 N'));
      expect(statusOf(app).split('国 N')).toHaveLength(2);
      expect(never(after)).toEqual(shell === 'domain' ? never(before).concat('N').sort() : never(before));
      for (const id of ['O', 'w', 'd']) expect(recordOf(after, id)).toBe(recordOf(before, id));
      // 所属変更・合体（結合）は自分でも片付けている。確定した記録にもう一度当てても変わらない。
      expect(settleVacatedAggregates(before.histories, after.histories, CAL)).toBe(after.histories);
      expect(checkConsistency(after, CAL).inconsistencies.length).toBeLessThanOrEqual(broken + (shell === 'domain' ? 1 : 0));
      await undoRedo(app, before);
    },
  );
});

describe('国 N の下位領域そのものを、重なり無しで編集する', () => {
  // 操作する面（a・t）を N の下に、b を最上位に置く。所属変更と合体（結合）は N から離れるので上で見る。
  const placed = (h: History, parent: string | undefined): History => history(String(h.featureId), h.series.entries.map((e) => ({
    year: e.start.year,
    features: e.anchor.snapshot.features.map((f) => withParentId(f, parent === undefined ? undefined : fid(parent))),
    vertices: [...e.anchor.snapshot.vertices.byId.values()],
  })));
  const under = (project: DomainProject): DomainProject => {
    const id = project.histories.some((h) => h.featureId === fid('t')) ? 't' : 'a';
    return {
      ...project,
      histories: project.histories.map((h) => {
        if (h.featureId === fid(id)) return placed(h, 'N');
        if (h.featureId === fid('b')) return placed(h, undefined);
        if (h.featureId !== fid('N')) return h;
        return history('N', [
          { year: 900, features: [country('N')], vertices: [] },
          { year: 1000, features: [country('N')], vertices: [] },
        ]);
      }),
    };
  };
  it.each(ALL.filter(([name]) => !['所属変更', '合体（結合）', '集約地物の移動'].includes(name)))(
    '%s: N は残り、何も足さない', async (_name, c) => {
      const app = await mount(under(c.world('apart')), c.at);
      const before = rootOf(app);
      await c.run(app);
      await waitFor(() => expect(rootOf(app)).not.toBe(before));
      expect(recordOf(rootOf(app), 'N')).toBeDefined();
      expect(statusOf(app)).not.toMatch(/下位領域が(すべて)?なくなった/);
      expect(never(rootOf(app))).toEqual(never(before));
    },
  );
});

describe('言い方と範囲', () => {
  const move = TOOLS['面の移動']!;

  it('b を優先すると N は残り、何も足さない', async () => {
    const app = await mount(move.world('empty'), move.at);
    const before = rootOf(app);
    await move.run(app);
    expect(await resolveAgainst(app, 'a')).toBeNull();
    expect(recordOf(rootOf(app), 'N')).toBe(recordOf(before, 'N'));
    expect(statusOf(app)).not.toContain('国 N');
  });

  it.each(['button', 'escape'] as const)('無くなる確認で戻ると、何も記録せず、選び直して確定できる（%s。B576）', async (answer) => {
    const app = await mount(move.world('empty'), move.at);
    const before = rootOf(app);
    await move.run(app);
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    const choose = async (id: string): Promise<void> => {
      fireEvent.click(document.querySelector(`[data-testid="conflict-dialog"] input[data-testid$="-${id}"]`)!);
      await app.flush();
      await app.click('conflict-apply');
    };
    await choose('a');
    await waitFor(() => expect(app.has('conflict-vanish')).toBe(true));
    if (answer === 'button') await app.click('conflict-vanish-cancel');
    else await app.key('Escape');
    expect(app.has('conflict-vanish')).toBe(false);
    expect(app.has('conflict-dialog')).toBe(true);
    expect(rootOf(app)).toBe(before);
    expect(app.text('app-can-undo')).toBe('0');
    // 選んだ残し方は残っている。
    expect(document.querySelector('[data-testid="conflict-dialog"] input[data-testid$="-a"]')).toBeChecked();
    expect(screen.getByTestId('conflict-apply')).not.toBeDisabled();
    await choose('b');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
    expect(recordOf(rootOf(app), 'N')).toBe(recordOf(before, 'N'));
    expect(app.text('app-can-undo')).toBe('1');
  });

  it('N だけを持つ連合 R も続けて片付け、一緒に言う', async () => {
    const base = move.world('empty');
    const app = await mount({
      ...base,
      histories: [
        ...base.histories.filter((h) => h.featureId !== fid('N')),
        history('N', [
          { year: 1050, features: [country('N', 'R')], vertices: [] },
          { year: 1200, features: [country('N', 'R')], vertices: [] },
        ]),
        history('R', [{ year: 1050, features: [country('R')], vertices: [] }]),
      ],
    }, move.at);
    const before = rootOf(app);
    await move.run(app);
    expect(await resolveAgainst(app, 'b')).toEqual([askWhole('国 N'), askWhole('国 R')]);
    const after = rootOf(app);
    expect([recordOf(after, 'N'), recordOf(after, 'R')]).toEqual([undefined, undefined]);
    expect(statusOf(app)).toContain(whole('国 N・国 R'));
    await undoRedo(app, before);
  });

  it('N がほかの年に存在するなら、記録を残し、無くなったとは言わない', async () => {
    const base = move.world('empty');
    const j = leafTile('j', -60, 0, 5, 5, 'N');
    const app = await mount({
      ...base,
      histories: [
        ...base.histories.filter((h) => h.featureId !== fid('N')),
        history('j', [{ year: 900, end: 1000, features: [j.feature], vertices: j.vertices }]),
        history('N', [
          { year: 900, end: 1000, features: [country('N')], vertices: [] },
          { year: 1200, features: [country('N')], vertices: [] },
        ]),
      ],
    }, move.at);
    await move.run(app);
    expect(await resolveAgainst(app, 'b')).toBeNull();
    expect(recordOf(rootOf(app), 'N')).toBeDefined();
    expect(statusOf(app)).not.toContain('国 N');
  });

  it('動かした国そのものが、重なりの解決で下位領域を全て失ったときも言う', async () => {
    // 国 R の a は 1200 年からで、その前は空の記録。動かした先を b が全部覆う。
    const a = leafTile('a', 0, 0, 4, 4, 'R');
    const app = await mount(world('empty', 1200, leafTile('b', 25, -5, 20, 20), [
      single(a, 1200),
      history('R', [
        { year: 1050, features: [country('R')], vertices: [] },
        { year: 1200, features: [country('R')], vertices: [] },
      ]),
    ]), 1200);
    await select(app, 'R');
    await app.click('tool-edit.move');
    await app.drag([2, 2], [34, 5]);
    await resolveAgainst(app, 'a');
    expect(recordOf(rootOf(app), 'R')).toBeUndefined();
    expect(statusOf(app)).toContain(whole('国 R'));
  });

  it('所属変更: 下位領域が移って無くなった元の上位領域も、重なりの解決で無くなった N と一緒に言う', async () => {
    const p = leafTile('p', 0, 0, 40, 40);
    const app = await mount(world('empty', 1200, leafTile('b', 30, 10, 5, 5), [
      single(p, 1000),
      single(leafTile('x', -10, 0, 10, 40, 'Q', [p]), 1200),
      history('Q', [{ year: 1200, features: [country('Q')], vertices: [] }]),
    ]), 1200);
    // 地図では描かれている地物が選ばれるので、国 Q の下位領域 x を押せる深さにする。
    act(() => app.store.getState().setGlobalDepth(1));
    await app.flush();
    await TOOLS['所属変更']!.run(app);
    // 国 Q が無くなることは、所属変更の確認の画面が先に言っている。
    expect(await resolveAgainst(app, 'b')).toEqual([askWhole('国 N')]);
    expect(['Q', 'N'].map((id) => recordOf(rootOf(app), id))).toEqual([undefined, undefined]);
    expect(statusOf(app)).toContain(whole('国 Q・国 N'));
  });

  /** 国 P の a と国 Q の a2 は隣どうし。a と a2 を合わせた面は、1300 年からの b と重なる。 */
  const twoCountries = (b: Tile, year: number, ...others: readonly History[]): DomainProject => {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    return world('empty', year, b, [
      single(a, 1000), single(leafTile('a2', 10, 0, 10, 10, 'Q', [a]), 1000),
      history('P', [{ year: 1000, features: [country('P')], vertices: [] }]),
      history('Q', [{ year: 1000, features: [country('Q')], vertices: [] }]),
      ...others,
    ]);
  };

  it('合体（結合）: 対象が抜けて無くなった上位領域も、重なりの解決で無くなった N と一緒に言う', async () => {
    const app = await mount(twoCountries(leafTile('b', 12, 2, 4, 4), 1300), 1000);
    // 地図では描かれている地物が選ばれるので、下位領域 a・a2 を押せる深さにする。
    act(() => app.store.getState().setGlobalDepth(1));
    await app.flush();
    await TOOLS['合体（結合）']!.run(app);
    await resolveAgainst(app, 'b');
    expect(['P', 'Q', 'N'].map((id) => recordOf(rootOf(app), id))).toEqual([undefined, undefined, undefined]);
    expect(statusOf(app)).toContain(whole('国 P・国 Q・国 N'));
  });

  it('合体（結合）: 対象に選んだ国は、1 つになったのであって下位領域を失ったのではないので言わない', async () => {
    // 国 P と国 Q を合わせ、b と重なっている p（開くときの修復で「重なりを残す」）の下に置く。p の土地が新しい直轄領に
    // なって b と重なる。
    const app = await mount(
      twoCountries(leafTile('b', 50, 5, 4, 4), 1200, single(leafTile('p', 40, 0, 20, 20), 1000)), 1000,
    );
    act(() => app.store.getState().setFeatureMarks([fid('P'), fid('Q')]));
    await app.click('tool-edit.merge');
    await app.click('merge-confirm');
    await app.click('merge-parent-existing');
    act(() => { fireEvent.change(screen.getByTestId('merge-parent-existing-pick'), { target: { value: 'p' } }); });
    await app.flush();
    await confirmWhenReady(app, 'merge-options-confirm');
    await resolveAgainst(app, 'b');
    expect(['P', 'Q', 'N'].map((id) => recordOf(rootOf(app), id))).toEqual([undefined, undefined, undefined]);
    expect(statusOf(app)).toContain(whole('国 N'));
  });

  it('合体（結合）: 重なりの無い確定でも、対象に選んだ国は言わない', async () => {
    const app = await mount(twoCountries(leafTile('b', 50, 5, 4, 4), 1200), 1000);
    act(() => app.store.getState().setFeatureMarks([fid('P'), fid('Q')]));
    await app.click('tool-edit.merge');
    await app.click('merge-confirm');
    await confirmWhenReady(app, 'merge-options-confirm');
    await waitFor(() => expect(recordOf(rootOf(app), 'Q')).toBeUndefined());
    expect(recordOf(rootOf(app), 'P')).toBeUndefined();
    expect(statusOf(app)).toContain('結合を実行しました');
    expect(statusOf(app)).not.toMatch(/下位領域が(すべて)?なくなった/);
  });
});
