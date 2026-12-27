// 確定を断った理由が型で分かっているのに、画面に「編集制約に違反しているため…」「時間整合性に問題が…」の一般の
// 文だけを表示しないこと（FR-115）。画面が結果の `message` をそのまま表示する入口を、1 つずつ確かめる。
import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { withName } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { MSG_CONSTRAINT_VIOLATION, MSG_TIME_VALIDATION_FAILED } from '../domain/consistency/messages';
import { withAttributes, withLeafShape, type Feature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { DomainProject, FeatureHistory } from '../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { snapshotForLeaf } from '../domain/ring-edit/index';
import { timePointYear } from '../domain/time/time-point';
import { createLiveEditBinding, createLiveShapeEditBinding, createVertexDeleteBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { lineOf } from './fixtures-edit-rig';
import { aggOf, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import type { SessionStore } from './state/store';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { ANCHOR_EDIT_STRINGS } from './property/anchor-edit-strings';
import { SIDEBAR_CONTENT_STRINGS } from './shell/strings';
import { RING_BREAK_PHRASE_TEXT, RING_HIERARCHY_GATE_STRINGS } from './strings';
import { createRingEditBootstrap } from './tool-bootstraps';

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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
vi.setConfig({ testTimeout: 30_000 });

const renamed = (feature: Feature, name: string): Feature => withAttributes(feature, withName(feature.attributes, name));

/** 右サイドバーから、地物 `id` の 2 本目の歴史の錨へ、1 つ古い錨の `item` を写す。出た文を返す。 */
async function copyOlder(histories: readonly FeatureHistory[], id: string, year: number, item: string): Promise<string> {
  const root: DomainProject = { ...buildEmptyProject(), histories };
  const app: AppBench = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(asFeatureId(id)));
  await app.flush();
  const before = app.store.getState().domain;
  const anchorId = String(histories.find((h) => h.featureId === asFeatureId(id))!.series.entries[1]!.anchor.id);
  (screen.getByTestId('anchor-section') as HTMLDetailsElement).open = true;
  await app.click(`anchor-edit-open-${anchorId}`);
  await app.click(`anchor-edit-${item}-older`);
  await app.click('anchor-edit-confirm');
  expect(app.store.getState().domain).toBe(before);
  return app.text('statusbar-result') ?? '';
}

describe('錨編集の断りは、理由と年と地物を言う', () => {
  it('写した線情報に長さ 0 の辺ができる', async () => {
    // L は 1000 年に p・q・z を通る。その形を 1400 年へ写すと、M が 1500 年に p を q の位置へ動かすので、1500 年に p と q が重なる。
    const pq = verts([['p', 5, 0], ['q', 0, 0], ['z', -5, 0]]);
    const text = await copyOlder([
      hist('L', [
        { year: 1000, features: [lineOf('L', ['p', 'q', 'z'])], vertices: pq },
        { year: 1400, features: [lineOf('L', ['w', 'q', 'z'])], vertices: verts([['w', 7, 7], ['q', 0, 0], ['z', -5, 0]]) },
      ]),
      hist('M', [
        { year: 1000, features: [lineOf('M', ['p', 'm'])], vertices: verts([['p', 5, 0], ['m', 5, 9]]) },
        { year: 1500, features: [lineOf('M', ['p', 'm'])], vertices: verts([['p', 0, 0], ['m', 5, 9]]) },
      ]),
    ], 'L', 1400, 'shape');
    expect(text).toContain(RING_HIERARCHY_GATE_STRINGS.refusedCreate(
      RING_BREAK_PHRASE_TEXT.lineZeroLengthEdge, RING_HIERARCHY_GATE_STRINGS.where('Lの名', '1500年'),
    ));
  });

  it('集約地物が、写す先の歴史の錨の年には下位領域を持たず、存在しない', async () => {
    const nation = aggOf('P');
    const child = leafOf('X', ['x0', 'x1', 'x2'], { parent: 'P' });
    const text = await copyOlder([
      hist('P', [
        { year: 500, features: [renamed(nation, '旧')], vertices: [] },
        { year: 700, features: [renamed(nation, '新')], vertices: [] },
      ]),
      hist('X', [{ year: 1000, features: [child], vertices: verts([['x0', 0, 0], ['x1', 10, 0], ['x2', 0, 10]]) }]),
    ], 'P', 1000, 'name');
    expect(text).toContain(ANCHOR_EDIT_STRINGS.refusedAbsentAtAnchor('700年', true));
  });

  it('直轄領が、写す先の歴史の錨の年には上位領域が無く、存在しない', async () => {
    const corners = verts([['d0', 0, 0], ['d1', 10, 0], ['d2', 0, 10], ['e0', 20, 0], ['e1', 30, 0], ['e2', 20, 10]]);
    const [direct, child] = [leafOf('D', ['d0', 'd1', 'd2'], { parent: 'P', directDomain: true }), leafOf('X', ['e0', 'e1', 'e2'], { parent: 'P' })];
    const text = await copyOlder([
      hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      hist('X', [{ year: 1000, features: [child], vertices: corners.slice(3) }]),
      hist('D', [
        { year: 500, features: [renamed(direct, '旧')], vertices: corners.slice(0, 3) },
        { year: 700, features: [renamed(direct, '新')], vertices: corners.slice(0, 3) },
      ]),
    ], 'D', 1000, 'name');
    expect(text).toContain(ANCHOR_EDIT_STRINGS.refusedAbsentAtAnchor('700年', false));
  });
});

const refusedText = (result: ProcessResult<DomainRoot>): string => {
  if (result.status !== PROCESS_STATUS.Rejected) throw new Error(result.status);
  expect([MSG_CONSTRAINT_VIOLATION, MSG_TIME_VALIDATION_FAILED]).not.toContain(result.message);
  return result.message;
};

describe('結果の `message` をそのまま出す入口', () => {
  const at = timePointYear(1000);
  const square = verts([['a', 0, 0], ['b', 20, 0], ['c', 20, 20], ['d', 0, 20], ['h0', 5, 5], ['h1', 10, 5], ['h2', 5, 10]]);
  const outer = (order: readonly string[]) => createTerritoryRing(asRingId('r-A'), order.map(asVertexId));
  const holed = withLeafShape(leafOf('A', ['a', 'b', 'c', 'd']), createShape([
    outer(['a', 'b', 'c', 'd']), createHoleRing(asRingId('hole'), ['h0', 'h1', 'h2'].map(asVertexId), asRingId('r-A')),
  ]));
  const root = project([hist('A', [{ year: 1000, features: [holed], vertices: square }])]);
  const crossed = withLeafShape(holed, createShape([outer(['a', 'c', 'b', 'd'])]));
  const access = { getRoot: () => root, nextVertexId: () => asVertexId('nv'), nextRingId: () => asRingId('nr') };

  it('［穴・飛び地］の削除は、追加と同じ文で断る', () => {
    const boot = createRingEditBootstrap(() => root, () => at, (prefix) => `${prefix}-new`, () => true);
    const outcome = boot.startProcess(snapshotForLeaf(crossed, square), at, root);
    if (outcome.kind !== 'processed') throw new Error(outcome.kind);
    expect(refusedText(outcome.result)).toBe(RING_HIERARCHY_GATE_STRINGS.refusedCreate(
      RING_BREAK_PHRASE_TEXT.selfCross, RING_HIERARCHY_GATE_STRINGS.where('Aの名', '1000年'),
    ));
  });

  it.each([
    ['右サイドバーの保存', createLiveEditBinding(access)],
    ['頂点・地物の移動', createLiveShapeEditBinding(access, UI_COMMAND_LABEL.VertexMove)],
    ['頂点の削除', createVertexDeleteBinding(access)],
  ] as const)('%sも、壊れ方と地物と年を言う', (_name, binding) => {
    const text = refusedText(binding.startProcess(createEditProposal(asFeatureId('A'), at, snapshotForLeaf(crossed, square))));
    expect(text).toContain(RING_BREAK_PHRASE_TEXT.selfCross);
    expect(text).toContain(RING_HIERARCHY_GATE_STRINGS.where('Aの名', '1000年'));
  });

  it('その年に存在しない地物の編集は、存在しない年を言う', () => {
    const early = createEditProposal(asFeatureId('A'), timePointYear(900), snapshotForLeaf(holed, square));
    expect(refusedText(createLiveEditBinding(access).startProcess(early))).toBe(SIDEBAR_CONTENT_STRINGS.quickEditNoTarget('900年'));
  });
});
