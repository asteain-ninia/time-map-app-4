// 検査用: 地図の描画口（`createAddHostPorts`）へ渡す口を全部そろえた値。
//
// 本番の結線（`map/mount/render.ts`）は口を全部渡し、型の検査が渡し忘れを落とす。検査は
// 見たい口だけを `overrides` で差し替え、残りはここの中立な値（地物なし・既定のラベルと
// グリッド・グリッドは表示・通知は捨てる・背景はプリセット）で埋める。

import { vi } from 'vitest';

import { FULL_WORLD_META, PRESET_BASEMAP_ID } from '../../domain/basemap/index';
import type { Viewport } from '../../render/camera';
import { FakeContext2D } from '../../render/fake-canvas';
import { DEFAULT_LABEL_THRESHOLDS } from '../../render/feature-layer';
import { DEFAULT_GRID_STYLE } from '../../render/grid-layer';

import { PRESET_BASEMAP_META } from '../map/base-map-asset';
import { DEFAULT_CAMERA } from '../state/session';

import type { AddProposal } from '../../domain/add/index';
import type { ProcessResult } from '../../domain/consistency/index';

import type { CreateAddHostPortsOptions } from './host-ports';
import type { BaseMapInput } from './host-base-map';
import type { FrameInputs } from './host-frame';
import type { StartAddProcessWithProgress } from './useAddTool';

/** 追加の保存を、進捗を挟まずにその場で完了させる関数にする。要求がまだ有効かどうかは、本体と同じく確認する。 */
export function finishAtOnce<S>(start: (proposal: AddProposal) => ProcessResult<S>): StartAddProcessWithProgress<S> {
  return (proposal, request) => request.onFinished(request.isCurrent() ? start(proposal) : undefined);
}

/** `frameInputs` の既定の画面の大きさ。 */
export const FRAME_VIEWPORT: Viewport = { widthCss: 800, heightCss: 600, devicePixelRatio: 1 };

/** テストで通常省略する、1 フレーム合成の項目（空の層・既定の画面・ラベル・グリッド）。 */
type FrameInputDefaults =
  | 'baseImage'
  | 'camera'
  | 'viewport'
  | 'baseMeta'
  | 'survey'
  | 'marked'
  | 'editHandles'
  | 'thresholds'
  | 'placeAreaName'
  | 'grid'
  | 'gridEnabled';

/**
 * 1 フレームの合成（`composeFrameWithCount`）へ渡す値。描画処理は毎フレームすべての項目を渡すので、
 * テストでもすべてをそろえて渡す。省略した項目は、層は空、背景は画像なしでプリセットの位置、カメラ・画面の
 * 大きさ・ラベル・グリッドは既定値、グリッドは表示とする。
 */
export function frameInputs(
  given: Omit<FrameInputs, FrameInputDefaults> & Partial<Pick<FrameInputs, FrameInputDefaults>>,
): FrameInputs {
  return {
    baseImage: null,
    camera: DEFAULT_CAMERA,
    viewport: FRAME_VIEWPORT,
    baseMeta: PRESET_BASEMAP_META,
    survey: [],
    marked: [],
    editHandles: [],
    thresholds: DEFAULT_LABEL_THRESHOLDS,
    placeAreaName: null,
    grid: DEFAULT_GRID_STYLE,
    gridEnabled: true,
    ...given,
  };
}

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
    fitNamesToArea: () => false,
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

/**
 * jsdom に無い 2D 描画コンテキストを、描画命令を記録するスタブに差し替え、canvas に 800×600 の大きさを設定する
 * （これによりカメラの zoom が全体表示の 800/360 に決まる）。すべての canvas が返り値の 1 つのコンテキストを
 * 共有するため、描画回数を数えられる。
 */
export function stubCanvas(): FakeContext2D {
  const ctx = new FakeContext2D();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ctx as unknown as CanvasRenderingContext2D,
  );
  const box = { x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ ...box, toJSON: () => ({}) }) as DOMRect,
  );
  return ctx;
}
