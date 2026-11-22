// 検査用: 地図の描画口（`createAddHostPorts`）へ渡す口を全部そろえた値。
//
// 本番の結線（`map/mount/render.ts`）は口を全部渡し、型の検査が渡し忘れを落とす。検査は
// 見たい口だけを `overrides` で差し替え、残りはここの中立な値（地物なし・既定のラベルと
// グリッド・グリッドは表示・通知は捨てる・背景はプリセット）で埋める。

import { FULL_WORLD_META, PRESET_BASEMAP_ID } from '../../domain/basemap/index';
import { DEFAULT_LABEL_THRESHOLDS } from '../../render/feature-layer';
import { DEFAULT_GRID_STYLE } from '../../render/grid-layer';

import type { BaseMapInput, CreateAddHostPortsOptions } from './host-ports';

/** 保存先も画像も無い、新規のプロジェクトの背景（プリセットへ解決される）。 */
export const PRESET_BASE_MAP_INPUT: BaseMapInput = {
  source: PRESET_BASEMAP_ID,
  meta: FULL_WORLD_META,
  bytes: new Uint8Array(),
};

export function hostPortsOptions(
  overrides: Partial<CreateAddHostPortsOptions> = {},
): CreateAddHostPortsOptions {
  return {
    committedFeatures: () => [],
    labelThresholds: () => DEFAULT_LABEL_THRESHOLDS,
    gridStyle: () => DEFAULT_GRID_STYLE,
    gridVisible: () => true,
    onCameraChange: () => {},
    onVisibleFeatureCount: () => {},
    editHandles: () => [],
    editPreviewActive: () => false,
    onFrameComposed: () => {},
    baseMap: () => PRESET_BASE_MAP_INPUT,
    ...overrides,
  };
}
