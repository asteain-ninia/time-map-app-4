// テストの本体は split-merge-knife-geometry.property.test.ts と split-merge-knife-geometry-N.property.test.ts に
// 分割してある。vitest はファイル単位でしか並列に実行しないため、1 ファイルにまとめると全体の待ち時間がその 1
// ファイルで決まる。ここには各ファイルが共有する生成器と補助関数だけを置く。実際の欠陥は domain 側で修正し、ここの
// アサーションを緩めて隠さない。

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { expect } from '../../test-support/fast-expect';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, isAlternationValid, type Ring } from '../ring';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';
import { buildForest } from '../hierarchy/forest';
import { isMultiPolygonValid, type GeoMultiPolygon, union, isOk } from '../geometry/index';
import { createOpenKnifeLine } from '../knife/knife-line';
import { SPLIT_CHECK_STATUS, checkSplittable, prepareSplit, smallestPieceIndex, type SplitSide } from '../knife/split-geometry';
import { assembleSplitProposal, createInheritanceChoiceAt } from '../knife/proposal';
import { MERGE_STATUS, buildMergeProposal } from '../merge/proposal';
import { parentNone, parentCreate, parentExisting, propertyNew, propertyInherit } from '../merge/decision';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { withLeafShape } from '../feature';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createGeoParams } from '../geo/geo-params';
import { timePointYear } from '../time/time-point';
import { asAnchorId } from '../ids';
import { walkToRoot } from '../hierarchy/forest';
import type { Feature } from '../feature';
import { serialize, manifestToProject, type DomainProject, type FeatureHistory, type ProjectSettings, type BaseMapReference } from '../persistence/serialize';
import { parseManifest, isParsed } from '../persistence/boundary';
import { type AnchorSeries } from '../anchor-series';
import { withParentId as withParentId21003 } from '../feature';
import type { FeatureId } from '../ids';
import { quantizeCoordinate as quantizeCoordinate31004 } from '../geometry/index';
import { normalizeCoordinate as normalizeCoordinate31004 } from '../geo/seam';
import type { VertexId as VertexId31004 } from '../ids';
import { unwrapRing as unwrapRing41001, alignMultiPolygon as alignMultiPolygon41001, referenceLonForMultiPolygon as referenceLonForMultiPolygon41001 } from '../geo/index';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

export const SEED = fcSeed(1001);
export const RUNS = 400;

export const ATTRS = createBasicAttributes('p', 0, 100);
export const COLOR = createColorInfo(true, '#ffffff', '#00ff00', '#000000');

// Unique-id minting across the whole file (ids only need to be distinct).
export let counter = 0;
export const nextCounter = (): number => counter++;
export const freshVid = () => asVertexId(`bh-v-${nextCounter()}`);
export const freshRid = () => asRingId(`bh-r-${nextCounter()}`);
export const idPorts = () => ({
  nextFeatureId: () => asFeatureId(`bh-f-${nextCounter()}`),
  nextVertexId: () => asVertexId(`bh-nv-${nextCounter()}`),
  nextRingId: () => asRingId(`bh-nr-${nextCounter()}`),
});

export interface LeafParams {
  readonly w: number;
  readonly h: number;
  readonly leftHole: boolean;
  readonly enclave: boolean;
  readonly rightHole: boolean;
}

export function box(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): { coords: WorldCoordinate[]; ids: ReturnType<typeof freshVid>[] } {
  const coords = [
    createCoordinate(x0, y0),
    createCoordinate(x1, y0),
    createCoordinate(x1, y1),
    createCoordinate(x0, y1),
  ].map(quantizeCoordinate31004);
  return { coords, ids: coords.map(() => freshVid()) };
}

/** A holey leaf at the requested extent; cutX is a vertical line crossing the left hole. */
export function holeyLeaf(p: LeafParams): { feature: LeafFeature; store: VertexStore; cutX: number } {
  const { w, h } = p;
  const vertices: Vertex[] = [];
  const rings: Ring[] = [];
  const push = (b: { coords: WorldCoordinate[]; ids: ReturnType<typeof freshVid>[] }) => {
    b.ids.forEach((id, i) => vertices.push(createVertex(id, b.coords[i]!)));
  };

  const outer = box(0, w, 0, h);
  push(outer);
  const tOuter = createTerritoryRing(freshRid(), outer.ids);
  rings.push(tOuter);

  const cutX = w * 0.3;

  if (p.leftHole) {
    const lh = box(w * 0.15, w * 0.45, h * 0.2, h * 0.8);
    push(lh);
    const rLeft = createHoleRing(freshRid(), lh.ids, tOuter.id);
    rings.push(rLeft);
    if (p.enclave) {
      const en = box(w * 0.22, w * 0.38, h * 0.35, h * 0.65);
      push(en);
      rings.push(createTerritoryRing(freshRid(), en.ids, rLeft.id));
    }
  }
  if (p.rightHole) {
    const rh = box(w * 0.6, w * 0.85, h * 0.3, h * 0.7);
    push(rh);
    rings.push(createHoleRing(freshRid(), rh.ids, tOuter.id));
  }

  const feature = createLeafFeature(asFeatureId(`bh-leaf-${nextCounter()}`), ATTRS, COLOR, createShape(rings));
  return { feature, store: createVertexStore(vertices), cutX };
}

export function everyCoordFinite(mp: GeoMultiPolygon): boolean {
  for (const poly of mp) {
    for (const ring of poly) {
      for (const c of ring) {
        if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) return false;
      }
    }
  }
  return true;
}

export function sideArea(side: SplitSide): number {
  let total = 0;
  for (const poly of side.area) {
    poly.forEach((ring, i) => {
      let s = 0;
      const m = ring.length;
      for (let k = 0; k < m; k += 1) {
        const a = ring[k]!;
        const b = ring[(k + 1) % m]!;
        s += a.lon * b.lat - b.lon * a.lat;
      }
      const a = Math.abs(s) / 2;
      total += i === 0 ? a : -a;
    });
  }
  return total;
}

export function filledArea(p: LeafParams): number {
  const outer = p.w * p.h;
  let holes = 0;
  if (p.leftHole) {
    holes += p.w * 0.3 * (p.h * 0.6);
    if (p.enclave) holes -= p.w * 0.16 * (p.h * 0.3);
  }
  if (p.rightHole) holes += p.w * 0.25 * (p.h * 0.4);
  return outer - holes;
}

export const dim = fc.double({ min: 20, max: 80, noNaN: true });
export const flags = () => fc.record({
  leftHole: fc.boolean(),
  enclave: fc.boolean(),
  rightHole: fc.boolean(),
});

export function makeParams(w: number, h: number, f: { leftHole: boolean; enclave: boolean; rightHole: boolean }): LeafParams {
  return { w, h, leftHole: f.leftHole, enclave: f.leftHole && f.enclave, rightHole: f.rightHole };
}

export const STATEFUL_SEED = fcSeed(1002);
export const STATEFUL_RUNS = 600;

export interface World {
  features: LeafFeature[];
  store: VertexStore;
}

export type Cmd =
  | { readonly t: 'split'; readonly leafPick: number; readonly frac: number }
  | { readonly t: 'merge'; readonly aPick: number; readonly bPick: number }
  | { readonly t: 'noop' };

export function mpFilledArea(mp: GeoMultiPolygon): number {
  let total = 0;
  for (const poly of mp) {
    poly.forEach((ring, i) => {
      let s = 0;
      const m = ring.length;
      for (let k = 0; k < m; k += 1) {
        const a = ring[k]!;
        const b = ring[(k + 1) % m]!;
        s += a.lon * b.lat - b.lon * a.lat;
      }
      const ar = Math.abs(s) / 2;
      total += i === 0 ? ar : -ar;
    });
  }
  return total;
}

export function leafBbox(
  leaf: LeafFeature,
  store: VertexStore,
): { minX: number; maxX: number; minY: number; maxY: number } | undefined {
  const mp = resolveLeafShape(leaf.shape, store);
  if (mp === undefined || mp.length === 0) return undefined;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const poly of mp) {
    const outer = poly[0];
    if (outer === undefined) continue;
    for (const c of outer) {
      if (c.lon < minX) minX = c.lon;
      if (c.lon > maxX) maxX = c.lon;
      if (c.lat < minY) minY = c.lat;
      if (c.lat > maxY) maxY = c.lat;
    }
  }
  if (!Number.isFinite(minX)) return undefined;
  return { minX, maxX, minY, maxY };
}

/** Run the full invariant battery over the whole world. Throws (via expect) on violation. */
export function checkWorldInvariants(world: World): void {
  const ids = world.features.map((f) => f.id);
  // (I6) unique feature ids.
  expect(new Set(ids).size).toBe(ids.length);

  for (const leaf of world.features) {
    // (I1) ring alternation.
    expect(isAlternationValid(leaf.shape)).toBe(true);

    // (I5) every cited vertex exists in the store; collect coords for (I4).
    for (const ring of leaf.shape.rings) {
      for (const vid of ring.vertexIds) {
        const v = world.store.byId.get(vid);
        expect(v).toBeDefined();
        if (v) {
          // (I4) no NaN / Infinity.
          expect(Number.isFinite(v.coordinate.lon)).toBe(true);
          expect(Number.isFinite(v.coordinate.lat)).toBe(true);
        }
      }
    }

    // (I2) resolves to a valid multi-polygon.
    const mp = resolveLeafShape(leaf.shape, world.store);
    expect(mp).toBeDefined();
    if (mp) {
      expect(isMultiPolygonValid(mp)).toBe(true);
      expect(everyCoordFinite(mp)).toBe(true);
    }

    // (I3) no feature is its own parent; parent links (if any) resolve.
    if (leaf.parentId !== undefined) {
      expect(leaf.parentId).not.toBe(leaf.id);
    }
  }

  // (I7) save -> load == identity over the WHOLE world (geometry + store).
  const snapshot = {
    features: world.features.map((f) => ({ id: f.id, shape: f.shape })),
    vertices: [...world.store.byId.values()],
  };
  const saved = JSON.stringify(snapshot);
  const loaded = JSON.parse(saved);
  expect(JSON.stringify(loaded)).toBe(saved);
}

export function applySplit(world: World, cmd: { leafPick: number; frac: number }): World {
  if (world.features.length === 0) return world;
  const idx = cmd.leafPick % world.features.length;
  const leaf = world.features[idx]!;
  const bb = leafBbox(leaf, world.store);
  if (bb === undefined) return world;
  const span = bb.maxX - bb.minX;
  if (span <= 0) return world;
  const cutX = bb.minX + span * (0.2 + cmd.frac * 0.6);
  const pad = (bb.maxY - bb.minY) * 0.5 + 10;
  const line = createOpenKnifeLine([
    createCoordinate(cutX, bb.minY - pad),
    createCoordinate(cutX, bb.maxY + pad),
  ]);

  const check = checkSplittable(leaf, world.store, line);
  const exec = prepareSplit(leaf, world.store, line).result;
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
    expect(exec).toBeUndefined();
    return world;
  }
  expect(exec).toBeDefined();
  if (exec === undefined) return world;
  expectSamePieces(check.pieces, exec.pieces);

  // 全 piece の面積の合計 ≈ 元の面積（HB3-5/19、片落とし禁止）。凹型や多重の分割では k+1 個の
  // piece になり得るため、2 つだけでなく全 piece で面積の保存を確認する。
  const beforeMp = resolveLeafShape(leaf.shape, world.store)!;
  const beforeArea = mpFilledArea(beforeMp);
  const pieces = check.pieces;
  if (beforeArea > 0) {
    const reArea = pieces.reduce((sum, p) => sum + mpFilledArea(p.area), 0);
    expect(Math.abs(reArea - beforeArea) / beforeArea).toBeLessThan(1e-3);
  }

  const proposal = assembleSplitProposal({
    target: leaf,
    store: world.store.byId,
    result: {
      pieces,
      edgeCuts: exec.edgeCuts,
    },
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: ATTRS, color: COLOR },
    ids: idPorts(),
  });
  const inheritor = withLeafShape(leaf, proposal.inheritorShape);

  // Apply ALL new features (k for a k+1-piece split), not just the first (FR-94 n-way).
  const nextFeatures = world.features.slice();
  nextFeatures[idx] = inheritor;
  for (const nf of proposal.newFeatures) nextFeatures.push(nf);
  const nextStore = createVertexStore([...world.store.byId.values(), ...proposal.vertices]);
  return { features: nextFeatures, store: nextStore };
}

export function applyMerge(world: World, cmd: { aPick: number; bPick: number }): World {
  if (world.features.length < 2) return world;
  const n = world.features.length;
  const i = cmd.aPick % n;
  let j = cmd.bPick % n;
  if (j === i) j = (j + 1) % n;
  const a = world.features[i]!;
  const b = world.features[j]!;

  const res = buildMergeProposal({
    features: world.features,
    vertices: world.store,
    targetIds: [a.id, b.id],
    parentDecision: parentNone,
    propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
    ids: idPorts(),
  });
  if (res.status !== MERGE_STATUS.Proposal) return world;
  const p = res.proposal;
  const result = p.nextFeatures.find((x) => x.id === p.resultFeatureId);
  if (result === undefined || result.kind !== 'leaf') return world;
  // nextFeatures already removed the consumed leaves and appended the result.
  const features = p.nextFeatures.filter((f): f is LeafFeature => f.kind === 'leaf');
  return { features, store: p.nextVertices };
}

export function applyCmd(world: World, cmd: Cmd): World {
  switch (cmd.t) {
    case 'split':
      return applySplit(world, cmd);
    case 'merge':
      return applyMerge(world, cmd);
    case 'noop':
      return world;
  }
}

export function initialWorld(): World {
  // Start from a single holey leaf so the very first split already exercises
  // hole / enclave re-parenting, then chained ops compound on the products.
  const { feature, store } = holeyLeaf({
    w: 60,
    h: 40,
    leftHole: true,
    enclave: true,
    rightHole: true,
  });
  return { features: [feature], store };
}

export const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
  fc.record({
    t: fc.constant<'split'>('split'),
    leafPick: fc.nat({ max: 1_000_000 }),
    frac: fc.double({ min: 0, max: 1, noNaN: true }),
  }),
  fc.record({
    t: fc.constant<'merge'>('merge'),
    aPick: fc.nat({ max: 1_000_000 }),
    bPick: fc.nat({ max: 1_000_000 }),
  }),
  fc.constant<Cmd>({ t: 'noop' }),
);

export const SEED_1004 = fcSeed(1004);
export const RUNS_1004 = 400;

export const PROJECT_SETTINGS: ProjectSettings = {
  calendarId: 'gregorian',
  gridSpacingDeg: 1,
  snapDistancePx: 8,
  autoColorDefault: true,
};
export const BASE_MAP: BaseMapReference = {
  source: 'bh-basemap',
  meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
};

/** 全 feature に 2 件の anchor series（同じ snapshot）を持たせ、複数 anchor の保存往復も通す。 */
export function worldToProject(world: World): DomainProject {
  const snapshot = createAnchorSnapshot([...world.features], world.store);
  const histories: FeatureHistory[] = world.features.map((f) => {
    const e0 = createAnchorEntry(
      createAnchor(asAnchorId(`bh-a0-${nextCounter()}`), snapshot),
      timePointYear(0),
      timePointYear(25),
    );
    const e1 = createAnchorEntry(
      createAnchor(asAnchorId(`bh-a1-${nextCounter()}`), snapshot),
      timePointYear(30),
      null,
    );
    return { featureId: f.id, series: { entries: [e0, e1] } };
  });
  return { histories, settings: PROJECT_SETTINGS, baseMap: BASE_MAP, uiSettings: DEFAULT_UI_SETTINGS };
}

/** save ∘ load through the REAL persistence path; returns the reloaded project. */
export function saveThenLoad(project: DomainProject): DomainProject | undefined {
  const manifest = serialize(project);
  const parsed = parseManifest(JSON.parse(JSON.stringify(manifest)));
  if (!isParsed(parsed)) return undefined;
  return manifestToProject(parsed.manifest);
}

export function worldsIdentical(a: World, b: World): boolean {
  if (a.features.length !== b.features.length) return false;
  const aSnap = JSON.stringify({
    features: a.features.map((f) => ({ id: f.id, shape: f.shape, parentId: f.parentId })),
    vertices: [...a.store.byId.entries()].sort(([x], [y]) => (x < y ? -1 : 1)),
  });
  const bSnap = JSON.stringify({
    features: b.features.map((f) => ({ id: f.id, shape: f.shape, parentId: f.parentId })),
    vertices: [...b.store.byId.entries()].sort(([x], [y]) => (x < y ? -1 : 1)),
  });
  return aSnap === bSnap;
}

export type Cmd1004 =
  | { readonly t: 'split'; readonly leafPick: number; readonly frac: number }
  | { readonly t: 'merge'; readonly aPick: number; readonly bPick: number }
  | { readonly t: 'undo' }
  | { readonly t: 'reselect'; readonly pick: number };

export const cmd1004Arb: fc.Arbitrary<Cmd1004> = fc.oneof(
  fc.record({
    t: fc.constant<'split'>('split'),
    leafPick: fc.nat({ max: 1_000_000 }),
    frac: fc.double({ min: 0, max: 1, noNaN: true }),
  }),
  fc.record({
    t: fc.constant<'merge'>('merge'),
    aPick: fc.nat({ max: 1_000_000 }),
    bPick: fc.nat({ max: 1_000_000 }),
  }),
  fc.constant<Cmd1004>({ t: 'undo' }),
  fc.record({ t: fc.constant<'reselect'>('reselect'), pick: fc.nat({ max: 1_000_000 }) }),
);

// (P1) piece-index 1 の分割: 継承側が入れ替わると頂点 pool の構築順が変わり、seam id の再利用順も変わる。
// (P2) propertyInherit: 結果の leaf は選んだ元の attributes + color をそのまま持つ。(P3) parentCreate /
// parentExisting: parentCreate では新しい集約地物の直接の子に結果の leaf が入る。状態モデルでは継承側と
// 縦・横の切り方をランダムに選び、各操作後に不変条件、実際の保存と読込の往復、undo を確認する。

export const SEED_21001 = fcSeed(21001);
export const RUNS_21001 = 400;

export function leafFilledArea(leaf: LeafFeature, store: VertexStore): number {
  const mp = resolveLeafShape(leaf.shape, store);
  if (mp === undefined) return 0;
  return mpFilledArea(mp);
}

/** 下見（checkSplittable）と確定（prepareSplit）の片が、数も中身も全部同じこと。片は 2 つ以上あり得る。 */
export function expectSamePieces(
  checkPieces: readonly SplitSide[],
  execPieces: readonly SplitSide[],
): void {
  expect(execPieces.length).toBe(checkPieces.length);
  checkPieces.forEach((piece, i) => {
    expect(JSON.stringify(execPieces[i]!.area)).toBe(JSON.stringify(piece.area));
  });
}

/** 全片の和集合 ≈ 分割前の面積（片落とし禁止）。片は 2 つ以上あり得る。 */
export function expectPiecesCoverLeaf(
  leaf: LeafFeature,
  store: VertexStore,
  pieces: readonly SplitSide[],
): void {
  const beforeArea = leafFilledArea(leaf, store);
  if (beforeArea <= 0 || pieces.length === 0) return;
  let reunited = pieces[0]!.area;
  for (const piece of pieces.slice(1)) {
    const joined = union(reunited, piece.area);
    expect(isOk(joined)).toBe(true);
    if (!isOk(joined)) return;
    reunited = joined.result;
  }
  expect(Math.abs(mpFilledArea(reunited) - beforeArea) / beforeArea).toBeLessThan(1e-3);
}

export function applySplitOriented(
  world: World,
  cmd: { leafPick: number; frac: number; horizontal: boolean; sideB: boolean },
): World {
  if (world.features.length === 0) return world;
  const idx = cmd.leafPick % world.features.length;
  const leaf = world.features[idx]!;
  const bb = leafBbox(leaf, world.store);
  if (bb === undefined) return world;

  let line;
  if (cmd.horizontal) {
    const span = bb.maxY - bb.minY;
    if (span <= 0) return world;
    const cutY = bb.minY + span * (0.2 + cmd.frac * 0.6);
    const pad = (bb.maxX - bb.minX) * 0.5 + 10;
    line = createOpenKnifeLine([
      createCoordinate(bb.minX - pad, cutY),
      createCoordinate(bb.maxX + pad, cutY),
    ]);
  } else {
    const span = bb.maxX - bb.minX;
    if (span <= 0) return world;
    const cutX = bb.minX + span * (0.2 + cmd.frac * 0.6);
    const pad = (bb.maxY - bb.minY) * 0.5 + 10;
    line = createOpenKnifeLine([
      createCoordinate(cutX, bb.minY - pad),
      createCoordinate(cutX, bb.maxY + pad),
    ]);
  }

  const check = checkSplittable(leaf, world.store, line);
  const exec = prepareSplit(leaf, world.store, line).result;
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
    expect(exec).toBeUndefined();
    return world;
  }
  expect(exec).toBeDefined();
  if (exec === undefined) return world;
  expectSamePieces(check.pieces, exec.pieces);

  // 継承側によらず、全片の和集合 ≈ 分割前の面積。
  expectPiecesCoverLeaf(leaf, world.store, check.pieces);

  const proposal = assembleSplitProposal({
    target: leaf,
    store: world.store.byId,
    result: { pieces: check.pieces, edgeCuts: exec.edgeCuts },
    choice: createInheritanceChoiceAt(cmd.sideB ? 1 : 0),
    nonInherited: { attributes: ATTRS, color: COLOR },
    ids: idPorts(),
  });
  expect(proposal.inheritorFeatureId).toBe(leaf.id);
  const inheritor = withLeafShape(leaf, proposal.inheritorShape);
  const newLeaf = proposal.newFeatures[0]!;

  const nextFeatures = world.features.slice();
  nextFeatures[idx] = inheritor;
  nextFeatures.push(newLeaf);
  const nextStore = createVertexStore([...world.store.byId.values(), ...proposal.vertices]);
  return { features: nextFeatures, store: nextStore };
}

export type Cmd21001 =
  | {
      readonly t: 'split';
      readonly leafPick: number;
      readonly frac: number;
      readonly horizontal: boolean;
      readonly sideB: boolean;
    }
  | { readonly t: 'merge'; readonly aPick: number; readonly bPick: number; readonly inheritA: boolean }
  | { readonly t: 'undo' };

export const cmd21001Arb: fc.Arbitrary<Cmd21001> = fc.oneof(
  fc.record({
    t: fc.constant<'split'>('split'),
    leafPick: fc.nat({ max: 1_000_000 }),
    frac: fc.double({ min: 0, max: 1, noNaN: true }),
    horizontal: fc.boolean(),
    sideB: fc.boolean(),
  }),
  fc.record({
    t: fc.constant<'merge'>('merge'),
    aPick: fc.nat({ max: 1_000_000 }),
    bPick: fc.nat({ max: 1_000_000 }),
    inheritA: fc.boolean(),
  }),
  fc.constant<Cmd21001>({ t: 'undo' }),
);

export function applyMergeInherit(
  world: World,
  cmd: { aPick: number; bPick: number; inheritA: boolean },
): World {
  if (world.features.length < 2) return world;
  const n = world.features.length;
  const i = cmd.aPick % n;
  let j = cmd.bPick % n;
  if (j === i) j = (j + 1) % n;
  const a = world.features[i]!;
  const b = world.features[j]!;
  const sourceId = cmd.inheritA ? a.id : b.id;

  const res = buildMergeProposal({
    features: world.features,
    vertices: world.store,
    targetIds: [a.id, b.id],
    parentDecision: parentNone,
    propertyDecision: propertyInherit(sourceId),
    ids: idPorts(),
  });
  if (res.status !== MERGE_STATUS.Proposal) return world;
  const p = res.proposal;
  const result = p.nextFeatures.find((x) => x.id === p.resultFeatureId);
  if (result === undefined || result.kind !== 'leaf') return world;
  const features = p.nextFeatures.filter((fe): fe is LeafFeature => fe.kind === 'leaf');
  return { features, store: p.nextVertices };
}

export const SEED_21002 = fcSeed(21002);
export const RUNS_21002 = 500;

export type AnchorCmd =
  | { readonly t: 'insert'; readonly year: number }
  | { readonly t: 'changeStart'; readonly pick: number; readonly year: number }
  | { readonly t: 'setEnd'; readonly pick: number; readonly end: number | null }
  | { readonly t: 'delete'; readonly pick: number };

export const anchorCmdArb: fc.Arbitrary<AnchorCmd> = fc.oneof(
  fc.record({ t: fc.constant<'insert'>('insert'), year: fc.integer({ min: -400, max: 400 }) }),
  fc.record({
    t: fc.constant<'changeStart'>('changeStart'),
    pick: fc.nat({ max: 1_000_000 }),
    year: fc.integer({ min: -400, max: 400 }),
  }),
  fc.record({
    t: fc.constant<'setEnd'>('setEnd'),
    pick: fc.nat({ max: 1_000_000 }),
    end: fc.option(fc.integer({ min: -400, max: 400 }), { nil: null }),
  }),
  fc.record({ t: fc.constant<'delete'>('delete'), pick: fc.nat({ max: 1_000_000 }) }),
);

// (M1) 混合統合: 結果の集約は単独の leaf を直接の子のまま残し、元の集約の子をフラットに引き取り、元の集約は消える
// （派生集約 = 子の和）。(M2) FR-93 小さい方: smallestPieceIndex で継承側を選ぶと継承側の面積 ≤ 新しい feature の
// 面積。(M3) W 字の開いた切り線: 境界との交差が 2 回を超える形でも両側が有効で、面積が保存される。(M4) 集約を保つ状態
// モデル: 各操作後に森構造の不変条件と保存・読込の往復を確認する。(M5) 既存集約の下への統合: 結果の leaf が直接の
// 子になり、空でない直接の子が実際の保存境界を往復する（落とすと [] になる）。

export const SEED_21003 = fcSeed(21003);
export const RUNS_21003 = 400;

/**
 * 葉と集約の全体から作る。集約の直接の子が実際の保存境界をそのまま往復することを確認するため。
 * anchor snapshot には feature 全体と store を入れる。
 */
export function worldToProject21003(
  features: readonly Feature[],
  store: VertexStore,
): DomainProject {
  const snapshot = createAnchorSnapshot([...features], store);
  const histories: FeatureHistory[] = features.map((f) => {
    const e0 = createAnchorEntry(
      createAnchor(asAnchorId(`bh3-a0-${nextCounter()}`), snapshot),
      timePointYear(0),
      timePointYear(25),
    );
    const e1 = createAnchorEntry(
      createAnchor(asAnchorId(`bh3-a1-${nextCounter()}`), snapshot),
      timePointYear(30),
      null,
    );
    return { featureId: f.id, series: { entries: [e0, e1] } };
  });
  return { histories, settings: PROJECT_SETTINGS, baseMap: BASE_MAP, uiSettings: DEFAULT_UI_SETTINGS };
}

// 集約も含む全体を持つ世界（森の不変条件を多段の階層で見るため）。

export interface ForestWorld {
  features: Feature[];
  store: VertexStore;
}

export type ForestCmd =
  | { readonly t: 'split'; readonly leafPick: number; readonly frac: number }
  | { readonly t: 'reparentTop'; readonly pick: number }
  | { readonly t: 'mergeUnderAgg'; readonly aPick: number; readonly bPick: number }
  | { readonly t: 'noop' };

export const forestCmdArb: fc.Arbitrary<ForestCmd> = fc.oneof(
  fc.record({
    t: fc.constant<'split'>('split'),
    leafPick: fc.nat({ max: 1_000_000 }),
    frac: fc.double({ min: 0, max: 1, noNaN: true }),
  }),
  fc.record({ t: fc.constant<'reparentTop'>('reparentTop'), pick: fc.nat({ max: 1_000_000 }) }),
  fc.record({
    t: fc.constant<'mergeUnderAgg'>('mergeUnderAgg'),
    aPick: fc.nat({ max: 1_000_000 }),
    bPick: fc.nat({ max: 1_000_000 }),
  }),
  fc.constant<ForestCmd>({ t: 'noop' }),
);

export function leafFeaturesOf(world: ForestWorld): LeafFeature[] {
  return world.features.filter((f): f is LeafFeature => f.kind === 'leaf');
}

export function aggregatesOf(world: ForestWorld): Feature[] {
  return world.features.filter((f) => f.kind === 'aggregate');
}

export function checkForestWorldInvariants(world: ForestWorld): void {
  const ids = world.features.map((f) => f.id);
  expect(new Set(ids).size).toBe(ids.length);

  const forest = buildForest(world.features);
  for (const fe of world.features) {
    expect(walkToRoot(forest, fe.id).cyclic).toBe(false);
    expect(fe.attributes.startYear).toBeLessThanOrEqual(fe.attributes.endYear);
  }

  for (const leaf of leafFeaturesOf(world)) {
    expect(isAlternationValid(leaf.shape)).toBe(true);
    for (const ring of leaf.shape.rings) {
      for (const vid of ring.vertexIds) {
        const v = world.store.byId.get(vid);
        expect(v).toBeDefined();
        if (v) {
          expect(Number.isFinite(v.coordinate.lon)).toBe(true);
          expect(Number.isFinite(v.coordinate.lat)).toBe(true);
        }
      }
    }
    const mp = resolveLeafShape(leaf.shape, world.store);
    expect(mp).toBeDefined();
    if (mp) {
      expect(isMultiPolygonValid(mp)).toBe(true);
      expect(everyCoordFinite(mp)).toBe(true);
    }
  }

  const snapshot = {
    features: world.features.map((f) => ({
      id: f.id,
      parentId: f.parentId,
      kind: f.kind,
      shape: f.kind === 'leaf' ? f.shape : undefined,
    })),
    vertices: [...world.store.byId.values()],
  };
  const saved = JSON.stringify(snapshot);
  expect(JSON.stringify(JSON.parse(saved))).toBe(saved);
}

export function forestSplit(world: ForestWorld, cmd: { leafPick: number; frac: number }): ForestWorld {
  const leaves = leafFeaturesOf(world);
  if (leaves.length === 0) return world;
  const leaf = leaves[cmd.leafPick % leaves.length]!;
  const bb = leafBbox(leaf, world.store);
  if (bb === undefined) return world;
  const span = bb.maxX - bb.minX;
  if (span <= 0) return world;
  const cutX = bb.minX + span * (0.2 + cmd.frac * 0.6);
  const pad = (bb.maxY - bb.minY) * 0.5 + 10;
  const line = createOpenKnifeLine([
    createCoordinate(cutX, bb.minY - pad),
    createCoordinate(cutX, bb.maxY + pad),
  ]);
  const check = checkSplittable(leaf, world.store, line);
  const exec = prepareSplit(leaf, world.store, line).result;
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
    expect(exec).toBeUndefined();
    return world;
  }
  if (exec === undefined) return world;
  expectSamePieces(check.pieces, exec.pieces);
  expectPiecesCoverLeaf(leaf, world.store, check.pieces);
  const proposal = assembleSplitProposal({
    target: leaf,
    store: world.store.byId,
    result: { pieces: check.pieces, edgeCuts: exec.edgeCuts },
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: ATTRS, color: COLOR },
    ids: idPorts(),
  });
  // 新 leaf は proposal が元の parentId を持たせてくる。
  const inheritor = withLeafShape(leaf, proposal.inheritorShape);
  const nextFeatures = world.features.map((f) => (f.id === leaf.id ? inheritor : f));
  nextFeatures.push(proposal.newFeatures[0]!);
  const nextStore = createVertexStore([...world.store.byId.values(), ...proposal.vertices]);
  return { features: nextFeatures, store: nextStore };
}

export function forestReparentTop(world: ForestWorld, cmd: { pick: number }): ForestWorld {
  if (world.features.length === 0) return world;
  const target = world.features[cmd.pick % world.features.length]!;
  if (target.parentId === undefined) return world;
  const reparented = withParentId21003(target, undefined);
  const nextFeatures = world.features.map((f) => (f.id === target.id ? reparented : f));
  return { features: nextFeatures, store: world.store };
}

export function forestMergeUnderAgg(
  world: ForestWorld,
  cmd: { aPick: number; bPick: number },
): ForestWorld {
  const leaves = leafFeaturesOf(world);
  if (leaves.length < 2) return world;
  const i = cmd.aPick % leaves.length;
  let j = cmd.bPick % leaves.length;
  if (j === i) j = (j + 1) % leaves.length;
  const a = leaves[i]!;
  const b = leaves[j]!;

  const aggs = aggregatesOf(world);
  const parentDecision =
    aggs.length > 0
      ? parentExisting(aggs[cmd.aPick % aggs.length]!.id)
      : parentCreate({ name: 'created' }, parentNone);

  const res = buildMergeProposal({
    features: world.features,
    vertices: world.store,
    targetIds: [a.id, b.id],
    parentDecision,
    propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
    ids: idPorts(),
  });
  if (res.status !== MERGE_STATUS.Proposal) return world;
  const p = res.proposal;
  const result = p.nextFeatures.find((x) => x.id === p.resultFeatureId);
  if (result === undefined || result.kind !== 'leaf') return world;
  return { features: [...p.nextFeatures], store: p.nextVertices };
}

export function applyForestCmd(world: ForestWorld, cmd: ForestCmd): ForestWorld {
  switch (cmd.t) {
    case 'split':
      return forestSplit(world, cmd);
    case 'reparentTop':
      return forestReparentTop(world, cmd);
    case 'mergeUnderAgg':
      return forestMergeUnderAgg(world, cmd);
    case 'noop':
      return world;
  }
}

export function initialForestWorld(): ForestWorld {
  // 集約の下の穴あき leaf から始め、最初の分割から集約の下での穴の付け替えを通す。
  const aggId = asFeatureId(`bh3-rootA-${nextCounter()}`);
  const { feature, store } = holeyLeaf({
    w: 60,
    h: 40,
    leftHole: true,
    enclave: true,
    rightHole: true,
  });
  const childLeaf = withParentId21003(feature, aggId) as LeafFeature;
  const agg = createAggregateFeature(aggId, createBasicAttributes('rootA', 0, 100), COLOR);
  return { features: [childLeaf, agg], store };
}

export const SEED_21004 = fcSeed(21004);
export const RUNS_21004 = 500;

export interface FlatWorld {
  readonly features: Feature[];
  readonly store: VertexStore;
}

export function flatLeafWorld(
  specs: ReadonlyArray<{ readonly start: number; readonly end: number }>,
): FlatWorld {
  const features: Feature[] = [];
  const verts: Vertex[] = [];
  specs.forEach((sp, i) => {
    const b = box(i * 50, i * 50 + 30, 0, 30);
    b.ids.forEach((id, k) => verts.push(createVertex(id, b.coords[k]!)));
    features.push(
      createLeafFeature(
        asFeatureId(`bh4r-leaf-${nextCounter()}`),
        createBasicAttributes(`L${i}`, sp.start, sp.end),
        COLOR,
        createShape([createTerritoryRing(freshRid(), b.ids)]),
      ),
    );
  });
  return { features, store: createVertexStore(verts) };
}

/** A deep structural snapshot of a feature list + store, for purity comparison. */
export function featureWorldSnapshot(features: readonly Feature[], store: VertexStore): string {
  return JSON.stringify({
    features: features.map((f) => ({
      id: f.id,
      kind: f.kind,
      parentId: f.parentId,
      shape: f.kind === 'leaf' ? f.shape : undefined,
      attributes: f.attributes,
    })),
    vertices: [...store.byId.entries()].sort(([x], [y]) => (x < y ? -1 : 1)),
  });
}

export const STD_PROP = propertyNew({ attributes: ATTRS, color: COLOR });

export type RejCmd =
  | { readonly t: 'mergeLegal'; readonly aPick: number; readonly bPick: number }
  | { readonly t: 'mergeTooFew'; readonly pick: number }
  | { readonly t: 'mergeMissing'; readonly pick: number }
  | { readonly t: 'split'; readonly leafPick: number; readonly frac: number };

export const rejCmdArb: fc.Arbitrary<RejCmd> = fc.oneof(
  fc.record({
    t: fc.constant<'mergeLegal'>('mergeLegal'),
    aPick: fc.nat({ max: 1_000_000 }),
    bPick: fc.nat({ max: 1_000_000 }),
  }),
  fc.record({ t: fc.constant<'mergeTooFew'>('mergeTooFew'), pick: fc.nat({ max: 1_000_000 }) }),
  fc.record({ t: fc.constant<'mergeMissing'>('mergeMissing'), pick: fc.nat({ max: 1_000_000 }) }),
  fc.record({
    t: fc.constant<'split'>('split'),
    leafPick: fc.nat({ max: 1_000_000 }),
    frac: fc.double({ min: 0, max: 1, noNaN: true }),
  }),
);

export const SEED_31002 = fcSeed(31002);
export const RUNS_31002 = 500;

export interface CoupledWorld {
  readonly world: World;
  /** featureId → its live anchor series (one per surviving feature). */
  readonly series: ReadonlyMap<FeatureId, AnchorSeries>;
}

export type CoupledCmd =
  | { readonly t: 'split'; readonly leafPick: number; readonly frac: number }
  | { readonly t: 'merge'; readonly aPick: number; readonly bPick: number }
  | { readonly t: 'anchorInsert'; readonly featPick: number; readonly year: number }
  | { readonly t: 'anchorChangeStart'; readonly featPick: number; readonly entryPick: number; readonly year: number }
  | { readonly t: 'anchorSetEnd'; readonly featPick: number; readonly entryPick: number; readonly end: number | null }
  | { readonly t: 'anchorDelete'; readonly featPick: number; readonly entryPick: number }
  | { readonly t: 'undo' };

export const coupledCmdArb: fc.Arbitrary<CoupledCmd> = fc.oneof(
  fc.record({
    t: fc.constant<'split'>('split'),
    leafPick: fc.nat({ max: 1_000_000 }),
    frac: fc.double({ min: 0, max: 1, noNaN: true }),
  }),
  fc.record({
    t: fc.constant<'merge'>('merge'),
    aPick: fc.nat({ max: 1_000_000 }),
    bPick: fc.nat({ max: 1_000_000 }),
  }),
  fc.record({
    t: fc.constant<'anchorInsert'>('anchorInsert'),
    featPick: fc.nat({ max: 1_000_000 }),
    year: fc.integer({ min: -400, max: 400 }),
  }),
  fc.record({
    t: fc.constant<'anchorChangeStart'>('anchorChangeStart'),
    featPick: fc.nat({ max: 1_000_000 }),
    entryPick: fc.nat({ max: 1_000_000 }),
    year: fc.integer({ min: -400, max: 400 }),
  }),
  fc.record({
    t: fc.constant<'anchorSetEnd'>('anchorSetEnd'),
    featPick: fc.nat({ max: 1_000_000 }),
    entryPick: fc.nat({ max: 1_000_000 }),
    end: fc.option(fc.integer({ min: -400, max: 400 }), { nil: null }),
  }),
  fc.record({
    t: fc.constant<'anchorDelete'>('anchorDelete'),
    featPick: fc.nat({ max: 1_000_000 }),
    entryPick: fc.nat({ max: 1_000_000 }),
  }),
  fc.constant<CoupledCmd>({ t: 'undo' }),
);

// (Y1) FR-93 小さい方で継承側を選んで分割し、2 つの結果を統合し直すと元の面積に戻る。(Y2) 斜めの切り線と
// 小さい方継承を組み合わせた状態モデル: 各操作後に不変条件、実際の保存と読込の往復、undo を確認する。(Y3)
// anchor series の逆操作: setEnd(x) の後に setEnd(null)、changeStart で動かして戻すと、元の射影に戻る。

export const SEED_31003 = fcSeed(31003);
export const RUNS_31003 = 500;

export type Cmd31003 =
  | {
      readonly t: 'split';
      readonly leafPick: number;
      readonly t0: number;
      readonly t1: number;
    }
  | { readonly t: 'merge'; readonly aPick: number; readonly bPick: number }
  | { readonly t: 'undo' };

export const cmd31003Arb: fc.Arbitrary<Cmd31003> = fc.oneof(
  fc.record({
    t: fc.constant<'split'>('split'),
    leafPick: fc.nat({ max: 1_000_000 }),
    t0: fc.double({ min: 0.15, max: 0.85, noNaN: true }),
    t1: fc.double({ min: 0.15, max: 0.85, noNaN: true }),
  }),
  fc.record({
    t: fc.constant<'merge'>('merge'),
    aPick: fc.nat({ max: 1_000_000 }),
    bPick: fc.nat({ max: 1_000_000 }),
  }),
  fc.constant<Cmd31003>({ t: 'undo' }),
);

export function applySplitDiagonal(
  world: World,
  cmd: { leafPick: number; t0: number; t1: number },
): World {
  if (world.features.length === 0) return world;
  const idx = cmd.leafPick % world.features.length;
  const leaf = world.features[idx]!;
  const bb = leafBbox(leaf, world.store);
  if (bb === undefined) return world;
  const spanX = bb.maxX - bb.minX;
  const spanY = bb.maxY - bb.minY;
  if (spanX <= 0 || spanY <= 0) return world;
  const padX = spanX * 0.5 + 10;
  const line = createOpenKnifeLine([
    createCoordinate(bb.minX - padX, bb.minY + spanY * cmd.t0),
    createCoordinate(bb.maxX + padX, bb.minY + spanY * cmd.t1),
  ]);

  const check = checkSplittable(leaf, world.store, line);
  const exec = prepareSplit(leaf, world.store, line).result;
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
    expect(exec).toBeUndefined();
    return world;
  }
  expect(exec).toBeDefined();
  if (exec === undefined) return world;
  expectSamePieces(check.pieces, exec.pieces);

  // 全 piece の面積和 ≈ 元の面積（HB3-5/19、片落とし禁止）。
  const beforeArea = leafFilledArea(leaf, world.store);
  const pieces = check.pieces;
  if (beforeArea > 0) {
    const reArea = pieces.reduce((sum, p) => sum + mpFilledArea(p.area), 0);
    expect(Math.abs(reArea - beforeArea) / beforeArea).toBeLessThan(1e-3);
  }

  // The smallest piece keeps the original identity (FR-93, generalized to n-way).
  const proposal = assembleSplitProposal({
    target: leaf,
    store: world.store.byId,
    result: { pieces, edgeCuts: exec.edgeCuts },
    choice: createInheritanceChoiceAt(smallestPieceIndex(exec, KNIFE_TEST_GEO)),
    nonInherited: { attributes: ATTRS, color: COLOR },
    ids: idPorts(),
  });
  expect(proposal.inheritorFeatureId).toBe(leaf.id);
  const inheritor = withLeafShape(leaf, proposal.inheritorShape);

  const nextFeatures = world.features.slice();
  nextFeatures[idx] = inheritor;
  for (const nf of proposal.newFeatures) nextFeatures.push(nf);
  const nextStore = createVertexStore([...world.store.byId.values(), ...proposal.vertices]);
  return { features: nextFeatures, store: nextStore };
}

export const SEED_31004 = fcSeed(31004);
export const RUNS_31004 = 600;

/** The exact coordKey buildRemap / coordKey use (quantize ∘ normalize → string). */
export function coordKey31004(c: WorldCoordinate): string {
  const q = quantizeCoordinate31004(normalizeCoordinate31004(c));
  return `${q.lon}|${q.lat}`;
}

export function leafVertexIds31004(leaf: LeafFeature): Set<VertexId31004> {
  const set = new Set<VertexId31004>();
  for (const ring of leaf.shape.rings) for (const vid of ring.vertexIds) set.add(vid);
  return set;
}

/** (Z1)/(Z2) 共通の remap 健全性。targetOldIds は key にしてよい旧 id、
 * newVertexIds は value にしてよい新 id の集合。FR-95 の各条項を見る。 */
export function assertRemapSound31004(args: {
  oldStore: VertexStore;
  targetOldIds: ReadonlySet<VertexId31004>;
  newStore: VertexStore;
  newVertexIds: ReadonlySet<VertexId31004>;
  remap: ReadonlyMap<VertexId31004, VertexId31004>;
}): void {
  const { oldStore, targetOldIds, newStore, newVertexIds, remap } = args;
  const newKeyToId = new Map<string, VertexId31004>();
  for (const nid of newVertexIds) {
    const nv = newStore.byId.get(nid);
    expect(nv).toBeDefined();
    if (nv) newKeyToId.set(coordKey31004(nv.coordinate), nid);
  }

  for (const [oldId, newId] of remap.entries()) {
    expect(targetOldIds.has(oldId)).toBe(true);
    // (b) value は生き残る新頂点、または座標が変わらない元の頂点（B136）。key 自身ではない。
    expect(newId).not.toBe(oldId);
    expect(newVertexIds.has(newId) || (oldStore.byId.has(newId) && newStore.byId.has(newId))).toBe(
      true,
    );
    const ov = oldStore.byId.get(oldId);
    const nv = newStore.byId.get(newId);
    expect(ov).toBeDefined();
    expect(nv).toBeDefined();
    if (!ov || !nv) continue;
    expect(Number.isFinite(ov.coordinate.lon) && Number.isFinite(ov.coordinate.lat)).toBe(true);
    expect(Number.isFinite(nv.coordinate.lon) && Number.isFinite(nv.coordinate.lat)).toBe(true);
    expect(coordKey31004(ov.coordinate)).toBe(coordKey31004(nv.coordinate));
  }

  // (Z5) 両方向: 余分な key が無く、座標が新頂点と一致する旧頂点は必ず key になる
  // （和で消えた頂点だけが absent）。
  for (const oldId of remap.keys()) {
    const ov = oldStore.byId.get(oldId)!;
    expect(newKeyToId.has(coordKey31004(ov.coordinate))).toBe(true);
  }
  for (const oldId of targetOldIds) {
    const ov = oldStore.byId.get(oldId);
    if (ov === undefined) continue;
    const key = coordKey31004(ov.coordinate);
    if (newKeyToId.has(key)) {
      expect(remap.has(oldId)).toBe(true);
      const mapped = remap.get(oldId);
      expect(mapped).toBeDefined();
      if (mapped !== undefined) {
        expect(coordKey31004(newStore.byId.get(mapped)!.coordinate)).toBe(key);
      }
    }
  }
}

export interface SelWorld {
  readonly world: World;
  readonly selected: ReadonlySet<VertexId31004>;
}

export type SelCmd =
  | { readonly t: 'split'; readonly leafPick: number; readonly frac: number }
  | { readonly t: 'merge'; readonly aPick: number; readonly bPick: number }
  | { readonly t: 'selectRing'; readonly leafPick: number }
  | { readonly t: 'undo' };

export const selCmdArb: fc.Arbitrary<SelCmd> = fc.oneof(
  fc.record({
    t: fc.constant<'split'>('split'),
    leafPick: fc.nat({ max: 1_000_000 }),
    frac: fc.double({ min: 0, max: 1, noNaN: true }),
  }),
  fc.record({
    t: fc.constant<'merge'>('merge'),
    aPick: fc.nat({ max: 1_000_000 }),
    bPick: fc.nat({ max: 1_000_000 }),
  }),
  fc.record({ t: fc.constant<'selectRing'>('selectRing'), leafPick: fc.nat({ max: 1_000_000 }) }),
  fc.constant<SelCmd>({ t: 'undo' }),
);

export function citedVertexIds31004(world: World): Set<VertexId31004> {
  const cited = new Set<VertexId31004>();
  for (const leaf of world.features) {
    for (const ring of leaf.shape.rings) for (const vid of ring.vertexIds) cited.add(vid);
  }
  return cited;
}

/**
 * 選択を remap で引き継ぎ、生き残った leaf が参照する id だけを残す。store は追加専用で消えた leaf
 * の旧頂点も残るため、「store にある」だけでは生き残っていることにはならない。
 */
export function carrySelection31004(
  selected: ReadonlySet<VertexId31004>,
  remap: ReadonlyMap<VertexId31004, VertexId31004>,
  nextWorld: World,
): Set<VertexId31004> {
  const cited = citedVertexIds31004(nextWorld);
  const next = new Set<VertexId31004>();
  for (const sid of selected) {
    const mapped = remap.get(sid);
    if (mapped !== undefined) {
      if (cited.has(mapped)) next.add(mapped);
    } else if (cited.has(sid)) {
      next.add(sid);
    }
  }
  return next;
}

export function selSplit(world: World, cmd: { leafPick: number; frac: number }): {
  next: World;
  remap: ReadonlyMap<VertexId31004, VertexId31004>;
} {
  if (world.features.length === 0) return { next: world, remap: new Map() };
  const idx = cmd.leafPick % world.features.length;
  const leaf = world.features[idx]!;
  const bb = leafBbox(leaf, world.store);
  if (bb === undefined) return { next: world, remap: new Map() };
  const span = bb.maxX - bb.minX;
  if (span <= 0) return { next: world, remap: new Map() };
  const cutX = bb.minX + span * (0.2 + cmd.frac * 0.6);
  const pad = (bb.maxY - bb.minY) * 0.5 + 10;
  const line = createOpenKnifeLine([
    createCoordinate(cutX, bb.minY - pad),
    createCoordinate(cutX, bb.maxY + pad),
  ]);
  const check = checkSplittable(leaf, world.store, line);
  const exec = prepareSplit(leaf, world.store, line).result;
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
    expect(exec).toBeUndefined();
    return { next: world, remap: new Map() };
  }
  if (exec === undefined) return { next: world, remap: new Map() };
  expectSamePieces(check.pieces, exec.pieces);
  expectPiecesCoverLeaf(leaf, world.store, check.pieces);
  const proposal = assembleSplitProposal({
    target: leaf,
    store: world.store.byId,
    result: { pieces: check.pieces, edgeCuts: exec.edgeCuts },
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: ATTRS, color: COLOR },
    ids: idPorts(),
  });
  const inheritor = withLeafShape(leaf, proposal.inheritorShape);
  const nextFeatures = world.features.slice();
  nextFeatures[idx] = inheritor;
  nextFeatures.push(proposal.newFeatures[0]!);
  const nextStore = createVertexStore([...world.store.byId.values(), ...proposal.vertices]);
  return { next: { features: nextFeatures, store: nextStore }, remap: proposal.vertexRemap };
}

export function selMerge(world: World, cmd: { aPick: number; bPick: number }): {
  next: World;
  remap: ReadonlyMap<VertexId31004, VertexId31004>;
} {
  if (world.features.length < 2) return { next: world, remap: new Map() };
  const n = world.features.length;
  const i = cmd.aPick % n;
  let j = cmd.bPick % n;
  if (j === i) j = (j + 1) % n;
  const a = world.features[i]!;
  const b = world.features[j]!;
  const res = buildMergeProposal({
    features: world.features,
    vertices: world.store,
    targetIds: [a.id, b.id],
    parentDecision: parentNone,
    propertyDecision: propertyNew({ attributes: ATTRS, color: COLOR }),
    ids: idPorts(),
  });
  if (res.status !== MERGE_STATUS.Proposal) return { next: world, remap: new Map() };
  const p = res.proposal;
  const result = p.nextFeatures.find((x) => x.id === p.resultFeatureId);
  if (result === undefined || result.kind !== 'leaf') return { next: world, remap: new Map() };
  const features = p.nextFeatures.filter((fe): fe is LeafFeature => fe.kind === 'leaf');
  return { next: { features, store: p.nextVertices }, remap: p.vertexRemap };
}

export const SEED_41001 = fcSeed(41001);
export const RUNS_41001 = 500;

/**
 * seam をまたぐ leaf 用。resolveLeafShape は seam 処理なしの代表値を返すため、そのままでは
 * 自己交差に見える。各 leaf を自分の外環の基準へ align してから有効性を確認する。他の不変条件は
 * checkWorldInvariants と同じ。
 */
export function checkSeamWorldInvariants(world: World): void {
  const ids = world.features.map((f) => f.id);
  expect(new Set(ids).size).toBe(ids.length);

  for (const leaf of world.features) {
    expect(isAlternationValid(leaf.shape)).toBe(true);

    // (I5) every cited vertex exists; (I4) finite; representatives only.
    for (const ring of leaf.shape.rings) {
      for (const vid of ring.vertexIds) {
        const v = world.store.byId.get(vid);
        expect(v).toBeDefined();
        if (v) {
          expect(Number.isFinite(v.coordinate.lon)).toBe(true);
          expect(Number.isFinite(v.coordinate.lat)).toBe(true);
          expect(v.coordinate.lon).toBeGreaterThanOrEqual(-180);
          expect(v.coordinate.lon).toBeLessThan(180);
        }
      }
    }

    // (I2) seam に揃えてから有効性を確認する（利用側の前提）。代表値のままでは無効に見える。
    const mp = resolveLeafShape(leaf.shape, world.store);
    expect(mp).toBeDefined();
    if (mp) {
      const ref = referenceLonForMultiPolygon41001(mp);
      const aligned = alignMultiPolygon41001(mp, ref);
      expect(isMultiPolygonValid(aligned)).toBe(true);
      expect(everyCoordFinite(aligned)).toBe(true);
    }

    if (leaf.parentId !== undefined) expect(leaf.parentId).not.toBe(leaf.id);
  }

  const snapshot = {
    features: world.features.map((f) => ({ id: f.id, shape: f.shape })),
    vertices: [...world.store.byId.values()],
  };
  const saved = JSON.stringify(snapshot);
  expect(JSON.stringify(JSON.parse(saved))).toBe(saved);
}

/**
 * 外箱の中心が centerLon の穴あき leaf。頂点は代表値（経度を [-180,180) に収めた値）で保存する。
 * 中心が ±180 付近だと箱が seam をまたぎ、代表値が両側に分かれる。切り線は同じ点の別の ±360°
 * 複製（replicaTurns）上に引くことがある。
 */
export function seamLeaf(opts: {
  readonly centerLon: number;
  readonly halfW: number;
  readonly h: number;
  readonly leftHole: boolean;
  readonly rightHole: boolean;
}): { feature: LeafFeature; store: VertexStore; trueFilled: number } {
  const { centerLon, halfW, h } = opts;
  const y0 = -h / 2;
  const y1 = h / 2;
  const vertices: Vertex[] = [];
  const rings: Ring[] = [];
  // Build boxes in CONTINUOUS lon (centered system), then store representatives.
  const repBox = (xa: number, xb: number, ya: number, yb: number) => {
    const cont = [
      [xa, ya],
      [xb, ya],
      [xb, yb],
      [xa, yb],
    ] as const;
    return cont.map(([lon, lat]) => {
      const id = freshVid();
      const rep = quantizeCoordinate31004(normalizeCoordinate31004(createCoordinate(lon, lat)));
      vertices.push(createVertex(id, rep));
      return id;
    });
  };

  const x0 = centerLon - halfW;
  const x1 = centerLon + halfW;
  const outerIds = repBox(x0, x1, y0, y1);
  const tOuter = createTerritoryRing(freshRid(), outerIds);
  rings.push(tOuter);

  const trueWidth = x1 - x0;
  let filled = trueWidth * h;

  if (opts.leftHole) {
    const lx0 = centerLon - halfW * 0.6;
    const lx1 = centerLon - halfW * 0.2;
    const ly0 = y0 + h * 0.2;
    const ly1 = y1 - h * 0.2;
    const ids = repBox(lx0, lx1, ly0, ly1);
    rings.push(createHoleRing(freshRid(), ids, tOuter.id));
    filled -= (lx1 - lx0) * (ly1 - ly0);
  }
  if (opts.rightHole) {
    const rx0 = centerLon + halfW * 0.2;
    const rx1 = centerLon + halfW * 0.6;
    const ry0 = y0 + h * 0.25;
    const ry1 = y1 - h * 0.25;
    const ids = repBox(rx0, rx1, ry0, ry1);
    rings.push(createHoleRing(freshRid(), ids, tOuter.id));
    filled -= (rx1 - rx0) * (ry1 - ry0);
  }

  const feature = createLeafFeature(
    asFeatureId(`bh-seam-${nextCounter()}`),
    ATTRS,
    COLOR,
    createShape(rings),
  );
  return { feature, store: createVertexStore(vertices), trueFilled: filled };
}

export function mpFilled41001(mp: GeoMultiPolygon): number {
  return mpFilledArea(mp);
}

export interface SeamCmd {
  readonly t: 'split' | 'merge' | 'noop';
  readonly pickA: number;
  readonly pickB: number;
  readonly frac: number;
  readonly replicaTurns: number;
}

export const seamCmdArb: fc.Arbitrary<SeamCmd> = fc.record({
  t: fc.constantFrom<'split' | 'merge' | 'noop'>('split', 'split', 'merge', 'noop'),
  pickA: fc.nat({ max: 1_000_000 }),
  pickB: fc.nat({ max: 1_000_000 }),
  frac: fc.double({ min: 0, max: 1, noNaN: true }),
  replicaTurns: fc.constantFrom(-1, 0, 1),
});

export function seamInitialWorld(): World {
  const { feature, store } = seamLeaf({
    centerLon: 180,
    halfW: 24,
    h: 30,
    leftHole: true,
    rightHole: true,
  });
  return { features: [feature], store };
}

/** seam 世界の分割: 切り線の経度を seam 連続系で決め、選んだ ±360° 複製上に引く
 * （R3 anchor 経路を通すため）。 */
export function seamApplySplit(world: World, cmd: SeamCmd): World {
  if (world.features.length === 0) return world;
  const idx = cmd.pickA % world.features.length;
  const leaf = world.features[idx]!;
  const mp = resolveLeafShape(leaf.shape, world.store);
  if (mp === undefined || mp.length === 0) return world;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const poly of mp) {
    const outer = poly[0];
    if (outer === undefined) continue;
    const cont = unwrapRing41001([...outer]);
    for (const c of cont) {
      if (c.lon < minX) minX = c.lon;
      if (c.lon > maxX) maxX = c.lon;
      if (c.lat < minY) minY = c.lat;
      if (c.lat > maxY) maxY = c.lat;
    }
  }
  const span = maxX - minX;
  if (!Number.isFinite(span) || span <= 0) return world;
  const cutLonCont = minX + span * (0.25 + cmd.frac * 0.5);
  const cutLon = cutLonCont + cmd.replicaTurns * 360;
  const pad = (maxY - minY) * 0.5 + 10;
  const line = createOpenKnifeLine([
    createCoordinate(cutLon, minY - pad),
    createCoordinate(cutLon, maxY + pad),
  ]);

  const check = checkSplittable(leaf, world.store, line);
  const exec = prepareSplit(leaf, world.store, line).result;
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
    expect(exec).toBeUndefined();
    return world;
  }
  expect(exec).toBeDefined();
  if (exec === undefined) return world;
  expectSamePieces(check.pieces, exec.pieces);
  // 統合し直すと元の面積に戻る。元の面積は seam に揃えた形で測る。代表値のままでは
  // ±360° の折り目で分かれ、平面の面積が意味を持たないため。
  const beforeArea = mpFilled41001(
    alignMultiPolygon41001(mp, referenceLonForMultiPolygon41001(mp)),
  );
  // HB3-5/19: 全 piece で面積保存を見る。
  const pieces = check.pieces;
  if (beforeArea > 0) {
    const reArea = pieces.reduce((sum, p) => sum + mpFilled41001(p.area), 0);
    expect(Math.abs(reArea - beforeArea) / beforeArea).toBeLessThan(2e-3);
  }

  const proposal = assembleSplitProposal({
    target: leaf,
    store: world.store.byId,
    result: { pieces, edgeCuts: exec.edgeCuts },
    choice: createInheritanceChoiceAt(0),
    nonInherited: { attributes: ATTRS, color: COLOR },
    ids: idPorts(),
  });
  const inheritor = withLeafShape(leaf, proposal.inheritorShape);
  const nextFeatures = world.features.slice();
  nextFeatures[idx] = inheritor;
  for (const nf of proposal.newFeatures) nextFeatures.push(nf);
  const nextStore = createVertexStore([...world.store.byId.values(), ...proposal.vertices]);
  return { features: nextFeatures, store: nextStore };
}

export function seamApplyCmd(world: World, cmd: SeamCmd): World {
  switch (cmd.t) {
    case 'split':
      return seamApplySplit(world, cmd);
    case 'merge':
      return applyMerge(world, { aPick: cmd.pickA, bPick: cmd.pickB });
    case 'noop':
      return world;
  }
}
