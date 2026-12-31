// 1 つの末端地物の、輪の親子の検査と組み替え。
//
// 1. 領土と穴が交互に並び、いちばん外が領土であること。
// 2. 子の輪が親の輪に収まり、兄弟の輪と、飛び地どうしが重ならないこと。
// 3. 輪を消したときに、残った輪の親子をつなぎ直すこと。
//
// 座標は目盛りに丸めた整数で比べるので、接しているだけの輪を、重なりと読まない。収まる・重なるの
// 判定は `geometry/ring-relation.ts` を使う。

import { assertNever } from './assert-never';
import { anchorLonToRef, LONGITUDE_PERIOD, ringLonExtentCenter, unwrapRing } from './geo/index';
import {
  cellBoxesTouch,
  landsOverlap,
  QUANTIZE_SCALE,
  RING_CONTAINMENT,
  ringContainment,
  shiftCellBox,
  shiftCellRing,
  toCellRing,
  type CellRing,
} from './geometry/index';
import { ringCoordinates } from './geometry/ring-flaws';
import type { RingContainment } from './geometry/ring-relation';
import { stringTupleKey, type RingId } from './ids';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  isTopLevelRing,
  RING_KIND,
  type HoleRing,
  type Ring,
  type Shape,
  type TerritoryRing,
} from './ring';
import type { VertexStore } from './vertex';
import { isReadableRing, worldRingContainment, worldRingOf, worldRingsOverlap, type WorldRing } from './world-ring/world-ring';

function indexById(shape: Shape): ReadonlyMap<RingId, Ring> {
  const byId = new Map<RingId, Ring>();
  for (const ring of shape.rings) {
    byId.set(ring.id, ring);
  }
  return byId;
}

function parentIdOf(ring: Ring): RingId | undefined {
  switch (ring.kind) {
    case RING_KIND.Territory:
      return ring.parentRingId;
    case RING_KIND.Hole:
      return ring.parentRingId;
    default:
      return assertNever(ring);
  }
}

/** 輪 `ringId` の直接の子。`shape` の輪の並び順。 */
export function childrenOf(shape: Shape, ringId: RingId): readonly Ring[] {
  return shape.rings.filter((r) => parentIdOf(r) === ringId);
}

export const RING_VIOLATION = {
  /** 最上位の輪が穴。 */
  HoleAtTopLevel: 'hole-at-top-level',
  /** 領土の親が、穴でない。 */
  TerritoryParentNotHole: 'territory-parent-not-hole',
  /** 穴の親が、領土でない。 */
  HoleParentNotTerritory: 'hole-parent-not-territory',
  /** 親の id が、形の中に無い。 */
  DanglingParent: 'dangling-parent',
  /** 親子が輪になっている。 */
  CyclicParent: 'cyclic-parent',
  /** 穴が、親の領土に収まっていない。 */
  HoleNotContained: 'hole-not-contained',
  /** 穴が、親の領土の輪郭と交わる。 */
  HoleCrossesParent: 'hole-crosses-parent',
  /** 穴の中の領土（飛び地）が、親の穴に収まっていない。 */
  NestedTerritoryNotContained: 'nested-territory-not-contained',
  /** 穴の中の領土（飛び地）が、親の穴の輪郭と交わる。 */
  NestedTerritoryCrossesParent: 'nested-territory-crosses-parent',
  /** 同じ親を持つ輪どうしが重なる。 */
  SiblingsOverlap: 'siblings-overlap',
  /** 最上位の領土どうしが重なる。 */
  EnclavesOverlap: 'enclaves-overlap',
} as const;

export type RingViolationKind = (typeof RING_VIOLATION)[keyof typeof RING_VIOLATION];

/** 見つかった違反 1 つ。描いている途中の表示と、確定の前の検査の両方で使う。 */
export interface RingViolation {
  readonly kind: RingViolationKind;
  /** 違反のある輪。 */
  readonly ringId: RingId;
  /** 関わるもう 1 つの輪（親・兄弟・ほかの飛び地）。 */
  readonly relatedRingId?: RingId;
}

export interface RingValidationResult {
  readonly valid: boolean;
  readonly violations: readonly RingViolation[];
}

function result(violations: readonly RingViolation[]): RingValidationResult {
  return { valid: violations.length === 0, violations };
}

function violation(
  kind: RingViolationKind,
  ringId: RingId,
  relatedRingId?: RingId,
): RingViolation {
  return relatedRingId === undefined
    ? { kind, ringId }
    : { kind, ringId, relatedRingId };
}

/** 形全体の、領土と穴の並びを検査する（先頭の 1）。違反をすべて返す。 */
export function validateAlternation(shape: Shape): RingValidationResult {
  const byId = indexById(shape);
  const violations: RingViolation[] = [];

  for (const ring of shape.rings) {
    const parentId = parentIdOf(ring);

    if (parentId === undefined) {
      if (ring.kind === RING_KIND.Hole) {
        violations.push(violation(RING_VIOLATION.HoleAtTopLevel, ring.id));
      }
      continue;
    }

    const parent = byId.get(parentId);
    if (parent === undefined) {
      violations.push(violation(RING_VIOLATION.DanglingParent, ring.id, parentId));
      continue;
    }

    if (hasCycle(byId, ring.id)) {
      violations.push(violation(RING_VIOLATION.CyclicParent, ring.id));
      continue;
    }

    switch (ring.kind) {
      case RING_KIND.Territory:
        if (parent.kind !== RING_KIND.Hole) {
          violations.push(
            violation(RING_VIOLATION.TerritoryParentNotHole, ring.id, parent.id),
          );
        }
        break;
      case RING_KIND.Hole:
        if (parent.kind !== RING_KIND.Territory) {
          violations.push(
            violation(RING_VIOLATION.HoleParentNotTerritory, ring.id, parent.id),
          );
        }
        break;
      default:
        return assertNever(ring);
    }
  }

  return result(violations);
}

function hasCycle(byId: ReadonlyMap<RingId, Ring>, ringId: RingId): boolean {
  const seen = new Set<RingId>();
  let current = byId.get(ringId);
  while (current !== undefined) {
    if (seen.has(current.id)) return true;
    seen.add(current.id);
    const parentId = parentIdOf(current);
    if (parentId === undefined) return false;
    current = byId.get(parentId);
  }
  return false;
}

/**
 * 輪の頂点を、目盛りの整数の座標にする。見つからない頂点があれば undefined。
 *
 * ±180 度の境をまたぐ輪は、先に連続した経度へ直す。そのままでは、179 度から -179 度への辺が、
 * 358 度の辺に見える。
 *
 * 直すのは輪ごとで、2 つの輪が経度で 1 周ずれることがある。比べる前に {@link alignRingTo} で
 * 揃える。
 */
function resolveRing(store: VertexStore, ring: Ring): CellRing | undefined {
  const representative = ringCoordinates(ring.vertexIds, store);
  if (representative === undefined) return undefined;
  return toCellRing(unwrapRing(representative));
}

/**
 * `ring` を、`reference` に近い経度へ、1 周の倍数だけずらす。
 *
 * 幅が 180 度を超える輪どうしは、揃えた後も、1 周ずれた位置で重なることがある。
 * 兄弟の輪を比べるときは、両隣の周でも比べる（{@link PAIR_TURNS}）。
 */
function alignRingTo(reference: CellRing, ring: CellRing): CellRing {
  if (ring.cells.length === 0 || reference.cells.length === 0) return ring;
  // 経度の範囲の中央で揃える。頂点の平均で揃えると、頂点の多い側へ偏り、幅の広い外周の中の穴を、
  // 外にあると誤判定してしまう。
  const refAnchor = ringLonExtentCenter(reference.cells) / QUANTIZE_SCALE;
  const anchor = ringLonExtentCenter(ring.cells) / QUANTIZE_SCALE;
  const turns = Math.round((anchorLonToRef(anchor, refAnchor) - anchor) / LONGITUDE_PERIOD);
  return shiftCellRing(ring, turns * TURN_CELLS);
}

/** 経度 1 周の目盛りの数。 */
const TURN_CELLS = LONGITUDE_PERIOD * QUANTIZE_SCALE;

/** 輪を座標に直す関数。同じ輪は、2 度目から覚えた答えを返す。 */
type RingResolver = (ring: Ring) => CellRing | undefined;

function createRingResolver(store: VertexStore): RingResolver {
  const resolved = new Map<Ring, CellRing | undefined>();
  return (ring) => {
    if (!resolved.has(ring)) resolved.set(ring, resolveRing(store, ring));
    return resolved.get(ring);
  };
}

/**
 * 2 つの輪を座標に直し、2 つ目を 1 つ目の経度に揃える。どちらかの頂点が見つからなければ
 * undefined。
 */
function resolveAlignedPair(
  resolve: RingResolver,
  reference: Ring,
  other: Ring,
): readonly [CellRing, CellRing] | undefined {
  const refCells = resolve(reference);
  const otherCells = resolve(other);
  if (refCells === undefined || otherCells === undefined) return undefined;
  return [refCells, alignRingTo(refCells, otherCells)];
}

const isCircling = (ring: Ring): boolean => ring.circlingSide !== undefined;

/** 輪を、球の上で比べる輪郭に 1 度だけ直す。頂点の引けない輪なら undefined。 */
type WorldRingResolver = (ring: Ring) => WorldRing | undefined;

function createWorldRingResolver(store: VertexStore): WorldRingResolver {
  const resolved = new Map<Ring, WorldRing | undefined>();
  return (ring) => {
    if (!resolved.has(ring)) {
      const points = ringCoordinates(ring.vertexIds, store);
      resolved.set(ring, points === undefined ? undefined : worldRingOf(ring, points));
    }
    return resolved.get(ring);
  };
}

/**
 * `child` が `parent` に収まるか。頂点の見つからない輪は undefined。
 *
 * 記録と違って一周していない領土は、壊れた輪として `persistence/consistency.ts` の
 * `detectTerritoryRingNotices` が知らせるので、比べない。穴にはその知らせが無いので、
 * 親に収まらない穴として返す。
 */
function containmentIn(
  parent: Ring,
  child: Ring,
  worldRingIn: WorldRingResolver,
  resolve: RingResolver,
): RingContainment | undefined {
  if (isCircling(parent) || isCircling(child)) {
    const [outer, inner] = [worldRingIn(parent), worldRingIn(child)];
    if (outer === undefined || inner === undefined) return undefined;
    if (isCircling(parent) && !isReadableRing(outer)) return undefined;
    if (isCircling(child) && !isReadableRing(inner) && child.kind === RING_KIND.Territory) return undefined;
    return isReadableRing(outer) && isReadableRing(inner) ? worldRingContainment(outer, inner) : RING_CONTAINMENT.Outside;
  }
  const pair = resolveAlignedPair(resolve, parent, child);
  return pair === undefined ? undefined : ringContainment(...pair);
}

/**
 * {@link validateGeometry} の選択肢。`exhaustive` と `overlapKernelCounter` は、
 * テストと計測だけが使う。
 */
export interface RingGeometryOptions {
  /**
   * 真なら、囲む四角での絞り込みをやめる。絞り込んでも結果が変わらないことを、テストで比べるのに
   * 使う。
   */
  readonly exhaustive?: boolean;
  /**
   * 重なりを実際に計算した回数を数える。1 組は 3 つの位置で比べるので（{@link PAIR_TURNS}）、
   * 最大 3 回。
   */
  readonly overlapKernelCounter?: { count: number };
  /**
   * 渡すと、この中の輪と、それ以外の輪の組だけを調べる。描いている途中の輪を試すのに使う
   * （`ring-edit/live-check.ts`）。
   */
  readonly only?: ReadonlySet<RingId>;
}

/**
 * 形全体の、輪の収まりと重なりを検査する（先頭の 2）。頂点の見つからない輪は飛ばす。
 *
 * 兄弟の輪は、囲む四角が離れていれば計算を省く。飛び地や穴の多い海岸線でも、
 * 時間が掛からないようにするため。
 */
export function validateGeometry(
  shape: Shape,
  store: VertexStore,
  options?: RingGeometryOptions,
): RingValidationResult {
  const byId = indexById(shape);
  const violations: RingViolation[] = [];
  const applyBboxReject = options?.exhaustive !== true;
  const only = options?.only;
  const resolve = createRingResolver(store);
  const worldRingIn = createWorldRingResolver(store);

  // 親を持つすべての輪を調べる。穴の中の飛び地も、親の穴に収まる必要がある。兄弟どうしの
  // 検査だけでは、穴からはみ出した 1 つだけの飛び地を見つけられない。
  for (const ring of shape.rings) {
    const parentId = parentIdOf(ring);
    if (parentId === undefined) continue;
    if (only !== undefined && only.has(ring.id) === only.has(parentId)) continue;
    const parent = byId.get(parentId);
    if (parent === undefined) continue;
    // 親と同じ種類の輪は、{@link validateAlternation} が違反として返すので、ここでは調べない。
    if (parent.kind === ring.kind) continue;
    const containment = containmentIn(parent, ring, worldRingIn, resolve);
    if (containment === undefined || containment === RING_CONTAINMENT.Within) continue;
    const kinds =
      ring.kind === RING_KIND.Hole
        ? ([RING_VIOLATION.HoleCrossesParent, RING_VIOLATION.HoleNotContained] as const)
        : ([
            RING_VIOLATION.NestedTerritoryCrossesParent,
            RING_VIOLATION.NestedTerritoryNotContained,
          ] as const);
    violations.push(violation(containment === RING_CONTAINMENT.Crosses ? kinds[0] : kinds[1], ring.id, parent.id));
  }

  const groups = groupBySharedParent(shape);
  for (const group of groups) {
    checkGroupPairsNonOverlap(group, worldRingIn, resolve, violations, applyBboxReject, options?.overlapKernelCounter, only);
  }

  return result(violations);
}

/** 輪を、親が同じものどうしに分ける。最初の組は、いつも最上位の輪（無ければ空）。 */
function groupBySharedParent(shape: Shape): readonly (readonly Ring[])[] {
  const topLevel: Ring[] = [];
  const byParent = new Map<RingId, Ring[]>();
  for (const ring of shape.rings) {
    const parentId = parentIdOf(ring);
    if (parentId === undefined) {
      topLevel.push(ring);
      continue;
    }
    const bucket = byParent.get(parentId);
    if (bucket === undefined) byParent.set(parentId, [ring]);
    else bucket.push(ring);
  }
  return [topLevel, ...byParent.values()];
}

/**
 * 組の中の、すべての 2 つの輪の重なりを調べる。最上位どうしは EnclavesOverlap、ほかは
 * SiblingsOverlap。1 組につき 1 件まで。
 *
 * 囲む四角が離れていれば、重なりを計算しない。`applyBboxReject` が偽なら、必ず計算する。
 */
function checkGroupPairsNonOverlap(
  group: readonly Ring[],
  worldRingIn: WorldRingResolver,
  resolve: RingResolver,
  out: RingViolation[],
  applyBboxReject: boolean,
  overlapKernelCounter?: { count: number },
  only?: ReadonlySet<RingId>,
): void {
  for (let i = 0; i < group.length; i += 1) {
    const ri = group[i];
    if (ri === undefined) continue;
    const topLevelI = isTopLevelRing(ri);
    for (let j = i + 1; j < group.length; j += 1) {
      const rj = group[j];
      if (rj === undefined) continue;
      if (only !== undefined && only.has(ri.id) === only.has(rj.id)) continue;
      if (isCircling(ri) || isCircling(rj)) {
        const [wi, wj] = [worldRingIn(ri), worldRingIn(rj)];
        if (wi === undefined || wj === undefined || !isReadableRing(wi) || !isReadableRing(wj)) continue;
        if (worldRingsOverlap(wi, wj)) {
          out.push(violation(topLevelI ? RING_VIOLATION.EnclavesOverlap : RING_VIOLATION.SiblingsOverlap, ri.id, rj.id));
        }
        continue;
      }
      const pair = resolveAlignedPair(resolve, ri, rj);
      if (pair === undefined) continue;
      const [ci, cj] = pair;
      for (const turns of PAIR_TURNS) {
        const shift = turns * TURN_CELLS;
        if (applyBboxReject && ci.box !== undefined && cj.box !== undefined && !cellBoxesTouch(ci.box, shiftCellBox(cj.box, shift))) {
          continue;
        }
        if (overlapKernelCounter !== undefined) overlapKernelCounter.count += 1;
        if (!landsOverlap([ci], [shiftCellRing(cj, shift)])) continue;
        const kind = topLevelI
          ? RING_VIOLATION.EnclavesOverlap
          : RING_VIOLATION.SiblingsOverlap;
        out.push(violation(kind, ri.id, rj.id));
        break;
      }
    }
  }
}

/**
 * 2 つ目の輪を、経度で何周ずらして比べるか。揃えるだけでは、幅が 180 度を超える輪の重なりが、
 * 1 周ずれた位置に残ることがある。輪の幅は 1 周以下で、中央の差は半周以内なので、両隣の
 * 1 周ずつで足りる。
 */
const PAIR_TURNS: readonly number[] = [0, -1, 1];

/** 先頭の 1 と 2 の検査を、まとめて行う。 */
export function validateRingHierarchy(
  shape: Shape,
  store: VertexStore,
): RingValidationResult {
  const structural = validateAlternation(shape);
  const geometric = validateGeometry(shape, store);
  return result([...structural.violations, ...geometric.violations]);
}

/** 相手の環との関係が対称な（どちらの環の名で記録されてもよい）違反。 */
function isSymmetric(kind: RingViolation['kind']): boolean {
  return kind === RING_VIOLATION.SiblingsOverlap || kind === RING_VIOLATION.EnclavesOverlap;
}

/**
 * 違反 1 件のキー（種類・輪・相手の輪）。「A が B と重なる」と「B が A と重なる」は同じ
 * キーにする。
 */
export function violationKey(v: RingViolation): string {
  // 輪の ID は任意の文字列なので、区切りでつなぐと別の組が同じキーになりうる。相手の輪が無い
  // 場合と、空文字の ID も区別する。
  const related = v.relatedRingId === undefined ? null : String(v.relatedRingId);
  if (isSymmetric(v.kind) && related !== null) {
    const [x, y] = [String(v.ringId), related].sort();
    return stringTupleKey([v.kind, x!, y!]);
  }
  return stringTupleKey([v.kind, String(v.ringId), related]);
}

/**
 * 「親の外へ出る」違反の 2 つの種類（はみ出す・完全に外）を 1 つにまとめる表。種類まで比べると、
 * 外へ出ていた穴を 1 頂点ずつ戻す途中（完全に外 → はみ出す）が新しい違反になってしまう。
 */
const OUTSIDE_PARENT_KIND: Partial<Record<RingViolation['kind'], string>> = {
  [RING_VIOLATION.HoleCrossesParent]: 'hole-outside-parent',
  [RING_VIOLATION.HoleNotContained]: 'hole-outside-parent',
  [RING_VIOLATION.NestedTerritoryCrossesParent]: 'nested-territory-outside-parent',
  [RING_VIOLATION.NestedTerritoryNotContained]: 'nested-territory-outside-parent',
};

/** 「完全に外」の種類。はみ出す → 完全に外 は悪化なので、新しい違反とする。 */
const FULLY_OUTSIDE_KINDS: ReadonlySet<RingViolation['kind']> = new Set([
  RING_VIOLATION.HoleNotContained,
  RING_VIOLATION.NestedTerritoryNotContained,
]);

/** {@link violationKey} と同じだが、「親の外へ出る」の 2 種類を 1 つにまとめる。 */
export function looseViolationKey(v: RingViolation): string {
  const merged = OUTSIDE_PARENT_KIND[v.kind];
  return merged === undefined
    ? violationKey(v)
    : stringTupleKey([merged, String(v.ringId), v.relatedRingId === undefined ? null : String(v.relatedRingId)]);
}

/** 編集の前の違反の鍵（そのままの鍵と、ゆるい鍵）。 */
export interface PriorViolationKeys {
  readonly exact: ReadonlySet<string>;
  readonly loose: ReadonlySet<string>;
}

/**
 * 編集の後の違反が、新しくできたものか。
 *
 * - 前と同じキーがあれば、新しくない。
 * - 「親の外へ出る」違反が同じ組で前にもあれば、はみ出す → 完全に外 だけを新しいとする。
 * - ほかは新しい。
 */
export function isNewViolation(v: RingViolation, prior: PriorViolationKeys): boolean {
  if (!prior.loose.has(looseViolationKey(v))) return true;
  if (prior.exact.has(violationKey(v))) return false;
  return FULLY_OUTSIDE_KINDS.has(v.kind);
}

/** 編集の前の輪が持っていた違反の鍵（無ければ空＝壊れていなかった）。 */
export function violationKeysBefore(shape: Shape | undefined, store: VertexStore | undefined): PriorViolationKeys {
  const prior = shape === undefined || store === undefined ? [] : validateRingHierarchy(shape, store).violations;
  return {
    exact: new Set(prior.map(violationKey)),
    loose: new Set(prior.map(looseViolationKey)),
  };
}

/** 編集前になかった違反だけを、元の検査の順序で返す。 */
export function introducedRingViolations(violations: readonly RingViolation[], prior: PriorViolationKeys): RingViolation[] {
  return violations.filter((v) => isNewViolation(v, prior));
}

/**
 * 輪を消し、残った輪の親子をつなぎ直した形を返す。
 *
 * - 穴を消すと、中の飛び地は、埋まった領土に吸収されて無くなる。飛び地の穴は、消した穴の親の
 *   領土の穴になる。
 * - 領土を消すと、その穴も無くなる。穴の中の領土は、消した領土の親の下（親が無ければ最上位）に
 *   移る。
 *
 * 輪 `targetId` が無ければ、そのまま返す。
 */
export function deleteRingAndReorganize(shape: Shape, targetId: RingId): Shape {
  const byId = indexById(shape);
  const target = byId.get(targetId);
  if (target === undefined) return shape;

  switch (target.kind) {
    case RING_KIND.Hole:
      return sanitizeForest(deleteHole(shape, target));
    case RING_KIND.Territory:
      return sanitizeForest(deleteTerritory(shape, target));
    default:
      return assertNever(target);
  }
}

/**
 * つなぎ直した後に、親の参照が壊れた輪を最上位の領土にする。元の形が壊れていて、消した輪と関係の
 * 無い所に、存在しない親への参照や、循環する親子関係が残っていることがある。正しい形は変えない。
 */
function sanitizeForest(shape: Shape): Shape {
  const byId = indexById(shape);

  const parentInvalid = (ring: Ring): boolean => {
    const parentId = parentIdOf(ring);
    if (parentId === undefined) return false;
    if (!byId.has(parentId)) return true;
    return hasCycle(byId, ring.id);
  };

  if (!shape.rings.some(parentInvalid)) return shape;

  const out: Ring[] = shape.rings.map((ring) =>
    parentInvalid(ring)
      ?
        createTerritoryRing(ring.id, ring.vertexIds, undefined, ring.circlingSide)
      : ring,
  );
  return createShape(out);
}

/**
 * 穴を消す。直接の子（飛び地）は削除し、その子（穴）を、消した穴の親の領土へ移す。親の領土が無い
 * 壊れた形では、移す穴を最上位の領土にする。
 */
function deleteHole(shape: Shape, hole: HoleRing): Shape {
  const parentId = hole.parentRingId;
  // 自分自身を親とする壊れた穴では、親が無いものとする。消した輪に、子をつないでしまう。
  const parentExists = parentId !== hole.id && shape.rings.some((r) => r.id === parentId);
  const liftTarget = parentExists ? parentId : undefined;

  const removedChildren = new Set<RingId>();
  for (const ring of shape.rings) {
    if (parentIdOf(ring) === hole.id) {
      removedChildren.add(ring.id);
    }
  }

  const out: Ring[] = [];
  for (const ring of shape.rings) {
    if (ring.id === hole.id) continue;
    if (parentIdOf(ring) === hole.id) continue;

    const ringParentId = parentIdOf(ring);
    if (ringParentId !== undefined && removedChildren.has(ringParentId)) {
      out.push(liftChildOfAbsorbedEnclave(ring, liftTarget));
      continue;
    }

    out.push(ring);
  }
  return createShape(out);
}

/** 消した穴の孫を、`liftTarget`（消した穴の親の領土）へ移す。無ければ、穴は最上位の領土にする。 */
function liftChildOfAbsorbedEnclave(ring: Ring, liftTarget: RingId | undefined): Ring {
  switch (ring.kind) {
    case RING_KIND.Hole:
      return liftTarget === undefined
        ?
          createTerritoryRing(ring.id, ring.vertexIds, undefined, ring.circlingSide)
        : createHoleRing(ring.id, ring.vertexIds, liftTarget, ring.circlingSide);
    case RING_KIND.Territory:
      return createTerritoryRing(ring.id, ring.vertexIds, liftTarget, ring.circlingSide);
    default:
      return assertNever(ring);
  }
}

/**
 * 領土を消す。直接の子（穴）も削除し、その子（領土）を、消した領土の親へ移す。壊れた形で、領土の
 * 直接の子に領土があれば、それも同じ親へ移す。
 */
function deleteTerritory(shape: Shape, territory: TerritoryRing): Shape {
  const grandParentId = territory.parentRingId;
  // 自分自身を親とする壊れた領土では、親が無いものとする。
  const grandParentExists =
    grandParentId !== undefined &&
    grandParentId !== territory.id &&
    shape.rings.some((r) => r.id === grandParentId);
  const liftTarget = grandParentExists ? grandParentId : undefined;

  const holesUnderTarget = new Set<RingId>();
  for (const ring of shape.rings) {
    if (ring.kind === RING_KIND.Hole && ring.parentRingId === territory.id) {
      holesUnderTarget.add(ring.id);
    }
  }

  const out: Ring[] = [];
  for (const ring of shape.rings) {
    if (ring.id === territory.id) continue;
    if (ring.kind === RING_KIND.Hole && ring.parentRingId === territory.id) {
      continue;
    }

    const parentId = parentIdOf(ring);

    if (parentId !== undefined && holesUnderTarget.has(parentId)) {
      out.push(liftGrandChild(ring, liftTarget));
      continue;
    }

    if (ring.kind === RING_KIND.Territory && ring.parentRingId === territory.id) {
      out.push(liftGrandChild(ring, liftTarget));
      continue;
    }

    out.push(ring);
  }
  return createShape(out);
}

/**
 * 消した領土の孫を、`liftTarget`（穴。無ければ最上位）へ移す。壊れた形で、孫が穴なら、
 * 穴の下に穴を置けないので領土にする。
 */
function liftGrandChild(ring: Ring, liftTarget: RingId | undefined): Ring {
  switch (ring.kind) {
    case RING_KIND.Territory:
      return createTerritoryRing(ring.id, ring.vertexIds, liftTarget, ring.circlingSide);
    case RING_KIND.Hole:
      return createTerritoryRing(ring.id, ring.vertexIds, liftTarget, ring.circlingSide);
    default:
      return assertNever(ring);
  }
}
