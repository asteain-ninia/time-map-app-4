// 1 フレームの層の合成と、描いたフレームの観測値の型。
import type { EquirectangularMeta } from '../../domain/basemap/index';
import type { DrawPrimitive } from '../../render/map-renderer';
import { buildBaseMapPrimitive, buildGridPrimitives, type GridStyle } from '../../render/grid-layer';
import type { NameRelocationSession } from '../../render/name-pan-seat';
import { buildFeaturePrimitivesWithVisible, DEFAULT_SCREEN_SIZES, type EvaluatedArea, type EvaluatedFeature, type LabelThresholds } from '../../render/feature-layer';
import type { Camera, Viewport } from '../../render/camera';
import type { PlacedName } from '../../render/name-placement';
import type { ShownName } from '../../render/name-reselect';
import type { MeasureLabel } from '../../render/label-extent';

/** 1 フレームで描いたものの数。E2E が、描いた中身を確かめるのに使う。 */
export interface FrameSummary {
  /** 編集の印（頂点・辺）。 */
  readonly handle: number;
  /** 名前。別の位置へ移る途中で、消えていくものは数えない。 */
  readonly label: number;
  /** 面情報の名前の置き直しと溶け替えが、残っていないか。 */
  readonly namesSettled: boolean;
  /** 面。 */
  readonly shape: number;
  /** 点。 */
  readonly point: number;
  /** 線。 */
  readonly line: number;
  /** 点線の線（FR-82。頂点を選んだ地物の輪郭）。`line` にも含まれる。 */
  readonly dashedLine: number;
  /** ツールが描いている途中の図形。 */
  readonly preview: number;
  /** 描いている途中の図形があるか。 */
  readonly hasLivePreview: boolean;
  /** 頂点の印の位置。ドラッグ中は、動かしている途中の位置。 */
  readonly vertexHandlePositions: readonly { readonly lon: number; readonly lat: number }[];
}

/** 1 フレームを組み立てる材料。 */
export interface FrameInputs {
  /** 背景地図の画像。用意できていなければ null。 */
  readonly baseImage: CanvasImageSource | null;
  /** 背景地図を貼る範囲。`baseImage` が null なら使わない。 */
  readonly baseMeta: EquirectangularMeta;
  /** いまの年に効いている地物。 */
  readonly committed: readonly EvaluatedFeature[];
  /** ツールが描いている途中の図形。 */
  readonly overlay: readonly DrawPrimitive[];
  /**
   * 測量の線。地物の上、編集の印の下に描く。`overlay` とは分ける。ほかのツールを使っている間も、
   * 線を残すためである。
   */
  readonly survey: readonly DrawPrimitive[];
  /**
   * 一覧でチェックした地物の印。地物の上、測量の線の下に描く。`overlay` とは分ける。
   * ツールを使っていなくても出すためである。
   */
  readonly marked: readonly DrawPrimitive[];
  /** 選んだ地物の編集の印。地物の上、`overlay` の下に描く。 */
  readonly editHandles: readonly DrawPrimitive[];
  /** 地図の表示範囲と、画面の大きさ。 */
  readonly camera: Camera;
  readonly viewport: Viewport;
  /** 名前を出すかを決める値。 */
  readonly thresholds: LabelThresholds;
  /** 面情報の名前の置き方。無ければ、同じ大きさの名前を領土リングのまん中に描く。 */
  readonly placeAreaName: ((area: EvaluatedArea, minFontDeg: number) => PlacedName | null) | null;
  readonly measureLabel?: MeasureLabel;
  /** 見えている土地に合わせて選び直した名前。`placeAreaName` があるときだけ使う。 */
  readonly shownAreaNames?: (area: EvaluatedArea, whole: PlacedName) => readonly ShownName[];
  readonly nameRelocations?: NameRelocationSession;
  /** グリッドの見た目。 */
  readonly grid: GridStyle;
  /** グリッドを出すか。 */
  readonly gridEnabled: boolean;
}

/** {@link composeFrameWithCount} の結果。 */
export interface ComposedFrame {
  readonly primitives: DrawPrimitive[];
  /** 表示範囲に入った地物の数。 */
  readonly visibleCount: number;
}

/**
 * 1 フレームを、背景地図・グリッド・地物・印・測量の線・編集の印・ツールの図形の順に組み立てる。
 * 表示範囲に入った地物の数も返す。
 */
export function composeFrameWithCount(inputs: FrameInputs): ComposedFrame {
  const primitives: DrawPrimitive[] = [];
  if (inputs.baseImage !== null) {
    primitives.push(
      buildBaseMapPrimitive(inputs.baseImage, inputs.baseMeta),
    );
  }
  primitives.push(
    ...buildGridPrimitives(
      inputs.gridEnabled,
      inputs.grid,
      inputs.camera,
      inputs.viewport,
    ),
  );
  let visibleCount = 0;
  if (inputs.committed.length > 0) {
    const built = buildFeaturePrimitivesWithVisible(inputs.committed, {
      camera: inputs.camera,
      viewport: inputs.viewport,
      sizes: DEFAULT_SCREEN_SIZES,
      thresholds: inputs.thresholds,
      measureLabel: inputs.measureLabel,
      ...(inputs.nameRelocations === undefined ? {} : { nameRelocations: inputs.nameRelocations }),
      ...(inputs.shownAreaNames === undefined ? {} : { shownAreaNames: inputs.shownAreaNames }),
      ...(inputs.placeAreaName === null ? {} : { placeAreaName: inputs.placeAreaName }),
    });
    primitives.push(...built.primitives);
    visibleCount = built.visibleCount;
  }
  primitives.push(...inputs.marked);
  primitives.push(...inputs.survey);
  primitives.push(...inputs.editHandles);
  primitives.push(...inputs.overlay);
  return { primitives, visibleCount };
}

/** {@link composeFrameWithCount} の、図形だけを返す版。 */
export function composeFrame(inputs: FrameInputs): DrawPrimitive[] {
  return composeFrameWithCount(inputs).primitives;
}
