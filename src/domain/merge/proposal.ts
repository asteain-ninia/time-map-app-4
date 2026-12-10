// U30 — 合体 (結合) 編集案の組み立て・確定 (FR-50 / FR-51 / FR-52 / FR-94 / FR-95,
// 教訓 5.1 / 5.6 / 5.11 / 5.20 / 5.21 / 5.22 / 5.25 / 5.26 / 5.27).
//
// 本 module は結合フローの中核ドメインロジック:
//   1. 種別判定と 3 分岐 (FR-51, 教訓 5.6 結果状態判定 / §4 単一の真実源): 結合対象の
//      種別構成 (末端のみ / 集約のみ / 混在) を「下位領域を持つか」という結果状態で
//      判定し、1 箇所に集約する。種別ラベル (表示専用 FR-40) では判定しない。
//   2. 種別ごとの統合処理:
//      - 末端のみ: 各末端の形状の論理和 (U06 委譲) を取り 1 末端を新規生成。非隣接は
//        全片を採用して飛び地を持つ単一末端にする (教訓 5.1 全片採用)。
//      - 集約のみ: 各集約の直接下位領域を平坦化統合し、それらを下位に持つ 1 集約を
//        新規生成。下位の同一性は保ち上位参照だけ付け替える。元集約は同一性終了。
//      - 混在: 集約の下位領域に末端を加えた 1 集約を新規生成。末端は同一性を保ち下位
//        として継続。元集約は同一性終了。
//   3. 共通フロー (FR-52): 上位領域決定 (U28 同型サブフロー再利用) とプロパティ決定を
//      結果地物へ適用。
//   4. 確定前検証 (教訓 5.26): precondition.ts の単一述語を確定前にも通す。
//   5. 不可分の編集案 (FR-94, 教訓 5.11 / 5.20 / 5.21): 結果地物生成・元地物の同一性
//      終了・下位付け替え・参照掃除を 1 編集案へ束ね、created/deleted/survived ID 集合を
//      返す。新規 ID はコマンド結果に記録 (redo で再採番しない)。
//   6. 共有頂点継続 (FR-95): 末端のみ結合で作り直した頂点について旧→新対応写像を作り、
//      U11 の継続規則 (transferSharing) へ渡す素材を提供する。
//
// 確定後の整合性維持 (時間整合性・空間競合・競合解決・単一アンドゥ確定) は U13 へ委譲
// する (本 module は編集案を組むのみ)。共有状態は確定まで破壊更新しない (教訓 5.22):
// 検証用の作業集合を組み、違反時は何も適用せず操作前状態相当の拒否を返す。

import { createBasicAttributes, envelopeOfPeriods, type BasicAttributes, type ColorInfo } from '../attributes';
import { alignMultiPolygon, referenceLonForMultiPolygon, storedCoordinate } from '../geo/index';
import {
  countLongEdgesInMultiPolygon,
  restoreDroppedPoints,
  subdivideLongEdges,
} from '../geo/long-edge';
import { vertexCoordKey } from '../vertex-weld';
import { union, BOOLEAN_OP_STATUS } from '../geometry/boolean-ops';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import {
  createAggregateFeature,
  createLeafFeature,
  pruneVertexStore,
  withAggregateChildIds,
  withParentId,
  type Feature,
  type LeafFeature,
} from '../feature';
import { buildForest, directChildIds, hasChildren, type Forest } from '../hierarchy/forest';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type RingId, type VertexId } from '../ids';
import {
  createShape,
  isAlternationValid,
  type Shape,
} from '../ring';
import { nestRingsByContainment, type RawRing } from '../promotion/direct-domain';
import { createVertex, getVertex, type Vertex, type VertexStore } from '../vertex';
import type { VertexRemap } from '../shared-vertex';
import { REUSE_ALWAYS, seedFromGroups, type VertexReuseCheck } from '../vertex-reuse';
import { type WorldCoordinate } from '../coordinate';
import { createEditProposal, type EditProposal } from '../consistency/index';
import type { TimePoint } from '../time/time-point';
import { PARENT_DECISION, type ParentDecision } from '../affiliation/decision';
import { affiliationRejectMessage } from '../affiliation/messages';
import { aggregatesEmptiedByMove } from '../affiliation/emptied-parents';
import { mergeParentVerdict } from './candidates';
import {
  MERGE_LATER_ANCHORS,
  PROPERTY_DECISION,
  type MergedProperties,
  type MergeLaterAnchors,
  type PropertyDecision,
} from './decision';
import {
  MERGE_REJECT,
  validateMergePreconditions,
  type MergeRejectKind,
} from './precondition';
import {
  MSG_MERGE_INHERIT_SOURCE,
  MSG_MERGE_INTERNAL,
  MSG_MERGE_LONG_EDGE,
  MSG_MERGE_UNION_REJECTED,
  mergeRejectMessage,
} from './messages';

// --- ID ポート (注入; 純粋・決定的, 教訓 5.20 / 5.37) ------------------------

export interface MergeIdPorts {
  readonly nextFeatureId: () => FeatureId;
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
}

// --- 種別判定 (FR-51, 教訓 5.6 / §4 単一の真実源) ---------------------------

export const MERGE_KIND = {
  /** 全対象が末端地物 (下位領域なし)。 */
  LeafOnly: 'leaf-only',
  /** 全対象が集約地物 (下位領域あり)。 */
  AggregateOnly: 'aggregate-only',
  /** 末端と集約が混在。 */
  Mixed: 'mixed',
} as const;

export type MergeKind = (typeof MERGE_KIND)[keyof typeof MERGE_KIND];

/**
 * 結合対象集合の種別構成を判定する単一関数 (3 分岐を 1 箇所に集約)。判定は結果状態
 * (下位領域を持つか) で行う (教訓 5.6)。`targetIds` は事前条件検証を通った対象集合。
 */
export function classifyMerge(forest: Forest, targetIds: readonly FeatureId[]): MergeKind {
  let hasLeaf = false;
  let hasAggregate = false;
  for (const id of targetIds) {
    if (hasChildren(forest, id)) hasAggregate = true;
    else hasLeaf = true;
  }
  if (hasAggregate && hasLeaf) return MERGE_KIND.Mixed;
  if (hasAggregate) return MERGE_KIND.AggregateOnly;
  return MERGE_KIND.LeafOnly;
}

// --- フロー結果 (判別共用体; spec §成果物) ----------------------------------

export const MERGE_STATUS = {
  Proposal: 'proposal',
  Rejected: 'rejected',
} as const;

export type MergeStatus = (typeof MERGE_STATUS)[keyof typeof MERGE_STATUS];

/**
 * 結合編集案 (不変値)。確定前検証を通った変更の完全な記述。U13 の固定順序プロセス /
 * 単一アンドゥ単位へ渡せるよう、適用後の地物集合・頂点ストア・変更 ID 集合・共有継続
 * 素材を持つ。
 */
export interface MergeProposal {
  /** 種別 (末端のみ / 集約のみ / 混在)。 */
  readonly mergeKind: MergeKind;
  /** 結合対象 (入力順)。 */
  readonly targetIds: readonly FeatureId[];
  /** 結果地物の ID (新規)。 */
  readonly resultFeatureId: FeatureId;
  /** 適用後の面情報集合 (新規地物は末尾、同一性終了地物は除去済み)。 */
  readonly nextFeatures: readonly Feature[];
  /** 適用後の頂点ストア (末端のみ結合で作り直した頂点を含む)。 */
  readonly nextVertices: VertexStore;
  /** 生成した新規 ID 集合 (結果地物 + 新規上位領域; 初回生成 ID, 教訓 5.20)。 */
  readonly createdIds: readonly FeatureId[];
  /** 同一性を終了した (畳まれて消える) 地物の ID 集合 (FR-50)。 */
  readonly deletedIds: readonly FeatureId[];
  /**
   * 結ぶ対象を失って **下位領域を全て失い、自動で消える上位領域**（所属変更と同じ規則。
   * `affiliation/emptied-parents.ts` の `aggregatesEmptiedByMove`。下から順）。`nextFeatures` には居ない。
   * 確定は、下位領域が居ない間だけ居なくする（`planMergeEmptiedParents`）。
   */
  readonly emptiedIds: readonly FeatureId[];
  /** 参照/親子が変更され存続する地物の ID 集合 (継続する下位領域等, 教訓 5.23)。 */
  readonly survivedTouchedIds: readonly FeatureId[];
  /** 旧→新頂点対応写像 (FR-95) — U11 transferSharing が消費する。末端のみ結合で非空。 */
  readonly vertexRemap: VertexRemap;
  /** 結合で消える地物（`deletedIds`）の後の年の錨の扱い（B218。`decision.ts` の {@link MERGE_LATER_ANCHORS}）。 */
  readonly laterAnchors: MergeLaterAnchors;
  /**
   * 結果地物の置き場（形を持つ末端）を集約地物 ＋ 直轄領に作り替えるときの、直轄領の名前（ダイアログの欄で付けた名前。
   * B249。所有者の答え 2026-12-10。所属変更の `AffiliationProposal.directDomainNameOverride` と同じ）。無ければ既定の名前。
   */
  readonly directDomainNameOverride?: string;
}

export interface MergeRejected {
  readonly status: typeof MERGE_STATUS.Rejected;
  /**
   * 機械可読な拒否種別。事前条件由来 ({@link MergeRejectKind}) に加え、組み立て段階で
   * 起きうる拒否をここに並べる。`'long-edge'` は「1 辺で経度 180 度以上を渡る辺」ができた
   * 場合 (N-51 / 技術方針 §6.8) — 保存形式が表現できない形なので確定させない。
   * `'parent'` は結果地物の上位領域にできない地物を選んだ場合 (点情報・線情報・直轄領・結合対象の下位領域。
   * 候補の一覧と同じ述語 `mergeParentVerdict`。B249) — `detail.reason` に所属変更の拒否種別を持つ。
   */
  readonly kind:
    | MergeRejectKind
    | 'union-rejected'
    | 'long-edge'
    | 'parent'
    | 'inherit-source'
    | 'hierarchy'
    | 'internal';
  readonly message: string;
  /** 機械可読詳細 (関与地物 ID 等)。 */
  readonly detail?: unknown;
}

export type MergeProposalResult =
  | { readonly status: typeof MERGE_STATUS.Proposal; readonly proposal: MergeProposal }
  | MergeRejected;

function reject(
  kind: MergeRejected['kind'],
  message: string,
  detail?: unknown,
): MergeRejected {
  return detail === undefined
    ? { status: MERGE_STATUS.Rejected, kind, message }
    : { status: MERGE_STATUS.Rejected, kind, message, detail };
}

// --- 末端のみ結合の形状論理和 (FR-51 / 教訓 5.1) ----------------------------

interface BuiltShape {
  readonly shape: Shape;
  readonly vertices: readonly Vertex[];
  /** 量子化座標 → 新規頂点 ID (旧→新対応の照合用, FR-95)。 */
  readonly byCoord: ReadonlyMap<string, VertexId>;
}

/**
 * 量子化座標のキー。経度は representative 分岐 [-180,180) に畳んでから量子化する
 * (FR-95): union のオペランドは alignMultiPolygon で連続フレーム (>180° を取り得る) へ
 * 揃えてから演算するため、シーム跨ぎで結合された頂点は出力上 190° のような連続値になり
 * 得る。一方、旧頂点ストアは representative (例 −170°) で格納されている。periodic に同一の
 * 点 (190° と −170°) が同じキーに落ちるよう先に正規化することで、旧→新対応 (buildRemap)
 * と頂点重複集約が world-turn ズレで取りこぼされないようにする。旧頂点は既に
 * representative なので正規化は恒等。
 *
 * 実装は U11 溶接キー {@link vertexCoordKey} へ委譲 (申し送り根治): 旧私設キーは
 * quantize が経度をちょうど +180 へ丸め上げるケースで非冪等だった。三重 fold の
 * 単一真実源に畳むことでシーム境界でも同一点が同一キーに落ちる。
 */
function coordKey(c: WorldCoordinate): string {
  return vertexCoordKey(c);
}

/**
 * 論理和の GeoMultiPolygon から {@link Shape} を構築する。リングごとに頂点 ID とリング
 * ID を採番し、包含で交互階層へ再親付けする。全片・全リングを採用する (教訓 5.1)。同一
 * 量子化座標は 1 頂点に集約し byCoord に記録する (FR-95 旧→新照合用)。
 */
function buildShapeFromMultiPolygon(
  mp: GeoMultiPolygon,
  ids: MergeIdPorts,
  existing: ReadonlyMap<string, Vertex> = new Map(),
): BuiltShape {
  const vertices: Vertex[] = [];
  const byCoord = new Map<string, VertexId>();

  const mintRingVertices = (ring: GeoRing): VertexId[] => {
    const out: VertexId[] = [];
    for (const c of ring) {
      const key = coordKey(c);
      let vid = byCoord.get(key);
      if (vid === undefined) {
        const reuse = existing.get(key);
        if (reuse !== undefined) {
          // 座標の変わらない元の頂点は、id も体もそのまま使う（B136。分割・穴あけと同じ作法）。
          // 新しい id に作り直すと、その頂点を共有する隣の地物を全部その id へ付け替えることに
          // なり、形の変わらない隣（と、隣を子に持つ集約地物の履歴）に「頂点の id だけ違う錨」が
          // 立つ。体を元のままにするのは、隣の錨が持つ体と同じ座標を保つため。
          vid = reuse.id;
          vertices.push(reuse);
        } else {
          vid = ids.nextVertexId();
          // Store the REPRESENTATIVE (folded) coordinate, never the aligned >180°
          // continuous one: every leaf vertex in the store is representative, so a
          // seam-merged vertex must round-trip to the same branch its neighbours use
          // (resolveLeafShape re-aligns on read). FR-95 key matching relies on this.
          // 畳んで目盛りに揃える 1 本（`storedCoordinate`。B148 で写しを寄せた）。
          vertices.push(createVertex(vid, storedCoordinate(c)));
        }
        byCoord.set(key, vid);
      }
      out.push(vid);
    }
    return out;
  };

  const raws: RawRing[] = [];
  for (const poly of mp) {
    poly.forEach((ring, index) => {
      raws.push({
        id: ids.nextRingId(),
        vertexIds: mintRingVertices(ring),
        coords: ring,
        isOuter: index === 0,
      });
    });
  }
  // 入れ子は和の出力のままの連続の座標で見て、寄せ直さない（B106。和の出力の輪はもともと 1 つの
  // 連続の枠にある。輪を 1 本ずつ寄せ直すと、外周と穴が境の両側に分かれて穴が 1 周ずれる）。
  const rings = nestRingsByContainment(raws);
  return { shape: createShape(rings), vertices, byCoord };
}

/**
 * 和のどれかの輪が、頂点の組み立て（{@link buildShapeFromMultiPolygon}）と同じ座標の鍵に畳んだとき、同じ鍵を
 * 2 回持つか。組み立ては同じ鍵に同じ頂点を当てるので、そのまま組み立てると 1 つの輪が同じ頂点 id を 2 回引く
 * （FR-32 に反する）。経度をちょうど一周する帯（−120〜240° の帯の両端）がこの形になる（GPT の審査）。
 * 経度の幅では決めない。幅が 360 度に届いても、両端の緯度が違えば鍵は重ならず、保存して読み直せる。
 */
function ringRevisitsCoordinate(mp: GeoMultiPolygon): boolean {
  for (const polygon of mp) {
    for (const ring of polygon) {
      const seen = new Set<string>();
      for (const c of ring) {
        const key = coordKey(c);
        if (seen.has(key)) return true;
        seen.add(key);
      }
    }
  }
  return false;
}

/** 末端対象群の形状を U06 の和で畳む。退化拒否は呼び出し側へ伝播。 */
function unionLeafShapes(
  forest: Forest,
  store: VertexStore,
  leafIds: readonly FeatureId[],
):
  | { readonly ok: true; readonly area: GeoMultiPolygon }
  | { readonly ok: false } {
  // 和が消した一直線上の頂点を挿し直す候補（対象の末端が引く頂点の座標）。長い辺の有無によらず毎回戻す。
  // 結合の主体どうしの境の端にある角を隣も引いていると、消えたままでは隣との共有が切れる（B279）。
  const keepPoints: WorldCoordinate[] = [];
  for (const vid of collectLeafVertexIds(forest, leafIds)) {
    const vertex = getVertex(store, vid);
    if (vertex !== undefined) keepPoints.push(vertex.coordinate);
  }
  let acc: GeoMultiPolygon = [];
  for (const id of leafIds) {
    const f = forest.byId.get(id);
    if (f === undefined || f.kind !== 'leaf') return { ok: false };
    const area = resolveLeafShape(f.shape, store);
    if (area === undefined) return { ok: false };
    // R3 seam alignment (audit root cause A): resolveLeafShape returns RAW stored
    // representatives with zero seam handling, so a leaf whose territory straddles
    // the seam (or whose vertex list merely starts on the opposite seam side from
    // the accumulator) sits ~360° away from the running union. Unioned as-is, two
    // seam-adjacent leaves (e.g. +179 and −179, geometrically ~2° apart) are ~358°
    // apart and the union scatters them across the whole map instead of joining
    // them into one continuous merged terminal. Anchor BOTH operands onto ONE
    // common branch (the accumulator's outer-ring reference, falling back to the
    // leaf's own when the accumulator is empty) through the single alignment source
    // of truth before the op. For single-branch (non-seam) inputs this is the
    // identity, so the common case is unchanged.
    // 途中の和に長い辺が残っていると、整列で別の形になるので先に刻む（B105）。基準も刻んだ形から
    // 決める（長い辺のままだと裏回りの範囲の中央になり、次の面が別の周へ行く）。最後の和の長い辺は
    // 刻まずに返す（呼び出し側が結合を断る）。
    const kept = subdivideLongEdges(acc);
    const ref = acc.length > 0 ? referenceLonForMultiPolygon(kept) : referenceLonForMultiPolygon(area);
    const merged = union(alignMultiPolygon(kept, ref), alignMultiPolygon(area, ref));
    if (merged.status === BOOLEAN_OP_STATUS.Rejected) return { ok: false };
    acc = restoreDroppedPoints(merged.result, keepPoints);
  }
  return { ok: true, area: acc };
}

/**
 * 旧→新頂点対応写像を構築する (FR-95)。結合対象の各頂点について、その量子化座標が新規
 * 採番頂点 (byCoord) のどれかに一致すれば対応づける。和で消えた頂点は対応なし (U11 は
 * 対応のある頂点のみ引き継ぐ)。
 *
 * 座標の変わらない頂点は id をそのまま使う（{@link buildExistingSeed}）ので、普通の結合では
 * この表は空になる。入るのは、同じ座標に重なっていた別の古い id（対象どうしが同じ点を別の id で
 * 引いていた場合など）を先の id へ畳む対応と、後ろの錨に出てくるので新しい id にした頂点
 * （`reusable` が偽）の対応だけ（自分自身への対応は入れない。入れると隣の履歴が
 * 「付け替えがある」と見て錨を立てる。B136）。
 */
function buildRemap(
  store: VertexStore,
  targetVertexIds: ReadonlySet<VertexId>,
  byCoord: ReadonlyMap<string, VertexId>,
): VertexRemap {
  const remap = new Map<VertexId, VertexId>();
  for (const oldId of targetVertexIds) {
    const old = getVertex(store, oldId);
    if (old === undefined) continue;
    const newId = byCoord.get(coordKey(old.coordinate));
    if (newId !== undefined && newId !== oldId) remap.set(oldId, newId);
  }
  return remap;
}

/**
 * 結合対象の末端が引いている頂点を、量子化した座標の鍵 → 元の頂点（id と体）で引ける表にする
 * （B136。分割・穴あけの `buildExistingSeed` と同じ作法）。和の輪に同じ座標が出てきたら、新しい
 * id を採番せずにこの頂点をそのまま使う。先に出た id が勝つ。
 */
function buildExistingSeed(
  forest: Forest,
  store: VertexStore,
  leafIds: readonly FeatureId[],
  reusable: VertexReuseCheck,
): ReadonlyMap<string, Vertex> {
  // 使い回すのは後ろの錨に一度も出てこない頂点で、体が量子化の目盛りの上にあるものだけ（`vertex-reuse.ts`）。同じ座標の古い頂点の組は、
  // 全部が使い回せるときだけ先の 1 つを種にする（分割の `seedFromGroups` と同じ規則）。
  const byKey = new Map<string, Vertex[]>();
  const seen = new Set<VertexId>();
  for (const id of leafIds) {
    const f = forest.byId.get(id);
    if (f === undefined || f.kind !== 'leaf') continue;
    for (const ring of f.shape.rings) {
      for (const vid of ring.vertexIds) {
        if (seen.has(vid)) continue;
        seen.add(vid);
        const vertex = getVertex(store, vid);
        if (vertex === undefined) continue;
        const key = coordKey(vertex.coordinate);
        const list = byKey.get(key);
        if (list === undefined) byKey.set(key, [vertex]);
        else list.push(vertex);
      }
    }
  }
  return seedFromGroups(byKey, reusable);
}

/** 末端地物群が参照する全頂点 ID。 */
function collectLeafVertexIds(forest: Forest, leafIds: readonly FeatureId[]): ReadonlySet<VertexId> {
  const set = new Set<VertexId>();
  for (const id of leafIds) {
    const f = forest.byId.get(id);
    if (f === undefined || f.kind !== 'leaf') continue;
    for (const ring of f.shape.rings) for (const vid of ring.vertexIds) set.add(vid);
  }
  return set;
}

// --- プロパティ決定の実体化 (FR-52) -----------------------------------------

interface ResolvedProps {
  readonly attributes: BasicAttributes;
  readonly color: ColorInfo;
  readonly kindLabel?: string;
}

function resolvePropertyDecision(
  byId: ReadonlyMap<FeatureId, Feature>,
  decision: PropertyDecision,
):
  | { readonly ok: true; readonly props: ResolvedProps }
  | { readonly ok: false; readonly rejection: MergeRejected } {
  if (decision.kind === PROPERTY_DECISION.New) {
    return { ok: true, props: toResolvedProps(decision.properties) };
  }
  const source = byId.get(decision.sourceId);
  if (source === undefined) {
    return {
      ok: false,
      rejection: reject('inherit-source', MSG_MERGE_INHERIT_SOURCE, {
        sourceId: decision.sourceId,
      }),
    };
  }
  const props: ResolvedProps =
    source.kindLabel === undefined
      ? { attributes: source.attributes, color: source.color }
      : { attributes: source.attributes, color: source.color, kindLabel: source.kindLabel };
  return { ok: true, props };
}

function toResolvedProps(p: MergedProperties): ResolvedProps {
  return p.kindLabel === undefined
    ? { attributes: p.attributes, color: p.color }
    : { attributes: p.attributes, color: p.color, kindLabel: p.kindLabel };
}

// --- 上位領域決定の実体化 (FR-52; U28 同型, 最小要件「新規 1 つ」) -----------

interface RealizedParent {
  /** 結果地物の親 ID (none なら undefined = 最上位化)。 */
  readonly parentId: FeatureId | undefined;
  /** 生成した新規上位領域 (末尾追加用)。 */
  readonly created: readonly Feature[];
  readonly createdIds: readonly FeatureId[];
}

/**
 * 結ぶの上位領域の決定で、**結果の地物を下位領域に得る既にある地物**（{@link realizeParent} が作る形と同じ。
 * 新しく作る上位領域なら、その置き場。最上位なら undefined）。自動で消える上位領域を数えるときに、これは
 * 空にならない（押す前の板の予告も同じ 1 本を使う）。
 */
export function mergeGainingParentId(decision: ParentDecision): FeatureId | undefined {
  switch (decision.kind) {
    case PARENT_DECISION.None:
      return undefined;
    case PARENT_DECISION.Existing:
      return decision.parentId;
    case PARENT_DECISION.Create:
      return decision.above.kind === PARENT_DECISION.Existing ? decision.above.parentId : undefined;
  }
}

/**
 * 上位領域決定を実体化する。`create` は新規集約地物を 1 つ生成する (本ユニットの最小
 * 要件)。再帰的な多段上位積み上げは U28 のサブフローを利用する想定だが、本 module は
 * 単段生成までを担い、生成集約の上位は `above` が `none`/`existing` の場合のみ解決する。
 */
function realizeParent(
  decision: ParentDecision,
  ids: MergeIdPorts,
  period: { readonly startYear: number; readonly endYear: number },
  defaultColor: ColorInfo,
): RealizedParent {
  switch (decision.kind) {
    case PARENT_DECISION.None:
      return { parentId: undefined, created: [], createdIds: [] };
    case PARENT_DECISION.Existing:
      return { parentId: decision.parentId, created: [], createdIds: [] };
    case PARENT_DECISION.Create: {
      // 単段の新規上位を生成。`above` が existing なら既存上位へ接続、none なら最上位。
      const aboveId = mergeGainingParentId(decision);
      const newId = ids.nextFeatureId();
      const attrs = createBasicAttributes(decision.spec.name, period.startYear, period.endYear);
      const optional =
        decision.spec.kindLabel !== undefined && aboveId !== undefined
          ? { kindLabel: decision.spec.kindLabel, parentId: aboveId }
          : decision.spec.kindLabel !== undefined
            ? { kindLabel: decision.spec.kindLabel }
            : aboveId !== undefined
              ? { parentId: aboveId }
              : {};
      const aggregate = createAggregateFeature(newId, attrs, defaultColor, [], optional);
      return { parentId: newId, created: [aggregate], createdIds: [newId] };
    }
  }
}

// --- 公開する主関数: 編集案の組み立て ---------------------------------------

export interface BuildMergeProposalInput {
  readonly features: readonly Feature[];
  readonly vertices: VertexStore;
  /**
   * 結合対象。`features` は対象時間の切り口 (その時間に存在する地物だけ) なので、
   * 「対象時間に存在する」の判定はそこに居るかどうかで行う (precondition.ts)。
   */
  readonly targetIds: readonly FeatureId[];
  readonly parentDecision: ParentDecision;
  readonly propertyDecision: PropertyDecision;
  readonly ids: MergeIdPorts;
  /**
   * 元の頂点を結んだ国が使い回してよいかの判定（`createVertexReuseCheck`。後ろの錨に出てくる
   * id は使い回さない）。省略時は常に使い回す（後の錨が無い場面・テスト用）。
   */
  readonly reusable?: VertexReuseCheck;
  /** 結合で消える地物の後の年の錨の扱い（B218）。省略時は「結合した年で終わらせる」。 */
  readonly laterAnchors?: MergeLaterAnchors;
  /** 置き場の直轄領の名前（{@link MergeProposal.directDomainNameOverride}）。空文字は「指定なし」。 */
  readonly directDomainNameOverride?: string;
}

/**
 * 結合で **同一性を終える** 結ぶ対象（提案の `deletedIds` と同じ数え方）。末端のみの結合なら全部、集約地物を含む
 * 結合なら下位領域を持つもの（混在の末端は結果地物の下位領域として続く）。結合のダイアログの後の年の錨の一覧
 * （提案を作る前に数える）が使う。`features` は結合の年の地物。
 */
export function mergeEndingTargets(
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
): readonly FeatureId[] {
  const forest = buildForest(features);
  const unique = [...new Set(targetIds)];
  return classifyMerge(forest, unique) === MERGE_KIND.LeafOnly
    ? unique
    : unique.filter((id) => hasChildren(forest, id));
}

/**
 * `(対象時間の切り口, 結合対象, 上位領域決定, プロパティ決定) → 編集案 または 拒否`。
 *
 * 確定前検証 (precondition.ts の単一述語) をここで通す (教訓 5.26)。共有状態は破壊更新
 * しない (教訓 5.22): 作業集合を組み、違反時は何も適用せず拒否を返す。種別 3 分岐は
 * classifyMerge で 1 箇所に集約する (§4 単一の真実源)。
 */
export function buildMergeProposal(input: BuildMergeProposalInput): MergeProposalResult {
  const { features, vertices, targetIds, parentDecision, propertyDecision, ids } = input;

  // 確定前事前条件検証 (開始前と同一述語, 教訓 5.26)。
  const verdict = validateMergePreconditions(features, targetIds);
  if (!verdict.ok) {
    return reject(verdict.reason, mergeRejectMessage(verdict.reason), {
      featureIds: verdict.featureIds,
    });
  }

  const forest = buildForest(features);
  const byId = forest.byId;
  const uniqueTargets = [...new Set(targetIds)];
  const mergeKind = classifyMerge(forest, uniqueTargets);

  // 結果地物の上位領域の確定前検証 (候補の一覧と同じ述語, 教訓 5.26。B249)。ダイアログの候補に出ない地物
  // (点情報・線情報・直轄領・結合対象の下位領域) を、ダイアログを通らない呼び出しでも上位領域にしない。新しく作る
  // 上位領域を既にある地物の下に置くときは、その置き場を見る。
  const gainingParentId = mergeGainingParentId(parentDecision);
  if (gainingParentId !== undefined) {
    const parentVerdict = mergeParentVerdict(forest, uniqueTargets, gainingParentId);
    if (!parentVerdict.ok) {
      return reject('parent', affiliationRejectMessage(parentVerdict.reason), {
        parentId: gainingParentId,
        reason: parentVerdict.reason,
      });
    }
  }

  // プロパティ実体化 (FR-52)。
  const propsResult = resolvePropertyDecision(byId, propertyDecision);
  if (!propsResult.ok) return propsResult.rejection;
  const props = propsResult.props;

  // 結果地物の存在期間 (対象群の包絡; 新規上位領域の期間にも用いる)。
  const period = resultPeriodOf(byId, uniqueTargets);

  // 上位領域実体化 (FR-52; U28 同型)。新規上位の色は集約既定色。
  const realizedParent = realizeParent(parentDecision, ids, period, props.color);

  // 結ぶ対象を失って下位領域を全て失う上位領域は、所属変更と同じく自動で消える（結果の地物を下位領域に
  // 得る既にある地物は空にならない）。押す前の板の予告も同じ 1 本で数える（教訓 5.26）。
  const emptied = new Set<FeatureId>(
    aggregatesEmptiedByMove(features, uniqueTargets, gainingParentId),
  );

  const resultFeatureId = ids.nextFeatureId();
  const assembled =
    mergeKind === MERGE_KIND.LeafOnly
      ? assembleLeafOnly(
          features,
          vertices,
          forest,
          uniqueTargets,
          resultFeatureId,
          props,
          realizedParent,
          emptied,
          ids,
          input.reusable ?? REUSE_ALWAYS,
        )
      : assembleAggregateResult(
          features,
          vertices,
          forest,
          uniqueTargets,
          mergeKind,
          resultFeatureId,
          props,
          realizedParent,
          emptied,
        );
  if (assembled.status !== MERGE_STATUS.Proposal) return assembled;
  const nameOverride = input.directDomainNameOverride?.trim() ?? '';
  return {
    status: MERGE_STATUS.Proposal,
    proposal: {
      ...assembled.proposal,
      ...(input.laterAnchors === undefined ? {} : { laterAnchors: input.laterAnchors }),
      ...(nameOverride === '' ? {} : { directDomainNameOverride: nameOverride }),
    },
  };
}

/** 結果地物 (および新規上位領域) の存在期間 = 対象群の包絡。 */
function resultPeriodOf(
  byId: ReadonlyMap<FeatureId, Feature>,
  targetIds: readonly FeatureId[],
): { readonly startYear: number; readonly endYear: number } {
  return envelopeOfPeriods(
    targetIds.map((id) => byId.get(id)).filter((f): f is Feature => f !== undefined).map((f) => f.attributes),
  );
}

function leafOptional(
  parentId: FeatureId | undefined,
  kindLabel: string | undefined,
): { kindLabel?: string; parentId?: FeatureId } {
  if (kindLabel !== undefined && parentId !== undefined) return { kindLabel, parentId };
  if (kindLabel !== undefined) return { kindLabel };
  if (parentId !== undefined) return { parentId };
  return {};
}

// --- 末端のみ結合の組み立て (FR-51 / 教訓 5.1 / FR-95) -----------------------

function assembleLeafOnly(
  features: readonly Feature[],
  vertices: VertexStore,
  forest: Forest,
  targetIds: readonly FeatureId[],
  resultFeatureId: FeatureId,
  props: ResolvedProps,
  realizedParent: RealizedParent,
  emptied: ReadonlySet<FeatureId>,
  ids: MergeIdPorts,
  reusable: VertexReuseCheck,
): MergeProposalResult {
  const unioned = unionLeafShapes(forest, vertices, targetIds);
  if (!unioned.ok) {
    return reject('union-rejected', MSG_MERGE_UNION_REJECTED, { targetIds });
  }
  // N-51 / 技術方針 §6.8: 1 辺で経度 180 度以上を渡る形は保存して読み直すと必ず別の形に
  // なるので、頂点を採番する前にここで断る。和が一直線上の頂点を消してできた長い辺は
  // `unionLeafShapes` が元の頂点を挿し直して消す（B265）ので、ここに届くのは、挿し直しても
  // 残る長い辺（格子の上でちょうど一直線ではない点を和が消した場合など）。`unioned.area` は
  // `unionLeafShapes` が 1 本の枝へ寄せた後の **連続経度** の値であり、代表値へ畳むのは
  // buildShapeFromMultiPolygon の中である。代表値の列に掛けると正常な日付変更線またぎ
  // (179° → −179°) が 358° と出て誤爆するので、必ず畳む前のこの位置で見る。述語は
  // `domain/geo/long-edge.ts` の 1 本だけを呼ぶ (教訓 5.29 単一真実源)。
  // 経度をちょうど一周する帯（−120〜240° など）も同じ理由・同じ文で断る。どの辺も短いが、畳むと両端が同じ
  // 座標になり、外周が同じ頂点を 2 回引く（GPT の審査）。戻す前は 360 度の長い辺として断られていた形である。
  if (countLongEdgesInMultiPolygon(unioned.area) > 0 || ringRevisitsCoordinate(unioned.area)) {
    return reject('long-edge', MSG_MERGE_LONG_EDGE, { targetIds });
  }
  // 座標の変わらない元の頂点は id と体をそのまま使う（B136。分割・穴あけと同じ作法）。ただし後ろの
  // 錨に出てくるものは除く（GPT の審査の指摘。`reusable`）。
  const built = buildShapeFromMultiPolygon(
    unioned.area,
    ids,
    buildExistingSeed(forest, vertices, targetIds, reusable),
  );
  if (!isAlternationValid(built.shape)) {
    return reject('hierarchy', MSG_MERGE_INTERNAL, { resultFeatureId });
  }

  // 結果末端地物の生成 (新規 ID; 形状=論理和; 飛び地は複数領土リングで表現)。
  const optional = leafOptional(realizedParent.parentId, props.kindLabel);
  const resultLeaf = createLeafFeature(
    resultFeatureId,
    props.attributes,
    props.color,
    built.shape,
    optional,
  );

  // 旧→新頂点対応写像 (FR-95)。
  const targetVertexIds = collectLeafVertexIds(forest, targetIds);
  const vertexRemap = buildRemap(vertices, targetVertexIds, built.byCoord);

  // 同一性終了: 末端のみ結合では対象全件が消える (FR-50)。
  const deleted = new Set<FeatureId>(targetIds);
  const nextFeatures = removeFeatures(features, new Set<FeatureId>([...deleted, ...emptied]))
    .concat(realizedParent.created)
    .concat(resultLeaf);

  // childIds 再同期 (parentId を単一真実源に集約の childIds を再構築)。末端のみ結合でも
  // 上位領域決定が create / existing の場合、結果末端を当該集約へ付け替える (parentId を
  // 張り替える) ため、その集約の childIds が脱同期する。集約結合パス (assembleAggregateResult)
  // と同一の規約 — persistence / deletion eligibility が childIds を権威データとする
  // (serialize は childIds を verbatim 永続化し projectsEqual も比較する) ため、結果末端を
  // 直接子に持つ親集約 (新規 create / 既存 existing 双方) の childIds を整合させる。
  // parentId が none の場合は付け替えがなく同期は恒等 (changedIds 空)。
  const synced = syncAggregateChildIds(nextFeatures);

  // 頂点ストア: 新規頂点を追加後、結果 after-state (synced.features) が実際に参照する頂点
  // id へ剪定する。入力ストアには無関係地物の私有頂点が含まれるため、剪定しないと結果履歴の
  // スナップショットへそれらが漏れ、後続の無関係な頂点移動が偽の VertexCoordinateDivergence
  // を誘発する (第7波 データ整合)。真に共有される頂点 (union 境界・集約の子境界) は結果地物が
  // 参照するため残り、無関係頂点だけが落ちる。U11 transferSharing が消費する新頂点 body も
  // 結果末端が参照するため保持される。
  const nextVertices = pruneVertexStore(addVertices(vertices, built.vertices), synced.features);

  const createdIds = [...realizedParent.createdIds, resultFeatureId];
  // 既存集約 (existing) の childIds を変更した場合のみ存続変更として報告する。新規 create
  // 集約は createdIds 側で扱うため survivedTouched からは除く。
  const createdIdSet = new Set<FeatureId>(createdIds);
  const survivedTouchedIds = [...synced.changedIds].filter((id) => !createdIdSet.has(id));
  const proposal: MergeProposal = {
    mergeKind: MERGE_KIND.LeafOnly,
    targetIds,
    resultFeatureId,
    nextFeatures: synced.features,
    nextVertices,
    createdIds,
    deletedIds: [...deleted],
    emptiedIds: [...emptied],
    survivedTouchedIds,
    vertexRemap,
    laterAnchors: MERGE_LATER_ANCHORS.EndAtMerge,
  };
  return { status: MERGE_STATUS.Proposal, proposal };
}

// --- 集約のみ / 混在の組み立て (FR-51 / FR-35, 教訓 5.21 / 5.25) -------------

function assembleAggregateResult(
  features: readonly Feature[],
  vertices: VertexStore,
  forest: Forest,
  targetIds: readonly FeatureId[],
  mergeKind: typeof MERGE_KIND.AggregateOnly | typeof MERGE_KIND.Mixed,
  resultFeatureId: FeatureId,
  props: ResolvedProps,
  realizedParent: RealizedParent,
  emptied: ReadonlySet<FeatureId>,
): MergeProposalResult {
  // 同一性を終了する側 = 対象のうち集約 (下位を結果集約へ移して消える)。
  // 同一性を継続する側 = (a) 各集約の直接下位領域、(b) 混在の末端対象。
  const deleted = new Set<FeatureId>();
  const continuingChildren: FeatureId[] = []; // 結果集約の下位になる ID (順序保持)。

  for (const id of targetIds) {
    if (hasChildren(forest, id)) {
      // 集約: 直接下位領域を平坦化して継続子に加える。集約自身は同一性終了。
      deleted.add(id);
      for (const childId of directChildIds(forest, id)) continuingChildren.push(childId);
    } else {
      // 末端 (混在のみ到達): 同一性を保ち下位として継続。
      continuingChildren.push(id);
    }
  }

  // 結果集約地物の生成 (形状属性なし, FR-35; childIds は parentId 張り替え後に同期)。
  const optional = leafOptional(realizedParent.parentId, props.kindLabel);
  const resultAggregate = createAggregateFeature(
    resultFeatureId,
    props.attributes,
    props.color,
    [],
    optional,
  );

  // 親子張り替え (教訓 5.21 参照掃除): 継続子の parentId を結果集約へ。元集約は除去。
  const continuingSet = new Set<FeatureId>(continuingChildren);
  const reparented = features.map((f) =>
    continuingSet.has(f.id) ? withParentId(f, resultFeatureId) : f,
  );

  let nextFeatures: Feature[] = removeFeatures(reparented, new Set<FeatureId>([...deleted, ...emptied]));
  nextFeatures = nextFeatures.concat(realizedParent.created).concat(resultAggregate);

  // childIds 再同期 (parentId を単一真実源に集約の childIds を再構築; persistence /
  // deletion eligibility が childIds を権威データとするため整合維持)。
  const synced = syncAggregateChildIds(nextFeatures);

  const createdIds = [...realizedParent.createdIds, resultFeatureId];
  const proposal: MergeProposal = {
    mergeKind,
    targetIds,
    resultFeatureId,
    nextFeatures: synced.features,
    // 集約結合は頂点を作り直さないが、入力ストアには無関係地物の私有頂点が含まれるため、
    // 結果 after-state (synced.features) が参照する頂点へ剪定して結果履歴への漏洩を防ぐ
    // (第7波 データ整合)。継続子 (集約の子末端) が参照する頂点は残る。
    nextVertices: pruneVertexStore(vertices, synced.features),
    createdIds,
    deletedIds: [...deleted],
    emptiedIds: [...emptied],
    survivedTouchedIds: [...new Set<FeatureId>([...continuingChildren, ...synced.changedIds])],
    vertexRemap: new Map(),
    laterAnchors: MERGE_LATER_ANCHORS.EndAtMerge,
  };
  return { status: MERGE_STATUS.Proposal, proposal };
}

// --- 共通ヘルパ -------------------------------------------------------------

/** 指定 ID 集合の地物を除去した新配列 (順序保持; 入力非破壊)。 */
function removeFeatures(features: readonly Feature[], remove: ReadonlySet<FeatureId>): Feature[] {
  return features.filter((f) => !remove.has(f.id));
}

/** 新規頂点群を追加した新ストア (入力非破壊)。 */
function addVertices(store: VertexStore, vertices: readonly Vertex[]): VertexStore {
  if (vertices.length === 0) return store;
  const byId = new Map(store.byId);
  for (const v of vertices) byId.set(v.id, v);
  return { byId };
}

/**
 * 確定状態 (parentId が単一真実源) から全集約地物の childIds を再構築する。親子張り替えは
 * parentId のみ更新するため集約の childIds は脱同期する。U28 と同型のため将来の単一実装
 * 共有候補だが、本 module では結合確定の作業集合に閉じて適用する。
 */
function syncAggregateChildIds(features: readonly Feature[]): {
  readonly features: readonly Feature[];
  readonly changedIds: ReadonlySet<FeatureId>;
} {
  const forest = buildForest(features);
  const changedIds = new Set<FeatureId>();
  const next = features.map((f) => {
    if (f.kind !== 'aggregate') return f;
    const desired = directChildIds(forest, f.id);
    if (sameIdList(f.childIds, desired)) return f;
    changedIds.add(f.id);
    return withAggregateChildIds(f, desired);
  });
  return { features: next, changedIds };
}

function sameIdList(a: readonly FeatureId[], b: readonly FeatureId[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// --- U13 連携 — MergeProposal → EditProposal<Snapshot> (FR-94, §2.1.5) -------

/**
 * U13 の {@link EditProposal} が結合のために運ぶ不透明スナップショット: 適用後の面情報
 * 集合・頂点ストア・変更 ID 集合・共有継続素材を 1 値に詰める。U13 はこの中身を読まない
 * (Snapshot に総称) — host の applyProposal ポートが展開して結果地物生成 + 元地物消滅 +
 * 下位付け替え + 共有継続 (U11) を不可分に適用する (1 不可分コマンド, FR-94)。
 */
export interface MergeSnapshot {
  readonly mergeKind: MergeKind;
  readonly targetIds: readonly FeatureId[];
  readonly resultFeatureId: FeatureId;
  readonly nextFeatures: readonly Feature[];
  readonly nextVertices: VertexStore;
  readonly createdIds: readonly FeatureId[];
  readonly deletedIds: readonly FeatureId[];
  readonly emptiedIds: readonly FeatureId[];
  readonly survivedTouchedIds: readonly FeatureId[];
  readonly vertexRemap: VertexRemap;
  readonly laterAnchors: MergeLaterAnchors;
  /** 置き場の直轄領の名前（{@link MergeProposal.directDomainNameOverride}）。 */
  readonly directDomainNameOverride?: string;
}

/** 編集案を U13 スナップショット値へ詰める。純粋。 */
export function toMergeSnapshot(proposal: MergeProposal): MergeSnapshot {
  return {
    mergeKind: proposal.mergeKind,
    targetIds: proposal.targetIds,
    resultFeatureId: proposal.resultFeatureId,
    nextFeatures: proposal.nextFeatures,
    nextVertices: proposal.nextVertices,
    createdIds: proposal.createdIds,
    deletedIds: proposal.deletedIds,
    emptiedIds: proposal.emptiedIds,
    survivedTouchedIds: proposal.survivedTouchedIds,
    vertexRemap: proposal.vertexRemap,
    laterAnchors: proposal.laterAnchors,
    ...(proposal.directDomainNameOverride === undefined
      ? {}
      : { directDomainNameOverride: proposal.directDomainNameOverride }),
  };
}

/**
 * 編集案を U13 {@link EditProposal} へ適合する (FR-94 / §2.1.5)。錨を打つ地物は結果
 * 地物 (新規生成された結合結果)。結合の全工程が不透明スナップショットに乗るため、U13 は
 * これを 1 つの不可分アンドゥ単位として確定する。`anchorTime` は確定する時刻 (呼び出し
 * 側が供給)。
 */
export function toMergeEditProposal(
  proposal: MergeProposal,
  anchorTime: TimePoint,
): EditProposal<MergeSnapshot> {
  return createEditProposal(proposal.resultFeatureId, anchorTime, toMergeSnapshot(proposal));
}

// 採番ユーティリティ (テスト・呼び出し側の利便)。
export { asFeatureId, asRingId, asVertexId };
export { MERGE_REJECT };
export type { MergeRejectKind };
export type { LeafFeature };

// テスト専用エクスポート: 入れ子の境界堅牢な包含判定 (bughunt2) を、
// boolean-op による頂点再並びに依存せず決定的に検証するため、整列済みリングから直接
// Shape を組む段だけを公開する (sibling の promotion/direct-domain が buildDirectDomainShape
// を公開しているのと同じ意図)。
export { buildShapeFromMultiPolygon as __test_buildShapeFromMultiPolygon };
export type { BuiltShape as __TestBuiltShape };
