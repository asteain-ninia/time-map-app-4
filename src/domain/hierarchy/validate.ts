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
import { commonLonFrame, placeInLonFrame } from '../geo/index';
import { isOk, union } from '../geometry/boolean-ops';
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
 * children from `parentId`; `childIds` is a written copy that the commits keep in
 * sync (`syncAggregateChildIds`). This check catches a copy that drifted, by
 * requiring the two sets to be EQUAL (as sets — order is not significant) for
 * every aggregate.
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
 * `memo` を渡すと、同じ覚えを渡した前の呼び出しと、下位領域の下の木の面が同じ集約地物は、和を作り直さずに前の判定を
 * 返す（{@link createAggregateShapeMemo}）。調べる範囲も、返す違反と順序も変わらない。
 */
export function checkAggregateShapes(
  forest: Forest,
  store: VertexStore,
  memo?: AggregateShapeMemo,
): HierarchyViolation[] {
  const out: HierarchyViolation[] = [];
  // 地物ごとの面を 1 回の検査の間だけ覚える。集約地物の面は下位領域の面の和なので、覚えないと入れ子の祖先ごとに
  // 下の木を解決し直す。森と頂点表はこの間変わらないので、覚えた面は正しい。
  const areaCache = new Map<FeatureId, ShapeResolution>();
  const signatures = memo === undefined ? undefined : createSignatureReader(forest, store, memo);
  for (const id of forest.orderedIds) {
    const childIds = directChildIds(forest, id);
    if (childIds.length === 0) continue; // not an aggregate (by result state).
    if (walkToRoot(forest, id).cyclic) continue; // cycle handled elsewhere.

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
        // 平らな森で A→B→A と戻る形では、直前の控えだけでなく一つ前の控えも比べる。
        // 木の控えは祖先から子を共有しているため、別の時刻の木をさらに保持することはしない。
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
  // 世界を一周する輪を持つ下位領域は、平らな和では確かめられないだけで、記録の壊れではない。
  if (childAreas === 'world-circling') return AGGREGATE_SHAPE_VERDICT.Resolved;
  if (childAreas === undefined) return AGGREGATE_SHAPE_VERDICT.Unresolved;
  const placed = placeInLonFrame(childAreas, commonLonFrame(childAreas));
  return unionAll(placed, id, unions) === undefined ? AGGREGATE_SHAPE_VERDICT.Unresolved : AGGREGATE_SHAPE_VERDICT.Resolved;
}

// --- 前の判定の使い回し --------------------------------------------------------
//
// 削除の判定（`deletion/eligibility.ts`）は、錨が始まる時刻ごとの世界を 1 つずつこの検査に掛ける。
// 時刻が違っても、ほとんどの集約地物は下位領域の形が前の時刻と同じで、和を作り直しても答えは
// 変わらない（名前を変えただけの錨でも時刻は 1 つ増える）。
//
// 集約地物 1 つの判定が読むのは、下位領域の並びと、各下位領域の面である。
// B226: 前は下の木の座標を祖先ごとに平らな列に写した。同じ入力を自分の面と子の控えに分け、
// 各地物の控えをその時刻に 1 回だけ作る。同じ値の子の控えを共有するので、深い入れ子でも座標を重ねて持たない。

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
 * 初回や大幅に違う断面では、途中の和の控えを作る費用の方が無駄になりやすい。
 * 直前と同じ並びの値（木なら共有された直下の控え）が 7/8 以上残るときだけ保持を試みる。
 * これは性能上の選択にすぎず、和の答えを使い回せるかは配置後の両入力の完全一致で別に決める。
 * 初回や差が大きいときも和の全検査は従来どおり行う。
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

// 追加の控えは全体で上限を設ける（直近の控えと木の共有は従来どおり）。上限を超えれば古い追加の控えを捨て、
// 次に同じ面が来てもふつうに和を検査する。座標の値の比べを省略して当たりとすることはない。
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
  /** 形全体が変わっても、同じ入力の途中の和は再利用できる（B226）。 */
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

/** 自分の面を値で写す（従来と同じ片・輪の境目、座標、失敗の印）。 */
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

/** 森の親子が一対多に揃っているときだけ控えを木で共有する。壊れた手組みの森は従来の経路を保つ。 */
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

/** 値の同じ部分木を比べる。id やオブジェクトの同一性だけでは決めず、比べた組はこの時刻だけ使い回す。 */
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
  // 深い枝が無い森では、従来の平らな控えも各末端を1回ずつしか読まない。
  // 5,000 件が1つの集約地物の下にある通常の負荷を、新たな木の控えで増やさない。
  const nested = [...forest.childrenOf.values()].some((children) =>
    children.some((child) => directChildIds(forest, child).length > 0));
  const tree = nested && hasTreeChildren(forest);
  const current = new Map<FeatureId, AreaNode>();
  const sameChildren = createTreeComparison();
  // checkAggregateShapes は輪に達する地物を飛ばす。正しい親子表なら、その子孫も輪にならない。
  // 深い木にも再帰せず、下から 1 度ずつ作る。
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

/** 壊れた親子表では訪問済みの印を含める従来の平らな控えを使う。 */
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

/** Resolve every direct child's own derived area; undefined if any fails. 失敗が一周の輪のためだけなら 'world-circling'。 */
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
function unionAll(areas: readonly GeoMultiPolygon[], id: FeatureId, memo?: ValidationUnionMemo): GeoMultiPolygon | undefined {
  const only = areas[0];
  if (only === undefined) return [];
  if (areas.length === 1) return unionInFrame([], only);
  return memo === undefined ? mergePairwise(areas, unionInFrame) : mergePlacedAreasWithMemo(areas, id, unionInFrame, memo);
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
      ...checkAggregateShapes(forest, options.vertexStore, options.aggregateShapeMemo),
    );
  }

  return { ok: violations.length === 0, violations };
}
