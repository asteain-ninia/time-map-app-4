// 開いている詳細パネルの一覧（どの地物を、どこに出すか）。純粋な関数だけを置く。ドラッグ中の
// 位置は、コンポーネントが持つ。

import type { FeatureId } from '../../domain/ids';

import type { Point } from '../shell/drag';

export interface DetailPanelEntry {
  /** パネルの id。地物の id と同じで、1 つの地物に 1 枚。 */
  readonly id: string;
  readonly featureId: FeatureId;
  readonly position: Point;
}

/** 開いているパネル（奥から手前の順）。 */
export interface DetailPanelsState {
  readonly panels: readonly DetailPanelEntry[];
}

export const EMPTY_DETAIL_PANELS: DetailPanelsState = { panels: [] };

export function panelIdFor(featureId: FeatureId): string {
  return `detail-${featureId}`;
}

/**
 * 地物の詳細パネルを開く。すでに開いていれば何もしない。新しいパネルはいちばん手前に、少しずらして
 * 表示する。
 */
export function openPanel(
  state: DetailPanelsState,
  featureId: FeatureId,
  basePosition: Point,
): DetailPanelsState {
  const id = panelIdFor(featureId);
  if (state.panels.some((p) => p.id === id)) return state;
  const offset = state.panels.length * DETAIL_PANEL_CASCADE_PX;
  const entry: DetailPanelEntry = {
    id,
    featureId,
    position: { x: basePosition.x + offset, y: basePosition.y + offset },
  };
  return { panels: [...state.panels, entry] };
}

export const DETAIL_PANEL_CASCADE_PX = 24;

export function closePanel(
  state: DetailPanelsState,
  id: string,
): DetailPanelsState {
  if (!state.panels.some((p) => p.id === id)) return state;
  return { panels: state.panels.filter((p) => p.id !== id) };
}

/**
 * `presentIds`（いまの年に存在する地物）に無いパネルを閉じる。その年へ戻っても開き直さない。
 * 閉じるものが無ければ、描き直しを増やさないように同じ参照を返す。
 *
 * 記録に系列があるかでは決めない。存在しない年に、パネルが閉じずに隠れるだけになる。
 */
export function keepPanelsPresent(
  state: DetailPanelsState,
  presentIds: ReadonlySet<FeatureId>,
): DetailPanelsState {
  if (state.panels.length === 0) return state;
  const live = state.panels.filter((p) => presentIds.has(p.featureId));
  return live.length === state.panels.length ? state : { panels: live };
}
