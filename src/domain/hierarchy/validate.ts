// 所属と集約地物の検査。確定の前と読み込みのときに使う。違反の種類と地物を返し、文は呼び出し側が
// 作る。種別ラベルは見ない。

import type { Feature } from '../feature';
import { commonLonFrame, placeInLonFrame } from '../geo/index';
import { isOk, settledUnion } from '../geometry/boolean-ops';
import type { GeoMultiPolygon } from '../geometry/types';
import type { FeatureId } from '../ids';
import type { VertexStore } from '../vertex';
import type { PresentFeatureIds } from './effective-parent';
import { buildForest, directChildIds, walkToRoot, type Forest } from './forest';
import {
  mergePairwise,
  resolveFeatureArea,
  resolveOwnLeafArea,
  type ShapeResolution,
  SHAPE_RESOLUTION_FAILURE,
} from './resolve-shape';
import { createValidationUnionMemo, mergePlacedAreasWithMemo, type ValidationUnionMemo } from './validation-union-memo';

export const HIERARCHY_VIOLATION = {
  /** 最上位の印と、所属の有無が食い違う。 */
  TopLevelMismatch: 'top-level-mismatch',
  /** 所属が輪になっている。 */
  Cycle: 'cycle',
  /** `parentId` の指す地物が無い。 */
  DanglingParent: 'dangling-parent',
  /** 集約地物に、下位領域が 1 つも無い（{@link checkAggregateChildCounts}）。 */
  AggregateShapeMismatch: 'aggregate-shape-mismatch',
  /** 集約地物の形を求められない。 */
  ShapeUnresolved: 'shape-unresolved',
  /** 同じ id の地物が 2 つ以上ある。 */
  DuplicateId: 'duplicate-id',
} as const;

export type HierarchyViolationKind =
  (typeof HIERARCHY_VIOLATION)[keyof typeof HIERARCHY_VIOLATION];

export interface HierarchyViolation {
  readonly kind: HierarchyViolationKind;
  /** 違反に関わる地物。 */
  readonly featureIds: readonly FeatureId[];
}

export interface HierarchyValidation {
  readonly ok: boolean;
  readonly violations: readonly HierarchyViolation[];
}

/** ファイルに書かれていた最上位の印。無い地物は、所属から決まるとみなす。 */
export type TopLevelFlags = ReadonlyMap<FeatureId, boolean>;

export const NO_EXPLICIT_FLAGS: TopLevelFlags = new Map<FeatureId, boolean>();

/**
 * 最上位の印と所属の有無が食い違う地物を見つける。指す地物が無い所属は、無いとみなす（それ自体は
 * {@link checkDanglingParents} が言う）。
 */
export function checkTopLevelEquivalence(
  forest: Forest,
  flags: TopLevelFlags,
): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  for (const id of forest.orderedIds) {
    const flag = flags.get(id);
    if (flag === undefined) continue;
    const f = forest.byId.get(id);
    const hasParent = f?.parentId !== undefined && forest.byId.has(f.parentId);
    if (flag !== !hasParent) {
      out.push({ kind: HIERARCHY_VIOLATION.TopLevelMismatch, featureIds: [id] });
    }
  }
  return out;
}

/** 所属が輪になった地物を見つける。同じ輪は 1 回だけ返す。 */
export function checkCycles(forest: Forest): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  const reported = new Set<string>();
  // 最上位までたどれると分かった地物。そこに着けば、先を調べなくてよい。
  const acyclic = new Set<FeatureId>();
  for (const id of forest.orderedIds) {
    if (acyclic.has(id)) continue;
    const walk = walkToRoot(forest, id);
    if (!walk.cyclic) {
      for (const node of walk.chain) acyclic.add(node);
      continue;
    }
    // id には `|` も入りうるので、つなぐだけでは別の輪が同じキーになる。
    const key = JSON.stringify([...walk.cycle].sort());
    if (reported.has(key)) continue;
    reported.add(key);
    out.push({ kind: HIERARCHY_VIOLATION.Cycle, featureIds: walk.cycle });
  }
  return out;
}

/** 同じ id の地物を見つける。索引では 1 つになってしまうので、元の並びで調べる。 */
export function checkDuplicateIds(features: readonly Feature[]): HierarchyViolation[] {
  const seen = new Set<FeatureId>();
  const reported = new Set<FeatureId>();
  const out: HierarchyViolation[] = [];
  for (const f of features) {
    if (seen.has(f.id)) {
      if (!reported.has(f.id)) {
        reported.add(f.id);
        out.push({ kind: HIERARCHY_VIOLATION.DuplicateId, featureIds: [f.id] });
      }
    } else {
      seen.add(f.id);
    }
  }
  return out;
}

/**
 * `parentId` の指す地物が無い所属を見つける。上位領域が、その年に存在しなくても、どこかの年に
 * 存在するなら違反ではない（最上位とみなす）。どこかの年に存在するかは `presentInSomeYear` で
 * 渡す。渡さなければ、その年に無いものを全部返す。
 */
export function checkDanglingParents(
  forest: Forest,
  presentInSomeYear?: PresentFeatureIds,
): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  for (const id of forest.orderedIds) {
    const f = forest.byId.get(id);
    const parentId = f?.parentId;
    if (parentId !== undefined && !forest.byId.has(parentId) && presentInSomeYear?.has(parentId) !== true) {
      out.push({ kind: HIERARCHY_VIOLATION.DanglingParent, featureIds: [id] });
    }
  }
  return out;
}

/**
 * 集約地物の形を求められるかを確かめる。下位領域の形が分からないか、合わせる計算ができなければ
 * 違反とする。
 *
 * 下位領域を合わせた形の中の穴は、違反にしない。ほかの国の土地か、誰も居ない所で、
 * 正しい記録である。
 *
 * 全部の下位領域を同じ経度の範囲にそろえてから合わせる。下位領域の無い集約地物は
 * {@link checkAggregateChildCounts}、輪になった地物は {@link checkCycles} が見る。
 *
 * `memo` を渡すと、下位領域の形が前と同じ集約地物は、前の判定を返す
 * （{@link createAggregateShapeMemo}）。
 */
export function checkAggregateShapes(
  forest: Forest,
  store: VertexStore,
  memo?: AggregateShapeMemo,
): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  // 求めた形を、1 回の検査の間だけ覚える。覚えないと、上位領域ごとに下の階層を計算し直す。
  const areaCache = new Map<FeatureId, ShapeResolution>();
  const signatures = memo === undefined ? undefined : createSignatureReader(forest, store, memo);
  for (const id of forest.orderedIds) {
    const childIds = directChildIds(forest, id);
    if (childIds.length === 0) continue;
    if (walkToRoot(forest, id).cyclic) continue;

    let verdict: AggregateShapeVerdict;
    if (memo === undefined) {
      verdict = aggregateShapeVerdict(forest, store, id, childIds, areaCache);
    } else {
      const signature = signatures!.read(childIds);
      const remembered = memo.entries.get(id);
      if (remembered !== undefined && signatures!.same(remembered.signature, signature)) {
        verdict = remembered.verdict;
        memo.hits += 1;
      } else {
        // 入れ子の無い地図では、1 つ前のものとも比べる。A→B→A と戻ることがある。
        const older = signature.kind === 'flat' ? memo.previousFlat.get(id) : undefined;
        if (older !== undefined && signature.kind === 'flat' && sameValues(older.signature.values, signature.values)) {
          verdict = older.verdict;
          memo.hits += 1;
          memo.entries.set(id, older);
        } else {
          verdict = aggregateShapeVerdict(
            forest, store, id, childIds, areaCache,
            shouldRememberUnionParts(remembered?.signature, signature) ? memo.unions : undefined,
          );
          memo.entries.set(id, { signature, verdict });
        }
        rememberPreviousFlat(memo, id, signature.kind === 'flat' ? remembered : undefined);
      }
    }

    if (verdict === AGGREGATE_SHAPE_VERDICT.Unresolved) {
      out.push({ kind: HIERARCHY_VIOLATION.ShapeUnresolved, featureIds: [id] });
    }
  }
  signatures?.finish();
  return out;
}

const AGGREGATE_SHAPE_VERDICT = {
  /** 下位領域の和が作れた。 */
  Resolved: 'resolved',
  /** 下位領域の面が解決できないか、集合演算が途中の結果を弾いた。 */
  Unresolved: 'unresolved',
} as const;

type AggregateShapeVerdict = (typeof AGGREGATE_SHAPE_VERDICT)[keyof typeof AGGREGATE_SHAPE_VERDICT];

/** 集約地物 1 つの判定（下位領域の並びと、各下位領域の下の木の面だけから決まる）。 */
function aggregateShapeVerdict(
  forest: Forest,
  store: VertexStore,
  id: FeatureId,
  childIds: readonly FeatureId[],
  areaCache: Map<FeatureId, ShapeResolution>,
  unions?: ValidationUnionMemo,
): AggregateShapeVerdict {
  const childAreas = resolveChildAreas(forest, store, childIds, areaCache);
  // 世界を一周する輪を持つ下位領域は、平面の和では確かめられないだけで、データの破損ではない。
  if (childAreas === 'world-circling') return AGGREGATE_SHAPE_VERDICT.Resolved;
  if (childAreas === undefined) return AGGREGATE_SHAPE_VERDICT.Unresolved;
  const placed = placeInLonFrame(childAreas, commonLonFrame(childAreas));
  return unionAll(placed, id, unions) === undefined ? AGGREGATE_SHAPE_VERDICT.Unresolved : AGGREGATE_SHAPE_VERDICT.Resolved;
}

// 削除の判定（`deletion/eligibility.ts`）は、歴史の錨が始まる年ごとにこの検査を行う。年が違っても、
// ほとんどの集約地物は下位領域の形が同じなので、判定を使い回す。
//
// 比べるのは、下位領域の並びと、それぞれの形の座標である。地物ごとに自分の形と下位領域の記録を
// 持ち、同じものは共有する。上位領域ごとに座標を写すと、深い入れ子で座標が何重にもなる。

type OwnAreaSignature = readonly (number | string)[];

interface AreaNode {
  readonly own: OwnAreaSignature;
  readonly children: readonly AreaNode[];
}

type FlatAreaSignature = { readonly kind: 'flat'; readonly values: OwnAreaSignature };
type AreaSignature =
  | { readonly kind: 'tree'; readonly children: readonly AreaNode[] }
  | FlatAreaSignature;

type ShapeMemoEntry = { readonly signature: AreaSignature; readonly verdict: AggregateShapeVerdict };

/**
 * 初回や大きく違う年では、途中の結果を覚える手間が無駄になりやすい。前と同じものが 8 分の
 * 7 以上残るときだけ覚える。速さのための判断で、使い回せるかは別に確かめる。
 */
function shouldRememberUnionParts(before: AreaSignature | undefined, after: AreaSignature): boolean {
  if (before === undefined || before.kind !== after.kind) return false;
  const fewChanges = <T,>(a: readonly T[], b: readonly T[]): boolean => {
    if (a.length !== b.length) return false;
    const limit = Math.floor(a.length / 8);
    let changed = 0;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i] && ++changed > limit) return false;
    }
    return true;
  };
  return before.kind === 'flat' && after.kind === 'flat'
    ? fewChanges(before.values, after.values)
    : before.kind === 'tree' && after.kind === 'tree' && fewChanges(before.children, after.children);
}
type FlatShapeMemoEntry = { readonly signature: FlatAreaSignature; readonly verdict: AggregateShapeVerdict };

// 1 つ前のものを覚えておく量の上限。超えたら古いものを捨てる。
const MAX_PREVIOUS_FLAT_VALUES = 200_000;
const MAX_PREVIOUS_FLAT_ENTRIES = 4_096;

/** 呼び出しをまたいで集約地物の判定と、直近の各地物の面の控えを持つ。 */
export interface AggregateShapeMemo {
  /** 覚えから答えた回数（検査用）。 */
  hits: number;
  readonly entries: Map<FeatureId, ShapeMemoEntry>;
  readonly nodes: Map<FeatureId, AreaNode>;
  /** 各集約地物の、直近以外の平らな控えを高々1つ。古いものから入れ替える。 */
  readonly previousFlat: Map<FeatureId, FlatShapeMemoEntry>;
  previousFlatValues: number;
  /** 形全体が変わっても、同じ入力の途中の和は再利用できる。 */
  readonly unions: ValidationUnionMemo;
}

/** 空の覚えを作る。使い回したい呼び出しの組（1 回の削除の判定など）ごとに 1 つ作る。 */
export function createAggregateShapeMemo(): AggregateShapeMemo {
  return { hits: 0, entries: new Map(), nodes: new Map(), previousFlat: new Map(), previousFlatValues: 0, unions: createValidationUnionMemo() };
}

function forgetPreviousFlat(memo: AggregateShapeMemo, id: FeatureId): void {
  const prior = memo.previousFlat.get(id);
  if (prior === undefined) return;
  memo.previousFlatValues -= prior.signature.values.length;
  memo.previousFlat.delete(id);
}

function rememberPreviousFlat(memo: AggregateShapeMemo, id: FeatureId, entry: ShapeMemoEntry | undefined): void {
  forgetPreviousFlat(memo, id);
  if (entry?.signature.kind !== 'flat') return;
  const values = entry.signature.values.length;
  if (values > MAX_PREVIOUS_FLAT_VALUES) return;
  while (memo.previousFlatValues + values > MAX_PREVIOUS_FLAT_VALUES || memo.previousFlat.size >= MAX_PREVIOUS_FLAT_ENTRIES) {
    const oldest = memo.previousFlat.keys().next();
    if (oldest.done) break;
    forgetPreviousFlat(memo, oldest.value);
  }
  memo.previousFlat.set(id, { signature: entry.signature, verdict: entry.verdict });
  memo.previousFlatValues += values;
}

const SIGNATURE_MARK = {
  Missing: 'missing',
  Failed: 'failed',
  WorldCircling: 'world-circling',
  Revisit: 'revisit',
} as const;

/** 地物の自分の形を、比べられる値の列にして足す。 */
function appendOwnArea(out: (number | string)[], feature: Feature, store: VertexStore): void {
  const own = resolveOwnLeafArea(feature, store);
  if (own.status === 'failed') {
    out.push(
      own.reason.kind === SHAPE_RESOLUTION_FAILURE.WorldCircling ? SIGNATURE_MARK.WorldCircling : SIGNATURE_MARK.Failed,
    );
    return;
  }
  out.push(own.area.length);
  for (const piece of own.area) {
    out.push(piece.length);
    for (const ring of piece) {
      out.push(ring.length);
      for (const point of ring) out.push(point.lon, point.lat);
    }
  }
}

function sameValues(a: OwnAreaSignature, b: OwnAreaSignature): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** どの下位領域も上位領域を 1 つだけ持つか。違えば、記録を共有できない。 */
function hasTreeChildren(forest: Forest): boolean {
  const seen = new Set<FeatureId>();
  for (const [parent, children] of forest.childrenOf) {
    if (!forest.byId.has(parent)) return false;
    for (const child of children) {
      if (seen.has(child) || forest.byId.get(child)?.parentId !== parent) return false;
      seen.add(child);
    }
  }
  return true;
}

/** 下位領域の記録どうしを、値で比べる。結果は、1 回の検査の間だけ使い回す。 */
function createTreeComparison(): (a: readonly AreaNode[], b: readonly AreaNode[]) => boolean {
  const pairs = new Map<AreaNode, Map<AreaNode, boolean>>();
  const remember = (a: AreaNode, b: AreaNode, same: boolean): void => {
    let row = pairs.get(a);
    if (row === undefined) { row = new Map(); pairs.set(a, row); }
    row.set(b, same);
  };
  const sameNode = (a: AreaNode, b: AreaNode): boolean => {
    if (a === b) return true;
    const stack = [{ a, b, child: 0, entered: false }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      if (!frame.entered) {
        const prior = pairs.get(frame.a)?.get(frame.b);
        if (frame.a === frame.b || prior === true) { stack.pop(); continue; }
        if (prior === false || !sameValues(frame.a.own, frame.b.own) || frame.a.children.length !== frame.b.children.length) {
          // この組が違えば、この探索で待っている祖先の組もすべて違う。
          for (const ancestor of stack) remember(ancestor.a, ancestor.b, false);
          return false;
        }
        frame.entered = true;
      }
      if (frame.child === frame.a.children.length) {
        remember(frame.a, frame.b, true);
        stack.pop();
      } else {
        const i = frame.child++;
        stack.push({ a: frame.a.children[i]!, b: frame.b.children[i]!, child: 0, entered: false });
      }
    }
    return true;
  };
  return (a, b) => a.length === b.length && a.every((node, i) => sameNode(node, b[i]!));
}

function createSignatureReader(forest: Forest, store: VertexStore, memo: AggregateShapeMemo) {
  // 入れ子が無ければ、平らな記録で足りる。5,000 件が 1 つの集約地物の下にあるときに、余分な手間を
  // 増やさない。
  const nested = [...forest.childrenOf.values()].some((children) =>
    children.some((child) => directChildIds(forest, child).length > 0));
  const tree = nested && hasTreeChildren(forest);
  const current = new Map<FeatureId, AreaNode>();
  const sameChildren = createTreeComparison();
  // 輪になった地物は検査しないので、ここでは輪にならない。深い入れ子でも再帰せず、下から作る。
  const getNode = (id: FeatureId): AreaNode => {
    const stack: { id: FeatureId; expanded: boolean }[] = [{ id, expanded: false }];
    while (stack.length > 0) {
      const frame = stack.pop()!;
      if (current.has(frame.id)) continue;
      const children = directChildIds(forest, frame.id);
      if (!frame.expanded) {
        stack.push({ id: frame.id, expanded: true });
        for (let i = children.length - 1; i >= 0; i--) {
          if (!current.has(children[i]!)) stack.push({ id: children[i]!, expanded: false });
        }
        continue;
      }
      const own: (number | string)[] = [];
      const feature = forest.byId.get(frame.id);
      if (feature === undefined) own.push(SIGNATURE_MARK.Missing);
      else appendOwnArea(own, feature, store);
      const below = children.map((child) => current.get(child)!);
      const prior = memo.nodes.get(frame.id);
      const node = prior !== undefined && sameValues(own, prior.own) && sameChildren(below, prior.children)
        ? prior : { own, children: below };
      current.set(frame.id, node);
    }
    return current.get(id)!;
  };
  return {
    read(childIds: readonly FeatureId[]): AreaSignature {
      if (!tree) return { kind: 'flat', values: flatChildAreaSignature(forest, store, childIds) };
      return { kind: 'tree', children: childIds.map(getNode) };
    },
    same(a: AreaSignature, b: AreaSignature): boolean {
      if (a.kind === 'tree' && b.kind === 'tree') return sameChildren(a.children, b.children);
      return a.kind === 'flat' && b.kind === 'flat' && sameValues(a.values, b.values);
    },
    finish(): void {
      memo.nodes.clear();
      for (const [id, node] of current) memo.nodes.set(id, node);
    },
  };
}

/**
 * 下位領域の形を、入れ子にせず 1 つの列にする。入れ子の無い地図と、下位領域を共有できない地図で
 * 使う。
 */
function flatChildAreaSignature(
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): OwnAreaSignature {
  const out: (number | string)[] = [childIds.length];
  for (const childId of childIds) {
    const visited = new Set<FeatureId>([childId]);
    const stack: FeatureId[] = [childId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      const feature = forest.byId.get(id);
      if (feature === undefined) {
        out.push(SIGNATURE_MARK.Missing);
        continue;
      }
      appendOwnArea(out, feature, store);
      const below = directChildIds(forest, id);
      out.push(below.length);
      for (let i = below.length - 1; i >= 0; i -= 1) {
        const next = below[i]!;
        if (visited.has(next)) {
          out.push(SIGNATURE_MARK.Revisit, i);
          continue;
        }
        visited.add(next);
        stack.push(next);
      }
    }
  }
  return out;
}

/**
 * 直接の下位領域の形をすべて求める。1 つでも求められなければ undefined、理由が一周の輪だけなら
 * 'world-circling'。
 */
function resolveChildAreas(
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
  cache: Map<FeatureId, ShapeResolution>,
): GeoMultiPolygon[] | 'world-circling' | undefined {
  const areas: GeoMultiPolygon[] = [];
  let circling = false;
  for (const childId of childIds) {
    let childArea = cache.get(childId);
    if (childArea === undefined) {
      childArea = resolveFeatureArea(forest, store, childId);
      cache.set(childId, childArea);
    }
    if (childArea.status === 'failed') {
      if (childArea.reason.kind !== SHAPE_RESOLUTION_FAILURE.WorldCircling) return undefined;
      circling = true;
      continue;
    }
    areas.push(childArea.area);
  }
  return circling ? 'world-circling' : areas;
}

function unionInFrame(a: GeoMultiPolygon, b: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const merged = settledUnion(a, b);
  return isOk(merged) ? merged.result : undefined;
}

/**
 * 同じ範囲にそろえた面をすべて合わせる。合わせられなければ undefined。1 つだけのときも、
 * 空の面と合わせて形の検査に通す。1 つずつ足すと下位領域の数の 2 乗で重くなるので、
 * 2 つずつ組にする（{@link mergePairwise}）。
 */
function unionAll(areas: readonly GeoMultiPolygon[], id: FeatureId, memo?: ValidationUnionMemo): GeoMultiPolygon | undefined {
  const only = areas[0];
  if (only === undefined) return [];
  if (areas.length === 1) return unionInFrame([], only);
  return memo === undefined ? mergePairwise(areas, unionInFrame) : mergePlacedAreasWithMemo(areas, id, unionInFrame, memo);
}

export const AGGREGATE_CHILD_VERDICT = {
  /** 下位領域を持つ集約地物。 */
  Aggregate: 'aggregate',
  /**
   * 下位領域の無い集約地物。存在しない地物として先に除かれる（`existence.ts`）ので、検査に来れば
   * 違反である。
   */
  EmptyAggregate: 'empty-aggregate',
  /** 集約地物でない。 */
  NotAggregate: 'not-aggregate',
} as const;

export type AggregateChildVerdict =
  (typeof AGGREGATE_CHILD_VERDICT)[keyof typeof AGGREGATE_CHILD_VERDICT];

/** 集約地物に下位領域があるかを見る。 */
export function aggregateChildVerdict(forest: Forest, feature: Feature): AggregateChildVerdict {
  const childCount = directChildIds(forest, feature.id).length;
  if (childCount > 0) return AGGREGATE_CHILD_VERDICT.Aggregate;
  if (feature.kind === 'aggregate') return AGGREGATE_CHILD_VERDICT.EmptyAggregate;
  return AGGREGATE_CHILD_VERDICT.NotAggregate;
}

/** 下位領域の無い集約地物をすべて返す。 */
export function checkAggregateChildCounts(forest: Forest): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  for (const id of forest.orderedIds) {
    const f = forest.byId.get(id);
    if (f === undefined) continue;
    if (aggregateChildVerdict(forest, f) === AGGREGATE_CHILD_VERDICT.EmptyAggregate) {
      out.push({ kind: HIERARCHY_VIOLATION.AggregateShapeMismatch, featureIds: [id] });
    }
  }
  return out;
}

export interface ValidateOptions {
  /** ファイルに書かれていた最上位の印。省略すると調べない。 */
  readonly topLevelFlags?: TopLevelFlags;
  /** 頂点の表。省略すると、集約地物の形を調べない。 */
  readonly vertexStore?: VertexStore;
  /** 下位領域の無い集約地物を違反とするか（既定は真）。 */
  readonly flagEmptyAggregates?: boolean;
  /** 前の判定を使い回すもの（{@link createAggregateShapeMemo}）。 */
  readonly aggregateShapeMemo?: AggregateShapeMemo;
  /** この年に無くても、どこかの年に存在すると分かっている地物（{@link checkDanglingParents}）。 */
  readonly presentInSomeYear?: PresentFeatureIds;
}

/** すべての検査を行う。集約地物の形は、頂点の表を渡したときだけ調べる。 */
export function validateHierarchy(
  features: readonly Feature[],
  options: ValidateOptions = {},
): HierarchyValidation {
  const forest = buildForest(features);
  const flags = options.topLevelFlags ?? NO_EXPLICIT_FLAGS;
  const flagEmpty = options.flagEmptyAggregates ?? true;

  const violations: HierarchyViolation[] = [
    ...checkDuplicateIds(features),
    ...checkTopLevelEquivalence(forest, flags),
    ...checkCycles(forest),
    ...checkDanglingParents(forest, options.presentInSomeYear),
  ];
  if (flagEmpty) {
    violations.push(...checkAggregateChildCounts(forest));
  }
  if (options.vertexStore !== undefined) {
    violations.push(
      ...checkAggregateShapes(forest, options.vertexStore, options.aggregateShapeMemo),
    );
  }

  return { ok: violations.length === 0, violations };
}
