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

/**
 * A per-frame render summary for the HB3-9 `__E2E__` observation hook: the count of each
 * primitive KIND actually drawn this paint, plus a convenience `preview` count (the tool
 * overlay primitives = FR-78 仮表示 / knife / add draft) and whether any live preview is
 * present. Kept renderer-independent (plain counts), so a behavioural E2E reads it the
 * same way regardless of backend.
 */
export interface FrameSummary {
  /** Edit-handle primitives drawn this frame (HB3-9 vertex / edge handles). */
  readonly handle: number;
  /** Label primitives drawn this frame (FR-86 ラベル). 溶け替えで消えていく名前は数えない。 */
  readonly label: number;
  /** 面情報の名前の置き直しと溶け替えが、残っていないか（FR-86）。 */
  readonly namesSettled: boolean;
  /** Polygon-shape primitives drawn this frame (面情報 fills). */
  readonly shape: number;
  /** Point primitives drawn this frame (点情報 markers). */
  readonly point: number;
  /** Line primitives drawn this frame (線情報 polylines). */
  readonly line: number;
  /**
   * Of those, the DASHED ones (FR-82 点線アウトライン = 頂点選択コンテキスト地物). Counted
   * separately because「線が 1 本増えた」cannot distinguish the context outline from any
   * other polyline, and the dash IS the requirement: only a per-dash count makes a
   * behavioural E2E of FR-82 non-vacuous. Always ≤ `line`.
   */
  readonly dashedLine: number;
  /** Tool-overlay (仮表示 / preview) primitives drawn this frame (add / knife draft). */
  readonly preview: number;
  /** True iff any live preview (tool overlay) primitive is present this frame. */
  readonly hasLivePreview: boolean;
  /**
   * The WORLD positions of every VERTEX edit-handle drawn this frame (HB3-4 観測フック).
   * During a live vertex / feature drag these are the PREVIEW positions, so a behavioural
   * E2E can assert the dragged handle follows the cursor mid-drag AND stays put after
   * release (no jump back to the committed position). Empty when no handles are drawn.
   */
  readonly vertexHandlePositions: readonly { readonly lon: number; readonly lat: number }[];
}

/**
 * The inputs to {@link composeFrame} for ONE frame's primitive composition. Every field
 * is REQUIRED: the host passes all of them on every paint, so there is no default to
 * drift from what the host draws.
 */
export interface FrameInputs {
  /** The decoded base-map image, or null until decoded / on decode failure. */
  readonly baseImage: CanvasImageSource | null;
  /**
   * The equirectangular world rectangle the base image is pasted onto (S7). For a
   * loaded USER map the host passes the project's stored `baseMap.meta`, for the preset
   * the full-world {@link PRESET_BASEMAP_META}. Ignored when `baseImage` is null.
   */
  readonly baseMeta: EquirectangularMeta;
  /** The committed features effective at the current time (P0-A). */
  readonly committed: readonly EvaluatedFeature[];
  /** The current tool-overlay primitives (FR-78 provisional add / knife). */
  readonly overlay: readonly DrawPrimitive[];
  /**
   * The PERSISTENT survey layer (U37 / FR-14 / FR-15): confirmed survey lines +
   * the in-progress draft preview, composited ABOVE the committed features and
   * UNDER the {@link editHandles} / tool {@link overlay}. This is a SEPARATE slot
   * from the single tool overlay ON PURPOSE (仕様書 §3): knife / merge / reparent /
   * ring / drill all share the overlay slot and overwrite each other, while the
   * survey lines must keep drawing after survey mode is exited and while other
   * tools draw (FR-15). Empty when there is no survey line.
   */
  readonly survey: readonly DrawPrimitive[];
  /**
   * **対象色の層**（`markedFeatures` の複数対象。増分 7 / 設計書 §D.5）。確定地物の
   * **上**、測量・ハンドル・道具のオーバーレイの **下**に置く ―― 印は「まとめて直す
   * 相手」の目印なので地物より前に出す必要があるが、いま手を動かしている道具の仮表示を
   * 隠してはいけない。
   *
   * **道具のオーバーレイとは別のスロットである。** 印は道具を持っていなくても立って
   * いるので、道具が排他で使う 1 枚に相乗りさせると、道具を降りた瞬間に消えてしまう。
   */
  readonly marked: readonly DrawPrimitive[];
  /**
   * The edit-handle primitives for the active feature (HB3-9 / FR-87), composited
   * ABOVE the committed features and UNDER the {@link overlay}. Empty when not editing
   * / no active feature.
   */
  readonly editHandles: readonly DrawPrimitive[];
  /** The camera + viewport the grid / committed features are projected with. */
  readonly camera: Camera;
  readonly viewport: Viewport;
  /** Label-visibility thresholds (FR-86). */
  readonly thresholds: LabelThresholds;
  /** 面情報の名前の置き方。無ければ、同じ大きさの名前を領土リングのまん中に描く。 */
  readonly placeAreaName: ((area: EvaluatedArea, minFontDeg: number) => PlacedName | null) | null;
  readonly measureLabel?: MeasureLabel;
  /** 見えている土地に合わせて選び直した名前。`placeAreaName` があるときだけ使う。 */
  readonly shownAreaNames?: (area: EvaluatedArea, whole: PlacedName) => readonly ShownName[];
  readonly nameRelocations?: NameRelocationSession;
  /**
   * Graticule style (FR-13 / FR-109 間隔・色・不透明度). The composition root supplies
   * the live project setting so a panel change reflects in the draw (単一真実源, 教訓 5.29).
   */
  readonly grid: GridStyle;
  /**
   * Graticule ON/OFF (FR-13 ON/OFF切替, 受け入れ基準 9). When `false` the grid layer
   * emits NO primitives (buildGridPrimitives の enabled=false → 明示的空, 教訓 5.18).
   * The composition root supplies the live project setting `gridVisible` so a toggle
   * reflects in the draw on the next redraw (単一真実源, 教訓 5.35).
   */
  readonly gridEnabled: boolean;
}

/**
 * The result of {@link composeFrameWithCount}: the back-to-front primitive array
 * PLUS the count of committed features that survived the period-aware view clip in
 * the SAME compose pass (HB-14). The count is read straight off
 * `buildFeaturePrimitivesWithVisible`, so the frame is built and the visible count
 * is known in ONE O(n) clip pass — never a second `selectVisibleFeatures` over the
 * committed set just to publish the observation hook (bughunt round-2: paintWith no
 * longer does double feature work per frame).
 */
export interface ComposedFrame {
  readonly primitives: DrawPrimitive[];
  /** Committed features that survived this frame's view clip (HB-14 hook source). */
  readonly visibleCount: number;
}

/**
 * Compose ONE frame's draw primitives in back-to-front order (P0-A / 教訓 §4 single
 * base source): base map → graticule → COMMITTED features → tool overlay, AND report
 * the committed-feature view-clip survivor count from the SAME pass. Pure, so the
 * layer ORDER, committed-feature inclusion, and the visible count are unit-testable
 * without a DOM / Canvas; the host below delegates to it on every paint. The
 * If supplied, the explicit name-relocation session records this frame's seats.
 * Committed features go through U19's `buildFeaturePrimitivesWithVisible`
 * (view-clip + LOD ON), so what draws — and the count published to the HB-14
 * observation hook — is exactly what U19's ONE clip pass decides (single truth
 * source, 教訓 5.29; no double O(n) feature work per frame, bughunt round-2).
 */
export function composeFrameWithCount(inputs: FrameInputs): ComposedFrame {
  const primitives: DrawPrimitive[] = [];
  if (inputs.baseImage !== null) {
    // S7: draw the base image at ITS resolved meta (the loaded user map's stored meta,
    // or the preset's full-world meta) — no longer hard-coded to the preset meta.
    primitives.push(
      buildBaseMapPrimitive(inputs.baseImage, inputs.baseMeta),
    );
  }
  primitives.push(
    ...buildGridPrimitives(
      // FR-13 ON/OFF: driven by the live `gridVisible` project setting (a hard-coded
      // `true` made the grid impossible to turn off). enabled=false ⇒ NO grid
      // primitives (明示的空, 教訓 5.18).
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
  // U37 survey layer (FR-15): confirmed survey lines draw ABOVE the committed
  // features (they are a measurement over the map content) but UNDER the edit
  // handles and the tool overlay, so they never cover an in-progress edit/draft.
  // 対象色（増分 7 / 設計書 §D.5）: 確定地物の上、測量の下。
  primitives.push(...inputs.marked);
  primitives.push(...inputs.survey);
  // HB3-9: the active feature's edit handles draw ABOVE the committed features (so a
  // handle sits on top of the shape it edits) but UNDER the tool overlay (FR-78 仮表示
  // / knife stays on top). Empty when not editing / no active feature.
  primitives.push(...inputs.editHandles);
  primitives.push(...inputs.overlay);
  return { primitives, visibleCount };
}

/**
 * Compose ONE frame's draw primitives in back-to-front order (see
 * {@link composeFrameWithCount}). Thin wrapper returning ONLY the primitive array
 * for callers that do not need the HB-14 visible count (e.g. the pure
 * layer-order/inclusion unit tests). Pure.
 */
export function composeFrame(inputs: FrameInputs): DrawPrimitive[] {
  return composeFrameWithCount(inputs).primitives;
}
