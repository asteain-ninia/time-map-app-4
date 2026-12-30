// 右クリックメニューの入力（{@link ComposeInput}）を、ストアの状態から組み立てる。項目の決め方は
// `composeContextMenu` が持ち、ここは写すだけ。
//
// `ownerLookup` は、頂点から所有する地物を 1 つ引く表で、選択を頂点の持ち主で分けるのに使う。
// 共有されているかは分からないので、それは `sharedLookup`（`sharedVertexIdsFor`）で調べる。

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
  analyzeVertexContext,
  type SelectionState,
  type VertexOwnerLookup,
} from '../../domain/selection/index';

import { canEdit } from '../shell/permissions';
import { TOOL_ID } from '../shell/tools';
import type { EditMode, ToolId } from '../state/session';

/** ドメインを引く 3 つの関数。 */
export interface MenuLookups {
  readonly featureKindLookup: FeatureKindLookup;
  readonly sharedLookup: SharedVertexLookup;
  readonly ownerLookup: VertexOwnerLookup;
}

/**
 * 使っているツールを、項目を決めるための分類に直す。分割ツールは「分割」の項目を出さないので
 * 分ける。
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
  /** メニューを開く位置（画面座標のピクセル単位）である。 */
  readonly position: MenuPosition;
  readonly lookups: MenuLookups;
  /** 個別に強調している地物（`store.filter.emphasizedIds`）。 */
  readonly emphasizedFeatureIds: ReadonlySet<FeatureId>;
  /**
   * 種類か深さの条件で、すでに強調されているか。地図の描画と同じ判定から求める。渡し忘れると項目と
   * 動作が食い違うので、省略できない。
   */
  readonly axisEmphasisLookup: AxisEmphasisLookup;
  /**
   * いま見ている年に、この地物の錨があるか。項目を出し分けるために使い、実行できるかはコマンドの
   * `canRun` が決める。省略すると有効として出す。
   */
  readonly hasAnchorAt?: ((featureId: FeatureId) => boolean) | undefined;
  readonly endHereRefusal?: ((featureId: FeatureId) => ComposeInput['endHereRefusal']) | undefined;
  /** 印を付けた地物。省略すると、印の項目は出ない。 */
  readonly markedFeatureIds?: ReadonlySet<FeatureId> | undefined;
  /** いま見ている歴上点が年の途中のときの表記。項目名と、無効の理由に使う。 */
  readonly monthDay?: string | undefined;
  readonly isIndividuallyHidden?: ((featureId: FeatureId) => boolean) | undefined;
}

/** いまの状態から入力を組み立てる。 */
export function buildComposeInput(args: ComposeInputArgs): ComposeInput {
  const {
    selection,
    mode,
    activeTool,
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
  return {
    activeFeature: selection.activeFeature,
    vertexIds: selection.vertexIds,
    vertexContext,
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

/** 入力の組み立てとメニューの組み立てをまとめて行う。出す項目が無ければ {@link NoMenu}。 */
export function composeMenuFor(args: ComposeInputArgs): ContextMenuModel | NoMenu {
  const base = buildComposeInput(args);
  if (args.hasAnchorAt === undefined && args.endHereRefusal === undefined) return composeContextMenu(base);
  // 項目と同じ地物で錨の有無を調べる。違う地物で調べると、有効に見える項目を押しても実行を
  // 拒否される。
  const featureId = menuTargetFeatureId(resolveMenuTarget(base));
  if (featureId === null) return composeContextMenu(base);
  return composeContextMenu({
    ...base,
    hasAnchorAtCurrentTime: args.hasAnchorAt?.(featureId),
    endHereRefusal: args.endHereRefusal?.(featureId),
  });
}
