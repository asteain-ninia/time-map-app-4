// @vitest-environment jsdom
// B385: 作図の道具が面を対象にしたまま、一覧で別の地物に歴史の錨を作ったときの、道具の対象と結果の知らせ。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { history, fid, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { ADD_STRINGS } from './add/strings';
import { featureByIdAt } from './live-lookup';
import { EDIT_PLAN_STRINGS } from './property/edit-plan-strings';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from './shell/command-result-strings';
import { SENTENCE_END } from './shell/strings';

const harness = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      harness.stores.push(store);
      return store;
    },
  };
});

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const YEAR = 1150;

/** a（東経 0〜40 度）と b（東経 60〜100 度）が 1000 年からある世界を、1150 年で編集できる状態で開く。 */
async function start(tool?: string): Promise<AppBench> {
  const entry = (id: string, lon: number, name: string) => {
    const tile = leafTile(id, lon, 0, 40, 40);
    return { year: 1000, features: [withName(tile.feature, name)], vertices: tile.vertices };
  };
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: [history('a', [entry('a', 0, 'エー')]), history('b', [entry('b', 60, 'ビー')])],
  };
  const app = await mountApp(() => harness.stores.at(-1) as never, project);
  await app.moveTo(YEAR);
  await app.click('mode-view');
  if (tool !== undefined) await app.click(tool);
  return app;
}

async function createAnchorFromLedger(app: AppBench, id: string): Promise<void> {
  act(() => { fireEvent.contextMenu(screen.getByTestId(`ledger-row-${id}`)); });
  await app.flush();
  const item = screen.getAllByTestId('context-menu-item')
    .find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere)!;
  act(() => { fireEvent.click(item); });
  await app.flush();
}

/** ステータスバーの結果の文（閉じるボタンの × を除く）。 */
const resultText = (app: AppBench) => app.text('statusbar-result').replace(/×$/, '');
const activeTool = (app: AppBench) => app.store.getState().activeTool;
const anchorCount = (app: AppBench, id: string): number =>
  app.store.getState().domain.histories.find((h) => h.featureId === fid(id))!.series.entries.length;
const shapeOf = (app: AppBench, id: string) => {
  const feature = featureByIdAt(app.store.getState().domain, timePointYear(YEAR), fid(id));
  return feature?.kind === 'leaf' ? feature.shape : null;
};

const TOOLS = [
  ['tool-edit.ring', 'ring-edit-input-layer', [10, 10]],
  ['tool-edit.knife', 'knife-input-layer', [20, 45]],
  ['tool-edit.drill', 'drill-input-layer', [10, 10]],
] as const;

describe('B385: 道具が a を対象にしているときに、一覧で b に歴史の錨を作る', () => {
  it.each(TOOLS)('%s は、描きかけが無くても降りてから b を選ぶ', async (tool, layer) => {
    const app = await start(tool);
    await app.tap(layer, 5, 35);
    expect(app.store.getState().activeFeature).toBe(fid('a'));
    const before = shapeOf(app, 'a');
    await createAnchorFromLedger(app, 'b');
    expect(anchorCount(app, 'b')).toBe(2);
    expect(app.store.getState().activeFeature).toBe(fid('b'));
    expect(activeTool(app)).toBeNull();
    expect(app.has(layer)).toBe(false);
    expect(shapeOf(app, 'a')).toEqual(before);
  });

  it.each(TOOLS)('%s は、選択を外してから a 自身に作るときは a を対象にしたまま', async (tool, layer) => {
    const app = await start(tool);
    await app.tap(layer, 5, 35);
    act(() => { app.store.getState().setActiveFeature(null); });
    await app.flush();
    await createAnchorFromLedger(app, 'a');
    expect(anchorCount(app, 'a')).toBe(2);
    expect(activeTool(app)).not.toBeNull();
    expect(app.text('option-bar-target')).toContain('エー');
  });

  it.each(TOOLS)('%s で対象をまだ選んでいなければ、道具は降りない', async (tool) => {
    const app = await start(tool);
    await createAnchorFromLedger(app, 'b');
    expect(anchorCount(app, 'b')).toBe(2);
    expect(activeTool(app)).not.toBeNull();
  });
});

it('頂点を選択したまま b に歴史の錨を作ると、a の頂点の選択は外れ、Delete は a を変えない', async () => {
  const app = await start('tool-edit.vertex');
  act(() => { app.store.getState().setActiveFeature(fid('a')); });
  await app.flush();
  const shape = shapeOf(app, 'a')!;
  act(() => { app.store.getState().replaceVertexSelection(fid('a'), [shape.rings[0]!.vertexIds[0]!]); });
  await app.flush();
  await createAnchorFromLedger(app, 'b');
  expect(app.store.getState().activeFeature).toBe(fid('b'));
  expect(app.store.getState().selection.vertexIds.size).toBe(0);
  await app.key('Delete');
  expect(shapeOf(app, 'a')).toEqual(shape);
});

describe('B385: 確認の出ない少ない点数の描画があるまま、一覧で b に歴史の錨を作る', () => {
  it.each([
    ['tool-add.area', 'add-input-layer', false, [120, 10]],
    ['tool-add.line', 'add-input-layer', false, [120, 10]],
    ...TOOLS.map(([tool, layer, point]) => [tool, layer, true, point] as const),
  ] as const)('%s: 歴史の錨を作成したことと、頂点を破棄したことを並べて知らせる', async (tool, layer, takesTarget, [lon, lat]) => {
    const app = await start(tool);
    if (takesTarget) await app.tap(layer, 5, 35);
    await app.tap(layer, lon, lat);
    await createAnchorFromLedger(app, 'b');
    expect(anchorCount(app, 'b')).toBe(2);
    expect(resultText(app)).toBe(
      RESULT_STRINGS.done(COMMAND_LABEL_TEXT.createAnchor) + SENTENCE_END + ADD_STRINGS.draftDiscarded(1),
    );
  });

  it('後の操作で破棄した知らせには、歴史の錨の文を続けない', async () => {
    const app = await start('tool-add.area');
    await createAnchorFromLedger(app, 'b');
    await app.tap('add-input-layer', 120, 10);
    act(() => { app.store.getState().setActiveFeature(fid('a')); });
    await app.flush();
    expect(resultText(app)).toBe(ADD_STRINGS.draftDiscarded(1));
  });
});

describe('B385: 時間軸の右クリックで、別の年へ移って歴史の錨を作る', () => {
  async function createFromTimeline(app: AppBench): Promise<void> {
    act(() => { app.store.getState().setActiveFeature(fid('a')); });
    await app.flush();
    act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: 200 }); });
    await app.flush();
    const item = screen.getByTestId('context-menu').querySelector('[data-rail-item="createAnchorHere"]')!;
    act(() => { fireEvent.click(item); });
    await app.flush();
  }

  it('移った先の年に作る', async () => {
    const app = await start();
    await createFromTimeline(app);
    expect(app.store.getState().currentTime).not.toEqual(timePointYear(YEAR));
    expect(anchorCount(app, 'a')).toBe(2);
  });

  it('年を移る間に記録が替わったら、作らずに理由を知らせる', async () => {
    const app = await start();
    const stop = app.store.subscribe((state, previous) => {
      if (state.currentTime === previous.currentTime) return;
      stop();
      app.store.setState((s) => ({ undoRedoNonce: s.undoRedoNonce + 1 }));
    });
    await createFromTimeline(app);
    expect(app.store.getState().currentTime).not.toEqual(timePointYear(YEAR));
    expect(anchorCount(app, 'a')).toBe(1);
    expect(resultText(app)).toContain(EDIT_PLAN_STRINGS.createAnchorHereChangedContext);
  });
});
