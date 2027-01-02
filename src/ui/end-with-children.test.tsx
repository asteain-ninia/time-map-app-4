// 下位領域ごと終わらせた国の州（B730）は、終わったままの年の地図・当たり判定・行き先の候補に出ず、隣の面の編集で
// 移動したり現れたりしない。画面と同じ参照方法（`live-lookup.ts`）と、同じ確定のまとめ方で確認する。

import { describe, expect, it } from 'vitest';

import { setEndWithChildren } from '../domain/anchor-series';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { withLeafShape } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { parentNone } from '../domain/affiliation/decision';
import { propertyInherit } from '../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../domain/merge/proposal';
import { createShape, createTerritoryRing } from '../domain/ring';
import { createVertex } from '../domain/vertex';
import { mergeOnScreen } from '../test-support/screen-proposals';
import { existsDuring } from '../domain/editing/share-on-borders';
import { checkConsistency, detectUnsharedSeamInconsistencies } from '../domain/persistence/consistency';
import { createTerminalShapeCache } from '../domain/spatial/index';

import { createLiveMergeBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { introducedOverlapsDetector } from './consistency-overlap-detector';
import { shapesAt } from './fixtures-edit-rig';
import { calendar, existing, F, Y, VanishApp, aggOf, hist, issues, leafOf, project, reopen, starts, verts, type EntrySpec } from './fixtures-vanish-shape';
import { existingFeaturesAt, featuresAt, leafAtPoint, recordedFeaturesAt, verticesAt } from './live-lookup';
import { sameRecords } from './same-records';
import { UI_COMMAND_LABEL } from './shell/command-result';

type Pt = readonly [string, number, number];
const P_RING: readonly Pt[] = [['a', 0, 0], ['b', 10, 0], ['m', 10, 5], ['c', 10, 10], ['d', 0, 10]];
const X_RING: readonly Pt[] = [['b', 10, 0], ['e', 20, 0], ['f', 20, 10], ['c', 10, 10], ['m', 10, 5]];
const face = (id: string, year: number, ring: readonly Pt[], parent?: string): EntrySpec =>
  ({ year, features: [leafOf(id, ring.map(([v]) => v), parent === undefined ? {} : { parent })], vertices: verts(ring) });

/** 国 N（1200〜1500 年、`back` 年から再び）と州 P、P と境を共有する隣の X。`marked` なら N は下位領域ごと終わる。 */
function world(marked: boolean, back?: number, extra: Parameters<typeof project>[0] = []): DomainRoot {
  const n = hist('N', [
    { year: 1200, end: 1500, features: [aggOf('N')], vertices: [] },
    ...(back === undefined ? [] : [{ year: back, features: [aggOf('N')], vertices: [] }]),
  ]);
  return project([
    { ...n, series: setEndWithChildren(n.series, Y(1500), marked, calendar) },
    hist('P', [face('P', 1200, P_RING, 'N')]),
    hist('X', [face('X', 1000, X_RING)]),
    ...extra,
  ]);
}

function edit(root: DomainRoot, id: string, year: number, moved: readonly Pt[]) {
  let n = 0;
  const feature = featuresAt(root, Y(year)).find((f) => f.id === F(id))!;
  return createLiveShapeEditBinding({
    getRoot: () => root, nextVertexId: () => asVertexId(`w-${String((n += 1))}`), nextRingId: () => asRingId(`w-${String((n += 1))}`),
  }, UI_COMMAND_LABEL.Edit).startProcess(createEditProposal(F(id), Y(year), buildSnapshot({ feature, vertices: verts(moved) })));
}
function move(root: DomainRoot, id: string, year: number, moved: readonly Pt[]): DomainRoot {
  const result = edit(root, id, year, moved);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
  return result.state;
}
const idsFrom = (prefix: string) => {
  let n = 0;
  const next = (): string => `${prefix}-${String((n += 1))}`;
  return { nextFeatureId: () => asFeatureId(next()), nextVertexId: () => asVertexId(next()), nextRingId: () => asRingId(next()) };
};
const seriesOf = (root: DomainRoot, id: string) => root.histories.find((h) => h.featureId === F(id))!.series;
const cornersOf = (root: DomainRoot, id: string, year: number): string[] =>
  shapesAt(root, Y(year)).get(id)![0]!.map((v) => `${v.id}@${String(v.lon)},${String(v.lat)}`);

describe('終わったままの州は、画面のどの引き方にも出ない', () => {
  it('地物・頂点・押した点の面・行き先の候補', () => {
    const ids = (root: DomainRoot, year: number): string[] => featuresAt(root, Y(year)).map((f) => String(f.id)).sort();
    expect(ids(world(false), 1600)).toEqual(['P', 'X']);
    const root = world(true, 1700);
    expect(ids(root, 1499)).toEqual(['N', 'P', 'X']);
    expect(ids(root, 1500)).toEqual(['X']);
    expect(ids(root, 1700)).toEqual(['N', 'P', 'X']);
    expect([...verticesAt(root, Y(1600)).byId.keys()].map(String).sort()).toEqual(['b', 'c', 'e', 'f', 'm']);
    const under = (year: number) => leafAtPoint(root, Y(year), { lon: 3, lat: 5 });
    expect([1499, 1600, 1700].map(under)).toEqual([F('P'), null, F('P')]);
    expect(recordedFeaturesAt(root, Y(1600)).map((f) => String(f.id))).toEqual(['X']);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  });
});

describe('終わったままの年に隣の面を編集しても、州は動かず、現れない', () => {
  it('共有する頂点を動かしても、州の記録は同じまま', () => {
    const root = world(true);
    const after = move(root, 'X', 1600, [['c', 12, 10]]);
    expect(seriesOf(after, 'P')).toEqual(seriesOf(root, 'P'));
    expect(cornersOf(after, 'X', 1600)).toContain('c@12,10');
    for (const year of [1500, 1600, 9000]) expect(existing(after, year)).toEqual(['X']);
    expect(issues(after)).toEqual([]);
    expect(reopen(after).histories).toEqual(after.histories);
    // 印が無ければ、州も最上位で残っているので一緒に動く。
    expect(starts(move(world(false), 'X', 1600, [['c', 12, 10]]), 'P')).toEqual(['1200', '1600']);
  });

  it('隣の境へ頂点を足しても、隣をほかの面と合体させても、州の記録は同じまま', () => {
    const base = world(true, undefined, [hist('W', [face('W', 1000, [['e', 20, 0], ['g', 30, 0], ['h', 30, 10], ['f', 20, 10]])])]);
    const x = featuresAt(base, Y(1600)).find((f) => f.id === F('X'))!;
    if (x.kind !== 'leaf') throw new Error('面ではない');
    const ring = x.shape.rings[0]!;
    const body = createVertex(asVertexId('k'), { lon: 11, lat: 2 });
    const added = createLiveShapeEditBinding({ getRoot: () => base }, UI_COMMAND_LABEL.VertexMove).startProcess(createEditProposal(x.id, Y(1600), buildSnapshot({
      feature: withLeafShape(x, createShape([createTerritoryRing(ring.id, [...ring.vertexIds, body.id])])),
      vertices: [body],
      edgeInsert: { startVertexId: asVertexId('m'), endVertexId: asVertexId('b'), vertexId: body.id },
    })));
    if (added.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(added));
    expect(seriesOf(added.state, 'P')).toEqual(seriesOf(base, 'P'));

    const merge = mergeOnScreen(base, Y(1600), {
      features: existingFeaturesAt(base, Y(1600)), vertices: verticesAt(base, Y(1600)), targetIds: [F('X'), F('W')],
      parentDecision: parentNone, propertyDecision: propertyInherit(F('X')), ids: idsFrom('mg'),
    });
    if (merge.status !== MERGE_STATUS.Proposal) throw new Error(JSON.stringify(merge));
    const merged = createLiveMergeBinding({ getRoot: () => base }).startProcess(toMergeEditProposal(merge.proposal, Y(1600)));
    if (merged.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(merged));
    expect(seriesOf(merged.state, 'P')).toEqual(seriesOf(base, 'P'));
    for (const state of [added.state, merged.state]) expect(existing(state, 1600)).not.toContain('P');
  });

  it('終わりの年ちょうどの編集でも同じ', () => {
    const root = world(true);
    expect(seriesOf(move(root, 'X', 1500, [['c', 12, 10]]), 'P')).toEqual(seriesOf(root, 'P'));
  });

  it('国が再び現れる年からは、州の境も隣と揃う', () => {
    const after = move(world(true, 1700), 'X', 1600, [['c', 12, 10]]);
    expect(starts(after, 'P')).toEqual(['1200', '1700']);
    expect([1500, 1600, 1699].map((year) => existing(after, year))).toEqual([['X'], ['X'], ['X']]);
    expect(cornersOf(after, 'P', 1499)).toContain('c@10,10');
    expect(cornersOf(after, 'P', 1700)).toContain('c@12,10');
    expect(issues(after)).toEqual([]);
  });

  it('まっすぐな所の共有頂点を消しても同じ', () => {
    const app = new VanishApp(world(true));
    const before = seriesOf(app.root, 'P');
    expect(app.deleteVertices('X', 1600, ['m']).status).toBe('committed');
    expect(seriesOf(app.root, 'P')).toEqual(before);
    expect(existing(app.root, 1600)).toEqual(['X']);
    app.undo();
    const back = new VanishApp(world(true, 1700));
    expect(back.deleteVertices('X', 1600, ['m']).status).toBe('committed');
    expect(existing(back.root, 1600)).toEqual(['X']);
    expect(cornersOf(back.root, 'P', 1700).join(' ')).not.toContain('m@');
    expect(issues(back.root)).toEqual([]);
  });
});

describe('終わったままの年は、境の検査・頂点の受け渡しでも居ないと数える', () => {
  const root = world(true, 1700, [
    hist('W', [{ ...face('W', 1600, [['w0', -10, 0], ['w1', 0, 0], ['w2', 0, 10], ['w3', -10, 10]]), end: 1700 }]),
  ]);
  it('州と同じ位置に別の頂点を持つ面が、終わったままの年にだけあっても知らせない', () => {
    expect(detectUnsharedSeamInconsistencies(root.histories, calendar)).toEqual([]);
    const without = root.histories.map((h) => (h.featureId === F('N') ? world(false, 1700).histories[0]! : h));
    expect(detectUnsharedSeamInconsistencies(without, calendar)).not.toEqual([]);
  });
  it('頂点を渡す側にも受け取る側にも入る期間から除く', () => {
    const p = seriesOf(root, 'P').entries[0]!.anchor.snapshot.features[0]!;
    expect(existsDuring(root.histories, calendar)(p, Y(1200), null)).toMatchObject([
      { start: { year: 1200 }, end: { year: 1500 } }, { start: { year: 1700 }, end: null },
    ]);
  });
  it('州そのものの開始年は、終わったままの年へ早められる', () => {
    const w = world(true);
    const app = new VanishApp({ ...w, histories: w.histories.map((h) => (h.featureId === F('P')
      ? hist('P', [face('P', 1200, P_RING, 'N'), face('P', 1700, P_RING, 'N')]) : h)) });
    expect(app.changeStart('P', 1700, 1600)).toBe('committed');
    expect(starts(app.root, 'P')).toEqual(['1200', '1600']);
    expect([1599, 1600].map((year) => existing(app.root, year))).toEqual([['X'], ['P', 'X']]);
  });
});

it('印だけが違う記録を、変わらない編集と数えない', () => {
  for (const asRead of [true, false]) expect(sameRecords(world(false), world(true), asRead)).toBe(false);
});

describe('終わったままの年に、州のあった所へ動かした面', () => {
  const Z: readonly Pt[] = [['z0', 30, 0], ['z1', 35, 0], ['z2', 35, 5], ['z3', 30, 5]];
  const onto: readonly Pt[] = [['z0', 2, 2], ['z1', 7, 2], ['z2', 7, 7], ['z3', 2, 7]];
  const withZ = (back?: number, more: readonly EntrySpec[] = []): DomainRoot => {
    const root = world(true, back, [hist('Z', [face('Z', 1000, Z)])]);
    return more.length === 0 ? root
      : { ...root, histories: root.histories.map((h) => (h.featureId === F('P') ? hist('P', [face('P', 1200, P_RING, 'N'), ...more]) : h)) };
  };
  const conflictYears = (root: DomainRoot): unknown => {
    const result = edit(root, 'Z', 1600, onto);
    return result.status === PROCESS_STATUS.ConflictsPending ? result.conflicts.map((c) => c.time) : result.status;
  };
  it('州が戻らなければ重ならない。国が戻る年・州の記録がある年からは重なりを聞く', () => {
    expect(conflictYears(withZ())).toBe(PROCESS_STATUS.Committed);
    expect(JSON.stringify(conflictYears(withZ(1700)))).toContain('1700');
    // 形も所属も同じ歴史の錨（1650 年）で州だけが戻る。
    expect(JSON.stringify(conflictYears(withZ(undefined, [face('P', 1650, P_RING, 'N')])))).toContain('1650');
  });

  it('隣の X を編集しても、終わったままの州との重なりを聞かない', () => {
    const root = world(true, undefined, [hist('Z', [face('Z', 1600, onto)])]);
    expect(edit(root, 'X', 1600, [['c', 12, 10]]).status).toBe(PROCESS_STATUS.Committed);
  });

  it('印を外すと州が最上位で現れるので、後から描いた面との重なりが見つかる', () => {
    const z = hist('Z', [face('Z', 1600, onto)]);
    const [committed, result] = [world(true, undefined, [z]), world(false, undefined, [z])];
    const n = featuresAt(committed, Y(1200)).find((f) => f.id === F('N'))!;
    const found = introducedOverlapsDetector(createTerminalShapeCache())(
      { getRoot: () => committed }, createEditProposal(n.id, Y(1200), buildSnapshot({ feature: n, vertices: [] })),
    )(result);
    expect(JSON.stringify(found)).toContain('1600');
  });
});
