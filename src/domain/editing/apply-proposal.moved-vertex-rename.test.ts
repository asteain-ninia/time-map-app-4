// 頂点不変化 塊1b: 動かした頂点には新しい番号を発行し、編集年の錨で旧番号を
// 引く地物を全部付け替え、後の錨へは付け替え方式の引き継ぎを当てる。
// 後条件は不変条件検査（同じ番号の体はどの錨でも同じ座標）で、
// 食い違いが増えていないことを見る。

import { describe, expect, it, vi } from 'vitest';

import { applyEditProposal, reportVertexCarryForward } from './apply-proposal';
import { applyAddProposal } from './apply-add-proposal';
import type { FeatureSnapshot } from './edit-flow';
import { createEditProposal } from '../consistency/types';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, referencedVertexIds, withAttributes, type LeafFeature } from '../feature';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { parentNone, propertyNew } from '../merge/decision';
import { makeIdPorts } from '../merge/fixtures';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../merge/proposal';
import { createMergeVertexReuseCheck, createVertexReuseCheck } from '../vertex-reuse';
import { vertexNamesOver } from '../snap-mark';
import { applyMergeProposal } from './apply-merge-proposal';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { createAnchor } from '../anchor';
import type { AddSnapshot } from '../add/proposal';
import type { DomainProject } from '../persistence/serialize';
import { checkVertexCoordinateInvariant } from '../vertex-coordinate-invariant';
import { applyDrillProposal, applySplitProposal } from './apply-carve-proposal';
import { DRILL_STATUS, drillRegion } from '../drill/drill';
import { toEditProposal as drillToEdit } from '../drill/proposal';
import { createCoordinate } from '../coordinate';
import { createOpenKnifeLine } from '../knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../knife/proposal';
import { executeSplit, largestPieceIndex } from '../knife/split-geometry';
import { freshIdPorts } from '../knife/fixtures';
import { createGeoParams } from '../geo/geo-params';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const SHARED: VertexId = asVertexId('sv-shared');
const RENAMED: VertexId = asVertexId('sv-moved');
const OLD = { lon: 0, lat: 0 };
const NEW = { lon: 42, lat: 7 };

function emptyProject(): DomainProject {
  return {
    histories: [],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function sharedTriangle(idRaw: string, privA: string, privB: string, baseLon: number): { feature: LeafFeature; vertices: Vertex[] } {
  const shared = createVertex(SHARED, OLD);
  const a = createVertex(asVertexId(privA), { lon: baseLon + 1, lat: 0 });
  const b = createVertex(asVertexId(privB), { lon: baseLon + 1, lat: 1 });
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), [shared.id, a.id, b.id]);
  const feature = createLeafFeature(asFeatureId(idRaw), createBasicAttributes('F', 0, 0), color, createShape([ring]));
  return { feature, vertices: [shared, a, b] };
}

function seedAdd(root: DomainProject, leaf: ReturnType<typeof sharedTriangle>, year: number): DomainProject {
  const proposal = createEditProposal(leaf.feature.id, timePointYear(year), {
    feature: leaf.feature,
    vertices: leaf.vertices,
    sharedCandidateIds: new Map(),
  } satisfies AddSnapshot);
  return applyAddProposal(root, proposal);
}

function snapshotAt(project: DomainProject, featureId: string, year: number) {
  const history = project.histories.find((h) => h.featureId === asFeatureId(featureId));
  const res = resolveAt(history!.series, timePointYear(year), calendar);
  if (res.kind !== 'present') throw new Error('居ない');
  return res.entry.anchor.snapshot;
}

function featureAt(project: DomainProject, featureId: string, year: number): LeafFeature {
  return snapshotAt(project, featureId, year).features.find((f) => f.id === asFeatureId(featureId)) as LeafFeature;
}

/** 共有頂点を新しい番号 RENAMED で NEW へ動かす提案（地物の記録は旧番号のまま）。 */
function moveRenamed(project: DomainProject, featureId: string, year: number, to = NEW): DomainProject {
  const snapshot: FeatureSnapshot = {
    feature: featureAt(project, featureId, year),
    vertices: [createVertex(RENAMED, to)],
    movedVertexRenames: new Map([[SHARED, RENAMED]]),
  };
  return applyEditProposal(project, createEditProposal(asFeatureId(featureId), timePointYear(year), snapshot), calendar);
}

function expectInvariantNotWorse(before: DomainProject, after: DomainProject): void {
  const beforeCount = checkVertexCoordinateInvariant(before.histories).divergences.length;
  const afterReport = checkVertexCoordinateInvariant(after.histories);
  expect(afterReport.divergences.length).toBeLessThanOrEqual(beforeCount);
}

describe('塊1b: 移動で新しい番号へ付け替える確定', () => {
  it('編集年では共有相手も新しい番号を引く。編集年より古い錨は旧番号のまま', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = seedAdd(project, sharedTriangle('f-b', 'vb-1', 'vb-2', 5), 0);

    const moved = moveRenamed(project, 'f-a', 1000);

    for (const id of ['f-a', 'f-b']) {
      expect(referencedVertexIds(featureAt(moved, id, 1000))).toContain(RENAMED);
      expect(referencedVertexIds(featureAt(moved, id, 1000))).not.toContain(SHARED);
      expect(getVertex(snapshotAt(moved, id, 1000).vertices, RENAMED)?.coordinate).toEqual(NEW);
      // 旧番号の体は編集年の写しに残らない（引く地物が無い）。
      expect(getVertex(snapshotAt(moved, id, 1000).vertices, SHARED)).toBeUndefined();
      // 編集年より古い年は旧番号・旧座標のまま。
      expect(referencedVertexIds(featureAt(moved, id, 0))).toContain(SHARED);
      expect(getVertex(snapshotAt(moved, id, 0).vertices, SHARED)?.coordinate).toEqual(OLD);
    }
    expectInvariantNotWorse(project, moved);
    expect(checkVertexCoordinateInvariant(moved.histories).divergences).toEqual([]);
  });

  it('後の錨へは付け替えが引き継がれ、本当に動く年で止まる', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = seedAdd(project, sharedTriangle('f-b', 'vb-1', 'vb-2', 5), 1500);
    // A は 2000 年に共有の角を別の場所へ動かす記録を持つ（旧番号のまま）。
    const genuine = { lon: -20, lat: -20 };
    const genuineSnapshot: FeatureSnapshot = {
      feature: featureAt(project, 'f-a', 2000),
      vertices: [createVertex(SHARED, genuine)],
    };
    project = applyEditProposal(project, createEditProposal(asFeatureId('f-a'), timePointYear(2000), genuineSnapshot), calendar);

    const moved = moveRenamed(project, 'f-a', 0);

    // 1500 年から現れる B も新しい番号を引く。
    expect(referencedVertexIds(featureAt(moved, 'f-b', 1500))).toContain(RENAMED);
    expect(getVertex(snapshotAt(moved, 'f-b', 1500).vertices, RENAMED)?.coordinate).toEqual(NEW);
    // 2000 年の記録は書き換えない（旧番号・記録の座標のまま）。
    expect(referencedVertexIds(featureAt(moved, 'f-a', 2000))).toContain(SHARED);
    expect(getVertex(snapshotAt(moved, 'f-a', 2000).vertices, SHARED)?.coordinate).toEqual(genuine);
    // 書き置きは、引き継ぎが止まる 2000 年に新しい番号から旧番号へ戻る分も残す。
    expect(moved.snapMarks).toEqual([
      { at: timePointYear(0), from: SHARED, to: RENAMED, trackedBefore: null },
      { at: timePointYear(2000), from: RENAMED, to: SHARED, trackedBefore: null },
    ]);
    expectInvariantNotWorse(project, moved);
  });

  it('予告（reportVertexCarryForward）は付け替えでも同じ本数を言う', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = seedAdd(project, sharedTriangle('f-b', 'vb-1', 'vb-2', 5), 1500);
    const snapshot: FeatureSnapshot = {
      feature: featureAt(project, 'f-a', 0),
      vertices: [createVertex(RENAMED, NEW)],
      movedVertexRenames: new Map([[SHARED, RENAMED]]),
    };
    const proposal = createEditProposal(asFeatureId('f-a'), timePointYear(0), snapshot);
    expect(reportVertexCarryForward(project, proposal, calendar)).toEqual({ anchorCount: 1, firstStart: timePointYear(1500) });
  });

  it('表記だけ変わる移動（経度 180 → -180）も新しい番号になる', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    // 共有頂点の体を経度 180 にしておく（別の頂点だけ動かす錨で作る代わりに直接種を替える）。
    const at180: FeatureSnapshot = {
      feature: featureAt(project, 'f-a', 0),
      vertices: [createVertex(SHARED, { lon: 180, lat: 0 })],
    };
    project = applyEditProposal(project, createEditProposal(asFeatureId('f-a'), timePointYear(0), at180), calendar);

    const moved = moveRenamed(project, 'f-a', 1000, { lon: -180, lat: 0 });
    expect(referencedVertexIds(featureAt(moved, 'f-a', 1000))).toContain(RENAMED);
    expect(getVertex(snapshotAt(moved, 'f-a', 1000).vertices, RENAMED)?.coordinate).toEqual({ lon: -180, lat: 0 });
    expect(getVertex(snapshotAt(moved, 'f-a', 0).vertices, SHARED)?.coordinate).toEqual({ lon: 180, lat: 0 });
    expectInvariantNotWorse(project, moved);
  });

  it('書き置き（snapMarks）に旧番号から新しい番号への呼び名の変更を残す', () => {
    const project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    const moved = moveRenamed(project, 'f-a', 1000);
    expect(moved.snapMarks).toEqual([
      { at: timePointYear(1000), from: SHARED, to: RENAMED, trackedBefore: null },
    ]);
  });
});

// 後の年に動かした角へ前の年でつなぐ形（頂点審査の止める指摘1）。要件定義書
// 「1000年に頂点を隣の面の角へ吸着してから3000年にその角を動かしても、逆の順でも、
// 同じ記録になる」。動かす確定が新しい番号へ付け替えるため、後の年の動きが
// 「同じ番号で座標が違う錨」として読めず、前の年でつないだ面が取り残されていた。
describe('後の年に付け替えて動かした角へ、前の年でつないだ面が付いて行く', () => {
  type Corner = readonly [id: string, lon: number, lat: number];
  const face = (name: string, list: readonly Corner[]): { feature: LeafFeature; vertices: Vertex[] } => ({
    feature: createLeafFeature(
      asFeatureId(name),
      createBasicAttributes(name, 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId(`r-${name}`), list.map(([id]) => asVertexId(id)))]),
    ),
    vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
  });
  const addFace = (root: DomainProject, piece: ReturnType<typeof face>, year: number): DomainProject =>
    applyAddProposal(
      root,
      createEditProposal(piece.feature.id, timePointYear(year), {
        feature: piece.feature,
        vertices: piece.vertices,
        sharedCandidateIds: new Map(),
      } satisfies AddSnapshot),
      calendar,
    );
  // 面a・面bは角 c (30,30) を共有し、面xは離れて居る。どれも1000年から。
  const world = (): DomainProject => {
    let root = emptyProject();
    root = addFace(root, face('f-a', [['a0', 0, 0], ['a1', 30, 0], ['c', 30, 30], ['a3', 0, 30]]), 1000);
    root = addFace(root, face('f-b', [['a1', 30, 0], ['b1', 60, 0], ['b2', 60, 30], ['c', 30, 30]]), 1000);
    root = addFace(root, face('f-x', [['x0', 0, 45], ['x1', 30, 45], ['x2', 30, 65], ['x3', 0, 65]]), 1000);
    return root;
  };
  // 3000年に a の角 c を (30,20) へ引き、新しい番号 c2 へ付け替える確定。
  const moveCorner = (root: DomainProject): DomainProject => {
    const snapshot: FeatureSnapshot = {
      feature: featureAt(root, 'f-a', 3000),
      vertices: [createVertex(asVertexId('c2'), { lon: 30, lat: 20 })],
      movedVertexRenames: new Map([[asVertexId('c'), asVertexId('c2')]]),
    };
    return applyEditProposal(root, createEditProposal(asFeatureId('f-a'), timePointYear(3000), snapshot), calendar);
  };
  const cited = (root: DomainProject, id: string, year: number): string[] => {
    const snap = snapshotAt(root, id, year);
    return referencedVertexIds(featureAt(root, id, year)).map((vid) => {
      const coord = getVertex(snap.vertices, vid)?.coordinate;
      return `${String(vid)}@${String(coord?.lon)},${String(coord?.lat)}`;
    });
  };

  /**
   * `year` 年に面を結合する（画面の確定と同じ材料・同じ使い回しの判定で提案を作る）。番号の口は続けて結ぶときに使い回す。
   */
  const mergeFaces = (
    root: DomainProject,
    targets: readonly string[],
    year: number,
    ids = makeIdPorts(),
  ): { root: DomainProject; resultId: string } => {
    const features = [];
    const vertices: Vertex[] = [];
    for (const history of root.histories) {
      const res = resolveAt(history.series, timePointYear(year), calendar);
      if (res.kind !== 'present') continue;
      features.push(...res.entry.anchor.snapshot.features);
      vertices.push(...res.entry.anchor.snapshot.vertices.byId.values());
    }
    const built = buildMergeProposal({
      features,
      vertices: createVertexStore(vertices),
      targetIds: targets.map((id) => asFeatureId(id)),
      parentDecision: parentNone,
      propertyDecision: propertyNew({ attributes: createBasicAttributes('結果', 0, 9999), color }),
      ids,
      reusable: createMergeVertexReuseCheck(root.histories, timePointYear(year), calendar),
    });
    if (built.status !== MERGE_STATUS.Proposal) throw new Error('結合の提案が断られた');
    return {
      root: applyMergeProposal(root, toMergeEditProposal(built.proposal, timePointYear(year)), calendar),
      resultId: String(built.proposal.resultFeatureId),
    };
  };
  /** `year` 年に面の名前を変えて、角の番号を引く歴史の錨を立てる。 */
  const renameFace = (root: DomainProject, id: string, year: number): DomainProject => {
    const feature = withAttributes(featureAt(root, id, year), createBasicAttributes(`${id}改`, 0, 9999));
    return applyEditProposal(
      root,
      createEditProposal(asFeatureId(id), timePointYear(year), { feature, vertices: [] }),
      calendar,
    );
  };
  const D_FACE: readonly Corner[] = [['b1', 60, 0], ['d1', 90, 0], ['d2', 90, 30], ['b2', 60, 30]];
  const east = (): DomainProject => addFace(world(), face('f-d', D_FACE), 1000);
  /** 角を共有していない a・b（境の角は同じ点の別の番号。a は a1・c、b は p1・p2）と、b の東の d、離れた x。 */
  const unshared = (): DomainProject => {
    let root = emptyProject();
    root = addFace(root, face('f-a', [['a0', 0, 0], ['a1', 30, 0], ['c', 30, 30], ['a3', 0, 30]]), 1000);
    root = addFace(root, face('f-b', [['p1', 30, 0], ['b1', 60, 0], ['b2', 60, 30], ['p2', 30, 30]]), 1000);
    root = addFace(root, face('f-d', D_FACE), 1000);
    return addFace(root, face('f-x', [['x0', 0, 45], ['x1', 30, 45], ['x2', 30, 65], ['x3', 0, 65]]), 1000);
  };
  /**
   * {@link unshared} の境の角を、3000 年に a は (30,20) へ動かし、b はその角へ吸着した記録。2 つの角は一緒に動く。a が
   * 1500 年にも角を引くので、1000 年の a と b の結合は、同じ点の 2 つの角を新しい番号にする。
   */
  const unsharedMovedTogether = (): DomainProject => {
    const moved = moveCorner(renameFace(unshared(), 'f-a', 1500));
    return applyEditProposal(
      moved,
      createEditProposal(asFeatureId('f-b'), timePointYear(3000), {
        feature: featureAt(moved, 'f-b', 3000),
        vertices: [createVertex(asVertexId('p2'), { lon: 30, lat: 20 })],
        sharePair: { dragged: asVertexId('p2'), target: asVertexId('c2') },
      }),
      calendar,
    );
  };

  it('吸着: 3000年に角を動かした後で1500年に x の角をその角へ吸着すると、3000年の x も動いた先に居て共有する', () => {
    const moved = moveCorner(world());
    const snapshot: FeatureSnapshot = {
      feature: featureAt(moved, 'f-x', 1500),
      vertices: [createVertex(asVertexId('x1'), { lon: 30, lat: 30 })],
      sharePair: { dragged: asVertexId('x1'), target: asVertexId('c') },
    };
    const snapped = applyEditProposal(
      moved,
      createEditProposal(asFeatureId('f-x'), timePointYear(1500), snapshot),
      calendar,
    );
    expect(cited(snapped, 'f-x', 1500)).toContain('c@30,30');
    expect(cited(snapped, 'f-x', 3000)).toContain('c2@30,20');
    expect(cited(snapped, 'f-a', 3000)).toContain('c2@30,20');
    expect(checkVertexCoordinateInvariant(snapped.histories).divergences).toEqual([]);
  });

  it('新しい年→古い年の順で同じ角を動かすと、間の年で吸着した面も新しい年の動きに付いて行く（止める指摘1）', () => {
    // 3000 年に c を c2 (30,20) へ、次に 1000 年に c を c1 (35,35) へ動かす。
    // 書き置きは [1000 c→c1] [3000 c1→c2] と鎖になるべきで、[3000 c→c2] のままだと
    // 1500 年に c1 へ吸着した x が 3000 年の動きに付いて行かない。
    const moved3000 = moveCorner(world());
    const move1000: FeatureSnapshot = {
      feature: featureAt(moved3000, 'f-a', 1000),
      vertices: [createVertex(asVertexId('c1'), { lon: 35, lat: 35 })],
      movedVertexRenames: new Map([[asVertexId('c'), asVertexId('c1')]]),
    };
    const moved = applyEditProposal(
      moved3000,
      createEditProposal(asFeatureId('f-a'), timePointYear(1000), move1000),
      calendar,
    );
    expect(moved.snapMarks).toEqual([
      { at: timePointYear(1000), from: asVertexId('c'), to: asVertexId('c1'), trackedBefore: null },
      { at: timePointYear(3000), from: asVertexId('c1'), to: asVertexId('c2'), trackedBefore: null },
    ]);
    const snapshot: FeatureSnapshot = {
      feature: featureAt(moved, 'f-x', 1500),
      vertices: [createVertex(asVertexId('x1'), { lon: 35, lat: 35 })],
      sharePair: { dragged: asVertexId('x1'), target: asVertexId('c1') },
    };
    const snapped = applyEditProposal(
      moved,
      createEditProposal(asFeatureId('f-x'), timePointYear(1500), snapshot),
      calendar,
    );
    expect(cited(snapped, 'f-x', 1500)).toContain('c1@35,35');
    expect(cited(snapped, 'f-x', 3000)).toContain('c2@30,20');
    expect(cited(snapped, 'f-a', 3000)).toContain('c2@30,20');
    expect(checkVertexCoordinateInvariant(snapped.histories).divergences).toEqual([]);
  });

  it('新しい年→古い年の順で面を丸ごと動かすと、後の年の書き置きが全頂点ぶん揃う', () => {
    // 付け替えが複数件ある確定でも、確定の年より新しい書き置きの旧番号は
    // 全部この確定の新しい番号へ揃う（1 件ずつ列を回す形から表引きへ変えた
    // ときの回帰検査。揃う範囲が 1 件に縮むと鎖が切れる）。
    const moveWhole = (root: DomainProject, year: number, suffix: string, dLon: number): DomainProject => {
      const snap = snapshotAt(root, 'f-a', year);
      const feat = featureAt(root, 'f-a', year);
      const renames = new Map(
        referencedVertexIds(feat).map((vid) => [vid, asVertexId(`${String(vid)}${suffix}`)] as const),
      );
      const vertices = [...renames].map(([from, to]) => {
        const coord = getVertex(snap.vertices, from)!.coordinate;
        return createVertex(to, { lon: coord.lon + dLon, lat: coord.lat });
      });
      return applyEditProposal(
        root,
        createEditProposal(asFeatureId('f-a'), timePointYear(year), {
          feature: feat,
          vertices,
          movedVertexRenames: renames,
        } satisfies FeatureSnapshot),
        calendar,
      );
    };
    const moved = moveWhole(moveWhole(world(), 3000, 'm', 1), 1000, 'n', 2);
    const ids = ['a0', 'a1', 'c', 'a3'];
    expect(moved.snapMarks).toEqual([
      ...ids.map((id) => ({
        at: timePointYear(1000),
        from: asVertexId(id),
        to: asVertexId(`${id}n`),
        trackedBefore: null,
      })),
      ...ids.map((id) => ({
        at: timePointYear(3000),
        from: asVertexId(`${id}n`),
        to: asVertexId(`${id}m`),
        trackedBefore: null,
      })),
    ]);
    expect(checkVertexCoordinateInvariant(moved.histories).divergences).toEqual([]);
  });

  it('追加: 3000年に角を動かした後で1500年にその角を引く面を足すと、3000年のその面も動いた先に居て共有する', () => {
    const moved = moveCorner(world());
    const added = addFace(
      moved,
      face('f-y', [['c', 30, 30], ['y1', 45, 30], ['y2', 45, 45], ['y3', 30, 45]]),
      1500,
    );
    expect(cited(added, 'f-y', 1500)).toContain('c@30,30');
    expect(cited(added, 'f-y', 3000)).toContain('c2@30,20');
    expect(checkVertexCoordinateInvariant(added.histories).divergences).toEqual([]);
  });

  it('結合: 3000年に角を動かした後で1500年に b と東の面を結合すると、結果の面の3000年の角は動いた先で a と共有する', () => {
    const moved = moveCorner(east());
    const { root: merged, resultId } = mergeFaces(moved, ['f-b', 'f-d'], 1500);
    expect(cited(merged, resultId, 1500)).toContainEqual(expect.stringMatching(/@30,30$/));
    expect(cited(merged, resultId, 3000)).toContain('c2@30,20');
    expect(cited(merged, 'f-a', 3000)).toContain('c2@30,20');
    expect(checkVertexCoordinateInvariant(merged.histories).divergences).toEqual([]);
  });

  it('結合を重ねる: 3000年に角を動かした後で1000年に2回続けて結合すると、結果の角は3000年に動いた先に居る（B461）', () => {
    const ids = makeIdPorts();
    const first = mergeFaces(unsharedMovedTogether(), ['f-a', 'f-b'], 1000, ids);
    for (const old of ['c', 'p2']) expect(cited(first.root, first.resultId, 1000)).not.toContain(`${old}@30,30`);
    const second = mergeFaces(first.root, [first.resultId, 'f-d'], 1000, ids);
    expect(cited(second.root, second.resultId, 1000)).toContainEqual(expect.stringMatching(/@30,30$/));
    expect(cited(second.root, second.resultId, 3000)).toContain('c2@30,20');
    expect(cited(second.root, second.resultId, 3000)).not.toContainEqual(expect.stringMatching(/@30,30$/));
    expect(checkVertexCoordinateInvariant(second.root.histories).divergences).toEqual([]);
  });

  it('結合の後の吸着: 1000年の結合が作り直した角へ x を吸着すると、3000年の x も動いた先に居て共有する（B461）', () => {
    const { root: merged, resultId } = mergeFaces(unsharedMovedTogether(), ['f-a', 'f-b'], 1000);
    const corner = cited(merged, resultId, 1000).find((x) => x.endsWith('@30,30'))!.split('@')[0]!;
    expect(['c', 'p2']).not.toContain(corner);
    const snapshot: FeatureSnapshot = {
      feature: featureAt(merged, 'f-x', 1000),
      vertices: [createVertex(asVertexId('x1'), { lon: 30, lat: 30 })],
      sharePair: { dragged: asVertexId('x1'), target: asVertexId(corner) },
    };
    const snapped = applyEditProposal(
      merged,
      createEditProposal(asFeatureId('f-x'), timePointYear(1000), snapshot),
      calendar,
    );
    expect(cited(snapped, 'f-x', 3000)).toContain('c2@30,20');
    expect(cited(snapped, resultId, 3000)).toContain('c2@30,20');
    expect(checkVertexCoordinateInvariant(snapped.histories).divergences).toEqual([]);
  });

  it('同じ点の2つの角を1つにした結合: 片方だけが3000年に動くなら、結合を重ねても結果の角は動かない', () => {
    // b の西の 2 つの角は、a の角と同じ点の別の頂点（共有していない）。
    let root = emptyProject();
    root = addFace(root, face('f-a', [['a0', 0, 0], ['a1', 30, 0], ['c', 30, 30], ['a3', 0, 30]]), 1000);
    root = addFace(root, face('f-b', [['p1', 30, 0], ['b1', 60, 0], ['b2', 60, 30], ['p2', 30, 30]]), 1000);
    root = addFace(root, face('f-d', [['b1', 60, 0], ['d1', 90, 0], ['d2', 90, 30], ['b2', 60, 30]]), 1000);
    // 北の面 n は a と角 c を共有し、3000 年に a と一緒に動く。
    root = addFace(root, face('f-n', [['c', 30, 30], ['n1', 40, 50], ['n2', 20, 50]]), 1000);
    const ids = makeIdPorts();
    const first = mergeFaces(moveCorner(renameFace(root, 'f-a', 1500)), ['f-a', 'f-b'], 1000, ids);
    const second = mergeFaces(first.root, [first.resultId, 'f-d'], 1000, ids);
    expect(cited(second.root, 'f-n', 3000)).toContain('c2@30,20');
    for (const { root: at, resultId } of [first, second]) {
      expect(cited(at, resultId, 3000)).toContainEqual(expect.stringMatching(/@30,30$/));
    }
    expect(checkVertexCoordinateInvariant(second.root.histories).divergences).toEqual([]);
  });

  it('同じ点の2つの角を1つにした結合: 片方が2500年に番号を変えずに動く記録では、後から追加した面もその動きに付いて行く', () => {
    // 辺の追加と同時の移動などでは、角は番号を変えずに動く（技術方針 §6.13 の例外）。2500 年の n は結合の後も c を引く。
    const base = addFace(unshared(), face('f-n', [['c', 30, 30], ['n1', 25, 50], ['n2', 10, 50]]), 1000);
    const moved = applyEditProposal(
      base,
      createEditProposal(asFeatureId('f-n'), timePointYear(2500), {
        feature: featureAt(base, 'f-n', 2500),
        vertices: [createVertex(asVertexId('c'), { lon: 28, lat: 34 })],
      }),
      calendar,
    );
    const merged = mergeFaces(moved, ['f-a', 'f-b'], 1200).root;
    expect(cited(merged, 'f-n', 2500)).toContain('c@28,34');
    const added = addFace(merged, face('f-y', [['c', 30, 30], ['y1', 45, 40], ['y2', 45, 45]]), 1000);
    expect(cited(added, 'f-y', 2500)).toContain('c@28,34');
    // c は組んだ記録で初めから 2 つの座標を持つ。追加が、ほかの番号に食い違いを増やさない。
    const diverging = (at: DomainProject) => checkVertexCoordinateInvariant(at.histories).divergences.map((d) => d.vertexId);
    expect(diverging(added)).toEqual(diverging(merged));
  });

  it('同じ点の2つの角を1つにした結合を同じ年に重ねても、元の番号の書き置きがどれも残る', () => {
    // 1 回目の結合が作った角の番号を、同じ点に別の角 q を持つ e との 2 回目の結合が作り直す。
    let root = addFace(unshared(), face('f-n', [['c', 30, 30], ['n1', 25, 50], ['n2', 10, 50]]), 1000);
    root = addFace(root, face('f-e', [['q', 30, 30], ['b2', 60, 30], ['e2', 60, 60], ['e3', 30, 60]]), 1000);
    root = renameFace(root, 'f-n', 1500);
    const ids = makeIdPorts();
    const cornerOf = ({ root: at, resultId }: { root: DomainProject; resultId: string }): VertexId =>
      asVertexId(cited(at, resultId, 1000).find((x) => x.endsWith('@30,30'))!.split('@')[0]!);
    const first = mergeFaces(root, ['f-a', 'f-b'], 1000, ids);
    const second = mergeFaces(first.root, [first.resultId, 'f-e'], 1000, ids);
    expect(cornerOf(second)).not.toBe(cornerOf(first));
    const before = timePointYear(500);
    const names = vertexNamesOver(second.root.snapMarks, new Set([cornerOf(second)]), timePointYear(1000), calendar)(before);
    expect([...names]).toEqual(expect.arrayContaining(['c', 'p2', 'q']));
  });

  for (const renamed of [true, false]) {
    it(`2つの角を1つにした3000年の結合の後で1000年に同じ2面を結合しても、同じ書き置きを2つ残さない（角の番号を${renamed ? '作り直す' : '使い回す'}）`, () => {
      let root = addFace(unshared(), face('f-n', [['c', 30, 30], ['n1', 25, 50], ['n2', 10, 50]]), 1000);
      if (renamed) root = renameFace(root, 'f-n', 1500);
      root = renameFace(root, 'f-n', 3500);
      const ids = makeIdPorts();
      const later = mergeFaces(root, ['f-a', 'f-b'], 3000, ids);
      const both = mergeFaces(later.root, ['f-a', 'f-b'], 1000, ids);
      const corner = cited(both.root, both.resultId, 1000).find((x) => x.endsWith('@30,30'))!.split('@')[0]!;
      expect(corner === 'c').toBe(!renamed);
      const marks = both.root.snapMarks!.map((m) => JSON.stringify(m));
      expect(marks.filter((m) => m.includes(corner)).length).toBeGreaterThan(1);
      expect(new Set(marks).size).toBe(marks.length);
    });
  }

  // 書き置きは「1 つになった年から同じ角」と読む。向きや年を見ずにたどると、1 つになる前の別の角へ、頂点や切り口が入る。
  describe('同じ点の2つの角を2000年の結合が1つにしても、1000年にはまだ別の角のまま', () => {
    const midpoint = (root: DomainProject, id: string, edge: readonly [string, string], at: readonly [number, number]): DomainProject => {
      const base = featureAt(root, id, 1000);
      const m = asVertexId('m');
      const ring = base.shape.rings[0]!.vertexIds.flatMap((v) => (v === asVertexId(edge[0]) ? [v, m] : [v]));
      return applyEditProposal(
        root,
        createEditProposal(asFeatureId(id), timePointYear(1000), {
          feature: createLeafFeature(base.id, base.attributes, base.color, createShape([createTerritoryRing(asRingId(`r-${id}`), ring)])),
          vertices: [createVertex(m, { lon: at[0], lat: at[1] })],
          edgeInsert: { startVertexId: asVertexId(edge[0]), endVertexId: asVertexId(edge[1]), vertexId: m },
        }),
        calendar,
      );
    };
    const historyOf = (root: DomainProject, id: string) => root.histories.find((h) => h.featureId === asFeatureId(id));

    // 2000 年の結合は、同じ点の角のうち a の番号を使い回す（書き置きは p1 → a1・p2 → c）。改名の歴史の錨は、1 つになる
    // 前の年に始まる記録も見るため。
    for (const [who, other, edge] of [
      ['f-a', 'f-b', ['a1', 'c']],
      ['f-b', 'f-a', ['p2', 'p1']],
    ] as const) {
      it(`${who} の境の辺から頂点を引き出しても、${other} の記録は同じ値のまま`, () => {
        const base = renameFace(renameFace(unshared(), 'f-a', 1500), 'f-b', 1500);
        const merged = mergeFaces(base, ['f-a', 'f-b'], 2000).root;
        const inserted = midpoint(merged, who, edge, [28, 15]);
        expect(cited(inserted, who, 1500)).toContain('m@28,15');
        expect(historyOf(inserted, other)).toBe(historyOf(merged, other));
      });
    }

    it('2000年より前に隣へ動いてきた離れた面へも、頂点は入らない', () => {
      let root = addFace(emptyProject(), face('f-a', [['a0', 0, 0], ['a1', 30, 0], ['c', 30, 30], ['a3', 0, 30]]), 1000);
      root = addFace(root, face('f-b', [['p1', 80, 0], ['b1', 110, 0], ['b2', 110, 30], ['p2', 80, 30]]), 1000);
      const renames = new Map(['p1', 'b1', 'b2', 'p2'].map((x) => [asVertexId(x), asVertexId(`${x}-w`)] as const));
      const at: readonly (readonly [string, number, number])[] = [['p1-w', 30, 0], ['b1-w', 60, 0], ['b2-w', 60, 30], ['p2-w', 30, 30]];
      root = applyEditProposal(
        root,
        createEditProposal(asFeatureId('f-b'), timePointYear(1500), {
          feature: featureAt(root, 'f-b', 1500),
          vertices: at.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
          movedVertexRenames: renames,
        }),
        calendar,
      );
      const merged = mergeFaces(root, ['f-a', 'f-b'], 2000).root;
      const inserted = midpoint(merged, 'f-a', ['a1', 'c'], [28, 15]);
      expect(historyOf(inserted, 'f-b')).toBe(historyOf(merged, 'f-b'));
    });

    it('a を分割しても、切り口は b の辺に入らず、b の記録は同じ値のまま', () => {
      const merged = mergeFaces(unshared(), ['f-a', 'f-b'], 2000).root;
      const store = createVertexStore([...snapshotAt(merged, 'f-a', 1200).vertices.byId.values()]);
      const target = featureAt(merged, 'f-a', 1200);
      const line = createOpenKnifeLine([createCoordinate(-5, 15), createCoordinate(35, 15)]);
      const result = executeSplit(target, store, line)!;
      const proposal = assembleSplitProposal({
        target,
        store: store.byId,
        result,
        choice: createInheritanceChoiceAt(0),
        nonInherited: { attributes: createBasicAttributes('new', 1200, 9999), color },
        ids: freshIdPorts(),
        reusable: createVertexReuseCheck(merged.histories, timePointYear(1200), calendar, merged.snapMarks),
      });
      const split = applySplitProposal(merged, toEditProposal(proposal, timePointYear(1200)), calendar);
      expect(cited(split, 'f-a', 1200)).toContainEqual(expect.stringMatching(/@30,15$/));
      expect(historyOf(split, 'f-b')).toBe(historyOf(merged, 'f-b'));
    });

    it('a の境の辺に接する穴をあけても、切り口は b の辺に入らず、b の記録は同じ値のまま', () => {
      const merged = mergeFaces(unshared(), ['f-a', 'f-b'], 2000).root;
      const at = timePointYear(1200);
      const drilled = drillRegion({
        target: featureAt(merged, 'f-a', 1200),
        store: createVertexStore([...snapshotAt(merged, 'f-a', 1200).vertices.byId.values()]),
        region: [createCoordinate(20, 15), createCoordinate(30, 10), createCoordinate(30, 20)],
        editBaseTime: at,
        newProperties: { attributes: createBasicAttributes('穴', 1200, 9999), color },
        ids: freshIdPorts(),
        reusable: createVertexReuseCheck(merged.histories, at, calendar, merged.snapMarks),
      });
      if (drilled.status !== DRILL_STATUS.Drilled) throw new Error(`穴があかない: ${drilled.status}`);
      const after = applyDrillProposal(merged, drillToEdit(drilled.proposal, at), calendar);
      expect(cited(after, 'f-a', 1200)).toContainEqual(expect.stringMatching(/@30,10$/));
      expect(historyOf(after, 'f-b')).toBe(historyOf(merged, 'f-b'));
    });
  });

  it('後の年に結合してから前の年に結合しても、隣の面と共有する角は後の年から2つに分かれない（B319）', () => {
    // 頂点を共有する 3×2 の面（上の段 A B C、下の段 D E F）。E は 3500 年に名前を変えた歴史の錨を持つ。
    let root = emptyProject();
    ['f-d', 'f-e', 'f-f', 'f-a', 'f-b', 'f-c'].forEach((id, i) => {
      const [x, y] = [i % 3, Math.floor(i / 3)];
      const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]] as const;
      root = addFace(root, face(id, corners.map(([cx, cy]) => [`g${cx}${cy}`, cx * 10, cy * 10])), 1000);
    });
    root = renameFace(root, 'f-e', 3500);
    const ids = makeIdPorts();
    const later = mergeFaces(root, ['f-b', 'f-c'], 3000, ids);
    const both = mergeFaces(later.root, ['f-a', 'f-d'], 2500, ids);
    const cornerAt = (id: string, year: number): string | undefined =>
      cited(both.root, id, year).find((x) => x.endsWith('@10,10'));
    for (const year of [3000, 3500]) {
      const ofE = cornerAt('f-e', year);
      expect(ofE).toBeDefined();
      expect(cornerAt(later.resultId, year)).toBe(ofE);
      expect(cornerAt(both.resultId, year)).toBe(ofE);
    }
    expect(checkVertexCoordinateInvariant(both.root.histories).divergences).toEqual([]);
  });

  it('結合の後の辺への追加: 1500年の結合が角の番号を替えても、1000年に辺へ足した頂点は1500年の辺にも居る（B461）', () => {
    // 北の面 e は、b の角 c と同じ点に別の角 q を持つ。a が 3000 年にも c を引くので、b と e の結合は 2 つを新しい番号にする。
    const north = face('f-e', [['q', 30, 30], ['b2', 60, 30], ['e2', 60, 60], ['e3', 30, 60]]);
    const { root: merged } = mergeFaces(renameFace(addFace(world(), north, 1000), 'f-a', 3000), ['f-b', 'f-e'], 1500);
    expect(cited(merged, 'f-a', 1500)).not.toContain('c@30,30');
    const base = featureAt(merged, 'f-a', 1000);
    const snapshot: FeatureSnapshot = {
      feature: createLeafFeature(base.id, base.attributes, base.color, createShape([
        createTerritoryRing(asRingId('r-f-a'), ['a0', 'a1', 'm', 'c', 'a3'].map((x) => asVertexId(x))),
      ])),
      vertices: [createVertex(asVertexId('m'), { lon: 28, lat: 15 })],
      edgeInsert: { startVertexId: asVertexId('a1'), endVertexId: asVertexId('c'), vertexId: asVertexId('m') },
    };
    const inserted = applyEditProposal(
      merged,
      createEditProposal(asFeatureId('f-a'), timePointYear(1000), snapshot),
      calendar,
    );
    for (const year of [1500, 3000]) expect(cited(inserted, 'f-a', year)).toContain('m@28,15');
    expect(checkVertexCoordinateInvariant(inserted.histories).divergences).toEqual([]);
  });

  // 後の年に結合した後で、前の年に主体を動かす（B515）。結合が角の番号を作り直すと、結果地物の一部の角だけが付いて来ない。
  describe('後の年に結合してから前の年に主体を動かしても、先に動かしてから結合したのと同じ形になる（B515）', () => {
    const moveFace = (root: DomainProject, id: string, year: number): DomainProject => {
      const snap = snapshotAt(root, id, year);
      const feature = featureAt(root, id, year);
      const renames = new Map(referencedVertexIds(feature).map((vid) => [vid, asVertexId(`${String(vid)}-w`)] as const));
      const vertices = [...renames].map(([from, to]) => {
        const { lon, lat } = getVertex(snap.vertices, from)!.coordinate;
        return createVertex(to, { lon: lon - 3, lat: lat - 3 });
      });
      return applyEditProposal(
        root,
        createEditProposal(asFeatureId(id), timePointYear(year), { feature, vertices, movedVertexRenames: renames }),
        calendar,
      );
    };
    /** 地物ごと・年ごとの角の座標（番号は見ない。結果地物は番号の口で同じ名前になる）。 */
    const outline = (root: DomainProject, years: readonly number[]): Record<string, readonly string[]> =>
      Object.fromEntries(
        root.histories.flatMap(({ featureId, series }) =>
          years.flatMap((year) =>
            resolveAt(series, timePointYear(year), calendar).kind === 'present'
              ? [[`${String(featureId)}@${String(year)}`, cited(root, String(featureId), year).map((x) => x.split('@')[1]!).sort()]]
              : [],
          ),
        ),
      );
    const YEARS = [1000, 2000, 2500, 3000];

    it('2000年に a と b を結合してから1000年に b を丸ごと動かす（a が3000年にも歴史の錨を持つ）', () => {
      const base = renameFace(east(), 'f-a', 3000);
      const later = moveFace(mergeFaces(base, ['f-a', 'f-b'], 2000).root, 'f-b', 1000);
      const inOrder = mergeFaces(moveFace(base, 'f-b', 1000), ['f-a', 'f-b'], 2000).root;
      expect(outline(later, YEARS)).toEqual(outline(inOrder, YEARS));
      // 触っていない面 x は同じ値のまま。
      expect(later.histories.find((h) => h.featureId === asFeatureId('f-x'))).toBe(
        base.histories.find((h) => h.featureId === asFeatureId('f-x')),
      );
      expect(checkVertexCoordinateInvariant(later.histories).divergences).toEqual([]);
    });

    it('2500年に a と b を、2000年に d と e を結合してから1000年に b を丸ごと動かす', () => {
      const base = addFace(east(), face('f-e', [['d1', 90, 0], ['e1', 120, 0], ['e2', 120, 30], ['d2', 90, 30]]), 1000);
      const twice = (root: DomainProject): DomainProject => {
        const ids = makeIdPorts();
        return mergeFaces(mergeFaces(root, ['f-a', 'f-b'], 2500, ids).root, ['f-d', 'f-e'], 2000, ids).root;
      };
      const later = moveFace(twice(base), 'f-b', 1000);
      expect(outline(later, YEARS)).toEqual(outline(twice(moveFace(base, 'f-b', 1000)), YEARS));
      expect(checkVertexCoordinateInvariant(later.histories).divergences).toEqual([]);
    });

    it('結合の前の年で主体の角を別の面へ吸着しても、結合の後の年の結果地物が付いて行く', () => {
      const base = renameFace(east(), 'f-a', 3000);
      const snapCorner = (root: DomainProject): DomainProject =>
        applyEditProposal(
          root,
          createEditProposal(asFeatureId('f-a'), timePointYear(1000), {
            feature: featureAt(root, 'f-a', 1000),
            vertices: [createVertex(asVertexId('a3'), { lon: 0, lat: 45 })],
            sharePair: { dragged: asVertexId('a3'), target: asVertexId('x0') },
          }),
          calendar,
        );
      const later = snapCorner(mergeFaces(base, ['f-a', 'f-b'], 2000).root);
      const inOrder = mergeFaces(snapCorner(base), ['f-a', 'f-b'], 2000).root;
      expect(outline(later, YEARS)).toEqual(outline(inOrder, YEARS));
    });

    it('結合は、後ろの錨に出てくる角でも番号を作り直さず、隣の面に歴史の錨を増やさない', () => {
      const base = renameFace(east(), 'f-d', 3000);
      const { root: merged, resultId } = mergeFaces(base, ['f-a', 'f-b'], 2000);
      expect(cited(merged, resultId, 2000)).toEqual(expect.arrayContaining(['b1@60,0', 'b2@60,30']));
      expect(merged.histories.find((h) => h.featureId === asFeatureId('f-d'))).toBe(
        base.histories.find((h) => h.featureId === asFeatureId('f-d')),
      );
      expect(merged.snapMarks ?? []).toEqual([]);
    });
  });

  it('引き継ぎが止まって再開する形: 前の年で吸着した面も、止まる年は旧番号の記録へ、再開の年は新しい番号へ付いて行く', () => {
    // a の角 c は 2000 年に (10,10) へ動いて 2500 年に (30,30) へ戻る記録を持ち、
    // b は c を (30,30) のまま持ち続ける（動いた区間は入力の時点で食い違っている）。
    const a = face('f-a', [['a0', 0, 0], ['a1', 30, 0], ['c', 30, 30], ['a3', 0, 30]]);
    const b = face('f-b', [['a1', 30, 0], ['b1', 60, 0], ['b2', 60, 30], ['c', 30, 30]]);
    const x = face('f-x', [['x0', 0, 45], ['x1', 30, 45], ['x2', 30, 65], ['x3', 0, 65]]);
    const entry = (piece: ReturnType<typeof face>, year: number, corner: readonly [number, number]) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`anc-${String(piece.feature.id)}-${String(year)}`), {
          features: [piece.feature],
          vertices: createVertexStore(
            piece.vertices.map((v) =>
              v.id === asVertexId('c') ? createVertex(v.id, { lon: corner[0], lat: corner[1] }) : v,
            ),
          ),
        }),
        timePointYear(year),
        null,
      );
    const root: DomainProject = {
      ...emptyProject(),
      histories: [
        { featureId: a.feature.id, series: { entries: [entry(a, 0, [30, 30]), entry(a, 2000, [10, 10]), entry(a, 2500, [30, 30])] } },
        { featureId: b.feature.id, series: { entries: [entry(b, 0, [30, 30])] } },
        { featureId: x.feature.id, series: { entries: [entry(x, 0, [30, 30])] } },
      ],
    };
    // 1000 年に a の角 c を (30,20) へ引き、新しい番号 c2 へ付け替える。
    const moveSnapshot: FeatureSnapshot = {
      feature: featureAt(root, 'f-a', 1000),
      vertices: [createVertex(asVertexId('c2'), { lon: 30, lat: 20 })],
      movedVertexRenames: new Map([[asVertexId('c'), asVertexId('c2')]]),
    };
    const moved = applyEditProposal(
      root,
      createEditProposal(asFeatureId('f-a'), timePointYear(1000), moveSnapshot),
      calendar,
    );
    expect(moved.snapMarks).toEqual([
      { at: timePointYear(1000), from: asVertexId('c'), to: asVertexId('c2'), trackedBefore: null },
      { at: timePointYear(2000), from: asVertexId('c2'), to: asVertexId('c'), trackedBefore: null },
      { at: timePointYear(2500), from: asVertexId('c'), to: asVertexId('c2'), trackedBefore: null },
    ]);
    // その後で 500 年に x の角を c へ吸着する。
    const snapSnapshot: FeatureSnapshot = {
      feature: featureAt(moved, 'f-x', 500),
      vertices: [createVertex(asVertexId('x1'), { lon: 30, lat: 30 })],
      sharePair: { dragged: asVertexId('x1'), target: asVertexId('c') },
    };
    const snapped = applyEditProposal(
      moved,
      createEditProposal(asFeatureId('f-x'), timePointYear(500), snapSnapshot),
      calendar,
    );
    expect(cited(snapped, 'f-x', 500)).toContain('c@30,30');
    expect(cited(snapped, 'f-x', 1000)).toContain('c2@30,20');
    expect(cited(snapped, 'f-x', 2000)).toContain('c@10,10');
    expect(cited(snapped, 'f-x', 2500)).toContain('c2@30,20');
  });

  // 辺の両端の番号突き合わせ: 後の年で端が新しい番号になっている辺も、同じ辺として
  // 見つけなければならない。見つけないと、前の年で辺に足した頂点・分割の切り口が
  // 後の年の記録から消え、操作の順で記録が変わる（付け替え前は同じ番号だったので入っていた）。
  it('共有の辺へ頂点を足す: 3000年に角を引っ込めてから1500年に共有の辺へ頂点を足すと、3000年の両面にもその頂点が居る', () => {
    const insertM = (root: DomainProject): DomainProject => {
      const base = featureAt(root, 'f-a', 1500);
      const feature = createLeafFeature(
        base.id,
        base.attributes,
        base.color,
        createShape([
          createTerritoryRing(
            asRingId('r-f-a'),
            ['a0', 'a1', 'm', 'c', 'a3'].map((x) => asVertexId(x)),
          ),
        ]),
      );
      const snapshot: FeatureSnapshot = {
        feature,
        vertices: [createVertex(asVertexId('m'), { lon: 30, lat: 15 })],
        edgeInsert: {
          startVertexId: asVertexId('a1'),
          endVertexId: asVertexId('c'),
          vertexId: asVertexId('m'),
        },
      };
      return applyEditProposal(
        root,
        createEditProposal(asFeatureId('f-a'), timePointYear(1500), snapshot),
        calendar,
      );
    };
    const forward = insertM(moveCorner(world()));
    const reverse = moveCorner(insertM(world()));
    for (const id of ['f-a', 'f-b']) {
      expect(cited(forward, id, 1500)).toEqual(cited(reverse, id, 1500));
      expect(cited(forward, id, 3000)).toEqual(cited(reverse, id, 3000));
      expect(cited(forward, id, 3000)).toContain('m@30,15');
    }
    expect(checkVertexCoordinateInvariant(forward.histories).divergences).toEqual([]);
  });

  it('分割: 3000年に面を丸ごと動かしてから1500年に分割すると、切り口が3000年の隣の辺にも入る', () => {
    // a を丸ごと北へ 4 度動かす（共有の辺 a1–c の線 x=30 は変わらず、両端だけ新しい番号になる）。
    const movedWhole = ((): DomainProject => {
      const root = world();
      const snap = snapshotAt(root, 'f-a', 3000);
      const feat = featureAt(root, 'f-a', 3000);
      const renames = new Map(
        referencedVertexIds(feat).map((vid) => [vid, asVertexId(`${String(vid)}m`)] as const),
      );
      const vertices = [...renames].map(([from, to]) => {
        const coord = getVertex(snap.vertices, from)!.coordinate;
        return createVertex(to, { lon: coord.lon, lat: coord.lat + 4 });
      });
      const snapshot: FeatureSnapshot = { feature: feat, vertices, movedVertexRenames: renames };
      return applyEditProposal(
        root,
        createEditProposal(asFeatureId('f-a'), timePointYear(3000), snapshot),
        calendar,
      );
    })();
    const snap = snapshotAt(movedWhole, 'f-a', 1500);
    const feat = featureAt(movedWhole, 'f-a', 1500);
    const result = executeSplit(
      feat,
      snap.vertices,
      createOpenKnifeLine([createCoordinate(-1, 15), createCoordinate(31, 15)]),
    );
    if (result === undefined) throw new Error('分けられない線');
    const proposal = assembleSplitProposal({
      target: feat,
      store: snap.vertices.byId,
      result,
      choice: createInheritanceChoiceAt(largestPieceIndex(result, createGeoParams(40075, 0))),
      nonInherited: { attributes: createBasicAttributes('new', 1500, 9999), color },
      ids: freshIdPorts(),
      reusable: createVertexReuseCheck(movedWhole.histories, timePointYear(1500), calendar, movedWhole.snapMarks),
    });
    const split = applySplitProposal(movedWhole, toEditProposal(proposal, timePointYear(1500)), calendar);
    // 1500 年に隣 b の辺へ入った切り口（30,15）の id。
    const cut = cited(split, 'f-b', 1500).find((x) => x.endsWith('@30,15'));
    expect(cut).toBeDefined();
    // 3000 年の b の辺は a1m–cm。切り口はその辺の途中にも入っていなければならない
    // （先に分割してから面を動かした順では、切り口は辺と一緒に残る）。
    expect(cited(split, 'f-b', 3000)).toContain(cut);
    expect(cited(split, 'f-a', 3000)).toContain(cut);
    expect(checkVertexCoordinateInvariant(split.histories).divergences).toEqual([]);
  });

  it('分割: 切り口を古い年の辺へ入れられない形でも、番号の替わった 3000 年の隣の辺には入る', () => {
    // a の北の辺を、1500 年までは別の番号の角で接する e が、1500 年からは同じ番号を引く s が使う。1000 年の a の辺へ
    // 切り口 (5,10) を入れると e とだけ食い違うので、切り口は分割した 2000 年から先の錨にだけ入る。
    let root = emptyProject();
    root = addFace(root, face('f-a', [['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]]), 1000);
    root = addFace(root, face('f-e', [['e0', 0, 10], ['e1', 10, 10], ['e2', 10, 20], ['e3', 0, 20]]), 1000);
    root = addFace(root, face('f-s', [['a3', 0, 10], ['a2', 10, 10], ['s2', 10, 20], ['s3', 0, 20]]), 1500);
    root = {
      ...root,
      histories: root.histories.map((h) =>
        h.featureId === asFeatureId('f-e')
          ? { ...h, series: { entries: h.series.entries.map((e) => createAnchorEntry(e.anchor, e.start, timePointYear(1500))) } }
          : h,
      ),
    };
    // 3000 年に角 a3 を辺の線に沿って (-2,10) へ動かす（番号は a3m になる）。
    const moved = applyEditProposal(
      root,
      createEditProposal(asFeatureId('f-a'), timePointYear(3000), {
        feature: featureAt(root, 'f-a', 3000),
        vertices: [createVertex(asVertexId('a3m'), { lon: -2, lat: 10 })],
        movedVertexRenames: new Map([[asVertexId('a3'), asVertexId('a3m')]]),
      } satisfies FeatureSnapshot),
      calendar,
    );
    const store = snapshotAt(moved, 'f-a', 2000).vertices;
    const target = featureAt(moved, 'f-a', 2000);
    const result = executeSplit(target, store, createOpenKnifeLine([createCoordinate(5, -1), createCoordinate(5, 11)]));
    if (result === undefined) throw new Error('分けられない線');
    const proposal = assembleSplitProposal({
      target,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(largestPieceIndex(result, createGeoParams(40075, 0))),
      nonInherited: { attributes: createBasicAttributes('new', 2000, 9999), color },
      ids: freshIdPorts(),
      reusable: createVertexReuseCheck(moved.histories, timePointYear(2000), calendar, moved.snapMarks),
    });
    const split = applySplitProposal(moved, toEditProposal(proposal, timePointYear(2000)), calendar);
    const cut = cited(split, 'f-s', 2000).find((x) => x.endsWith('@5,10'));
    expect(cut).toBeDefined();
    expect(cited(split, 'f-s', 1500).some((x) => x.endsWith('@5,10'))).toBe(false);
    expect(cited(split, 'f-s', 3000)).toContain('a3m@-2,10');
    expect(cited(split, 'f-s', 3000)).toContain(cut);
    expect(checkVertexCoordinateInvariant(split.histories).divergences).toEqual([]);
  });

  it('分割: 新しい年に面を丸ごと動かしてから古い年に分割すると、新しい片の角は元の面に付いて行かない（止める指摘2）', () => {
    // A (0,0)(10,0)(10,10)(0,10) と東の B が角 a1・a2 を共有。3000 年に A を
    // (-1,+1) 丸ごと動かし、1500 年に x=5 で分割する。新しい片の角が旧番号を
    // 使い回すと、その角だけ 3000 年の A に付いて行って片が三角に崩れる。
    let root = emptyProject();
    root = addFace(root, face('f-a', [['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]]), 1000);
    root = addFace(root, face('f-b', [['a1', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['a2', 10, 10]]), 1000);
    const snap3000 = snapshotAt(root, 'f-a', 3000);
    const feat3000 = featureAt(root, 'f-a', 3000);
    const renames = new Map(
      referencedVertexIds(feat3000).map((vid) => [vid, asVertexId(`${String(vid)}m`)] as const),
    );
    const movedWhole = applyEditProposal(
      root,
      createEditProposal(asFeatureId('f-a'), timePointYear(3000), {
        feature: feat3000,
        vertices: [...renames].map(([from, to]) => {
          const coord = getVertex(snap3000.vertices, from)!.coordinate;
          return createVertex(to, { lon: coord.lon - 1, lat: coord.lat + 1 });
        }),
        movedVertexRenames: renames,
      } satisfies FeatureSnapshot),
      calendar,
    );
    const snap = snapshotAt(movedWhole, 'f-a', 1500);
    const feat = featureAt(movedWhole, 'f-a', 1500);
    const result = executeSplit(
      feat,
      snap.vertices,
      createOpenKnifeLine([createCoordinate(5, -1), createCoordinate(5, 11)]),
    );
    if (result === undefined) throw new Error('分けられない線');
    const proposal = assembleSplitProposal({
      target: feat,
      store: snap.vertices.byId,
      result,
      choice: createInheritanceChoiceAt(largestPieceIndex(result, createGeoParams(40075, 0))),
      nonInherited: { attributes: createBasicAttributes('new', 1500, 9999), color },
      ids: freshIdPorts(),
      reusable: createVertexReuseCheck(movedWhole.histories, timePointYear(1500), calendar, movedWhole.snapMarks),
    });
    const split = applySplitProposal(movedWhole, toEditProposal(proposal, timePointYear(1500)), calendar);
    const newId = String(proposal.newFeature.id);
    // 1500 年の新しい片は四角。3000 年も四角のままで、元の面の動きに付いて行かない。
    expect(cited(split, newId, 1500)).toHaveLength(4);
    const at3000 = cited(split, newId, 3000).map((x) => x.split('@')[1]).sort();
    expect(at3000).toHaveLength(4);
    expect(at3000).not.toContain('-1,1');
    expect(checkVertexCoordinateInvariant(split.histories).divergences).toEqual([]);
  });

  it('同じ年に同じ角を2回動かすと書き置きは1件に畳まれる（止める指摘5）', () => {
    const first = moveCorner(world());
    const second: FeatureSnapshot = {
      feature: featureAt(first, 'f-a', 3000),
      vertices: [createVertex(asVertexId('c3'), { lon: 30, lat: 10 })],
      movedVertexRenames: new Map([[asVertexId('c2'), asVertexId('c3')]]),
    };
    const moved = applyEditProposal(
      first,
      createEditProposal(asFeatureId('f-a'), timePointYear(3000), second),
      calendar,
    );
    expect(moved.snapMarks).toEqual([
      { at: timePointYear(3000), from: asVertexId('c'), to: asVertexId('c3'), trackedBefore: null },
    ]);
    const snapshot: FeatureSnapshot = {
      feature: featureAt(moved, 'f-x', 1500),
      vertices: [createVertex(asVertexId('x1'), { lon: 30, lat: 30 })],
      sharePair: { dragged: asVertexId('x1'), target: asVertexId('c') },
    };
    const snapped = applyEditProposal(
      moved,
      createEditProposal(asFeatureId('f-x'), timePointYear(1500), snapshot),
      calendar,
    );
    expect(cited(snapped, 'f-x', 3000)).toContain('c3@30,10');
    expect(checkVertexCoordinateInvariant(snapped.histories).divergences).toEqual([]);
  });
});

it('同じ年に1600頂点を2回付け替えると、時刻の文字列は頂点ごとに作らない', () => {
  const size = 1600;
  const at = timePointYear(1500);
  const vertices = Array.from({ length: size }, (_, i) => {
    const angle = 2 * Math.PI * i / size;
    return createVertex(asVertexId('whole-' + String(i)), {
      lon: Math.round(10 * Math.cos(angle) * 1e7) / 1e7,
      lat: Math.round(10 * Math.sin(angle) * 1e7) / 1e7,
    });
  });
  const id = asFeatureId('large');
  const leaf = createLeafFeature(id, createBasicAttributes('large', 0, 0), color,
    createShape([createTerritoryRing(asRingId('large-r'), vertices.map((v) => v.id))]));
  const base = applyAddProposal(emptyProject(), createEditProposal(id, timePointYear(0),
    { feature: leaf, vertices, sharedCandidateIds: new Map() }));
  const move = (root: DomainProject, step: number): DomainProject => {
    const before = snapshotAt(root, 'large', 1500);
    const f = before.features[0]!;
    const renames = new Map(referencedVertexIds(f).map((from, i) =>
      [from, asVertexId('whole-' + String(step) + '-' + String(i))]));
    const moved = [...renames].map(([from, to]) => {
      const body = before.vertices.byId.get(from)!;
      return createVertex(to, { lon: Math.round((body.coordinate.lon + 0.125) * 1e7) / 1e7, lat: body.coordinate.lat });
    });
    return applyEditProposal(root, createEditProposal(id, at,
      { feature: f, vertices: moved, movedVertexRenames: renames }), calendar);
  };
  const first = move(base, 1);
  const stringify = vi.spyOn(JSON, 'stringify');
  let second: DomainProject;
  let calls: number;
  try {
    second = move(first, 2);
    calls = stringify.mock.calls.filter(([value]) => value === at).length;
  } finally {
    stringify.mockRestore();
  }
  expect(calls).toBeLessThan(12);
  expect(second.snapMarks).toHaveLength(size);
  expect(second.snapMarks?.map((m) => m.from)).toEqual(vertices.map((v) => v.id));
  expect(second.snapMarks?.map((m) => m.to)).toEqual(referencedVertexIds(featureAt(second, 'large', 1500)));
  expect(checkVertexCoordinateInvariant(second.histories).divergences).toEqual([]);
});
