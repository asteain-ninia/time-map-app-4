// U29 — 末端→集約遷移 と 直轄領自動生成・集約地物の自動消滅 (FR-35 / FR-36 / FR-37 /
// FR-39 / FR-41 / FR-94). 全て pure domain (技術方針 2.13): Electron/React/Canvas
// 非依存, Vitest 単体実行可。入力状態を破壊更新しない (Immer 不要の純粋再構築)。
//
// 本 module は所属変更フロー (U28) が「ある末端地物が下位領域を獲得する」結果を渡して
// きたとき起動される遷移変換を提供する。不可分な 1 変換として以下を組み立てる:
//   1. 末端→集約遷移 (FR-36): 元末端地物の同一性 (同一 ID) を保ったまま、その時刻から
//      集約地物として継続させる。名称・種別ラベル・属性・色を引き継ぎ、形状属性を破棄する
//      (判別共用体: 集約地物に shape フィールドが存在しないため、型レベルで形状破棄が保証)。
//   2. 直轄領の差分算出と自動生成 (FR-37): 「元形状 − 下位領域の和」を U06 のラッパ経由で
//      算出し、差分が空 (トレランス内面積ゼロ) でなければ 1 つの直轄領 末端地物を生成して
//      新集約地物の下位領域に追加する。差分が複数片なら 1 直轄領の複数領土リング (飛び地)。
//   3. 集約地物の自動消滅 (FR-41): 遷移後の結果状態で直接下位領域が 0 個になった集約地物を
//      その時刻以降 非存在 (削除) とし、参照掃除・連鎖剪定まで U31 の sweep へ委譲する。
//   4. 構造化結果 (FR-94 / 教訓 5.11): 遷移地物 ID・生成直轄領 ID・消滅集約 ID を返し、
//      U28・選択再解決・整合性維持 (U13) が後続処理を組み立てられるようにする。
//
// 結果状態で判定する (教訓 5.6): 遷移トリガーは操作種別フラグでなく「下位領域を 1 個以上
// 持つか」、自動消滅トリガーは「直接下位領域 0 個か」で判定する。空集合の獲得は遷移しない
// (FR-35 集約地物を空で新設する入口を設けない / 基準 7)。
//
// 確定前検証 (教訓 5.26): 組み立てた結果状態を U08 の階層不変条件検証 (形状=和・隙間なし・
// 最上位同値・循環) へ通し、違反すれば確定せず拒否を返す (テスト可能な戻り値)。

import { withName, type BasicAttributes } from '../attributes';
import {
  FEATURE_KIND,
  commonOptionalOf,
  createAggregateFeature,
  createLeafFeature,
  type AggregateFeature,
  type Feature,
  type LeafFeature,
} from '../feature';
import {
  alignMultiPolygon,
  referenceLonForMultiPolygon,
} from '../geo/index';
import {
  isOk,
  union as geoUnion,
  type GeoMultiPolygon,
} from '../geometry/index';
import { subdivideLongEdges } from '../geo/long-edge';
import { sweepAndPruneAnchor } from '../deletion/sweep';
import { buildForest, directChildIds, hasChildren, type Forest } from '../hierarchy/forest';
import { resolveFeatureArea, resolveLeafShape } from '../hierarchy/resolve-shape';
import { areasEqualWithinTolerance, validateHierarchy } from '../hierarchy/validate';
import {
  asFeatureId,
  asRingId,
  asVertexId,
  type FeatureId,
  type RingId,
  type VertexId,
} from '../ids';
import { nextRawId, type IdGeneratorState, type TimeSource } from '../id-generator';
import type { Vertex, VertexStore } from '../vertex';
import { setVertex } from '../vertex';
import {
  buildDirectDomainShape,
  builtDirectDomainShapeKey,
  collectLeafShapeVertices,
  directDomainName,
} from './direct-domain';
import { shapeKeepsArea, subtractAcrossSeam } from './subtract-across-seam';

// ---------------------------------------------------------------------------
// 公開する判別共用体 — 遷移結果 (spec §成果物)
// ---------------------------------------------------------------------------

export const PROMOTION_STATUS = {
  /** 確定済み: 次状態 + 構造化結果。 */
  Committed: 'committed',
  /** 実行せず (空集合の獲得 = 遷移しない, FR-35 / 基準 7)。 */
  NoOp: 'no-op',
  /** 拒否: 機械可読な拒否種別 + 関与 ID (確定前検証違反など)。 */
  Rejected: 'rejected',
} as const;

export type PromotionStatus = (typeof PROMOTION_STATUS)[keyof typeof PROMOTION_STATUS];

export const PROMOTION_REJECT = {
  /** 遷移対象が存在しない / 末端地物でない (元形状を持たない)。 */
  TargetInvalid: 'target-invalid',
  /** 獲得される下位領域に存在しない ID が含まれる。 */
  ChildMissing: 'child-missing',
  /** 元形状 / 下位領域の和 / 差分が U06 で解決できなかった (退化・不正形状)。 */
  GeometryUnresolved: 'geometry-unresolved',
  /** 確定前の U08 階層不変条件検証で違反が出た (形状=和・隙間なし等)。 */
  HierarchyInvalid: 'hierarchy-invalid',
  /**
   * 遷移集約の派生面積 (下位領域 + 直轄領の和) が元末端地物形状からはみ出す／隙間を
   * 残す (基準 9b)。U08 の checkAggregateShapes は集約に stored shape が無いため inter-
   * child gap しか見ず元形状との一致は検査しない (tautological として省略) ので、本経路
   * で originalShapeMp と双方向比較して直轄領 reparent 誤り・rewrap 誤差・退化を捕える。
   */
  ShapeMismatch: 'shape-mismatch',
} as const;

export type PromotionRejectKind =
  (typeof PROMOTION_REJECT)[keyof typeof PROMOTION_REJECT];

/**
 * 構造化結果 (基準 8 / FR-94 / 教訓 5.11): 後続の選択再解決・整合性検証が組み立てられる
 * 最小情報。テストで厳密比較できる。
 */
export interface PromotionOutcome {
  /** 集約地物へ遷移した地物の識別子 (同一性保持: 元末端地物と同一 ID)。 */
  readonly promotedFeatureId: FeatureId;
  /** 自動生成した直轄領 末端地物の識別子 (生成した場合のみ; 差分空なら undefined)。 */
  readonly directDomainFeatureId?: FeatureId;
  /** 自動消滅させた集約地物の識別子集合 (連鎖剪定含む; 無ければ空)。 */
  readonly disappearedFeatureIds: readonly FeatureId[];
}

/** 確定済み遷移: 適用後の状態 + 構造化結果。状態は錨スナップショット相当 (FR-54)。 */
export interface PromotionCommitted {
  readonly status: typeof PROMOTION_STATUS.Committed;
  /** 遷移時刻以降の地物集合 (新集約・直轄領を含み、消滅集約を除く)。 */
  readonly nextFeatures: readonly Feature[];
  /** 直轄領が参照する新規頂点を追加した頂点ストア (元ストアは不変)。 */
  readonly nextVertices: VertexStore;
  /** 次の id-generator 状態 (直轄領・頂点・リング採番後)。呼び出し側が引き継ぐ。 */
  readonly idState: IdGeneratorState;
  readonly outcome: PromotionOutcome;
}

export interface PromotionNoOp {
  readonly status: typeof PROMOTION_STATUS.NoOp;
}

export interface PromotionRejected {
  readonly status: typeof PROMOTION_STATUS.Rejected;
  readonly kind: PromotionRejectKind;
  /** 関与した地物 ID (拒否理由の機械可読詳細)。 */
  readonly featureIds: readonly FeatureId[];
}

export type PromotionResult = PromotionCommitted | PromotionNoOp | PromotionRejected;

function rejected(kind: PromotionRejectKind, featureIds: readonly FeatureId[]): PromotionRejected {
  return { status: PROMOTION_STATUS.Rejected, kind, featureIds };
}

// ---------------------------------------------------------------------------
// 入力契約 (U28 → 本ユニット; spec §依存 U28)
// ---------------------------------------------------------------------------

export interface PromoteToAggregateInput {
  /** 現在状態 (遷移時刻のスナップショットの地物集合)。 */
  readonly features: readonly Feature[];
  /** 形状解決用の頂点ストア (元末端地物・下位領域の形状を参照)。 */
  readonly vertices: VertexStore;
  /** 下位領域を獲得する末端地物の識別子。 */
  readonly targetId: FeatureId;
  /**
   * 獲得される下位領域の識別子集合。これらは既に `features` 上で `targetId` を親と
   * する (U28 が parentId 張り替え済みの状態を渡す) こと。空集合は遷移しない
   * (FR-35 / 基準 7: 集約地物を空で新設しない)。
   */
  readonly acquiredChildIds: readonly FeatureId[];
  /** 直轄領 名称の上書き値 (任意; U28 のダイアログが収集)。 */
  readonly directDomainNameOverride?: string;
  /** 新規地物・頂点・リング採番用の id-generator 状態。 */
  readonly idState: IdGeneratorState;
  /** 採番用の時刻ソース (注入, 教訓 5.15)。 */
  readonly now: TimeSource;
}

// ---------------------------------------------------------------------------
// 形状解決ヘルパ (R3 seam-unwrap を通してから U06 へ)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 直轄領生成コア (FR-37) — U29 promote と U28 affiliation の単一真実源 (教訓 5.29)
// ---------------------------------------------------------------------------

/** 直轄領 末端地物の id 採番ポート (頂点・リング・地物; 注入・決定的, NFR 5.8)。 */
export interface DirectDomainMintPorts {
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
  readonly nextFeatureId: () => FeatureId;
}

/** {@link buildDirectDomainForLeaf} の結果 (判別共用体)。 */
export type DirectDomainForLeafResult =
  | {
      readonly kind: 'domain';
      /** 生成した直轄領 末端地物 (parentId = leaf.id)。 */
      readonly directDomain: LeafFeature;
      /** 直轄領が参照する新規頂点 (呼び出し側が頂点ストアへマージする)。 */
      readonly newVertices: readonly Vertex[];
      /** 解決済みの元形状 (呼び出し側の後続検査で再利用; 二重解決回避)。 */
      readonly originalShape: GeoMultiPolygon;
    }
  | { readonly kind: 'empty'; readonly originalShape: GeoMultiPolygon }
  | {
      readonly kind: 'unresolved';
      /**
       * `long-edge`: 打ち直しても経度 180 度以上の辺が残った。
       * `area-mismatch`: 長い辺は無いが、保存して読み直した形の面積が差分の結果と合わない。
       * どちらも確定すると形が黙って変わるので、呼び出し側は確定を断る（B105）。`diff` は集合演算が
       * 断った場合、`add-up` は 面 = 差分 + 共通部分 が合わない場合（B108。面積の話なので
       * `area-mismatch` と同じ文で断る）。
       */
      readonly stage: 'original' | 'children' | 'diff' | 'add-up' | 'build' | 'long-edge' | 'area-mismatch';
    };

/**
 * FR-37 直轄領 materialisation for ONE 末端地物 `leaf` that is `childIds` を獲得したとき。
 * 「元形状 − 下位領域の和」を U06 経由 (seam 整列, 単一真実源) で算出し、非空なら 1 つの
 * 直轄領 末端地物 (parentId = leaf.id, 既定名称「<元名> 直轄領」) と参照する新規頂点を
 * 生成して返す。差分が空 (子が親を完全被覆) なら 'empty' (直轄領不要, 退化ガード)。形状・
 * 差分が U06 で解決できなければ 'unresolved' (段階付き; 呼び出し側が拒否/フォールバック判断)。
 *
 * U29 promote (subdivision) と U28 buildProposalForLeaves (直轄化/自治化) が共有する。純粋。
 *
 * 直轄化の意味論: 獲得下位領域は `leaf` の元形状の内側である必要はない。派生集約面積 =
 * 元形状 ∪ 子の和 (直轄領が元形状を保存し、子が自らの面積を足す)。本関数は
 * 「派生面積 == 元形状」を強制しない (それは promote の純 subdivision 契約 基準 9b)。
 * subdivision を要求する呼び出し側は本関数の後に自前で areasEqual を検査する。
 *
 * `forest` は各 `childIds` が既に `leaf` を親とする状態上で構築されていること (各子の派生
 * 形状が解決できるように; 子の解決は `leaf` 自身の依然存在する形状に依存しない)。
 */
export function buildDirectDomainForLeaf(
  leaf: LeafFeature,
  forest: Forest,
  childIds: readonly FeatureId[],
  vertices: VertexStore,
  ports: DirectDomainMintPorts,
  nameOverride?: string,
  /**
   * 同じ直轄領の前の区間で採番した頂点（`materializeDirectDomainOverTime` が区間を古い順に作るときに渡す）。
   * 元の面・子の頂点より後に、同じ座標に当てる候補にだけ使う（消えた点を辺へ戻す候補には入れない）。区間ごとに
   * 採番し直すと、親の辺と子の辺の交点のような直轄領だけの頂点が年によって別の id になり、前の区間の id へ
   * 吸着した地物や、板で溶接した下位領域と、後の区間で共有が切れる（取り込み後の GPT の審査）。
   */
  earlierMinted: readonly Vertex[] = [],
): DirectDomainForLeafResult {
  const originalShape = resolveLeafShape(leaf.shape, vertices);
  if (originalShape === undefined) return { kind: 'unresolved', stage: 'original' };

  const childUnion = unionChildAreas(forest, vertices, childIds);
  if (childUnion === undefined) return { kind: 'unresolved', stage: 'children' };

  // **元の面の頂点 id を座標の一致で引き継ぐ**（B39 の手直し 2 回目 / 検証 2-4。開発ガイドの
  // 「共有する点は 1 つの出どころから」）。分け残しの外周は元の面の外周そのものなので、新しく
  // 採番すると、元の面と境を共有していた隣との共有が黙って切れる（座標は同じなので検査も
  // 何も言わない。あとで隣の境の頂点を動かすと分け残しが付いてこない）。
  // **子との境の頂点も、子の頂点 id を引き継ぐ**（B192。子孫の末端の形が引く頂点を同じ照合に
  // 足す。`collectLeafShapeVertices`）。差分の結果に残る子の角は子の頂点そのものなので、座標の
  // 照合で子の id に当たり、あとで子の角を動かすと分け残しも一緒に動く（FR-30。穴も重なりも
  // 出ない。B152・B194）。元の面の頂点を先に並べるので、同じ座標に元の面と子の別 id があれば
  // 元の面の id が勝つ（隣との共有を切らない）。親の辺と子の辺の交点（はみ出した子。B193）は
  // どちらの頂点でもないので、今までどおり新しく採番する。
  const ownVertices = directDomainReuseVertices(leaf, forest, vertices, childIds);
  // 子を全部の周で引き、引けたことを確かめ、集合演算が消した点を打ち直す（B108・B105）。
  const subtracted = subtractAcrossSeam(
    originalShape,
    childUnion,
    ownVertices.map((v) => v.coordinate),
  );
  if (subtracted.kind === 'rejected') return { kind: 'unresolved', stage: subtracted.stage };
  // 差分が空 (U06 トレランス内面積ゼロ) → 直轄領を生成しない (退化ガード)。
  if (subtracted.kind === 'empty') return { kind: 'empty', originalShape };
  const built = buildDirectDomainShape(
    subtracted.shape,
    {
      nextVertexId: ports.nextVertexId,
      nextRingId: ports.nextRingId,
    },
    [...ownVertices, ...earlierMinted],
  );
  if (built === undefined) return { kind: 'unresolved', stage: 'build' };
  // **保存して読み直した形の面積を検算する**（所属変更には面積の守りがここしか無い）。
  if (!shapeKeepsArea(built.shape, built.vertices, subtracted.area)) {
    return { kind: 'unresolved', stage: 'area-mismatch' };
  }

  const look = directDomainLookOf(leaf, nameOverride);
  // 直轄領は新集約地物 (= leaf.id) の下位領域。
  // **分け残しの印をここで立てる**（所有者の裁定 2026-09-07: 名前でなくデータの印で
  // 見分ける）。直轄領を生む経路（所属変更・細分・読み込みの修復）はすべてこの関数を
  // 通るので、印を立てる所はここ 1 か所である。名前は上書きされても印は残る。
  const directDomain = createLeafFeature(ports.nextFeatureId(), look.attributes, look.color, built.shape, {
    parentId: leaf.id,
    directDomain: true,
  });
  return { kind: 'domain', directDomain, newVertices: built.vertices, originalShape };
}

/**
 * `leaf` から作る直轄領の名前・属性・色（既定の名前「<元名> 直轄領」か `nameOverride`、ほかの属性と色は `leaf` から
 * 引き継ぐ）。{@link buildDirectDomainForLeaf} と、確定の年の行き先から全部の区間の直轄領を作る合体の確定
 * （`MaterializeOverTimeOptions.directDomainLookSource`）が通る 1 本。純粋。
 */
export function directDomainLookOf(
  leaf: LeafFeature,
  nameOverride?: string,
): { readonly attributes: BasicAttributes; readonly color: LeafFeature['color'] } {
  return { attributes: withName(leaf.attributes, directDomainName(leaf.attributes.name, nameOverride)), color: leaf.color };
}

/**
 * {@link buildDirectDomainForLeaf} が `leaf` と `childIds` から作る直轄領の **形の鍵**: 実際に組み立てた直轄領の輪ごとの、
 * 各点の座標と引く頂点 id（使い回した頂点の id。新しく採番する点は id を入れない）。親の形と子の和が同じ間は、
 * この鍵が同じなら作る直轄領も同じ（座標も引く id も）。作る 1 本をそのまま通すので、作り方とずれない。
 *
 * - 和の内側にある継ぎ目の点（隣り合う子が共有する、境に乗らない点）は直轄領が引かないので、動いても鍵は変わらない
 *   （B200）。親の外にある子（B193）が動くだけでも変わらない。
 * - 子の頂点の id だけが同じ座標で付け替わる年は、直轄領が引く id が変わるので鍵も変わる（B205）。同じ座標に元の面や
 *   別の子の頂点があれば、作るときと同じ並びで先の頂点が勝つ。
 * - 輪の始まりと輪の並びは揃えてから比べる（集合演算の出力の並びの違いで割らない）。
 *
 * 子が親を覆い尽くすなら `"empty"`、作れなければ `undefined`（作るときも失敗する）。純粋。
 */
export function directDomainShapeKey(
  leaf: LeafFeature,
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): string | undefined {
  // 新しく採番する点は、鍵では id を持たない（年ごとに採番し直すので比べない）。見分けるのは **ここで振った頂点 id の
  // 集合** で、id の形（接頭辞）では見分けない（B214。同じ接頭辞を持つ本物の id が同じ座標で付け替わっても鍵が
  // 変わらなかった）。仮の id は頂点ストアに既にある id を避けて振る（本物の id と同じ文字列になると、その本物の
  // 点が「振った点」と読まれる）。輪・地物の仮の id は鍵に入らないので、頂点とは別の連番で振る。
  let n = 0;
  const minted = new Set<VertexId>();
  const mintVertex = (): VertexId => {
    let id = asVertexId(`\u0000minted:${String((n += 1))}`);
    while (store.byId.has(id)) id = asVertexId(`\u0000minted:${String((n += 1))}`);
    minted.add(id);
    return id;
  };
  let others = 0;
  const result = buildDirectDomainForLeaf(leaf, forest, childIds, store, {
    nextVertexId: mintVertex,
    nextRingId: () => asRingId(`key-ring-${String((others += 1))}`),
    nextFeatureId: () => asFeatureId(`key-feature-${String((others += 1))}`),
  });
  if (result.kind === 'unresolved') return undefined;
  if (result.kind === 'empty') return JSON.stringify('empty');
  return builtDirectDomainShapeKey(result.directDomain.shape, result.newVertices, minted);
}

/** 直轄領が座標の照合で使い回す頂点: 元の面の頂点を先に、子孫の末端の頂点をあとに（上の注記）。 */
function directDomainReuseVertices(
  leaf: LeafFeature,
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): Vertex[] {
  return [
    ...collectLeafShapeVertices(new Map([[leaf.id, leaf]]), new Map(), store, [leaf.id]),
    ...collectLeafShapeVertices(forest.byId, forest.childrenOf, store, childIds),
  ];
}

// ---------------------------------------------------------------------------
// 公開: 末端→集約遷移 (spec §成果物 主関数)
// ---------------------------------------------------------------------------

/**
 * `(現在状態, 遷移対象, 獲得下位領域, 名称上書き, 採番状態) → 遷移結果`。
 *
 * 遷移・直轄領生成・自動消滅を 1 つの不可分変換として組み立て、確定前に U08 検証へ通す。
 * 純粋: 入力は破壊しない。空集合の獲得は NoOp (FR-35 / 基準 7)。
 */
export function promoteLeafToAggregate(input: PromoteToAggregateInput): PromotionResult {
  const { features, vertices, targetId, acquiredChildIds, idState, now } = input;

  // 空集合の獲得は遷移しない (FR-35 集約地物を空で新設する入口なし / 基準 7)。
  if (acquiredChildIds.length === 0) {
    return { status: PROMOTION_STATUS.NoOp };
  }

  const byId = new Map<FeatureId, Feature>(features.map((f) => [f.id, f] as const));
  const target = byId.get(targetId);
  if (target === undefined || target.kind !== FEATURE_KIND.Leaf) {
    return rejected(PROMOTION_REJECT.TargetInvalid, [targetId]);
  }

  // 獲得下位領域の存在検査。
  for (const cid of acquiredChildIds) {
    if (!byId.has(cid)) return rejected(PROMOTION_REJECT.ChildMissing, [cid]);
  }

  // --- id 採番ポート (新規生成 ID は復元可能な形で結果へ; 教訓 5.20 / 5.37) -----
  const existing = new Set<string>(features.map((f) => f.id));
  for (const v of vertices.byId.keys()) existing.add(v);
  let gen: IdGeneratorState = idState;
  const mint = (prefix: string): string => {
    const r = nextRawId(prefix, gen, now, existing);
    gen = r.state;
    existing.add(r.value);
    return r.value;
  };

  // --- 元形状 − 下位領域の和 → 直轄領 末端地物 (FR-37; 単一真実源 buildDirectDomainForLeaf,
  //     教訓 5.29) --------------------------------------------------------------
  // 形状解決 (resolveLeafShape) + 下位領域の和 (forest 経由 resolveFeatureArea, 片落とし
  // 禁止 教訓 5.1) + seam 整列差分 + buildDirectDomainShape を共有コアへ委譲する。差分が
  // 空 (子が親を完全被覆) なら直轄領を生成しない (基準 3)。
  const forestBefore = buildForest(features);
  const domain = buildDirectDomainForLeaf(
    target as LeafFeature,
    forestBefore,
    acquiredChildIds,
    vertices,
    {
      nextVertexId: () => asVertexId(mint('v')),
      nextRingId: () => asRingId(mint('r')),
      nextFeatureId: () => asFeatureId(mint('f')),
    },
    input.directDomainNameOverride,
  );
  if (domain.kind === 'unresolved') {
    // 元形状 / 下位領域の和 / 差分 / 直轄領形状 が U06 で解決できなかった (退化・不正形状)。
    // 子の和 段は獲得下位領域、それ以外は遷移対象を関与 ID として報告する (基準 9 / 教訓 5.26)。
    const ids = domain.stage === 'children' ? [...acquiredChildIds] : [targetId];
    return rejected(PROMOTION_REJECT.GeometryUnresolved, ids);
  }
  const originalShapeMp = domain.originalShape;
  let directDomain: LeafFeature | undefined;
  let nextVertices = vertices;
  if (domain.kind === 'domain') {
    directDomain = domain.directDomain;
    for (const v of domain.newVertices) nextVertices = setVertex(nextVertices, v);
  }

  // --- 末端→集約遷移 (FR-36): 同一 ID・属性引き継ぎ・形状破棄 -----------------
  // 直接下位領域 = 獲得分 + (生成された) 直轄領。
  const childIds: FeatureId[] = [...acquiredChildIds];
  if (directDomain !== undefined) childIds.push(directDomain.id);
  const promoted = promoteFeature(target as LeafFeature, childIds);

  // --- 適用後の地物集合を組み立てる (純粋再構築) -----------------------------
  // 元末端地物を集約へ差し替え、直轄領を末尾に追加する。
  const applied: Feature[] = features.map((f) => (f.id === targetId ? promoted : f));
  if (directDomain !== undefined) applied.push(directDomain);

  // --- 集約地物の自動消滅 + 参照掃除 + 連鎖剪定 (FR-41 / 教訓 5.6 / 5.21) -----
  // 遷移後の結果状態で直接下位領域 0 個になった集約地物を消滅させる。獲得により元親を
  // 失った集約が空になるケース等を、明示削除起点なしで結果状態から検出する (教訓 5.6)。
  // 遷移したばかりの集約 (promoted) と新規直轄領は除外する (空ではないため通常該当
  // しないが、保険として除外集合に入れる)。
  const protectedIds = new Set<FeatureId>([targetId]);
  if (directDomain !== undefined) protectedIds.add(directDomain.id);
  const emptied = emptiedAggregateIds(applied, protectedIds);
  const swept = sweepAndPruneAnchor(applied, emptied);

  // --- 集約地物 childIds の再同期 (parentId が単一真実源; persistence/eligibility
  //     は childIds を権威データとして扱うため確定前に同期, U28 と同じ規律) -------
  const synced = syncAggregateChildIds(swept.features);

  // --- 確定前検証 (教訓 5.26 / U08): 形状=和・隙間なし・最上位同値・循環 --------
  const validation = validateHierarchy(synced.features, { vertexStore: nextVertices });
  if (!validation.ok) {
    const ids = new Set<FeatureId>();
    for (const v of validation.violations) for (const id of v.featureIds) ids.add(id);
    return rejected(PROMOTION_REJECT.HierarchyInvalid, [...ids]);
  }

  // --- 形状保存検証 (基準 9b / 教訓 5.26): 集約派生面積 = 元末端地物形状 -----------
  // U08 の checkAggregateShapes は集約に stored shape が無いため inter-child gap しか
  // 検査せず、結果集約面積が元形状からはみ出す／隙間を残す不正構成 (直轄領 reparent 誤り・
  // rewrap 誤差・退化) を検出できない。ここで遷移集約の派生面積を forest から解決し、
  // originalShapeMp と seam を考慮した双方向差分比較 (areasEqualWithinTolerance) で拒否する。
  //
  // R3 注意 (世界端): seam (経度 ±180) をまたぐと比較が窓ズレを起こす。promotedArea は
  // 子 (生 representative 座標) + 直轄領 (rewrapRing 済み representative 座標) を U06 で
  // representative 空間 union した結果なので、seam をまたぐ領域は ±180 で分断され別片
  // (例: [170,180] と [-180,-170]) になる。一方 originalShapeMp は resolveLeafShape の
  // 非展開出力で、seam をまたぐ単一リング ([170,-170,...]) は polygon-clipping には世界の
  // 大半を覆うボックスに見える。両者を素朴に (あるいは片ごとに独立 unwrap して) 比較すると、
  // 分断片が別々の 360° 窓 ([170,180] と [-180,-170]) に置かれて連結せず、正当な seam 遷移を
  // false 拒否する (基準10 回帰)。そこで areasEqualWithinTolerance で双方を連続座標へ展開し、
  // 一方を ±360° 世界ラップ replica で整列してから U06 双方向差分が空になるかを判定する。
  const syncedForest = buildForest(synced.features);
  const promotedArea = resolveFeatureArea(syncedForest, nextVertices, targetId);
  if (promotedArea.status !== 'ok') {
    return rejected(PROMOTION_REJECT.GeometryUnresolved, [targetId]);
  }
  if (!areasEqualWithinTolerance(promotedArea.area, originalShapeMp)) {
    return rejected(PROMOTION_REJECT.ShapeMismatch, [targetId]);
  }

  const outcome: PromotionOutcome = {
    promotedFeatureId: targetId,
    ...(directDomain !== undefined ? { directDomainFeatureId: directDomain.id } : {}),
    disappearedFeatureIds: [...swept.removedIds],
  };

  return {
    status: PROMOTION_STATUS.Committed,
    nextFeatures: synced.features,
    nextVertices,
    idState: gen,
    outcome,
  };
}

// ---------------------------------------------------------------------------
// 末端→集約遷移の実体 (FR-36): 同一性保持・属性引き継ぎ・形状破棄
// ---------------------------------------------------------------------------

/**
 * 元末端地物を、その同一性 (同一 ID) を保ったまま集約地物へ遷移させる (FR-36)。名称・
 * 種別ラベル・作業メモと参照名 (FR-98)・属性・色・親 (上位領域参照) を引き継ぎ、形状属性 (Shape)
 * は破棄する。
 *
 * 形状破棄は判別共用体で型レベル保証される: AggregateFeature に `shape` フィールドが
 * 存在しないため、引き継ぎ漏れや形状残留は表現不能 (技術方針 2.1 / FR-35)。
 *
 * 引き継ぐ任意共有フィールド (kindLabel / parentId / detailDocument / referenceName) の組み立ては
 * `commonOptionalOf` (feature.ts, 単一真実源 教訓 5.29/5.30) へ委譲する。以前は
 * toShapelessAggregate と本関数が同じ分岐を重複実装しており、FR-98 detailDocument
 * 追加時に本経路だけ運搬漏れするサイレント損失 (昇格で文書が消える) を作り込めた —
 * 共有ヘルパ経由なら1経路だけ漏れる状態が表現不能になる。
 */
export function promoteFeature(
  leaf: LeafFeature,
  childIds: readonly FeatureId[],
): AggregateFeature {
  return createAggregateFeature(
    leaf.id,
    leaf.attributes,
    leaf.color,
    childIds,
    commonOptionalOf(leaf),
  );
}

// ---------------------------------------------------------------------------
// 下位領域の和 (片落とし禁止 教訓 5.1; 派生形状の単一解決判定 教訓 5.29)
// ---------------------------------------------------------------------------

/** 獲得下位領域それぞれの派生形状 (U08 単一解決) を U06 union で全片合成する。 */
function unionChildAreas(
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): GeoMultiPolygon | undefined {
  let acc: GeoMultiPolygon = [];
  for (const cid of childIds) {
    const res = resolveFeatureArea(forest, store, cid);
    if (res.status !== 'ok') return undefined;
    // R3 seam alignment (audit root cause A): each child area is resolved from RAW
    // stored representatives, so a child whose territory straddles the seam (or
    // whose vertex list merely starts on the opposite seam side from the
    // accumulator) sits ~360° away from the running union. Unioned as-is, two
    // seam-adjacent children (+179 / −179, ~2° apart) are ~358° apart and the union
    // scatters them instead of joining them. Anchor BOTH operands onto ONE common
    // branch (the accumulator's outer-ring reference, falling back to the child's
    // when the accumulator is empty) through the single alignment source of truth
    // before the op (単一真実源 — same helper the resolve-shape union path uses).
    // Identity for single-branch (non-seam) inputs, so the common case is unchanged.
    const ref =
      acc.length > 0 ? referenceLonForMultiPolygon(acc) : referenceLonForMultiPolygon(res.area);
    const merged = geoUnion(alignMultiPolygon(acc, ref), alignMultiPolygon(res.area, ref));
    if (!isOk(merged)) return undefined;
    // 和の結果の長い辺は、次の整列で別の形になるので先に刻む（B105）。
    acc = subdivideLongEdges(merged.result);
  }
  return acc;
}

// ---------------------------------------------------------------------------
// 自動消滅判定 (結果状態 教訓 5.6) + childIds 再同期 (U28 と同じ規律)
// ---------------------------------------------------------------------------

/**
 * 遷移後の地物集合で、直接下位領域 0 個になった集約地物の ID を返す (結果状態判定,
 * 教訓 5.6)。`protectedIds` (遷移した集約・新規直轄領) は除外する。判別は kind が
 * aggregate かつ forest 上の直接子が 0 個か (経路ではなく結果状態で判定)。
 */
export function emptiedAggregateIds(
  features: readonly Feature[],
  protectedIds: ReadonlySet<FeatureId>,
): ReadonlySet<FeatureId> {
  const forest = buildForest(features);
  const out = new Set<FeatureId>();
  for (const f of features) {
    if (protectedIds.has(f.id)) continue;
    if (f.kind !== FEATURE_KIND.Aggregate) continue;
    if (!hasChildren(forest, f.id)) out.add(f.id); // 結果状態: 下位 0 件 (教訓 5.6)。
  }
  return out;
}

/**
 * 確定状態 (parentId が単一真実源) から全集約地物の childIds を再構築する。遷移・張り
 * 替え・sweep 後の parentId 関係を権威ソースとして childIds を再生成し、脱同期を解消
 * する (U28 buildProposalForLeaves と同じ規律; persistence / deletion eligibility が
 * childIds を権威データとして扱うため)。
 */
export function syncAggregateChildIds(features: readonly Feature[]): {
  readonly features: readonly Feature[];
  readonly changedIds: ReadonlySet<FeatureId>;
} {
  const forest = buildForest(features);
  const changedIds = new Set<FeatureId>();
  const next = features.map((f) => {
    if (f.kind !== FEATURE_KIND.Aggregate) return f;
    const desired = directChildIds(forest, f.id);
    if (sameIdList(f.childIds, desired)) return f;
    changedIds.add(f.id);
    return { ...f, childIds: desired };
  });
  return { features: next, changedIds };
}

function sameIdList(a: readonly FeatureId[], b: readonly FeatureId[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}
