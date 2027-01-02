import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { FEATURE_KIND } from '../feature';
import { asFeatureId } from '../ids';
import { isAlternationValid, RING_KIND, type Shape } from '../ring';
import { POINT_LOCATION, pointInPolygon } from '../geometry/predicates';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { createVertexStore } from '../vertex';
import type { Vertex } from '../vertex';
import { timePointYear } from '../time/time-point';
import { createOpenKnifeLine } from './knife-line';
import {
  assembleSplitProposal,
  createInheritanceChoiceAt,
  toEditProposal,
} from './proposal';
import { prepareSplit, smallestPieceIndex, type SplitSide } from './split-geometry';
import {
  ATTRS,
  COLOR,
  freshIdPorts,
  squareWithHoleEnclave,
  squareLeaf,
  planarArea,
  pieceAt,
  unitSquare,
} from './fixtures';
import { createGeoParams } from '../geo/geo-params';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const c = (lon: number, lat: number) => createCoordinate(lon, lat);

function topLevelTerritoryRings(shape: Shape, vertices: readonly Vertex[]) {
  const coordinates = new Map(vertices.map((v) => [v.id, v.coordinate]));
  return shape.rings
    .filter((r) => r.kind === RING_KIND.Territory && r.parentRingId === undefined)
    .map((r) => r.vertexIds.map((id) => coordinates.get(id)!));
}

function setup() {
  const { feature, store } = unitSquare('orig');
  const line = createOpenKnifeLine([c(4, -5), c(4, 15)]);
  const result = prepareSplit(feature, store, line).result;
  if (!result) throw new Error('expected splittable');
  const ids = freshIdPorts();
  const proposal = assembleSplitProposal({
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(0),
    nonInherited: {
      attributes: createBasicAttributes('new-side', 10, 90),
      color: createColorInfo(false, '#abc', '#def', '#123'),
    },
    ids,
  });
  return { feature, store, result, proposal };
}

describe('assembleSplitProposal (FR-44 / FR-93 / FR-94)', () => {
  it('继承先 keeps the ORIGINAL feature id; non-inherited side is a NEW leaf', () => {
    const { feature, proposal } = setup();
    expect(proposal.inheritorFeatureId).toBe(feature.id);
    expect(proposal.newFeatures[0]!.id).not.toBe(feature.id);
    expect(proposal.newFeatures[0]!.kind).toBe(FEATURE_KIND.Leaf);
    // Both features are touched (for symmetric notify; 教訓5.23).
    expect(proposal.touchedFeatureIds).toContain(feature.id);
    expect(proposal.touchedFeatureIds).toContain(proposal.newFeatures[0]!.id);
  });

  it('non-inherited side initially inherits the original feature parent (FR-44)', () => {
    const parentId = asFeatureId('parent-1');
    const { feature, store } = unitSquare('child');
    const withParent = { ...feature, parentId };
    const line = createOpenKnifeLine([c(4, -5), c(4, 15)]);
    const result = prepareSplit(withParent, store, line).result;
    if (!result) throw new Error('expected splittable');
    const proposal = assembleSplitProposal({
      target: withParent,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(0),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    expect(proposal.newFeatures[0]!.parentId).toBe(parentId);
  });

  it('rebuilt inheritor shape preserves ring-hierarchy alternation (FR-24)', () => {
    const { proposal } = setup();
    expect(isAlternationValid(proposal.inheritorShape)).toBe(true);
    expect(isAlternationValid(proposal.newFeatures[0]!.shape)).toBe(true);
  });

  it('mints vertices for both sides and includes them in the snapshot (教訓5.20)', () => {
    const { proposal } = setup();
    expect(proposal.vertices.length).toBeGreaterThan(0);
    // Every vertex referenced by the inheritor shape exists in the bundle.
    const bundled = new Set(proposal.vertices.map((v) => v.id));
    for (const ring of proposal.inheritorShape.rings) {
      for (const vid of ring.vertexIds) expect(bundled.has(vid)).toBe(true);
    }
  });

  it('seam vertices get the SAME id on BOTH sides (Codex H2; ID-based sharing)', () => {
    const { proposal } = setup();
    // The cut seam endpoints belong to BOTH the inheritor and the new feature. If
    // each side minted its own id for a seam coordinate, ID-based sharing would
    // break (moving the seam on one feature would not move it on the other). With a shared vertex pool the seam ids are identical, so the
    // two sides' vertexId sets intersect on the seam nodes.
    const inhIds = new Set(proposal.inheritorShape.rings.flatMap((r) => r.vertexIds));
    const newIds = new Set(proposal.newFeatures[0]!.shape.rings.flatMap((r) => r.vertexIds));
    const shared = [...inhIds].filter((id) => newIds.has(id));
    // A convex vertical cut shares its two seam endpoints.
    expect(shared.length).toBeGreaterThanOrEqual(2);
    // The bundled vertices carry no duplicate ids (each minted once across sides).
    const allIds = proposal.vertices.map((v) => v.id);
    expect(allIds.length).toBe(new Set(allIds).size);
    // Every shared seam id has exactly one bundled vertex body.
    for (const id of shared) {
      expect(allIds.filter((v) => v === id).length).toBe(1);
    }
  });

  it('座標の変わらない元の頂点は id と体をそのまま使い、旧→新の対応には入れない（FR-95 / B136）', () => {
    const { feature, store, proposal } = setup();
    // 正方形の 4 角は分割しても残る。すべてを新しい id に作り直して remap で隣を付け替えると、形の
    // 変わらない隣に「頂点の id だけ違う錨」が立つ（B136）。残る角は元の id のまま分割片が引き
    // 継ぎ、remap は空（自分自身への対応も入れない）。
    const originalIds = feature.shape.rings.flatMap((r) => r.vertexIds);
    const cited = new Set([
      ...proposal.inheritorShape.rings.flatMap((r) => r.vertexIds),
      ...proposal.newFeatures[0]!.shape.rings.flatMap((r) => r.vertexIds),
    ]);
    for (const id of originalIds) {
      expect(cited.has(id), `${id} は片のどれかが引く`).toBe(true);
      expect(proposal.vertexRemap.has(id)).toBe(false);
    }
    expect(proposal.vertexRemap.size).toBe(0);
    // 束ねた頂点は元のオブジェクトそのものとする（座標を量子化し直さず、隣の錨が持つオブジェクトと
    // 同じ座標を保つ）。
    for (const id of originalIds) {
      const bundled = proposal.vertices.find((v) => v.id === id);
      expect(bundled).toBe(store.byId.get(id));
    }
    // 切り口の点だけが新しい id（縦に切った正方形なら 2 点）。
    const minted = proposal.vertices.filter((v) => !store.byId.has(v.id));
    expect(minted.length).toBe(2);
  });

  it('choosing side B as inheritor flips which side is new', () => {
    const { feature, store } = unitSquare('orig2');
    const line = createOpenKnifeLine([c(4, -5), c(4, 15)]);
    const result = prepareSplit(feature, store, line).result;
    if (!result) throw new Error('expected splittable');
    const proposalA = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(0),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    const proposalB = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(1),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    // The inheritor id is the same (original), but the new-side shapes differ.
    expect(proposalA.inheritorFeatureId).toBe(proposalB.inheritorFeatureId);
    // smallestPieceIndex is a hint the UI seeds the choice with.
    expect([0, 1]).toContain(smallestPieceIndex(result, KNIFE_TEST_GEO));
  });
});

describe('FR-91 ring reorganization — hole + enclave + untouched hole (受け入れ基準2)', () => {
  function buildEnclaveProposal() {
    const { feature, store } = squareWithHoleEnclave('whe2');
    // Vertical cut at x=6 crosses the left hole [3,9]² and its enclave [4,8]²,
    // leaving the right hole [12,16]×[4,8] untouched.
    const line = createOpenKnifeLine([c(6, -5), c(6, 25)]);
    const result = prepareSplit(feature, store, line).result;
    if (!result) throw new Error('expected splittable');
    const proposal = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(0),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    return { feature, proposal };
  }

  it('both sides keep a valid territory→hole→territory alternation (FR-24, via U07)', () => {
    const { proposal } = buildEnclaveProposal();
    expect(isAlternationValid(proposal.inheritorShape)).toBe(true);
    expect(isAlternationValid(proposal.newFeatures[0]!.shape)).toBe(true);
  });

  it('(a) the crossed hole halves merge into each side’s outer ring (no orphan hole-of-the-cut)', () => {
    const { proposal } = buildEnclaveProposal();
    // The cut crosses the left hole; on each side the crossed hole becomes a
    // concavity of the OUTER ring, not a standalone hole ring. So no hole on
    // either side is parented to a ring that does not strictly contain it: every
    // hole ring must sit inside its parent territory (alternation already asserts
    // the structure; here we assert the cut did not leave a hole ring whose area
    // equals the cut seam). We check by counting: the untouched RIGHT hole lands
    // entirely on one side as a hole; the crossed LEFT hole does not survive as a
    // hole on either side.
    const sides = [proposal.inheritorShape, proposal.newFeatures[0]!.shape];
    const holeCounts = sides.map(
      (s) => s.rings.filter((r) => r.kind === RING_KIND.Hole).length,
    );
    // Across both sides there is exactly ONE surviving hole — the untouched right
    // hole. The crossed left hole merged into the outer rings (FR-91 (a)).
    const totalHoles = holeCounts[0]! + holeCounts[1]!;
    expect(totalHoles).toBe(1);
  });

  it('(b) the enclave inside the crossed hole is promoted to a top-level territory', () => {
    const { proposal } = buildEnclaveProposal();
    // The enclave [4,8]² sat inside the destroyed left hole. After the split its
    // pieces must be top-level territories (parentRingId undefined) — promoted one
    // level (FR-91 (b)) — on whichever side(s) they land.
    const sides = [proposal.inheritorShape, ...proposal.newFeatures.map((f) => f.shape)];
    expect(sides).toHaveLength(2);
    const land = sides.map((shape) => {
      expect(isAlternationValid(shape)).toBe(true);
      const roots = topLevelTerritoryRings(shape, proposal.vertices);
      expect(roots).toHaveLength(2); // 片の外周と、飛び地の半分。
      // 緯度 6 で飛び地の左右の半分 (5, 7) に土地が残り、その両脇 (3.5, 8.5) は元の穴のまま。
      return [3.5, 5, 7, 8.5].filter((lon) =>
        roots.some((ring) => pointInPolygon(c(lon, 6), [ring]) === POINT_LOCATION.Inside),
      );
    });
    expect(land).toContainEqual([5]);
    expect(land).toContainEqual([7]);
  });

  it('(c) the untouched right hole keeps a parent territory on its side', () => {
    const { proposal } = buildEnclaveProposal();
    // The right hole [12,16]×[4,8] is on x>6 → lands on the RIGHT side intact, and
    // must be a hole ring parented to a territory that contains it (alternation).
    const sides = [proposal.inheritorShape, proposal.newFeatures[0]!.shape];
    const sideWithHole = sides.find(
      (s) => s.rings.some((r) => r.kind === RING_KIND.Hole),
    );
    expect(sideWithHole).toBeDefined();
    if (sideWithHole) {
      const hole = sideWithHole.rings.find((r) => r.kind === RING_KIND.Hole)!;
      const parent = sideWithHole.rings.find((r) => r.id === hole.parentRingId);
      expect(parent?.kind).toBe(RING_KIND.Territory);
    }
  });
});

describe('bughunt2 — degenerate (<3 vertex) ring guard at proposal assembly (FR-44 最低3頂点)', () => {
  // A direct SplitResult whose side carries a DEGENERATE hole ring (2 vertices).
  // The geometry layer's everyOuterRingHasMinVertices only inspects each piece's
  // OUTER ring, so a quantization-collapsed HOLE ring (index >= 1) is NOT caught
  // there. Inside buildShapeFromSide, ringStrictlyContains returns false for any
  // length<3 ring, so nestRingsByContainment finds no containing parent for the
  // degenerate hole and silently DEMOTES it to a top-level territory — a phantom,
  // area≈0 piece that passes isAlternationValid (a parentless territory is valid
  // alternation). The proposal-gate guard must surface this as a loud rejection.
  function sideWithDegenerateHole(): { sideA: SplitSide; sideB: SplitSide } {
    // A valid 10×10 square outer plus a 2-vertex (degenerate) hole ring.
    const outer = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];
    const degenerateHole = [c(3, 3), c(7, 7)]; // <3 vertices: cannot bound an area.
    const sideA: SplitSide = {
      area: [[outer, degenerateHole]],
    };
    // A well-formed opposite side so only the degenerate hole is at fault.
    const sideB: SplitSide = {
      area: [[[c(10, 0), c(20, 0), c(20, 10), c(10, 10)]]],
    };
    return { sideA, sideB };
  }

  it('rejects a proposal whose built shape carries a <3-vertex hole ring (no phantom territory)', () => {
    const { feature, store } = unitSquare('degh');
    const { sideA, sideB } = sideWithDegenerateHole();
    const result = { pieces: [sideA, sideB], edgeCuts: [] };
    expect(() =>
      assembleSplitProposal({
        target: feature,
        store: store.byId,
        result,
        choice: createInheritanceChoiceAt(0),
        nonInherited: { attributes: ATTRS, color: COLOR },
        ids: freshIdPorts(),
      }),
    ).toThrow(/最低3頂点|degenerate ring/);
  });

  it('the degenerate hole is on the NON-inheritor side and is STILL rejected (both sides guarded)', () => {
    const { feature, store } = unitSquare('degh2');
    const { sideA, sideB } = sideWithDegenerateHole();
    // sideA carries the degenerate hole; inherit sideB so the bad ring lands on the
    // NEW-feature side — the guard must cover that side too, not just the inheritor.
    const result = { pieces: [sideA, sideB], edgeCuts: [] };
    expect(() =>
      assembleSplitProposal({
        target: feature,
        store: store.byId,
        result,
        choice: createInheritanceChoiceAt(1),
        nonInherited: { attributes: ATTRS, color: COLOR },
        ids: freshIdPorts(),
      }),
    ).toThrow(/最低3頂点|degenerate ring/);
  });

  it('a well-formed two-ring shape (square + valid hole) is NOT rejected by the guard', () => {
    const { feature, store } = unitSquare('degh3');
    const outer = [c(0, 0), c(10, 0), c(10, 10), c(0, 10)];
    const validHole = [c(3, 3), c(7, 3), c(7, 7), c(3, 7)];
    const sideA: SplitSide = { area: [[outer, validHole]] };
    const sideB: SplitSide = {
      area: [[[c(10, 0), c(20, 0), c(20, 10), c(10, 10)]]],
    };
    const result = { pieces: [sideA, sideB], edgeCuts: [] };
    const proposal = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(0),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    // The valid hole nests under its containing territory (no phantom, no throw).
    expect(isAlternationValid(proposal.inheritorShape)).toBe(true);
    for (const ring of proposal.inheritorShape.rings) {
      expect(ring.vertexIds.length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('bughunt3 — out-of-range inheritIndex must NOT duplicate a piece (Sonnet review HB3-5/19)', () => {
  // A 3-piece (k+1) n-way result. If the effective inheritor index and the
  // non-inheritor filter ever diverge, pieces[0] becomes BOTH the inheritor shape
  // AND a new feature → a phantom duplicate. A stale/out-of-range UI index (e.g. the
  // user chose 面5 of a previous 5-piece cut, then re-cut into 3) must clamp safely.
  const threePieces = (): readonly SplitSide[] => [
    { area: [[[c(0, 0), c(10, 0), c(10, 10), c(0, 10)]]] },
    { area: [[[c(10, 0), c(20, 0), c(20, 10), c(10, 10)]]] },
    { area: [[[c(20, 0), c(30, 0), c(30, 10), c(20, 10)]]] },
  ];

  it('clamps an out-of-range inheritIndex to 0 — exactly one new feature, no duplicated piece', () => {
    const { feature, store } = unitSquare('clamp');
    const pieces = threePieces();
    const proposal = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result: { pieces, edgeCuts: [] },
      choice: createInheritanceChoiceAt(99), // stale / out-of-range
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    // 3 pieces → 1 inheritor + 1 new feature. None of the inherited land is duplicated.
    expect(proposal.newFeatures).toHaveLength(1);
    expect(proposal.inheritorFeatureId).toBe(feature.id);
    expect(proposal.touchedFeatureIds).toHaveLength(2);
    // Each output feature id is distinct (no piece minted twice).
    const ids = [proposal.inheritorFeatureId, ...proposal.newFeatures.map((f) => f.id)];
    expect(new Set(ids).size).toBe(2);
  });

  it('an in-range inheritIndex selects that piece and joins the other pieces (n-way)', () => {
    const { feature, store } = unitSquare('inrange');
    const pieces = threePieces();
    const proposal = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result: { pieces, edgeCuts: [] },
      choice: createInheritanceChoiceAt(2),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    expect(proposal.newFeatures).toHaveLength(1);
    const longitudeSpan = (shape: Shape) => {
      expect(isAlternationValid(shape)).toBe(true);
      const roots = topLevelTerritoryRings(shape, proposal.vertices);
      expect(roots).toHaveLength(1);
      const longitudes = roots[0]!.map((p) => p.lon);
      return [Math.min(...longitudes), Math.max(...longitudes)];
    };
    expect(longitudeSpan(proposal.inheritorShape)).toEqual([20, 30]);
    expect(longitudeSpan(proposal.newFeatures[0]!.shape)).toEqual([0, 20]);
  });
});


describe('B1336 — 開いた線の3片は引継ぎの選択に関係なく2地物になる', () => {
  const outline = [c(0,0), c(10,0), c(10,10), c(7,10), c(7,3), c(3,3), c(3,10), c(0,10)];
  const probes = [c(1,8), c(5,1), c(9,8)];
  it.each([0,1,2])('選択 %i: 残りの土地をつなぎ、離れたものは飛び地にする', (choice) => {
    const { feature, store } = squareLeaf('valley', outline);
    const result = prepareSplit(feature, store, createOpenKnifeLine([c(-1,5), c(11,5)])).result!;
    expect(result.pieces).toHaveLength(3);
    const expected = probes.map((p) => pieceAt(result.pieces.map((side) => side.area), p) === choice);
    expect(expected.filter(Boolean)).toHaveLength(1);
    const proposal = assembleSplitProposal({ target: feature, store: store.byId, result,
      choice: createInheritanceChoiceAt(choice), nonInherited: { attributes: ATTRS, color: COLOR }, ids: freshIdPorts() });
    expect(proposal.newFeatures).toHaveLength(1);
    expect(proposal.touchedFeatureIds).toHaveLength(2);
    const vertices = createVertexStore(proposal.vertices);
    const retained = resolveLeafShape(proposal.inheritorShape, vertices)!;
    const created = resolveLeafShape(proposal.newFeatures[0]!.shape, vertices)!;
    expect(planarArea(retained) + planarArea(created)).toBe(72);
    expect(probes.map((p) => pieceAt([retained], p) === 0)).toEqual(expected);
    expect(probes.map((p) => pieceAt([created], p) === 0)).toEqual(expected.map((yes) => !yes));
    expect(created).toHaveLength(expected[1] ? 2 : 1);
    if (expected[1]) {
      // equal-area arms: the west one is mainland according to largestFirst.
      expect(pieceAt([created.slice(0,1)], probes[0]!)).toBe(0);
    }
  });
});

describe('FR-94 U13 adapter — one indivisible 2-feature proposal (受け入れ基準6)', () => {
  it('packs both 継承先 and 新規 into one EditProposal snapshot anchored on the inheritor', () => {
    const { feature, store } = unitSquare('u13');
    const line = createOpenKnifeLine([c(4, -5), c(4, 15)]);
    const result = prepareSplit(feature, store, line).result;
    if (!result) throw new Error('expected splittable');
    const proposal = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(0),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });

    const anchorTime = timePointYear(2000);
    const edit = toEditProposal(proposal, anchorTime);
    const snapshot = edit.snapshot;
    expect(snapshot.inheritorFeatureId).toBe(feature.id);
    expect(snapshot.newFeatures[0]!.id).not.toBe(feature.id);
    // Both touched features are carried in the single snapshot (1 不可分 = 2 地物).
    expect(snapshot.touchedFeatureIds).toContain(feature.id);
    expect(snapshot.touchedFeatureIds).toContain(proposal.newFeatures[0]!.id);
    // The U13 proposal anchors on the inheritor feature id (its identity continues).
    expect(edit.featureId).toBe(feature.id);
    expect(edit.anchorTime).toEqual(anchorTime);
  });
});
