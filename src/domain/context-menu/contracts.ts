// 右クリックメニューと、既存の操作（共有解除・分割・所属の変更・結合・削除・プロパティ編集）
// をつなぐ型。メニューはどの操作をどの地物に対して行うかだけを渡し、検証・確定・履歴は各操作に
// 任せる。

import type { FeatureId, VertexId } from '../ids';
import { FEATURE_KIND, type FeatureKind } from '../feature';

// 項目の出し分けに使う、ツールの種類。

export const MENU_TOOL_KIND = {
  Select: 'select',
  ShapeEdit: 'shapeEdit',
  Knife: 'knife',
} as const;

export type MenuToolKind = (typeof MENU_TOOL_KIND)[keyof typeof MENU_TOOL_KIND];

export { FEATURE_KIND };
export type { FeatureKind };

// 項目を選んだときに始める操作。

export const FLOW_KIND = {
  /** 地物全体の削除。頂点を選んでいないときだけ出す。 */
  Delete: 'delete',
  /** 選んだ頂点の削除。 */
  DeleteVertex: 'deleteVertex',
  EditProperties: 'editProperties',
  /**
   * いま見ている年に、内容を変えずに歴史の錨を作る。保存ボタンは値が同じなら何もしないので、
   * 別に必要になる。
   */
  CreateAnchorHere: 'createAnchorHere',
  Unshare: 'unshare',
  Split: 'split',
  ChangeAffiliation: 'changeAffiliation',
  /** 結合。末端地物にも集約地物にも出す。 */
  Merge: 'merge',
  /** 地物の非表示。表示だけの操作で、プロジェクトも履歴も変えないので、編集できないときも表示する。 */
  HideFeature: 'hideFeature',
  /**
   * 地物の強調と、その解除。どちらにするかは `emphasized` で指定する。表示だけの操作で、
   * 編集できないときも表示する。
   */
  SetFeatureEmphasis: 'setFeatureEmphasis',
  /** 印を付ける・外す。どちらにするかは `marked` が持つ。プロジェクトは変えない。 */
  SetFeatureMark: 'setFeatureMark',
  /** 集約地物の下位の末端地物すべてに印を付ける。 */
  MarkSubtree: 'markSubtree',
  /** 印を付けた地物の所属をまとめて変える。 */
  ReparentMarked: 'reparentMarked',
  /** 印を付けた地物の種別ラベルをまとめて設定する。何件でも、元に戻すのは 1 回で済む。 */
  BulkKindLabel: 'bulkKindLabel',
  /** この年で終了する。削除ではなく、存続期間に終わりを付ける。 */
  EndHere: 'endHere',
} as const;

/** メニューから始める操作 1 件。ボタンから始めたときと同じ処理へ渡す。 */
export type DispatchIntent =
  | { readonly kind: typeof FLOW_KIND.Delete; readonly featureId: FeatureId }
  | {
      readonly kind: typeof FLOW_KIND.DeleteVertex;
      readonly ownerFeatureId: FeatureId;
      readonly vertexIds: ReadonlySet<VertexId>;
    }
  | { readonly kind: typeof FLOW_KIND.EditProperties; readonly featureId: FeatureId }
  | {
      readonly kind: typeof FLOW_KIND.CreateAnchorHere;
      /** 現在見ている年に歴史の錨を 1 本追加する対象（対象が 1 件に定まっているときだけ）。 */
      readonly featureId: FeatureId;
    }
  | {
      readonly kind: typeof FLOW_KIND.Unshare;
      /** 切り離す頂点。選択のうち、共有されているものだけ（1 つ以上）。 */
      readonly vertexIds: ReadonlySet<VertexId>;
      /**
       * 頂点を切り離す地物。この地物には同じ座標の新しい頂点を渡し、ほかの地物は元の頂点を使い
       * 続ける。メニューは所有者が 1 つに定まるときだけ項目を表示する。`null` なら何もしない。
       */
      readonly ownerFeatureId: FeatureId | null;
    }
  | { readonly kind: typeof FLOW_KIND.Split; readonly featureId: FeatureId }
  | { readonly kind: typeof FLOW_KIND.ChangeAffiliation; readonly featureId: FeatureId }
  | {
      readonly kind: typeof FLOW_KIND.Merge;
      /** 結合を始めるときに押した地物。 */
      readonly seedFeatureId: FeatureId;
    }
  | {
      readonly kind: typeof FLOW_KIND.HideFeature;
      readonly featureId: FeatureId;
    }
  | {
      readonly kind: typeof FLOW_KIND.SetFeatureEmphasis;
      readonly featureId: FeatureId;
      /** 真なら強調、偽なら強調の解除。 */
      readonly emphasized: boolean;
    }
  | {
      readonly kind: typeof FLOW_KIND.SetFeatureMark;
      /** 印をつけ外しする地物。 */
      readonly featureId: FeatureId;
      /** true = 「対象に加える」, false = 「対象から外す」（出した項目のとおり）。 */
      readonly marked: boolean;
    }
  | {
      readonly kind: typeof FLOW_KIND.MarkSubtree;
      /** 全下位領域に印をつける、集約地物。 */
      readonly featureId: FeatureId;
    }
  | {
      readonly kind: typeof FLOW_KIND.ReparentMarked;
      /** 印を付けてある地物（所属変更の道具へそのまま渡す）。 */
      readonly featureIds: ReadonlySet<FeatureId>;
    }
  | {
      readonly kind: typeof FLOW_KIND.BulkKindLabel;
      /** 種別をまとめて付ける相手（印を付けてある地物）。 */
      readonly featureIds: ReadonlySet<FeatureId>;
    }
  | {
      readonly kind: typeof FLOW_KIND.EndHere;
      /** いま見ている年で「終わったことにする」相手。 */
      readonly featureId: FeatureId;
    };

// 頂点が共有されているかを尋ねる口。
export interface SharedVertexLookup {
  isShared(vertexId: VertexId): boolean;
}

export function sharedLookupFromSet(
  shared: ReadonlySet<VertexId>,
): SharedVertexLookup {
  return { isShared: (vertexId) => shared.has(vertexId) };
}

// 地物の種類を調べるインターフェース。見つからなければ `null` を返し、メニューは地物全体の項目を
// 出さない。
export interface FeatureKindLookup {
  kindOf(featureId: FeatureId): FeatureKind | null;
}

export function featureKindLookupFromMap(
  kinds: ReadonlyMap<FeatureId, FeatureKind>,
): FeatureKindLookup {
  return { kindOf: (featureId) => kinds.get(featureId) ?? null };
}

// 種別か深さの軸で強調されているかを尋ねる口。詳しくは `ComposeInput.axisEmphasisLookup`。
export interface AxisEmphasisLookup {
  isEmphasizedByOtherAxis(featureId: FeatureId): boolean;
}

export const NO_AXIS_EMPHASIS: AxisEmphasisLookup = {
  isEmphasizedByOtherAxis: () => false,
};

export function axisEmphasisLookupFromSet(
  emphasizedByAxis: ReadonlySet<FeatureId>,
): AxisEmphasisLookup {
  return { isEmphasizedByOtherAxis: (featureId) => emphasizedByAxis.has(featureId) };
}
