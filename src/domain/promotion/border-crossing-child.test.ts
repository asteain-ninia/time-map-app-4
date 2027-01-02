// B641: 上位領域の境を斜めにまたぐ下位領域でも、上位領域を集約地物 ＋ 直轄領に作り替えられる。
//
// 直轄領は、上位領域の辺と下位領域の辺の交点に角を持つ。交点は座標の目盛りへ丸めるので、作り替えの前と後の土地は
// 目盛りの幅ほど違う。作り替えは、その違いを土地の増減と読まない。土地が本当に変わる形を断ることは
// `materialize-over-time.guard.test.ts` で確かめる。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { parentExisting } from '../affiliation/decision';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { applyAffiliationProposal, toAffiliationEditProposal } from '../editing/apply-affiliation-proposal';
import { parentLeftLeafWithChildren, settleParentAfterAdd } from '../editing/settle-after-add';
import { createLeafFeature, FEATURE_KIND, isDirectDomainLeaf, type LeafFeature } from '../feature';
import { buildForest } from '../hierarchy/forest';
import { resolveFeatureArea } from '../hierarchy/resolve-shape';
import { createIdGeneratorState } from '../id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { effectiveStateAt, materializeDirectDomainOverTime } from './materialize-over-time';
import { collectRawIds } from '../project-ids';
import { midEdgeIndexOnRing } from './mid-edge-contact';
import { netLonLatArea } from './subtract-across-seam';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const A = asFeatureId('A');
const Z = asFeatureId('Z');

type Points = readonly (readonly [lon: number, lat: number])[];

/** 1 つの形をずっと持つ面 `id` の歴史。 */
function area(id: string, year: number, points: Points, parentId?: FeatureId): FeatureHistory {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`${id}${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parentId === undefined ? {} : { parentId },
  );
  const anchor = createAnchor(asAnchorId(`a-${id}`), { features: [feature], vertices: createVertexStore(vertices) });
  return { featureId: asFeatureId(id), series: { entries: [createAnchorEntry(anchor, Y(year), null)] } };
}
const project = (...histories: FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});
const box = (w: number, s: number, e: number, n: number): Points => [[w, s], [e, s], [e, n], [w, n]];

/** `year` 年の A の土地の面積（下位領域の和が作れなければ失敗させる）。 */
function landOfA(root: DomainProject, year = 1700): number {
  const state = effectiveStateAt(root, Y(year), CAL);
  const area = resolveFeatureArea(buildForest(state.features), state.store, A);
  if (area.status !== 'ok') throw new Error('A の土地を作れない');
  return netLonLatArea(area.area);
}

/** A が `year` 年に「直轄領 ＋ Z」へ分かれ、土地が変わらず、2 つの境が共有頂点でつながっていること。 */
function expectSplit(root: DomainProject, landBefore: number, year = 1700, covered = false): void {
  const { features, store } = effectiveStateAt(root, Y(year), CAL);
  expect(features.find((f) => f.id === A)?.kind).toBe(FEATURE_KIND.Aggregate);
  expect(parentLeftLeafWithChildren(root, A, CAL)).toBe(false);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  expect(Math.abs(landOfA(root, year) - landBefore)).toBeLessThan(1e-5);

  const child = features.find((f): f is LeafFeature => f.id === Z && f.kind === FEATURE_KIND.Leaf)!;
  const domain = features.find((f): f is LeafFeature => isDirectDomainLeaf(f) && f.parentId === A);
  expect(domain === undefined).toBe(covered);
  if (domain === undefined) return; // 下位領域が覆い尽くす年は、直轄領が要らない。
  const onEdge = (from: LeafFeature, to: LeafFeature) =>
    from.shape.rings.flatMap((ring) =>
      ring.vertexIds.filter((id) => to.shape.rings.some((other) => midEdgeIndexOnRing(store.byId.get(id)!.coordinate, other, store) >= 0)),
    );
  expect(onEdge(domain, child)).toEqual([]);
  expect(onEdge(child, domain)).toEqual([]);
  const ids = (f: LeafFeature) => f.shape.rings.flatMap((ring) => ring.vertexIds);
  expect(ids(domain).filter((id) => ids(child).includes(id)).length).toBeGreaterThanOrEqual(2);
}

const SHAPES: readonly (readonly [name: string, parent: Points, child: Points])[] = [
  // 境の交点を丸めた分だけ、作り替えの前後の土地が違う。
  ['国の外から中を通って角に届く三角', box(10, 6, 20, 8), [[13, 5], [17, 5], [20, 8]]],
  ['国の上下の辺をまたぐ三角', box(10, 0, 20, 10), [[14, -3], [18, 5], [8, 11]]],
  // 交点を州の辺に入れる前は、直轄領と州の和の輪郭が、丸めた箇所で自己交差する。
  ['国の角を 2 つ切る三角', box(0, 0, 6, 4), [[7, 2], [4, 5], [-3, 2]]],
  ['国の辺を 3 つまたぐ三角', box(0, 0, 8, 3), [[2, -2], [3, 4], [11, 3]]],
  ['経度 180 度をまたぐ国', box(175, 6, 185, 8), [[178, 5], [182, 5], [185, 8]]],
  ['経度 180 度をまたぐ国の角を 2 つ切る三角', box(177, 0, 183, 4), [[184, 2], [181, 5], [174, 2]]],
  // 直轄領を引く計算に、目盛りより細い片が出る。
  ['国の角の近くを斜めに切る三角', [[0, 0], [8, 1], [7, 2], [1, 3]], [[-1, 9], [2, 0], [11, 5]]],
  ['国の 2 つの角の近くを切る、へこんだ形', [[0, 1], [4, -1], [2, 3], [0, 3]], [[-4, -3], [7, -3], [13, 7], [9, 8], [2, 0], [7, 2]]],
];

function affiliate(root: DomainProject): DomainProject {
  const { features, store } = effectiveStateAt(root, Y(1700), CAL);
  const built = buildAffiliationProposalForTargets(features, [Z], parentExisting(A), {
    idState: createIdGeneratorState(),
    now: () => 0,
    vertexStore: store,
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error(JSON.stringify(built));
  return applyAffiliationProposal(root, toAffiliationEditProposal(built.proposal, Y(1700)), CAL);
}

describe.each(SHAPES)('上位領域の境をまたぐ下位領域: %s（B641）', (_name, parent, child) => {
  const written = project(area('A', 1600, parent), area('Z', 1700, child, A));

  it('描き足した確定で、上位領域が直轄領と下位領域に分かれる', () => {
    expectSplit(settleParentAfterAdd(written, Z, Y(1700), CAL), landOfA(written));
  });

  it('読み込みの修復の作り替えで分かれる', () => {
    expectSplit(materializeDirectDomainOverTime(written, A, CAL), landOfA(written));
  });

  it('所属変更で分かれる', () => {
    const root = project(area('A', 1600, parent), area('Z', 1700, child));
    const applied = affiliate(root);
    expectSplit(applied, landOfA(written));
  });
});

describe('上位領域の境が後の年に変わるとき（B641）', () => {
  /** A は 1800 年から `later` の形。 */
  function changingParent(parent: Points, later: Points): FeatureHistory {
    const first = area('A', 1600, parent);
    const second = area('A', 1800, later);
    const entry = first.series.entries[0]!;
    const ending = createAnchorEntry(entry.anchor, entry.start, Y(1800));
    const next = second.series.entries[0]!;
    const renamed = createAnchorEntry(createAnchor(asAnchorId('a-A-later'), next.anchor.snapshot), next.start, null);
    return { featureId: A, series: { entries: [ending, renamed] } };
  }

  function settleWithLaterParent(parent: Points, later: Points, child: Points, coveredIn?: number): void {
    const written = project(changingParent(parent, later), area('Z', 1700, child, A));
    const settled = settleParentAfterAdd(written, Z, Y(1700), CAL);
    for (const year of [1700, 1800]) expectSplit(settled, landOfA(written, year), year, year === coveredIn);
  }

  const firstBorder = box(0, 0, 3, 10);
  const laterBorder: Points = [[-1, 0], [3, 1], [4, 10], [0, 11]];
  const crossing: Points = [[-3, 4], [1, -2], [1, 5], [4, 6], [2, 8], [-1, 13]];

  it('州の辺に両方の年の交点が並んでも、国の土地と境を保つ', () => {
    settleWithLaterParent(firstBorder, laterBorder, crossing);
  });

  it('同じ州を所属変更で加えても両方の年で分かれる', () => {
    const parent = changingParent(firstBorder, laterBorder);
    const written = project(parent, area('Z', 1700, crossing, A));
    const applied = affiliate(project(parent, area('Z', 1700, crossing)));
    for (const year of [1700, 1800]) expectSplit(applied, landOfA(written, year), year);
  });

  it('1700 年の交点を、1800 年の直轄領の辺にも入れる', () => {
    settleWithLaterParent(box(0, 0, 9, 6), [[-1, 0], [9, 1], [10, 6], [0, 7]], [[-2, 3], [4, -2], [7, 4]]);
  });

  it('州が国を覆い尽くす年の土地の差が、2 点に潰れる細片でも分かれる', () => {
    settleWithLaterParent(
      [[3, 0], [3, 3], [2, 7], [1, 9], [0, 10]],
      [[-1, 0], [3, 1], [4, 10], [0, 11]],
      [[-3, 4], [0, -1], [4, -2], [5, 7], [6, 11], [-2, 11]],
      1700,
    );
  });
});
