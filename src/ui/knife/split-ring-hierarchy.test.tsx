import { expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry, withEntryEnd } from '../../domain/anchor-series';
import { createHistory, execute, redo, undo, type History } from '../../domain/command';
import { PROCESS_STATUS, REJECTION_KIND } from '../../domain/consistency';
import { createCoordinate as c, type WorldCoordinate } from '../../domain/coordinate';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import { asAnchorId, asRingId } from '../../domain/ids';
import { COLOR, freshIdPorts, squareLeaf } from '../../domain/knife/fixtures';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { prepareSplit } from '../../domain/knife/split-geometry';
import { checkConsistency, serialize } from '../../domain/persistence';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { validateCandidate } from '../../domain/ring-edit';
import { RING_VIOLATION } from '../../domain/ring-hierarchy';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

import { createLiveKnifeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { RING_BREAK, ringHierarchyViolationsIntroduced } from '../ring-hierarchy-gate';
import { splitOnScreen } from '../../test-support/screen-proposals';

const BEGIN = timePointYear(0);
const SPLIT = timePointYear(5);
const WEST = 'west';
const EAST = 'east';
const WEST_OUTER = asRingId('west-outer');
const WEST_HOLE = asRingId('west-hole');

function seed(holeTipLon = 11, vertical = false, edge?: { lo: number; hi: number; east: number; west: number }): DomainRoot {
  const loLon = edge?.lo ?? 10;
  const hiLon = edge?.hi ?? (vertical ? 10 : 15);
  const east = squareLeaf(EAST, [c(loLon, 0), c(edge?.east ?? 20, 0), c(edge?.east ?? 20, 10), c(hiLon, 10)]);
  const west = squareLeaf(WEST, [c(edge?.west ?? 0, 0), c(loLon, 0), c(hiLon, 10), c(edge?.west ?? 0, 10)]);
  const hole = squareLeaf('hole', edge ? [c(holeTipLon, 4), c(edge.west + 1, 4), c(hiLon, 10)] : vertical ? [c(11, 5), c(9, 3), c(10, 7)] : [c(holeTipLon, 2), c(9, 2.3), c(9, 1.7)]);
  return seedNeighbor(east, west, hole, [0, 3], [0, 3]);
}

function seedNeighbor(
  east: ReturnType<typeof squareLeaf>, west: ReturnType<typeof squareLeaf>, hole: ReturnType<typeof squareLeaf>,
  [loIndex, hiIndex]: readonly [number, number], [swIndex, nwIndex]: readonly [number, number],
): DomainRoot {
  const ev = [...east.store.byId.values()];
  const wv = [...west.store.byId.values()];
  const [lo, hi] = [ev[loIndex], ev[hiIndex]];
  const [sw, nw] = [wv[swIndex], wv[nwIndex]];
  const outer = createTerritoryRing(WEST_OUTER, [sw!.id, lo!.id, hi!.id, nw!.id]);
  const holeRing = createHoleRing(WEST_HOLE, [...hole.store.byId.keys()], outer.id);
  const empty: DomainRoot = { histories: [], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
  const withEast = applyAddProposal(empty, {
    featureId: east.feature.id,
    anchorTime: BEGIN,
    snapshot: { feature: east.feature, vertices: [...east.store.byId.values()], sharedCandidateIds: new Map() },
  });
  return applyAddProposal(withEast, {
    featureId: west.feature.id,
    anchorTime: BEGIN,
    snapshot: {
      feature: { ...west.feature, shape: createShape([outer, holeRing]) },
      vertices: [sw!, lo!, hi!, nw!, ...hole.store.byId.values()],
      sharedCandidateIds: new Map([[lo!.id, east.feature.id], [hi!.id, east.feature.id]]),
    },
  });
}

function westViolations(root: DomainRoot) {
  const west = featuresAt(root, BEGIN).find((f) => f.id === WEST);
  if (west?.kind !== 'leaf') throw new Error('西の面が無い');
  return validateCandidate(west.shape, verticesAt(root, BEGIN)).violations;
}

function split(history: History<DomainRoot>, latitude: number, from = 8, to = 21) {
  return splitAlong(history, [c(from, latitude), c(to, latitude)]);
}

function splitAlong(history: History<DomainRoot>, line: readonly WorldCoordinate[]) {
  const root = history.state;
  const target = featuresAt(root, SPLIT).find((f) => f.id === EAST);
  if (target?.kind !== 'leaf') throw new Error('東の面が無い');
  const store = verticesAt(root, SPLIT);
  const result = prepareSplit(target, store, createOpenKnifeLine(line)).result;
  if (result === undefined) throw new Error('分けられない線');
  const ids = freshIdPorts();
  const proposal = splitOnScreen(root, SPLIT, {
    target,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: target.attributes, color: COLOR },
    ids,
  });
  const outcome = createLiveKnifeBinding({ getRoot: () => root, ...ids }).startProcess(toEditProposal(proposal, SPLIT));
  return { outcome, history: outcome.status === PROCESS_STATUS.Committed ? execute(history, outcome.command).history : history };
}

const crossing = { kind: RING_VIOLATION.HoleCrossesParent, ringId: WEST_HOLE, relatedRingId: WEST_OUTER };

it('切り口の丸めで隣の面の辺が折り返す分割は確定しない', () => {
  const east = squareLeaf(EAST, [c(10, 0), c(20, 0), c(20, 10), c(15, 10)]);
  // 西の面は南端に向かって細くなる。丸めた切り口 (12.0000001, 4.0000003) は
  // 南端 (10, 0) と西のくぼみを結ぶ辺のちょうど中点に乗る。
  const west = squareLeaf(WEST, [c(14.0000002, 8.0000006), c(10, 0), c(15, 10), c(0, 10)]);
  const hole = squareLeaf('hole', [c(10, 9), c(11, 9), c(10, 9.5)]);
  const root = seedNeighbor(east, west, hole, [0, 3], [0, 3]);
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  const before = createHistory(root);
  expect(split(before, 4).outcome.status).toBe(PROCESS_STATUS.Committed);
  const { outcome, history } = split(before, 4.0000003);
  expect(outcome).toMatchObject({
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.ConstraintViolation,
    detail: [{ featureId: WEST, at: BEGIN, breaks: RING_BREAK.SelfCross }],
  });
  expect(history).toBe(before);
});

it('東の分割で西の古い錨の穴がはみ出すなら、確定せず記録も取り消し履歴も変えない（B85）', () => {
  const root = seed();
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  expect(westViolations(root)).toEqual([]);
  // 先に安全な分割を取り消し、既存のやり直し履歴を残した状態で試す。
  const before = undo(split(createHistory(root), 4.0000001).history).history;
  expect(before.redoStack).toHaveLength(1);
  const saved = JSON.stringify(serialize(before.state));

  // 境界の斜線の切り口は (12.00000015, 4.0000003) 付近から (12.0000001, 4.0000003) に丸められる。
  // 西の外周にも含まれるため、有効だった穴の先端 (11, 2) が西の外周の外になる。
  const { outcome, history } = split(before, 4.0000003);
  expect(outcome).toMatchObject({
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.ConstraintViolation,
    detail: [{ featureId: WEST, at: BEGIN, violations: [crossing] }],
  });
  expect(history).toBe(before);
  expect(JSON.stringify(serialize(history.state))).toBe(saved);
  expect(history.undoStack).toHaveLength(0);
  expect(history.redoStack).toHaveLength(1);
});

it('穴を壊さない切り口は確定でき、1 回で取り消し・やり直しできる', () => {
  const root = seed();
  const { outcome, history } = split(createHistory(root), 4.0000001);
  expect(outcome.status).toBe(PROCESS_STATUS.Committed);
  expect(history.undoStack).toHaveLength(1);
  expect(featuresAt(history.state, SPLIT)).toHaveLength(3);
  expect(westViolations(history.state)).toEqual([]);
  expect(ringHierarchyViolationsIntroduced(root, history.state)).toEqual([]);
  const undone = undo(history).history;
  expect(serialize(undone.state)).toEqual(serialize(root));
  expect(serialize(redo(undone).history.state)).toEqual(serialize(history.state));
});

it('切り口を継いだ隣の面に元からある違反だけなら分割を確定できる', () => {
  const root = seed(11.1);
  expect(westViolations(root)).toEqual([crossing]);
  const { outcome, history } = split(createHistory(root), 4.0000003);
  expect(outcome.status).toBe(PROCESS_STATUS.Committed);
  expect(westViolations(history.state)).toEqual([crossing]);
  expect(ringHierarchyViolationsIntroduced(root, history.state)).toEqual([]);
});

it('関係のない面に元からある違反は、分割を妨げず、その記録も変わらない', () => {
  const isolated = squareLeaf('isolated', [c(30, 0), c(40, 0), c(40, 10), c(30, 10)]);
  const outside = squareLeaf('outside', [c(27, 2), c(28, 2), c(27, 3)]);
  const outer = isolated.feature.shape.rings[0]!;
  const hole = createHoleRing(asRingId('outside-hole'), [...outside.store.byId.keys()], outer.id);
  const feature = { ...isolated.feature, shape: createShape([outer, hole]) };
  const root = applyAddProposal(seed(), {
    featureId: feature.id,
    anchorTime: BEGIN,
    snapshot: {
      feature,
      vertices: [...isolated.store.byId.values(), ...outside.store.byId.values()],
      sharedCandidateIds: new Map(),
    },
  });
  const original = root.histories.find((h) => h.featureId === feature.id)!;
  expect(validateCandidate(feature.shape, original.series.entries[0]!.anchor.snapshot.vertices).violations)
    .toMatchObject([{ kind: RING_VIOLATION.HoleNotContained }]);

  const { outcome, history } = split(createHistory(root), 4.0000001);
  expect(outcome.status).toBe(PROCESS_STATUS.Committed);
  expect(history.state.histories.find((h) => h.featureId === feature.id)).toBe(original);
});

it('B85 review: 同じ直線に切り口を足しただけなら、元からはみ出す穴で分割を断らない', () => {
  const root = seed(11, true);
  expect(westViolations(root)).toEqual([crossing]);
  const { outcome, history } = split(createHistory(root), 4);
  expect(outcome.status).toBe(PROCESS_STATUS.Committed);
  expect(westViolations(history.state)).toEqual([{ ...crossing, kind: RING_VIOLATION.HoleNotContained }]);
  const after = featuresAt(history.state, BEGIN).find((f) => f.id === WEST);
  if (after?.kind !== 'leaf') throw new Error('西の面が無い');
  const prior = featuresAt(root, BEGIN).find((f) => f.id === WEST);
  if (prior?.kind !== 'leaf') throw new Error('西の面が無い');
  const afterRing = after.shape.rings.find((r) => r.id === WEST_OUTER)!;
  const priorRing = prior.shape.rings.find((r) => r.id === WEST_OUTER)!;
  const added = afterRing.vertexIds.filter((id) => !priorRing.vertexIds.includes(id));
  expect(added).toHaveLength(1);
  expect(verticesAt(history.state, BEGIN).byId.get(added[0]!)?.coordinate).toEqual(c(10, 4));
  // 同じ細分をしても外周の頂点を実際に動かした場合は、分類替えの例外を使わない。
  const westCorner = priorRing.vertexIds[0]!;
  const changed: DomainRoot = {
    ...history.state,
    histories: history.state.histories.map((h) => h.featureId !== after.id ? h : {
      ...h,
      series: { entries: h.series.entries.map((e) => ({
        ...e,
        anchor: { ...e.anchor, snapshot: { ...e.anchor.snapshot, vertices: createVertexStore(
          [...e.anchor.snapshot.vertices.byId.values()].map((v) =>
            v.id === westCorner ? createVertex(v.id, c(-1, 0)) : v),
        ) } },
      })) },
    }),
  };
  expect(ringHierarchyViolationsIntroduced(root, changed, new Set())).toMatchObject([
    { featureId: WEST, at: BEGIN, violations: [{ ...crossing, kind: RING_VIOLATION.HoleNotContained }] },
  ]);

  const undone = undo(history).history;
  expect(serialize(undone.state)).toEqual(serialize(root));
  expect(serialize(redo(undone).history.state)).toEqual(serialize(history.state));
});

it.each([
  { label: '保存格子の小数', lo: 0.1, hi: 0.35, east: 10, west: -2, tip: 1, from: -1, to: 11, cut: 0.2 },
  { label: '経度の継ぎ目', lo: 177, hi: -178, east: -170, west: 174, tip: -179, from: 176, to: -169, cut: 179 },
])('形を変えない共有辺の細分を許す ($label)', ({ tip, from, to, cut, ...edge }) => {
  const root = seed(tip, false, edge);
  expect(westViolations(root)).toEqual([crossing]);
  const { outcome, history } = split(createHistory(root), 4, from, to);
  expect(outcome.status).toBe(PROCESS_STATUS.Committed);
  expect(westViolations(history.state)).toEqual([{ ...crossing, kind: RING_VIOLATION.HoleNotContained }]);
  const west = featuresAt(history.state, BEGIN).find((f) => f.id === WEST);
  if (west?.kind !== 'leaf') throw new Error('西の面が無い');
  const outer = west.shape.rings.find((r) => r.id === WEST_OUTER)!;
  expect(outer.vertexIds).toHaveLength(5);
  expect(outer.vertexIds.map((id) => verticesAt(history.state, BEGIN).byId.get(id)?.coordinate)).toContainEqual(c(cut, 4));
  const undone = undo(history).history;
  expect(serialize(undone.state)).toEqual(serialize(root));
  expect(serialize(redo(undone).history.state)).toEqual(serialize(history.state));
});

it('切り口の丸めが共有辺を折り曲げるなら、元からある穴でも分類替えの例外を使わない', () => {
  const root = seed(1, false, { lo: 0.1, hi: 0.3500001, east: 10, west: -2 });
  expect(westViolations(root)).toEqual([crossing]);
  const before = createHistory(root);
  const { outcome, history } = split(before, 4, -1, 11);
  expect(outcome).toMatchObject({
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.ConstraintViolation,
    detail: [{ featureId: WEST, at: BEGIN, violations: [{ ...crossing, kind: RING_VIOLATION.HoleNotContained }] }],
  });
  expect(history).toBe(before);
});

it('古い小数の辺は、量子化で折れるなら同じ輪郭ではない', () => {
  const root = seedNeighbor(
    squareLeaf(EAST, [c(-0.001953125, 0), c(10, 0), c(10, 10), c(0.0078125, 10)]),
    squareLeaf(WEST, [c(-2, 0), c(-2, 10), c(-3, 10)]),
    squareLeaf('hole', [c(1, 2), c(-1, 2), c(0.0078125, 10)]),
    [0, 3], [0, 1],
  );
  expect(westViolations(root)).toEqual([crossing]);
  const before = createHistory(root);
  const { outcome, history } = split(before, 2, -1, 11);
  expect(outcome).toMatchObject({
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.ConstraintViolation,
    detail: [{ featureId: WEST, at: BEGIN, violations: [{ ...crossing, kind: RING_VIOLATION.HoleNotContained }] }],
  });
  expect(history).toBe(before);
});

it('継ぎ目で古い端の頂点が作り直された場合は、水平でも細分の例外にしない', () => {
  const initial = seedNeighbor(
    squareLeaf(EAST, [c(177, 0), c(-178, 0), c(-178, 10), c(177, 10)]),
    squareLeaf(WEST, [c(177, -10), c(-178, -10), c(-177, -11)]),
    squareLeaf('hole', [c(180, 1), c(178, -1), c(179, 0)]),
    [0, 1], [0, 1],
  );
  expect(splitAlong(createHistory(initial), [c(179, -1), c(179, 11)]).outcome.status).toBe(PROCESS_STATUS.Committed);
  const later = timePointYear(10);
  // より新しい年の錨が古い番号を参照するため、目盛り上でも新しい片の端は作り直す。
  const root = { ...initial, histories: initial.histories.map(h => {
    if (h.featureId !== EAST) return h;
    const entry = h.series.entries[0]!;
    return { ...h, series: { entries: [
      withEntryEnd(entry, later),
      createAnchorEntry(createAnchor(asAnchorId('east-later'), entry.anchor.snapshot), later),
    ] } };
  }) };
  expect(westViolations(root)).toEqual([crossing]);
  const { outcome, history } = splitAlong(createHistory(root), [c(179, -1), c(179, 11)]);
  // 分割は後の錨が引く端を新しい id にする。
  // 切り口 (179, 0) が直線上でも、既存頂点を保つ例外の対象ではない。
  expect(outcome).toMatchObject({
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.ConstraintViolation,
    detail: [{ featureId: WEST, at: BEGIN, violations: [{ ...crossing, kind: RING_VIOLATION.HoleNotContained }] }],
  });
  expect(serialize(history.state)).toEqual(serialize(root));
  expect(history.undoStack).toHaveLength(0);
});

it('後の年から継いだ切り口が、格子上で古い継ぎ目の輪郭を変えないなら確定できる', () => {
  const lo = -99.99999999999997;
  const hi = -95.00000000000004;
  const initial = seedNeighbor(
    squareLeaf(EAST, [c(lo, 0), c(-90, 0), c(-90, 10), c(hi, 10)]),
    squareLeaf(WEST, [c(170, 0), c(170, 10), c(169, 10)]),
    squareLeaf('hole', [c(-97, 4), c(-101, 4), c(hi, 10)]),
    [0, 3], [0, 1],
  );
  const later = timePointYear(3);
  const at3 = (lon: number) => lon === lo ? -100 : lon === hi ? -95 : lon;
  const root = {
    ...initial,
    histories: initial.histories.map((h) => {
      const original = h.series.entries[0]!;
      const snapshot = original.anchor.snapshot;
      const vertices = createVertexStore([...snapshot.vertices.byId.values()].map((v) => {
        const lon = at3(v.coordinate.lon);
        return lon === v.coordinate.lon ? v : createVertex(v.id, c(lon, v.coordinate.lat));
      }));
      return { ...h, series: { entries: [
        withEntryEnd(original, later),
        createAnchorEntry(createAnchor(asAnchorId(`${h.featureId}-later`), { ...snapshot, vertices }), later),
      ] } };
    }),
  };
  expect(westViolations(root)).toEqual([crossing]);
  const { outcome, history } = split(createHistory(root), 4, -101, -89);
  if (outcome.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(outcome));
  expect(westViolations(history.state)).toEqual([{ ...crossing, kind: RING_VIOLATION.HoleNotContained }]);
  const prior = featuresAt(root, BEGIN).find((f) => f.id === WEST);
  const after = featuresAt(history.state, BEGIN).find((f) => f.id === WEST);
  if (prior?.kind !== 'leaf' || after?.kind !== 'leaf') throw new Error('西の面が無い');
  const priorIds = prior.shape.rings[0]!.vertexIds;
  const afterIds = after.shape.rings[0]!.vertexIds;
  expect(afterIds.filter((id) => priorIds.includes(id))).toEqual(priorIds);
  expect(afterIds.filter((id) => !priorIds.includes(id)).map((id) =>
    verticesAt(history.state, BEGIN).byId.get(id)?.coordinate,
  )).toEqual([c(-98, 4)]);
  expect(priorIds.map((id) => verticesAt(history.state, BEGIN).byId.get(id)?.coordinate))
    .toEqual(priorIds.map((id) => verticesAt(root, BEGIN).byId.get(id)?.coordinate));
  const undone = undo(history).history;
  expect(serialize(undone.state)).toEqual(serialize(root));
  expect(serialize(redo(undone).history.state)).toEqual(serialize(history.state));
});
