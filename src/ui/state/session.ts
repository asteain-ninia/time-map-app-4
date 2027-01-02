// 表示の途中の状態（年・場所・`mode`・選択）の型。ドメインには置かない。

import type { FeatureId } from '../../domain/ids';
import type { ActiveFeature, SelectionState } from '../../domain/selection';

/** 操作の状態。 */
export const EDIT_MODE = {
  /** 閲覧のみ。編集の操作はすべて無効。 */
  View: 'view',
  Add: 'add',
  Edit: 'edit',
} as const;

export type EditMode = (typeof EDIT_MODE)[keyof typeof EDIT_MODE];

/** ツールの識別子。素の文字列と混ざらないよう、作る関数を通す。`null` はツールなし。 */
declare const ToolIdBrand: unique symbol;
export type ToolId = string & { readonly [ToolIdBrand]: 'ToolId' };

export function asToolId(raw: string): ToolId {
  return raw as ToolId;
}

export type { ActiveFeature };

/**
 * 選択中の頂点と、その所有地物。`SelectionState` から導く読み取り用の形で、頂点が無ければ
 * `null`にする。
 */
export interface VertexSelectionContext {
  readonly ownerFeatureId: FeatureId;
  /** 選択中の頂点の id。空にはならない。 */
  readonly vertexIds: SelectionState['vertexIds'];
}

export function vertexSelectionContextOf(
  selection: SelectionState,
): VertexSelectionContext | null {
  if (selection.vertexOwner === null || selection.vertexIds.size === 0) {
    return null;
  }
  return {
    ownerFeatureId: selection.vertexOwner,
    vertexIds: selection.vertexIds,
  };
}

/** フォーカス。選んだ地物の上位領域・自身・下位領域を、深さ `depth` まで表示する。 */
export interface DisplayFocus {
  /** フォーカスする地物。`null` ならフォーカスなし。 */
  readonly originId: FeatureId | null;
  /** フォーカスした範囲の中の深さ。 */
  readonly depth: number;
  readonly emphasize: boolean;
}

export const NO_DISPLAY_FOCUS: DisplayFocus = {
  originId: null,
  depth: 0,
  emphasize: false,
};

export interface DisplayControl {
  /** 表示する階層の深さ（全体）。値を範囲に収めるのは画面の側。 */
  readonly globalDepth: number;
  readonly focus: DisplayFocus;
}

export const DEFAULT_DISPLAY_CONTROL: DisplayControl = {
  globalDepth: 0,
  focus: NO_DISPLAY_FOCUS,
};

/** 表示位置（世界座標）。React の状態ではなく、Canvas がストアから直接読む。 */
export interface Camera {
  /** 倍率。 */
  readonly zoom: number;
  readonly centerLon: number;
  readonly centerLat: number;
}

export const DEFAULT_CAMERA: Camera = {
  zoom: 1,
  centerLon: 0,
  centerLat: 0,
};

/** 作図中の吸着の設定。辺と交点への吸着は実装が無いので、設定にも置かない。 */
export interface SnapSettings {
  /** 吸着そのものの ON/OFF。OFF なら押した場所にそのまま置く。 */
  readonly enabled: boolean;
  /** 既存の頂点へ吸着する（いま効くのはこれだけ）。 */
  readonly vertex: boolean;
  /** 許容（画面上の px）。この距離までの頂点を候補にする。 */
  readonly tolerancePx: number;
}

/** 許容値の下限・上限（px）。上限は FR-31 の条文の 50px に合わせる。 */
export const SNAP_TOLERANCE_MIN_PX = 1;
export const SNAP_TOLERANCE_MAX_PX = 50;

/**
 * 許容値の既定値。許容値を広げても吸着する相手（最も近い頂点）は変わらず、吸着が効く面積だけが
 * 増える。実データでは 50px で地図の 52〜73%、12px で 6〜37% を覆う
 * （`scripts/measure-snap-tolerance.ts`）。
 */
export const DEFAULT_SNAP_TOLERANCE_PX = 12;

export const DEFAULT_SNAP_SETTINGS: SnapSettings = {
  enabled: true,
  vertex: true,
  tolerancePx: DEFAULT_SNAP_TOLERANCE_PX,
};

/** 許容値を有効な範囲へ収める。0 や NaN を通すと、エラーにならずに吸着が効かなくなる。 */
export function clampSnapTolerancePx(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_SNAP_TOLERANCE_PX;
  return Math.min(SNAP_TOLERANCE_MAX_PX, Math.max(SNAP_TOLERANCE_MIN_PX, Math.round(raw)));
}
