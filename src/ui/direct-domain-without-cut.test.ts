// 世界の全部を 1 枚の普通の輪で描いた国に州を入れたとき、描き始めた経線の切り口が、直轄領の輪郭に残らない。
import { describe, expect, it } from 'vitest';

import { ADD_TOOL_KIND, assembleAddProposal, CONFIRM_STATUS, confirmShape, PARENT_UNSET, placeVertex, startSession } from '../domain/add/index';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, type LeafFeature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import { applyRepair, REPAIR_OPTION } from '../domain/persistence/repair';
import { getVertex } from '../domain/vertex';
import { sameWorldLand } from '../domain/world-ring/world-land';
import { createLiveAddBinding } from './consistency-binding';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { calendar, F, hist, issues, leafOf, preSave, project, reopen, verts, Y } from './fixtures-vanish-shape';
import { applyToEnd } from '../test-support/apply-to-end';
import { box, face, landAt, N, type LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';
import { anchorIdOf } from './fixtures-records';
import { buildChangeStartIntent } from './property/index';

let minted = 0;
const next = (): string => `n${String((minted += 1))}`;
const access = (root: DomainRoot) => ({ getRoot: () => root, nextVertexId: () => asVertexId(next()), nextRingId: () => asRingId(next()) });
function committed(result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 300));
  expect(issues(result.state)).toEqual([]);
  expect(preSave(reopen(result.state))).toEqual([]);
  return result.state;
}
const folded = (lon: number): number => ((lon + 540) % 360) - 180;

/** 経度 `west` から東へ 1 周、北極から南極までを追加ツールで描いた国 A。`east`・`westward` は、両端の途中の点の緯度。 */
function world(west: number, east: readonly number[] = [0], westward: readonly number[] = [10]): DomainRoot {
  const lons = [0, 120, 240, 360].map((lon) => west + lon);
  const points: LonLat[] = [
    ...lons.map((lon): LonLat => [lon, -90]), ...east.map((lat): LonLat => [west + 360, lat]),
    ...lons.reverse().map((lon): LonLat => [lon, 90]), ...westward.map((lat): LonLat => [west, lat]),
  ];
  const drawn = confirmShape(points.reduce((s, [lon, lat]) => placeVertex(s, createCoordinate(lon, lat)), startSession(ADD_TOOL_KIND.Face)));
  if (drawn.status !== CONFIRM_STATUS.Ok) throw new Error(drawn.rejection.kind);
  const root = project([]);
  return committed(createLiveAddBinding(access(root)).startProcess(assembleAddProposal({
    draft: drawn.draft,
    properties: { attributes: createBasicAttributes('A', 900, 900), color: createColorInfo(false, '#101010', '#202020', '#303030') },
    parent: PARENT_UNSET, currentTime: Y(900),
    ids: { nextFeatureId: () => F('A'), nextVertexId: () => asVertexId(next()) }, nextRingId: () => asRingId(next()),
  })));
}
/** 1000 年に、A の下に州 `id` を追加する。 */
function withState(root: DomainRoot, id: string, points: readonly LonLat[]): DomainRoot {
  const vertices = verts(points.map(([lon, lat], i) => [`${id}${String(i)}`, folded(lon), lat] as const));
  const feature = leafOf(id, vertices.map((v) => String(v.id)), { parent: 'A' });
  return committed(createLiveAddBinding(access(root)).startProcess(
    createEditProposal(F(id), Y(1000), { feature, vertices, sharedCandidateIds: new Map() })));
}
function directDomain(root: DomainRoot): LeafFeature {
  const found = featuresAt(root, Y(1000)).filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf && isDirectDomainLeaf(f));
  expect(found).toHaveLength(1);
  return found[0]!;
}
const ringsOf = (root: DomainRoot) => directDomain(root).shape.rings.map((r) => [r.kind, r.circlingSide, r.vertexIds.length]);
/** 地物の、極でない頂点の番号。 */
const cornersOf = (root: DomainRoot, f: LeafFeature): string[] =>
  referencedVertexIds(f).filter((id) => Math.abs(getVertex(verticesAt(root, Y(1000)), id)!.coordinate.lat) < 90).map(String).sort();
function expectWholeWorld(root: DomainRoot, before: DomainRoot): void {
  const lands = featuresAt(root, Y(1000)).filter((f) => f.kind === FEATURE_KIND.Leaf).map((f) => landAt(root, String(f.id))!);
  expect(sameWorldLand(lands.flat(), landAt(before, 'A')!)).toBe(true);
}
const small = box(30, -4, 60, 3).at;

describe.each([['経度 20 度', 20], ['経度 180 度の線', -180]])('%sから 1 周描いた国', (_, west) => {
  const root = world(west);

  it('州を 1 つ描くと、直轄領の輪郭は州の境だけになる', () => {
    const after = withState(root, 'S', small);
    expect(ringsOf(after)).toEqual([['territory', 'north', 0], ['hole', undefined, 4]]);
    expectWholeWorld(after, root);
  });

  it.each([
    ['切り口から離れた', west + 40, west + 80],
    ['切り口に接する', west, west + 40],
    ['切り口をまたぐ', west - 10, west + 20],
  ])('北極から南極まで届き、%s州を描くと、直轄領は 1 つの輪になり、境の頂点を全部州と共有する', (_name, from, to) => {
    const after = withState(root, 'S', [[from, -90], [to, -90], [to, 20], [to, 90], [from, 90], [from, -20]]);
    expect(directDomain(after).shape.rings).toHaveLength(1);
    const state = featuresAt(after, Y(1000)).find((f): f is LeafFeature => f.id === F('S') && f.kind === FEATURE_KIND.Leaf)!;
    expect(cornersOf(after, directDomain(after))).toEqual(cornersOf(after, state));
    expectWholeWorld(after, root);
  });

  it.each([80, 250])('描き始めから %i 度の、北極から南極まで届く州の開始年を遅らせると、土地は全部直轄領に戻り、間に線は残らない', (from) => {
    const [w, e] = [west + from, west + from + 40];
    const wedge = withState(root, 'S', [[w, -90], [e, -90], [e, 0], [e, 90], [w, 90], [w, 0]]);
    const both = withState(wedge, 'T', small);
    const started = createLiveIntervalBinding(access(both)).start(buildChangeStartIntent(F('S'), anchorIdOf(both, 'S', 1000), Y(1100)));
    if (!started.ok) throw new Error(JSON.stringify(started.reason));
    const after = committed(started.result);
    expect(ringsOf(after)).toEqual([['territory', 'north', 0], ['hole', undefined, 4]]);
    expectWholeWorld(after, root);
  });

  it('州を持つのに自分の輪郭も持つ国を、開くときの修復で直しても、直轄領の輪郭は州の境だけになる', () => {
    const vertices = verts(small.map(([lon, lat], i) => [`S${String(i)}`, lon, lat] as const));
    const state = leafOf('S', vertices.map((v) => String(v.id)), { parent: 'A' });
    const broken = project([...root.histories, hist('S', [{ year: 1000, features: [state], vertices }])]);
    const found = checkConsistency(broken, calendar).inconsistencies;
    expect(found).toHaveLength(1);
    const after = applyRepair(broken, found[0]!, REPAIR_OPTION.MaterializeDirectDomain, calendar);
    expect(issues(after)).toEqual([]);
    expect(ringsOf(after)).toEqual([['territory', 'north', 0], ['hole', undefined, 4]]);
    expectWholeWorld(after, root);
  });
});

// 切り口には、北極の点と南極の点の間に計算用の点を置く。その点が、切り口に接する面の辺に頂点として残らない。
describe.each([['東側から', -10, 0], ['西側から', 0, 10]])('四角を、描き始めた経線に%s重ねる', (_, from, to) => {
  const root = world(20, [-60, 60], [30, -40]);
  const square = box(20 + from, -20, 20 + to, 20).at;

  it('新しい面を残して重なりを解決すると、国の穴は四角の角だけになり、角の頂点を全部共有する', () => {
    const vertices = verts(square.map(([lon, lat], i) => [`B${String(i)}`, lon, lat] as const));
    const proposal = createEditProposal(F('B'), Y(1000), { feature: leafOf('B', vertices.map((v) => String(v.id))), vertices, sharedCandidateIds: new Map() });
    const binding = createLiveAddBinding(access(root));
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
    const after = committed(applyToEnd(binding, proposal)(first.conflicts.map(({ id }) =>
      ({ conflictId: id, priorityFeatureId: F('B'), adjustFeatureId: F('A') }))));
    const [a, b] = ['A', 'B'].map((id) => featuresAt(after, Y(1000)).find((f): f is LeafFeature => f.id === F(id) && f.kind === FEATURE_KIND.Leaf)!);
    expect(cornersOf(after, b!)).toHaveLength(4);
    expect(cornersOf(after, a!)).toEqual(cornersOf(after, b!));
    expectWholeWorld(after, root);
  });

  it('州を描くと、直轄領の穴は四角の角だけになる', () => {
    const after = withState(root, 'S', square);
    expect(ringsOf(after)).toEqual([['territory', 'north', 0], ['hole', undefined, 4]]);
    expectWholeWorld(after, root);
  });
});

it('切り口の無い世界の全部の国でも、北極から南極まで届く州の開始年を遅らせると、土地は全部直轄領に戻る', () => {
  const nation = face('A', { at: [], side: N });
  const root = project([hist('A', [{ year: 900, features: [nation.feature], vertices: nation.vertices }])]);
  const wedge = withState(root, 'S', [[60, -90], [100, -90], [100, 0], [100, 90], [60, 90], [60, 0]]);
  const both = withState(wedge, 'T', box(-150, -4, -130, 3).at);
  const started = createLiveIntervalBinding(access(both)).start(buildChangeStartIntent(F('S'), anchorIdOf(both, 'S', 1000), Y(1100)));
  if (!started.ok) throw new Error(JSON.stringify(started.reason));
  const after = committed(started.result);
  expect(ringsOf(after)).toEqual([['territory', 'north', 0], ['hole', undefined, 4]]);
  expectWholeWorld(after, root);
});
