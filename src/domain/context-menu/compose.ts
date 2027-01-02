// 右クリックメニューの組み立て。いまの選択から、出す項目とその状態を決める純粋関数。
//
// - 点・線・面に共通: 終了・削除・プロパティ編集・この年に歴史の錨を作成
// - 共有頂点を含む選択: 共有解除
// - 末端地物: 分割・所属の変更・結合
// - 集約地物: 所属の変更・結合
//
// 編集できないとき（`canEdit` が偽）は編集の項目を出さず、非表示と強調だけを出す。権限の判定はここ
// 1 か所に置く。

import { assertNever } from '../assert-never';
import { CONTEXT_KIND, type VertexContext } from '../selection/context';
import type { FeatureId, VertexId } from '../ids';

import {
  FEATURE_KIND,
  MENU_TOOL_KIND,
  type AxisEmphasisLookup,
  type FeatureKind,
  type FeatureKindLookup,
  type MenuToolKind,
  type SharedVertexLookup,
} from './contracts';
import {
  DISABLE_REASON,
  MENU_ITEM_KIND,
  type ContextMenuItem,
  disabledItem,
  enabledItem,
  itemOnMonthDay,
} from './items';

// 画面の座標（ピクセル）。描画側の型を読み込まないよう、ここで定める。
export interface MenuPosition {
  readonly x: number;
  readonly y: number;
}

// 組み立ての入力。選択は加工していない値のまま受け取り、地物の種類と共有の判定は、渡された関数で
// 行う。

export interface ComposeInput {
  readonly activeFeature: FeatureId | null;
  readonly vertexIds: ReadonlySet<VertexId>;
  readonly vertexContext: VertexContext;
  readonly position: MenuPosition;
  readonly toolKind: MenuToolKind;
  readonly canEdit: boolean;
  readonly featureKindLookup: FeatureKindLookup;
  readonly sharedLookup: SharedVertexLookup;
  /**
   * 地物ごとの強調の集合。「強調」と「強調を解除」のどちらを表示するかを決める。項目が書き
   * 換えるのと同じ集合なので、項目の名前と動作が一致する。有効・無効は
   * {@link ComposeInput.axisEmphasisLookup} で決める。
   */
  readonly emphasizedFeatureIds: ReadonlySet<FeatureId>;
  /**
   * 種別か深さの軸で強調されている地物か。画面の強調は、地物ごとの集合と軸の和である。
   * 軸で強調されている地物は、地物ごとの集合へ出し入れしても見た目が変わらないので、
   * 項目を理由つきで無効にする。
   */
  readonly axisEmphasisLookup: AxisEmphasisLookup;
  /** 個別非表示の上書きが既にあるか。出した項目が何も変えない状態を理由つきで断る。 */
  readonly isIndividuallyHidden?: ((featureId: FeatureId) => boolean) | undefined;
  /**
   * いま見ている年に、対象の地物の歴史の錨がもうあるか。真のときだけ「この年に歴史の錨を作成」を
   * 理由つきで無効にする。
   *
   * 組み立ては歴史の錨の並びを知らないので、判定は呼び出し側が行う。省略すると有効のまま出し、
   * 押したときにコマンドの `canRun` が決める。
   */
  readonly hasAnchorAtCurrentTime?: boolean | undefined;
  /** 現在表示している時点が年の途中なら、その表記（「1200年7月1日」）。年ちょうどなら渡さない。 */
  readonly monthDay?: string | undefined;
  readonly endHereRefusal?: typeof DISABLE_REASON.EndHereAtRunStart | typeof DISABLE_REASON.EndHereNoSurvivingPeriod | null | undefined;
  /**
   * 印を付けてある地物。「対象に加える」と「対象から外す」のどちらを表示するか、まとめて変更する
   * 項目を表示するか、結合を有効にするか（押した地物を含む 2 件以上）を決める。省略すると空として
   * 扱う。
   */
  readonly markedFeatureIds?: ReadonlySet<FeatureId> | undefined;
}

export const MENU_TARGET_KIND = {
  /** アクティブ地物が対象。頂点の選択より優先する。 */
  Feature: 'feature',
  /** アクティブ地物は無く、頂点だけが選ばれている。 */
  VertexOnly: 'vertexOnly',
  None: 'none',
} as const;

/**
 * メニューの対象。`VertexOnly` は、所有者が 1 つに定まれば、その id と種類も持つ。
 *
 * `sharedVertexIds` は、選択した頂点のうち共有されているものだけ。実行の側はこれをそのまま
 * 共有解除へ渡す。
 */
export type MenuTarget =
  | {
      readonly kind: typeof MENU_TARGET_KIND.Feature;
      readonly featureId: FeatureId;
      readonly featureKind: FeatureKind;
      readonly vertexIds: ReadonlySet<VertexId>;
      readonly sharedVertexIds: ReadonlySet<VertexId>;
    }
  | {
      readonly kind: typeof MENU_TARGET_KIND.VertexOnly;
      /** 頂点を所有するただ 1 つの地物。複数か不明なら null。 */
      readonly ownerFeatureId: FeatureId | null;
      /** 所有者の種類。所有者が 1 つに定まらないか、種類を引けなければ null。 */
      readonly ownerFeatureKind: FeatureKind | null;
      readonly vertexIds: ReadonlySet<VertexId>;
      readonly sharedVertexIds: ReadonlySet<VertexId>;
    }
  | { readonly kind: typeof MENU_TARGET_KIND.None };

/**
 * 対象が 1 つに定まるときの地物 id。定まらなければ null。呼び出し側は、この id で歴史の錨の
 * 有無を調べて {@link ComposeInput.hasAnchorAtCurrentTime} に渡す。`dispatchMenuItem` と
 * 同じ決め方なので、調べた地物と操作される地物が一致する。
 */
export function menuTargetFeatureId(target: MenuTarget): FeatureId | null {
  switch (target.kind) {
    case MENU_TARGET_KIND.Feature:
      return target.featureId;
    case MENU_TARGET_KIND.VertexOnly:
      return target.ownerFeatureKind === null ? null : target.ownerFeatureId;
    case MENU_TARGET_KIND.None:
      return null;
  }
}

/** 選択からメニューの対象を決める。アクティブ地物を優先し、無ければ頂点の選択を見る。 */
export function resolveMenuTarget(input: ComposeInput): MenuTarget {
  const shared = sharedVerticesIn(input.vertexIds, input.sharedLookup);

  if (input.activeFeature !== null) {
    const fk = input.featureKindLookup.kindOf(input.activeFeature);
    if (fk === null) {
      return { kind: MENU_TARGET_KIND.None };
    }
    return {
      kind: MENU_TARGET_KIND.Feature,
      featureId: input.activeFeature,
      featureKind: fk,
      vertexIds: new Set(input.vertexIds),
      sharedVertexIds: shared,
    };
  }

  if (input.vertexIds.size === 0) {
    return { kind: MENU_TARGET_KIND.None };
  }

  // 所有者が 1 つに定まれば、地物全体の項目も表示できる。種類はここで取得して対象に持たせ、
  // 実行側では取得し直さない。
  const ctx = input.vertexContext;
  const ownerFeatureId = ctx.kind === CONTEXT_KIND.Single ? ctx.ownerFeatureId : null;
  const ownerFeatureKind =
    ownerFeatureId === null ? null : input.featureKindLookup.kindOf(ownerFeatureId);
  return {
    kind: MENU_TARGET_KIND.VertexOnly,
    ownerFeatureId,
    ownerFeatureKind,
    vertexIds: new Set(input.vertexIds),
    sharedVertexIds: shared,
  };
}

export const NO_MENU = { kind: 'noMenu' } as const;

/** 印が渡されなかったときの空集合（同一性を保つ）。 */
const EMPTY_MARKED: ReadonlySet<FeatureId> = new Set();
export type NoMenu = typeof NO_MENU;

/** 組み立てたメニュー。何も出さないときは、項目が 0 件のメニューではなく {@link NO_MENU} を返す。 */
export interface ContextMenuModel {
  readonly kind: 'menu';
  readonly target: MenuTarget;
  readonly items: readonly ContextMenuItem[];
  readonly position: MenuPosition;
  /** {@link ComposeInput.monthDay}。押せない理由の文が使う。 */
  readonly monthDay?: string;
  /**
   * 組み立てたときに印が付いていた地物。メニューを開いた後に印が変わっても、項目は表示したときと
   * 同じ地物に対して動作する。{@link composeContextMenu} は必ず設定する。
   */
  readonly markedFeatureIds?: ReadonlySet<FeatureId> | undefined;
}

function sharedVerticesIn(
  vertexIds: ReadonlySet<VertexId>,
  lookup: SharedVertexLookup,
): Set<VertexId> {
  const shared = new Set<VertexId>();
  for (const vid of vertexIds) {
    if (lookup.isShared(vid)) shared.add(vid);
  }
  return shared;
}

/**
 * 結合の項目。結合は印の付いた地物をそのまま対象にするので、押した地物を含む 2 件以上に
 * 印があるときだけ有効にする。押した地物に印が無いときに有効にすると、その地物を含まない結合が
 * 始まってしまう。
 */
function mergeItemFor(
  featureId: FeatureId, marked: ReadonlySet<FeatureId>, lookup: FeatureKindLookup,
): ContextMenuItem {
  if (marked.size < 2) return disabledItem(MENU_ITEM_KIND.Merge, DISABLE_REASON.MergeNeedsMoreTargets);
  if (!marked.has(featureId)) return disabledItem(MENU_ITEM_KIND.Merge, DISABLE_REASON.MergeTargetNotMarked);
  for (const id of marked) {
    const kind = lookup.kindOf(id);
    if (kind === FEATURE_KIND.Point || kind === FEATURE_KIND.Line) {
      return disabledItem(MENU_ITEM_KIND.Merge, DISABLE_REASON.MergeNotArea);
    }
  }
  return enabledItem(MENU_ITEM_KIND.Merge);
}

/** 選択した地物の所属を一括変更する項目。点情報・線情報は上位領域を持たないので、面情報が 1 つも無ければ押せない。 */
function reparentMarkedItem(marked: ReadonlySet<FeatureId>, lookup: FeatureKindLookup): ContextMenuItem {
  const noArea = [...marked].every((id) => {
    const kind = lookup.kindOf(id);
    return kind === FEATURE_KIND.Point || kind === FEATURE_KIND.Line;
  });
  return noArea
    ? disabledItem(MENU_ITEM_KIND.ReparentMarked, DISABLE_REASON.ReparentNotArea)
    : enabledItem(MENU_ITEM_KIND.ReparentMarked);
}

/** 面情報の項目: 分割（末端地物だけ。FR-44）・所属変更・結合。点情報・線情報には何も出さない。 */
function areaFeatureItems(
  featureId: FeatureId,
  kind: FeatureKind,
  marked: ReadonlySet<FeatureId>,
  lookup: FeatureKindLookup,
): ContextMenuItem[] {
  if (kind !== FEATURE_KIND.Leaf && kind !== FEATURE_KIND.Aggregate) return [];
  return [
    ...(kind === FEATURE_KIND.Leaf ? [enabledItem(MENU_ITEM_KIND.Split)] : []),
    enabledItem(MENU_ITEM_KIND.ChangeAffiliation),
    mergeItemFor(featureId, marked, lookup),
  ];
}

/**
 * 削除の項目。頂点を選んでいれば「頂点を削除」、選んでいなければ地物全体の削除にする。削除
 * コマンドの動作に合わせる。頂点を選んでいるときに地物の削除を表示すると、地物を丸ごと失う。
 */
function deleteItemFor(hasVertexSelection: boolean): ContextMenuItem {
  return hasVertexSelection
    ? enabledItem(MENU_ITEM_KIND.DeleteVertex)
    : enabledItem(MENU_ITEM_KIND.Delete);
}

/**
 * 「この年に歴史の錨を作成」の項目。既に歴史の錨がある年では、隠さずに理由つきで無効にする。
 * 隠すと、なぜ表示されないのかが分からない。
 */
function createAnchorHereItem(hasAnchorAtCurrentTime: boolean | undefined): ContextMenuItem {
  return hasAnchorAtCurrentTime === true
    ? disabledItem(MENU_ITEM_KIND.CreateAnchorHere, DISABLE_REASON.AnchorAlreadyAtThisYear)
    : enabledItem(MENU_ITEM_KIND.CreateAnchorHere);
}

/**
 * 非表示・強調の対象になる地物。対象が 1 つに定まらなければ null。`dispatchMenuItem` の
 * `featureTargetOf` と条件をそろえ、表示した項目が必ず動作するようにする。
 */
function displayControlFeatureId(target: MenuTarget): FeatureId | null {
  switch (target.kind) {
    case MENU_TARGET_KIND.Feature:
      return target.featureId;
    case MENU_TARGET_KIND.VertexOnly:
      return target.ownerFeatureId !== null && target.ownerFeatureKind !== null
        ? target.ownerFeatureId
        : null;
    case MENU_TARGET_KIND.None:
      return null;
    default:
      return assertNever(target);
  }
}

/**
 * 右クリックメニューを組み立てる。出せる項目が無ければ {@link NO_MENU} を返す。
 *
 * 並びは、終了・削除・プロパティ編集・歴史の錨の作成、面情報の項目、共有解除、印の項目、非表示
 * と強調。非表示と強調は表示だけの操作なので、編集できないときも出す。分割ツールを使っている
 * 間は、分割の項目を出さない。
 */
export function composeContextMenu(input: ComposeInput): ContextMenuModel | NoMenu {
  const target = resolveMenuTarget(input);
  if (target.kind === MENU_TARGET_KIND.None) {
    return NO_MENU; // 選択が無い
  }

  const items: ContextMenuItem[] = [];
  const marked = input.markedFeatureIds ?? EMPTY_MARKED;

  if (input.canEdit) {
    switch (target.kind) {
      case MENU_TARGET_KIND.Feature: {
        // 「この年で終了する」は削除より上に置く。「消す」と言うときの多くは終了のことである。
        // 存続期間の初めなどでは無効にする。
        items.push(input.endHereRefusal != null
          ? disabledItem(MENU_ITEM_KIND.EndHere, input.endHereRefusal)
          : enabledItem(MENU_ITEM_KIND.EndHere));
        items.push(deleteItemFor(target.vertexIds.size > 0));
        items.push(enabledItem(MENU_ITEM_KIND.EditProperties));
        items.push(createAnchorHereItem(input.hasAnchorAtCurrentTime));
        items.push(
          ...filterByTool(areaFeatureItems(target.featureId, target.featureKind, marked, input.featureKindLookup), input.toolKind),
        );
        if (target.sharedVertexIds.size > 0) {
          items.push(enabledItem(MENU_ITEM_KIND.Unshare));
        }
        break;
      }
      case MENU_TARGET_KIND.VertexOnly: {
        // 所有者が 1 つに定まらない頂点の選択には、編集の項目を表示しない。共有解除も、どの地物から
        // 切り離すかが決まらないので表示しない。
        if (target.ownerFeatureId !== null && target.ownerFeatureKind !== null) {
          items.push(enabledItem(MENU_ITEM_KIND.DeleteVertex));
          items.push(enabledItem(MENU_ITEM_KIND.EditProperties));
          items.push(createAnchorHereItem(input.hasAnchorAtCurrentTime));
          items.push(
            ...filterByTool(
              areaFeatureItems(target.ownerFeatureId, target.ownerFeatureKind, marked, input.featureKindLookup),
              input.toolKind,
            ),
          );
          if (target.sharedVertexIds.size > 0) {
            items.push(enabledItem(MENU_ITEM_KIND.Unshare));
          }
        }
        break;
      }
      default:
        return assertNever(target);
    }
  }

  // 非表示と強調。編集できなくても表示する。強調と強調の解除は、地物ごとの集合にいま入っているかで
  // 片方だけを表示し、軸で強調されていれば無効にする。
  const displayTargetId = displayControlFeatureId(target);

  // 印は、まとめて編集する対象を集めるものなので、編集できないときは出さない。
  if (input.canEdit && displayTargetId !== null) {
    items.push(
      enabledItem(
        marked.has(displayTargetId) ? MENU_ITEM_KIND.UnmarkTarget : MENU_ITEM_KIND.MarkTarget,
      ),
    );
    // 下位領域を持つのは集約地物だけ。
    if (
      target.kind === MENU_TARGET_KIND.Feature &&
      target.featureKind === FEATURE_KIND.Aggregate
    ) {
      items.push(enabledItem(MENU_ITEM_KIND.MarkSubtree));
    }
    // まとめて変える項目は、印が 1 件も無ければ押しても何も起きないので、出さない。
    if (marked.size > 0) {
      items.push(reparentMarkedItem(marked, input.featureKindLookup));
      items.push(enabledItem(MENU_ITEM_KIND.BulkKindLabel));
    }
  }

  if (displayTargetId !== null) {
    items.push(input.isIndividuallyHidden?.(displayTargetId) === true
      ? disabledItem(MENU_ITEM_KIND.HideFeature, DISABLE_REASON.FeatureAlreadyHidden)
      : enabledItem(MENU_ITEM_KIND.HideFeature));
    const emphasisItemKind = input.emphasizedFeatureIds.has(displayTargetId)
      ? MENU_ITEM_KIND.UnemphasizeFeature
      : MENU_ITEM_KIND.EmphasizeFeature;
    items.push(
      input.axisEmphasisLookup.isEmphasizedByOtherAxis(displayTargetId)
        ? disabledItem(emphasisItemKind, DISABLE_REASON.EmphasisFromOtherAxis)
        : enabledItem(emphasisItemKind),
    );
  }

  if (items.length === 0) {
    return NO_MENU;
  }

  const { monthDay } = input;
  return {
    kind: 'menu',
    target,
    items: monthDay === undefined ? items : items.map((item) => itemOnMonthDay(item, monthDay)),
    ...(monthDay === undefined ? {} : { monthDay }),
    position: input.position,
    markedFeatureIds: marked,
  };
}

/** 分割ツールを使っている間は、分割の項目を外す。 */
function filterByTool(
  areaItems: readonly ContextMenuItem[],
  toolKind: MenuToolKind,
): ContextMenuItem[] {
  if (toolKind === MENU_TOOL_KIND.Knife) {
    return areaItems.filter((it) => it.kind !== MENU_ITEM_KIND.Split);
  }
  return [...areaItems];
}
