// U08 hierarchy invariant validation (FR-34 / FR-35 / FR-38 / FR-39, pure).
//
// Structured validation over a feature forest. Every check returns BOTH a
// machine-comparable result (violation kind + the feature ids involved) for
// tests AND enough detail for the caller to build a日本語 message — this unit
// does NOT generate UI strings (教訓5.26 / 技術方針5.5). The same service is the
// shared pre-commit / load-time consistency gate (FR-106, 教訓5.26).
//
// Checks:
//   1. TopLevelMismatch (FR-39 / FR-34): an EXPLICIT top-level flag must be
//      equivalent to "has no parent". U03 models top-level as the absence of a
//      parentId, so the in-memory model cannot drift; but persisted / external
//      data can carry a separate flag, and load-time validation must detect both
//      mismatch directions. The flag is supplied per feature; absent => derived
//      from the parent link (always consistent).
//   2. Cycle (教訓5.28): a parent chain that loops back on itself.
//   3. DanglingParent: a parentId that references no present feature.
//   4. 集約地物の形 (FR-35): 集約地物は形を持たず、形は直接の下位領域の和である。和が作れない
//      (下位領域の形が解決できない・集合演算が弾く) ときだけ ShapeUnresolved と言う。下位領域の和の
//      中の穴 (囲まれた外国の土地・最上位の面・誰も居ない所) は隙間と数えない (所有者の答え
//      2026-12-11 の問 6)。和の中の穴は、ほかの地物が埋めているか、誰も居ない所で、正しい記録である。
//   5. AggregateShapeMismatch: 下位領域が 1 つも居ない集約地物 ({@link checkAggregateChildCounts})。
//
// 種別ラベル (kindLabel, FR-40) is never consulted — proven by a regression test.

import { FEATURE_KIND, type Feature } from '../feature';
import {
  alignMultiPolygon,
  commonLonFrame,
  placeInLonFrame,
  referenceLonForMultiPolygon,
  replicateAcrossSeam,
} from '../geo/index';
import { difference, isOk, union } from '../geometry/boolean-ops';
import { isMultiPolygonEmpty, type GeoMultiPolygon } from '../geometry/types';
import type { FeatureId } from '../ids';
import type { VertexStore } from '../vertex';
import type { PresentFeatureIds } from './effective-parent';
import { buildForest, directChildIds, walkToRoot, type Forest } from './forest';
import {
  mergePairwise,
  resolveFeatureArea,
  resolveOwnLeafArea,
  type ShapeResolution,
} from './resolve-shape';

export const HIERARCHY_VIOLATION = {
  /** Explicit top-level flag disagrees with "has no parent" (FR-39). */
  TopLevelMismatch: 'top-level-mismatch',
  /** A parent chain forms a cycle (教訓5.28). */
  Cycle: 'cycle',
  /** A parentId references a feature not present in the set. */
  DanglingParent: 'dangling-parent',
  /** 集約地物と宣言された地物に、下位領域が 1 つも居ない（{@link checkAggregateChildCounts}）。 */
  AggregateShapeMismatch: 'aggregate-shape-mismatch',
  /**
   * An aggregate's DECLARED `childIds` set disagrees with the children derived
   * from the parent relation (directChildIds). The two are redundant encodings of
   * the SAME parent/child edge and MUST agree; when they drift the parentId-driven
   * resolve/hierarchy path and the childIds-driven deletion path operate on
   * different child sets (教訓5.30 単一真実源の破れ).
   */
  ChildParentMismatch: 'child-parent-mismatch',
  /** A shape could not be resolved (missing vertex/child, or union rejected). */
  ShapeUnresolved: 'shape-unresolved',
  /** Two or more features share the same FeatureId in the input set. */
  DuplicateId: 'duplicate-id',
} as const;

export type HierarchyViolationKind =
  (typeof HIERARCHY_VIOLATION)[keyof typeof HIERARCHY_VIOLATION];

export interface HierarchyViolation {
  readonly kind: HierarchyViolationKind;
  /** Feature ids involved in the violation (cycle members, the mismatched id…). */
  readonly featureIds: readonly FeatureId[];
}

export interface HierarchyValidation {
  readonly ok: boolean;
  readonly violations: readonly HierarchyViolation[];
}

/**
 * Optional per-feature EXPLICIT top-level flags, keyed by id. When a feature is
 * absent from this map its top-level status is derived from its parent link
 * (always consistent). Present entries let load-time validation detect a stored
 * flag that disagrees with the parent relation (FR-39, both directions).
 */
export type TopLevelFlags = ReadonlyMap<FeatureId, boolean>;

/** Empty flag map: every feature's top-level status is derived (no mismatch). */
export const NO_EXPLICIT_FLAGS: TopLevelFlags = new Map<FeatureId, boolean>();

// --- 1. top-level <=> no parent (FR-39 / FR-34) -----------------------------

/**
 * Detect features whose EXPLICIT top-level flag disagrees with whether they have
 * a (resolvable) parent. Both directions are violations:
 *   - flag = true  but has a parent  → "claims root yet nested",
 *   - flag = false but has no parent → "claims nested yet rootless".
 * A dangling parent link counts as "has no parent" for this check (the dangling
 * link is reported separately by {@link checkDanglingParents}).
 */
export function checkTopLevelEquivalence(
  forest: Forest,
  flags: TopLevelFlags,
): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  for (const id of forest.orderedIds) {
    const flag = flags.get(id);
    if (flag === undefined) continue; // derived: always consistent.
    const f = forest.byId.get(id);
    const hasParent = f?.parentId !== undefined && forest.byId.has(f.parentId);
    if (flag !== !hasParent) {
      out.push({ kind: HIERARCHY_VIOLATION.TopLevelMismatch, featureIds: [id] });
    }
  }
  return out;
}

// --- 2 + 3. cycles and dangling parents -------------------------------------

/**
 * Detect parent-chain cycles. Each distinct cycle is reported once (keyed by its
 * sorted member set) with all member ids. The walk is finite via a visited set
 * (教訓5.28) — even self-parenting and multi-node loops terminate.
 */
export function checkCycles(forest: Forest): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  const reported = new Set<string>();
  // Ids PROVEN acyclic (their chain reaches a root). Once known, any descendant
  // reaching such an id can stop immediately — so the shared upper chain of a
  // chain-shaped forest is walked once, not once per node (was O(n·depth)).
  const acyclic = new Set<FeatureId>();
  for (const id of forest.orderedIds) {
    if (acyclic.has(id)) continue;
    const walk = walkToRoot(forest, id);
    if (!walk.cyclic) {
      // The whole clean chain (id..root) is acyclic; cache every node on it.
      for (const node of walk.chain) acyclic.add(node);
      continue;
    }
    // Key by the sorted member SET. Use JSON.stringify (not join('|')) so the
    // encoding is unambiguous: a FeatureId is z.string().min(1) and may itself
    // contain a '|', so a join-delimited key collides across structurally-distinct
    // cycles (e.g. ['a','b|c'] and ['a|b','c'] both yield 'a|b|c'), suppressing the
    // second cycle. JSON.stringify preserves element boundaries, so distinct sets
    // always produce distinct keys.
    const key = JSON.stringify([...walk.cycle].sort());
    if (reported.has(key)) continue;
    reported.add(key);
    out.push({ kind: HIERARCHY_VIOLATION.Cycle, featureIds: walk.cycle });
  }
  return out;
}

/**
 * Detect FeatureIds that appear more than once in the raw input set. The forest
 * de-duplicates ids (last-write-wins) so it cannot see this on its own; the raw
 * feature list is the only place the collision is observable. Each duplicated id
 * is reported ONCE so a UI / repair can ask which copy to keep.
 */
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
 * 壊れた所属（`parentId` が指す地物が無い）を見つける。
 *
 * 断面に居ない上位領域を指す記録は、**その上位領域がどこかの年に存在するなら** 壊れた所属ではない。その年は
 * 読む側で最上位と読む（B191。所有者の答え 2026-12-10「上位領域が存在しない年は、読む側で最上位と読む」。読み方は
 * `effective-parent.ts`）。「どこかの年に存在する」は断面だけでは分からないので、呼び手が `presentInSomeYear` で
 * 渡す（読み込みの検査は全部の系列の錨、削除の判定は削除の前の全部の錨、所属変更の確定の前の検査は確定の前から
 * 書かれていた所属）。渡さなければ、断面に居ない上位領域を全部言う（断面だけを見る検査）。
 * この判定は、ここ 1 か所（教訓 §5.44）。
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

// --- 3b. declared childIds <=> parentId-derived children --------------------

/**
 * Detect aggregates whose DECLARED `childIds` set diverges from the set of
 * children derived from the parent relation (`directChildIds`, which the whole
 * U08 hierarchy — buildForest / resolveFeatureArea / depth — is built on).
 *
 * `childIds` (an aggregate field) and `parentId` (every feature's parent link)
 * are two redundant encodings of the SAME edge. The hierarchy / shape path reads
 * children from `parentId`; the U31 deletion path (referencesInAnchor parentRefs,
 * sweepFeature childIds) reads them from `childIds`. If they drift, the two paths
 * silently operate on different child sets, yet every other structural check
 * passes. This check closes that gap by requiring the two sets to be EQUAL (as
 * sets — order is not significant) for every aggregate.
 *
 * Both divergence directions are reported on the aggregate id:
 *   - a declared childId that does NOT parent back to the aggregate (or is absent
 *     from the set entirely) — a phantom / mis-parented declared child, and
 *   - a parentId-derived child that the aggregate does NOT declare — a child the
 *     deletion path would fail to sweep.
 * Duplicate declared childIds also count as a divergence (the declared multiset
 * cannot equal the de-duplicated derived set). Dangling declared childIds (no
 * such feature present) are a divergence too — they have no feature to parent
 * back. The aggregate id is reported once with every implicated child id.
 */
export function checkChildParentAgreement(forest: Forest): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  for (const id of forest.orderedIds) {
    const feature = forest.byId.get(id);
    if (feature === undefined || feature.kind !== FEATURE_KIND.Aggregate) continue;

    const derived = directChildIds(forest, id);
    const declared = feature.childIds;

    const derivedSet = new Set<FeatureId>(derived);
    // A declared id is BAD if it is duplicated, not present in the set, or its
    // feature does not actually point back to this aggregate via parentId.
    const seenDeclared = new Set<FeatureId>();
    const mismatched = new Set<FeatureId>();
    for (const childId of declared) {
      if (seenDeclared.has(childId)) {
        mismatched.add(childId); // duplicate declaration.
        continue;
      }
      seenDeclared.add(childId);
      if (!derivedSet.has(childId)) mismatched.add(childId);
    }
    // A derived child the aggregate failed to declare is equally a divergence.
    for (const childId of derived) {
      if (!seenDeclared.has(childId)) mismatched.add(childId);
    }

    if (mismatched.size > 0) {
      // Report implicated child ids in a deterministic order (declared first in
      // declaration order, then any derived-only ids in forest order).
      const ordered: FeatureId[] = [];
      const emitted = new Set<FeatureId>();
      for (const childId of declared) {
        if (mismatched.has(childId) && !emitted.has(childId)) {
          emitted.add(childId);
          ordered.push(childId);
        }
      }
      for (const childId of derived) {
        if (mismatched.has(childId) && !emitted.has(childId)) {
          emitted.add(childId);
          ordered.push(childId);
        }
      }
      out.push({
        kind: HIERARCHY_VIOLATION.ChildParentMismatch,
        featureIds: [id, ...ordered],
      });
    }
  }
  return out;
}

// --- 4. 集約地物の形 = 直接の下位領域の和 (FR-35) ----------------------------------

/**
 * 集約地物（結果の状態で直接の下位領域を 1 つ以上持つ地物。教訓 5.6）ごとに、形（直接の下位領域の和）が作れるかを
 * 見る。下位領域の形が解決できないか、和の集合演算が途中の結果を弾いたら ShapeUnresolved と言う。
 *
 * **和の中の穴は言わない**（所有者の答え 2026-12-11 の問 6・仮決定 25）。下位領域に囲まれた、どの下位領域にも
 * 属さない所（囲まれた外国の土地・上位領域に属さない面・下位領域が終わって空いた所・誰も居ない所）は、ほかの地物が
 * 埋めているか誰も居ない所で、集約地物の形は和なので、その所は集約地物の土地ではないだけである。下位領域が自分で
 * 持つ穴（湖）と同じく正しい記録として扱う。集約地物は形を持たないので、「形が下位領域の和と食い違う」という壊れ方も
 * 無い（集約地物が形を持つ記録は、読み込みの検査の形状保持が言う）。
 *
 * 下位領域の面の全部を先に 1 つの経度の枠へ載せてから（`commonLonFrame` と `placeInLonFrame`。経度の扱いの単一の
 * 真実源は `geo/seam.ts`）、枠の中で和を取る。
 *
 * 下位領域が 1 つも居ない集約地物はここでは見ない（{@link checkAggregateChildCounts}）。輪になった地物は飛ばす
 * （{@link checkCycles} が言う）。
 *
 * `onlyFor` を渡すと、その集合にある集約地物だけを調べる（ほかは何も返さない）。
 *
 * `memo` を渡すと、同じ覚えを渡した前の呼び出しと、下位領域の下の木の面が同じ集約地物は、和を作り直さずに前の判定を
 * 返す（{@link createAggregateShapeMemo}）。調べる範囲も、返す違反と順序も変わらない。
 */
export function checkAggregateShapes(
  forest: Forest,
  store: VertexStore,
  onlyFor?: ReadonlySet<FeatureId>,
  memo?: AggregateShapeMemo,
): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  // 地物ごとの面を 1 回の検査の間だけ覚える。集約地物の面は下位領域の面の和なので、覚えないと入れ子の祖先ごとに
  // 下の木を解決し直す。森と頂点表はこの間変わらないので、覚えた面は正しい。
  const areaCache = new Map<FeatureId, ShapeResolution>();
  for (const id of forest.orderedIds) {
    if (onlyFor !== undefined && !onlyFor.has(id)) continue;
    const childIds = directChildIds(forest, id);
    if (childIds.length === 0) continue; // not an aggregate (by result state).
    if (walkToRoot(forest, id).cyclic) continue; // cycle handled elsewhere.

    let verdict: AggregateShapeVerdict;
    if (memo === undefined) {
      verdict = aggregateShapeVerdict(forest, store, childIds, areaCache);
    } else {
      const signature = childAreaSignature(forest, store, childIds);
      const remembered = memo.entries.get(id);
      if (remembered !== undefined && sameSignature(remembered.signature, signature)) {
        verdict = remembered.verdict;
        memo.hits += 1;
      } else {
        verdict = aggregateShapeVerdict(forest, store, childIds, areaCache);
        memo.entries.set(id, { signature, verdict });
      }
    }

    if (verdict === AGGREGATE_SHAPE_VERDICT.Unresolved) {
      out.push({ kind: HIERARCHY_VIOLATION.ShapeUnresolved, featureIds: [id] });
    }
  }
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
  childIds: readonly FeatureId[],
  areaCache: Map<FeatureId, ShapeResolution>,
): AggregateShapeVerdict {
  const childAreas = resolveChildAreas(forest, store, childIds, areaCache);
  if (childAreas === undefined) return AGGREGATE_SHAPE_VERDICT.Unresolved;
  const placed = placeInLonFrame(childAreas, commonLonFrame(childAreas));
  return unionAll(placed) === undefined ? AGGREGATE_SHAPE_VERDICT.Unresolved : AGGREGATE_SHAPE_VERDICT.Resolved;
}

// --- 前の判定の使い回し --------------------------------------------------------
//
// 削除の判定（`deletion/eligibility.ts`）は、錨が始まる時刻ごとの世界を 1 つずつこの検査に掛ける。
// 時刻が違っても、ほとんどの集約地物は下位領域の形が前の時刻と同じで、和を作り直しても答えは
// 変わらない（名前を変えただけの錨でも時刻は 1 つ増える）。
//
// 集約地物 1 つの判定が読むのは、下位領域の並びと、各下位領域の面である。下位領域の面は、その下の
// 木を並びの順にたどり、地物ごとの「自分の面」（`resolveOwnLeafArea`）を和にしたものなので、
// たどった順の「自分の面」の座標と下位領域の数を 1 列に並べれば、判定の入力をすべて写せる。
// この列が前と同じなら、前の判定を返す。座標の値で比べるので、形が同じで別のオブジェクトの錨
// （名前だけ変えた錨、読み込み直した錨）でも当たる。

/** 判定の入力を写した列（数と目印だけ）。 */
type AreaSignature = readonly (number | string)[];

/**
 * {@link checkAggregateShapes} の判定を、呼び出しをまたいで覚える入れ物。集約地物の id ごとに、
 * 最後に調べたときの入力の写しと判定を持つ。
 */
export interface AggregateShapeMemo {
  /** 覚えから答えた回数（検査用）。 */
  hits: number;
  readonly entries: Map<
    FeatureId,
    { readonly signature: AreaSignature; readonly verdict: AggregateShapeVerdict }
  >;
}

/** 空の覚えを作る。使い回したい呼び出しの組（1 回の削除の判定など）ごとに 1 つ作る。 */
export function createAggregateShapeMemo(): AggregateShapeMemo {
  return { hits: 0, entries: new Map() };
}

const SIGNATURE_MARK = {
  Missing: 'missing',
  Failed: 'failed',
  Revisit: 'revisit',
} as const;

/**
 * 下位領域の面の解決（`resolveFeatureArea`）が読むものを、下位領域の並びの順に 1 列に並べる。
 * 地物ごとに「自分の面」（片の数、輪ごとの点の数、座標）と直接の下位領域の数を書き、続けて
 * その下位領域を同じ形で書く。列が同じなら、木の形も、和に渡る面も同じである。
 */
function childAreaSignature(
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): AreaSignature {
  const out: (number | string)[] = [childIds.length];
  for (const childId of childIds) {
    // 面の解決と同じく、下位領域 1 つごとに「もう通った地物」を覚える（輪になった親子で止まる）。
    const visited = new Set<FeatureId>([childId]);
    const stack: FeatureId[] = [childId];
    while (stack.length > 0) {
      const id = stack.pop()!;
      const feature = forest.byId.get(id);
      if (feature === undefined) {
        out.push(SIGNATURE_MARK.Missing);
        continue;
      }
      const own = resolveOwnLeafArea(feature, store);
      if (own.status === 'failed') {
        out.push(SIGNATURE_MARK.Failed);
      } else {
        out.push(own.area.length);
        for (const piece of own.area) {
          out.push(piece.length);
          for (const ring of piece) {
            out.push(ring.length);
            for (const point of ring) out.push(point.lon, point.lat);
          }
        }
      }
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

function sameSignature(a: AreaSignature, b: AreaSignature): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Resolve every direct child's own derived area; undefined if any fails. */
function resolveChildAreas(
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
  cache: Map<FeatureId, ShapeResolution>,
): GeoMultiPolygon[] | undefined {
  const areas: GeoMultiPolygon[] = [];
  for (const childId of childIds) {
    let childArea = cache.get(childId);
    if (childArea === undefined) {
      childArea = resolveFeatureArea(forest, store, childId);
      cache.set(childId, childArea);
    }
    if (childArea.status === 'failed') return undefined;
    areas.push(childArea.area);
  }
  return areas;
}

/**
 * 2 つの独立した面を比べるときの共通の基準（{@link areasEqualWithinTolerance} が使う）。`a` の
 * 外周の基準、`a` が空なら `b` の基準。
 */
function commonRef(a: GeoMultiPolygon, b: GeoMultiPolygon): number {
  return a.length > 0 ? referenceLonForMultiPolygon(a) : referenceLonForMultiPolygon(b);
}

function unionInFrame(a: GeoMultiPolygon, b: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const merged = union(a, b);
  return isOk(merged) ? merged.result : undefined;
}

/**
 * 同じ枠に載った面の並びの和。和が弾かれたら undefined。
 *
 * 2 つずつ組にして和を作る（{@link mergePairwise}）。それまでの和へ 1 つずつ足すと、足すたびに
 * 和の全体を集合演算に通すので、下位領域の数の 2 乗で重くなる（下位領域 100 個の集約地物が
 * 50 個ある世界 1 つで 1.2 秒）。どの面も必ず 1 度は和を通る: 1 つだけのときは空の面との和に
 * 通すので、量子化と不変条件の検査（弾かれれば ShapeUnresolved）は下位領域 1 つの集約地物にも掛かる。
 *
 * 面は同じ枠に載っているので、組み方を変えても和は同じ領域になる（1 つずつ足す形との突き合わせは
 * `validate.reference.test.ts`）。
 */
function unionAll(areas: readonly GeoMultiPolygon[]): GeoMultiPolygon | undefined {
  const only = areas[0];
  if (only === undefined) return [];
  if (areas.length === 1) return unionInFrame([], only);
  return mergePairwise(areas, unionInFrame);
}


/**
 * Two areas are equal within tolerance iff BOTH directional differences vanish:
 * (a \ b) is empty (no overflow) AND (b \ a) is empty (no gap). Emptiness is
 * decided through U06's difference + its quantization tolerance, so float
 * micro-slivers do not register as a violation (R2, 技術方針 注意点). A union /
 * difference rejection is treated as "not equal" (the defense layer refused the
 * shape, which is itself a failure to confirm equality).
 */
export function areasEqualWithinTolerance(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  return directionalDiffEmpty(a, b) && directionalDiffEmpty(b, a);
}

/** True iff (a \ b) reduces to the empty multi-polygon under U06 tolerance. */
function directionalDiffEmpty(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  // 同じ周へ揃え、`b` は ±360 の写しで引く（B108）。整列は基準 ±180 の窓の片側にしか置かないので、
  // 幅いっぱいの面と継ぎ目にかかる子の和では、片側の半分が 1 周ずれて「等しくない」に見える。
  const ref = commonRef(a, b);
  const subject = alignMultiPolygon(a, ref);
  const diff = difference(subject, replicateAcrossSeam(alignMultiPolygon(b, ref), subject));
  return isOk(diff) && isMultiPolygonEmpty(diff.result);
}

// --- 0-child aggregate verdict (FR-35, defined here, processed elsewhere) ----

export const AGGREGATE_CHILD_VERDICT = {
  /** A declared aggregate with >= 1 child: a normal aggregate. */
  Aggregate: 'aggregate',
  /** A declared aggregate with 0 children: invalid (its自動消滅 is owed elsewhere). */
  EmptyAggregate: 'empty-aggregate',
  /** Not a declared aggregate (point/line/leaf, or by result state a leaf). */
  NotAggregate: 'not-aggregate',
} as const;

export type AggregateChildVerdict =
  (typeof AGGREGATE_CHILD_VERDICT)[keyof typeof AGGREGATE_CHILD_VERDICT];

/**
 * Define the verdict for a feature's child-count state. A feature DECLARED as an
 * aggregate (kind === 'aggregate') with zero resolvable children is EmptyAggregate
 * — a uniquely-defined, testable verdict (spec 注意点「0 個下位領域の扱い」).
 * Everything with children is Aggregate; everything else is NotAggregate.
 */
export function aggregateChildVerdict(forest: Forest, feature: Feature): AggregateChildVerdict {
  const childCount = directChildIds(forest, feature.id).length;
  if (childCount > 0) return AGGREGATE_CHILD_VERDICT.Aggregate;
  if (feature.kind === 'aggregate') return AGGREGATE_CHILD_VERDICT.EmptyAggregate;
  return AGGREGATE_CHILD_VERDICT.NotAggregate;
}

/** Report every declared aggregate that has lost all of its children (0 个). */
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

// --- combined entry point ---------------------------------------------------

export interface ValidateOptions {
  /** Explicit top-level flags to cross-check (default: derive, no mismatch). */
  readonly topLevelFlags?: TopLevelFlags;
  /** Vertex store for shape resolution (omit to skip the 形状=和 check). */
  readonly vertexStore?: VertexStore;
  /** Treat a 0-child declared aggregate as a violation (default: true). */
  readonly flagEmptyAggregates?: boolean;
  /**
   * 形状=和 の検査の判定を、同じ覚えを渡した前の呼び出しから使い回す
   * （{@link createAggregateShapeMemo}。違反の中身と順序は変わらない）。
   */
  readonly aggregateShapeMemo?: AggregateShapeMemo;
  /**
   * この断面に居なくても、どこかの年に存在すると分かっている地物（それを指す記録は壊れた所属と言わない。
   * {@link checkDanglingParents}）。
   */
  readonly presentInSomeYear?: PresentFeatureIds;
}

/**
 * Run every applicable hierarchy check over a feature set and return the
 * aggregated structured result. Topology checks (top-level, cycles, dangling)
 * always run; the 形状=和 check runs only when a vertex store is provided. Pure:
 * inputs are never mutated.
 */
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
    ...checkChildParentAgreement(forest),
  ];
  if (flagEmpty) {
    violations.push(...checkAggregateChildCounts(forest));
  }
  if (options.vertexStore !== undefined) {
    violations.push(
      ...checkAggregateShapes(forest, options.vertexStore, undefined, options.aggregateShapeMemo),
    );
  }

  return { ok: violations.length === 0, violations };
}
