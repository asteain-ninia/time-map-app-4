// UI 層（地図）に属する純粋なアダプターである。現在のストアのスナップショットとドメインの参照関数
// 群から、U36 の {@link ComposeInput} を組み立てる。App の組み立て起点が右クリックメニューの入力を
// 構築する場所をここ 1 か所にまとめることで、App.tsx を薄く保つ（教訓 5.13 / 5.29）。
// これにより、環境依存なしで Vitest から組み立て処理をテストできる（技術方針 2.5）。
//
// 組み立ての規則自体は再実装しない。それは U36 の `composeContextMenu` の役割である。
// このモジュールは、セッションの元の選択状態、モード、アクティブなツール、当たり判定の結果、
// 表示位置、および注入された 3 つの参照関数を `ComposeInput` の形式へ写像するだけである。
// 3 つの参照関数は、アプリ内の他の場所が既に導出している単一の真実源である。
//
// - `featureKindLookup`: `featureByIdAt` を使用する。描画や当たり判定と同じ、
//   その歴上点で有効な地物を解決する（教訓 5.3 / 5.29）。
// - `ownerLookup`: `resolveDisplayFor(...).owners` を使用する。
//   当たり判定でつかむ頂点と選択修復が参照する、つかめる頂点から所有地物への対応表である。
//   これは先に見つかった所有者を優先する単一値の対応表（`VertexId → FeatureId`）であり、
//   選択集合を頂点ごとの異なる所有者に基づいて Single / Multi / Unknown に分類する。
//   1 つの頂点の共有関係を表すことはできず、表す必要もない。
//   頂点が共有されているかどうかは、別の `sharedLookup` が担う。
// - `sharedLookup`: `shared-vertex-derivation.sharedVertexIdsFor` を使用する。
//   階層深度に依存しない元の集合であり、FR-30 のマーカー描画および FR-33 の共有解除が扱うものと
//   同じである。
//
// `canEdit` はシェルの単一の権限判定関数（`permissions.canEdit`）から取得する。
// これにより、メニューの閲覧専用判定はメニューバーやショートカットと同じ単一の真実源を参照する
// （教訓 5.13）。View では `NO_MENU`、Add / Edit では編集可能となる。

import {
  MENU_TOOL_KIND,
  composeContextMenu,
  menuTargetFeatureId,
  resolveMenuTarget,
  type AxisEmphasisLookup,
  type ComposeInput,
  type ContextMenuModel,
  type FeatureKindLookup,
  type MenuPosition,
  type MenuToolKind,
  type NoMenu,
  type SharedVertexLookup,
} from '../../domain/context-menu/index';
import type { FeatureId } from '../../domain/ids';
import {
  EMPTY_CONTEXT,
  HIT_KIND,
  analyzeVertexContext,
  type HitResult,
  type SelectionState,
  type VertexOwnerLookup,
} from '../../domain/selection/index';

import { canEdit } from '../shell/permissions';
import { TOOL_ID } from '../shell/tools';
import type { EditMode, ToolId } from '../state/session';

/**
 * 組み立て処理が必要とする 3 つのドメイン参照関数群である。
 * いずれも単一の真実源であり、詳細はモジュール先頭の注釈を参照する。
 */
export interface MenuLookups {
  readonly featureKindLookup: FeatureKindLookup;
  readonly sharedLookup: SharedVertexLookup;
  readonly ownerLookup: VertexOwnerLookup;
}

/**
 * アクティブなツールを、表示項目を切り替える U36 のツール分類に対応付ける（FR-96 受け入れ基準 4）。
 * 分割ツールでは既に分割中であるため、重複する「分割」項目を除外する。
 * 形状編集ツールは別の分類とする。それ以外（`null` を含む）は既定の Select 分類とする。
 * 文字列リテラルを直接使わず、`TOOL_ID` 定数を経由する（教訓 5.19）。
 */
export function toMenuToolKind(activeTool: ToolId | null): MenuToolKind {
  switch (activeTool) {
    case TOOL_ID.EditKnife:
      return MENU_TOOL_KIND.Knife;
    case TOOL_ID.EditVertex:
    case TOOL_ID.EditRing:
    case TOOL_ID.EditDrill:
      return MENU_TOOL_KIND.ShapeEdit;
    default:
      return MENU_TOOL_KIND.Select;
  }
}

/** 右クリックメニューを組み立てる際のストアスナップショットと文脈情報である。 */
export interface ComposeInputArgs {
  readonly selection: SelectionState;
  readonly mode: EditMode;
  readonly activeTool: ToolId | null;
  /** 右クリック位置の当たり判定結果（地物本体、頂点、辺、または空白領域）である。 */
  readonly hit: HitResult;
  /** メニューを開く位置（画面座標のピクセル単位）である。 */
  readonly position: MenuPosition;
  readonly lookups: MenuLookups;
  /**
   * セッションフィルターの地物ごとの強調集合（`store.filter.emphasizedIds`）である。
   * 値を加工せずにそのまま渡す。描画処理が強調を解決するのと同じ値であるため、
   * メニューの強調／強調解除項目が地図の表示と食い違わない（FR-113 Phase 2、教訓 5.29）。
   */
  readonly emphasizedFeatureIds: ReadonlySet<FeatureId>;
  /**
   * この地物が種別軸または深度軸によって既に強調されているかを返す関数である。
   * 呼び出し側が、地図描画と同じ FR-113 の判定結果（`resolveFilteredDisplay`）から、
   * 上記の地物ごとの強調集合を除いて導出する。強調／強調解除項目を有効にするか無効表示にするかを
   * 決定する（{@link ComposeInput.axisEmphasisLookup} を参照）。
   * App 側が渡し忘れて「表示内容と実際の動作が異なる」2 状態の出し分けに後退しないよう、
   * 省略不可の必須項目としている。
   */
  readonly axisEmphasisLookup: AxisEmphasisLookup;
  /**
   * 現在表示している年にこの地物の歴史の錨が既にあるかを問い合わせる関数である（増分 2 の手直し A5
   * / GPT#9）。
   *
   * 組み立て処理は純粋関数であり歴史の錨の系列を知らないため、対象の地物 ID をここで 1 回
   * 解決してから呼び出し側に確認する。省略した場合は従来どおり有効として表示する。
   * 実際に選択したときの実行可否は App 側のコマンドの `canRun` 1 か所が判定する。
   * したがってこれは二重の検査ではなく、項目の出し分けに使う情報である（教訓 5.13 / 5.30）。
   */
  readonly hasAnchorAt?: ((featureId: FeatureId) => boolean) | undefined;
  readonly endHereRefusal?: ((featureId: FeatureId) => ComposeInput['endHereRefusal']) | undefined;
  /**
   * 現在印を付けてある地物の集合である（`markedFeatures`、増分 7 / 設計書 §D.5）。
   * 省略した場合は空集合として扱われ、印に関する項目自体が表示されない。
   */
  readonly markedFeatureIds?: ReadonlySet<FeatureId> | undefined;
  /**
   * 現在表示している歴上点が年の途中である場合の表記文字列である。
   * 項目名と無効理由の表示に使用する。
   */
  readonly monthDay?: string | undefined;
  readonly isIndividuallyHidden?: ((featureId: FeatureId) => boolean) | undefined;
}

/**
 * 現在のストアスナップショットと参照関数群から、U36 の {@link ComposeInput} を組み立てる純粋
 * 関数である。頂点選択コンテキストは注入された所有者参照関数で解析する。
 * これはプロパティパネルが読む U22 と同じ単一の真実源である。
 * `hitVertexId` には右クリックした頂点が入る。`canEdit` は単一の権限判定関数から取得する。
 */
export function buildComposeInput(args: ComposeInputArgs): ComposeInput {
  const {
    selection,
    mode,
    activeTool,
    hit,
    position,
    lookups,
    emphasizedFeatureIds,
    axisEmphasisLookup,
  } = args;
  const markedFeatureIds = args.markedFeatureIds;
  const vertexContext =
    selection.vertexIds.size === 0
      ? EMPTY_CONTEXT
      : analyzeVertexContext(selection.vertexIds, lookups.ownerLookup);
  const hitVertexId = hit.kind === HIT_KIND.Vertex ? hit.vertexId : null;
  return {
    activeFeature: selection.activeFeature,
    vertexIds: selection.vertexIds,
    vertexContext,
    hitVertexId,
    position,
    toolKind: toMenuToolKind(activeTool),
    canEdit: canEdit(mode),
    featureKindLookup: lookups.featureKindLookup,
    sharedLookup: lookups.sharedLookup,
    emphasizedFeatureIds,
    axisEmphasisLookup,
    isIndividuallyHidden: args.isIndividuallyHidden,
    ...(markedFeatureIds === undefined ? {} : { markedFeatureIds }),
    monthDay: args.monthDay,
  };
}

/**
 * 入力の組み立てとメニューモデルの構築を 1 回の呼び出しで行う補助関数である（シェルの
 * `composeFor`）。{@link ContextMenuModel} を返す。閲覧専用の場合や表示項目が無い場合は
 * {@link NoMenu} を返す。
 */
export function composeMenuFor(args: ComposeInputArgs): ContextMenuModel | NoMenu {
  const base = buildComposeInput(args);
  if (args.hasAnchorAt === undefined && args.endHereRefusal === undefined) return composeContextMenu(base);
  // 対象の地物を組み立て時と同じ判定で解決してから、その年に歴史の錨があるかを確認する。
  // こうしないと、有効に見えた項目を選択した後に「すでに錨が存在する」と拒否されてしまう（GPT#9）。
  const featureId = menuTargetFeatureId(resolveMenuTarget(base));
  if (featureId === null) return composeContextMenu(base);
  return composeContextMenu({
    ...base,
    hasAnchorAtCurrentTime: args.hasAnchorAt?.(featureId),
    endHereRefusal: args.endHereRefusal?.(featureId),
  });
}
