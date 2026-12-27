// U23 — app-level add host ports backed by the live U17 renderer.
//
// The App root mounts a real {@link Canvas2DMapRenderer} into the map area on
// `onMapMount` (技術方針 2.3: imperative, off the React render path). This module
// builds that renderer and exposes the two capabilities the add-tool controller
// depends on as plain closures (教訓 5.33 契約越し):
//   - `screenToWorld(clientX, clientY)`: pointer client coords → world, via the
//     renderer's shared transform (教訓 5.29 — the SAME transform draw uses, so
//     "clicked here ⇒ placed here" cannot diverge);
//   - `drawAdd(primitives)`: paint the provisional add layer (FR-78 仮表示) by
//     handing the primitives straight to the renderer's declarative `drawBatch`.
//
// This is the render接続 the lens flagged as missing: `buildAddPrimitives` now
// reaches the MapRenderer through here.

import { Canvas2DMapRenderer } from '../../render/canvas2d-renderer';
import type { DrawPrimitive } from '../../render/map-renderer';
import type { ZoomRange } from '../../render/camera';
import type { WorldCoordinate } from '../../domain/coordinate';
import {
  buildBaseMapPrimitive,
  buildGridPrimitives,
  type GridStyle,
} from '../../render/grid-layer';
import {
  buildFeaturePrimitivesWithVisible,
  DEFAULT_SCREEN_SIZES,
  type EvaluatedArea,
  type EvaluatedFeature,
  type LabelThresholds,
} from '../../render/feature-layer';
import type { Camera, Viewport } from '../../render/camera';
import { NamePlanner } from '../../render/name-planner';
import type { PlacedName } from '../../render/name-placement';
import { initialCamera } from '../../render/vtransform';
import { loadPresetBaseMap, PRESET_BASEMAP_META } from '../map/base-map-asset';
import {
  DISPLAYED_BASEMAP,
  resolveDisplayedBasemap,
  type EquirectangularMeta,
  type ResolvedBasemap,
} from '../../domain/basemap/index';
import {
  checkBaseMapImageBytes,
  type BaseMapImageCheck,
} from '../map/base-map-image-guard';
import { parseVectorBaseMap, type VectorBaseMap } from '../../domain/basemap/vector';
import {
  bakeVectorBaseMap,
  prepareVectorBaseMap,
  type PreparedVectorBaseMap,
} from '../../render/vector-base-map';
import { planVectorBake, type VectorBakePlan } from '../map/vector-base-map-cache';

/**
 * The inputs to resolve the displayed PROJECT base-map for one composite (S7 出界図
 * 結線). The host resolves `source` (+ whether `bytes` are present AND pass the byte
 * guard) through the domain's {@link resolveDisplayedBasemap}: an empty / preset-id
 * source, OR empty / guard-rejected bytes, → the bundled preset; any other non-empty
 * source WITH acceptable bytes → the user map, painted from `bytes` at `meta`
 * (`DomainProject.baseMap.meta`). Supplied live by the composition root from the
 * store domain + the bytes retained on the last load.
 */
export interface BaseMapInput {
  /** The project's stored base-map reference (`DomainProject.baseMap.source`). */
  readonly source: string;
  /** The project's stored equirectangular meta (`DomainProject.baseMap.meta`). */
  readonly meta: EquirectangularMeta;
  /** The loaded base-map image bytes retained after a load; empty = none (→ preset). */
  readonly bytes: Uint8Array;
}

/**
 * Decode GUARD-ACCEPTED base-map image bytes to a paintable image, or null when
 * undecodable (the caller then falls back to the preset — 既存規約 読込失敗→プリセット —
 * and reports it through `onBaseMapUnusable`). `mimeType` is the guard's sniffed MIME (PNG/JPEG allow-list),
 * stamped onto the decode Blob explicitly. The injection seam the host結線 test drives
 * with a fake decoder (jsdom has no real `createImageBitmap`).
 */
export type DecodeBaseMapImage = (
  bytes: Uint8Array,
  mimeType: string,
) => Promise<CanvasImageSource | null>;

/**
 * Load the bundled PRESET base-map image (injection seam for tests — jsdom never
 * fires `<img>` load events, so the fallback tests inject a resolved image and can
 * assert the preset is REALLY drawn). Defaults to {@link loadPresetBaseMap}.
 */
export type LoadPresetBaseMapImage = (doc: Document) => Promise<CanvasImageSource | null>;

/**
 * Default base-map decoder (S7): decode image bytes to an `ImageBitmap` via
 * `createImageBitmap(new Blob([bytes], { type }))`.
 *
 * CSP NOTE (task §3, CSP は緩めない): the renderer CSP is `img-src data:`, which
 * would REJECT a `blob:`-URL `<img>` for the project image. `createImageBitmap` on an
 * in-memory `Blob` performs NO resource fetch, so it is NOT governed by `img-src` at
 * all — the project map paints without adding `blob:` to the CSP. Resolves null on any
 * failure (undecodable bytes, or an environment without `createImageBitmap`), so the
 * caller keeps the preset background rather than throwing. The bytes
 * reaching this decoder have already passed the S7 byte guard (size / format / dimension
 * caps — see base-map-image-guard); `mimeType` is the guard's sniffed type.
 */
async function decodeBaseMapBitmap(
  bytes: Uint8Array,
  mimeType: string,
): Promise<CanvasImageSource | null> {
  if (typeof createImageBitmap !== 'function' || bytes.length === 0) return null;
  try {
    // Copy into a fresh ArrayBuffer-backed view before wrapping in a Blob: it decodes
    // exactly this Uint8Array's own range even when it is a view over a larger / shared
    // buffer, and gives the Blob a plain (non-shared) ArrayBuffer as its part.
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    return await createImageBitmap(new Blob([copy], { type: mimeType }));
  } catch {
    return null;
  }
}

/**
 * One resolved "what should the base layer display" snapshot (S7). `key` is the
 * DISPLAY-PLACEMENT identity — kind + bytes identity + source + the meta tuple — kept
 * SEPARATE from the bytes→image decode cache (Codex #1): a load that swaps the
 * source/meta while keeping the same bytes (or vice versa) changes the key and
 * re-applies, while the actual decode is still served from the bytes cache.
 */
interface DesiredBaseMap {
  readonly input: BaseMapInput;
  readonly resolved: ResolvedBasemap;
  readonly key: string;
  /** The guard's sniffed MIME for a decodable user map; null for the preset. */
  readonly mimeType: string | null;
  /**
   * The VECTOR base map when the asset bytes carry one (FR-03 ベクター背景) — see
   * `domain/basemap/vector`. Present ⇒ the base layer is BAKED from vector at the
   * live camera instead of decoding a raster, so it never blurs under zoom and the
   * bake is cheaper than decoding a stored image (実測 19.8ms vs 162ms). null ⇒ the
   * unchanged raster path.
   */
  readonly vector: VectorBaseMap | null;
  /** The bake plan (which world rect at which pixel size) for a vector base map. */
  readonly bake: VectorBakePlan | null;
}

/**
 * Inputs the host needs to composite the COMMITTED feature layer (P0-A): a getter
 * for the U19 `EvaluatedFeature[]` effective at the current timeline instant. The
 * host reads it on EVERY paint, so the latest committed truth is always drawn
 * (single truth source — the host never caches a stale copy, 教訓 5.6).
 *
 * Every getter / notifier below is REQUIRED: the composition root (`map/mount/render.ts`)
 * wires all of them, and a forgotten wire must fail the type check rather than silently
 * draw a default (教訓 5.7 結線の穴). Only the two decode seams stay optional — their
 * defaults ARE the production implementations; tests inject fakes there.
 */
export interface CreateAddHostPortsOptions {
  /**
   * Return the committed features to draw THIS frame, resolved at the current time
   * with the current selection (FR-82). Called on every composite; a domain / time
   * / selection change is reflected by calling {@link AddHostPorts.redraw}.
   */
  readonly committedFeatures: () => readonly EvaluatedFeature[];
  /**
   * Return the CURRENT label-visibility thresholds (FR-86 / FR-109). Read on every
   * composite so a project-setting change (e.g. `areaLabelOccupancyThreshold`)
   * reflects at once when the host redraws (教訓 5.35).
   */
  readonly labelThresholds: () => LabelThresholds;
  /** 面情報の名前を、土地の形に合わせて大きく描くか（FR-86 / FR-110）。描くたびに読む。 */
  readonly fitNamesToArea: () => boolean;
  /**
   * Return the CURRENT graticule style (FR-13 / FR-109 間隔・色・不透明度・表示). Read
   * on every composite so a project-setting change to the grid spacing / color /
   * opacity reflects at once when the host redraws (教訓 5.35, the SAME即時反映
   * mechanism as {@link labelThresholds}). The composition root derives this from
   * `projectSettings.gridSpacingDeg / gridColor / gridOpacity` (settings.ts) so the
   * SettingsDialog truth reaches the draw — without it the grid drew with a fixed
   * `DEFAULT_GRID_STYLE` and panel changes were invisible.
   */
  readonly gridStyle: () => GridStyle;
  /**
   * Return whether the graticule is currently VISIBLE (FR-13 ON/OFF切替 / FR-109).
   * Read on every composite so a project-setting toggle reflects at once when the
   * host redraws (教訓 5.35, the SAME即時反映 mechanism as {@link gridStyle}). The
   * composition root derives this from `projectSettings.gridVisible` (settings.ts).
   * Without it the grid was hard-coded ON and could not be turned off (結線の穴, 教訓 5.7).
   */
  readonly gridVisible: () => boolean;
  /**
   * Notified after every live camera change (pan / wheel zoom, HB-1). The
   * composition root uses it to mirror the live pan offset + zoom into DOM
   * observation hooks (data-pan-x / data-pan-y / data-zoom) so a behavioural E2E
   * can assert the camera actually moved (既存 app-active-feature マーカーと同方式).
   */
  readonly onCameraChange: (camera: Camera) => void;
  /**
   * Notified after every composite with the number of committed features that
   * SURVIVED the period-aware view clip this frame (HB-14 — 拡大すると地物が消える).
   * The composition root mirrors it into the `data-visible-feature-count`
   * observation hook so a behavioural E2E can assert the clipped/candidate set
   * never falls to 0 while a committed feature is still on screen during zoom-in
   * (既存 app-active-feature 方式). It reflects EXACTLY the set
   * {@link composeFrame} drew (the same {@link selectVisibleFeatures} call), never
   * a recomputed estimate, so the hook and the draw cannot drift (教訓 5.29).
   */
  readonly onVisibleFeatureCount: (count: number) => void;
  /**
   * Return the EDIT-HANDLE primitives to composite over the committed features THIS
   * frame (HB3-9 / FR-87). The composition root computes them from
   * `computeHandles(activeFeature, vertexStore)` (domain) → `buildEditHandlePrimitives`
   * (render) ONLY when in 編集 mode with an active feature, and returns an empty array
   * otherwise. Read on EVERY composite so the handles re-project against the live
   * camera and stay screen-fixed (FR-17) while the feature's fill scales with zoom; a
   * selection / time / domain / display change re-runs the getter on the next redraw
   * (教訓 5.5). The handles draw ABOVE the committed features but UNDER the tool overlay (FR-78 仮表示 stays on
   * top), matching the back-to-front layer contract.
   *
   * FR-110 視野内カウント: the getter receives the SAME camera/viewport the frame
   * composes with, so the builder can filter handles to the visible view and apply the
   * 表示上限 to the VISIBLE count (デカい地物もズームインすれば編集できる) without a
   * second camera truth source (教訓 5.29).
   */
  readonly editHandles: (view: {
    readonly camera: Camera;
    readonly viewport: Viewport;
  }) => readonly DrawPrimitive[];
  /**
   * Whether a LIVE edit-drag preview is in flight THIS frame (HB3-4). The edit preview
   * (a vertex / feature following the cursor) is composited INSIDE the {@link editHandles}
   * layer, NOT the tool {@link FrameInputs.overlay}, so it does not register in the
   * overlay-derived preview count. The composition root reports it here so the frame
   * summary's `hasLivePreview` (read by the __E2E__ observation hook) is true during an
   * edit drag too — letting a behavioural E2E assert the drag preview is genuinely live
   * (received the session, scheduled a frame).
   */
  readonly editPreviewActive: () => boolean;
  /**
   * Notified after every composite with a summary of the frame actually drawn THIS
   * paint (HB3-9 観測フック). The composition root mirrors it into the `window.__E2E__`
   * render-observation hook so a BEHAVIOURAL E2E (real pointer events) can assert the
   * frame's primitive content — e.g. that selecting a face in 編集 mode produced
   * `handle` primitives, that a live tool draft produced `preview` (overlay) primitives,
   * and the per-kind counts. It reflects EXACTLY the primitives passed to
   * `renderer.drawBatch` (never a recomputed estimate), so the hook and the pixels
   * cannot drift (教訓 5.29). Holds NO truth — a pure mirror of the drawn frame.
   */
  readonly onFrameComposed: (summary: FrameSummary) => void;
  /**
   * Resolve the CURRENT project base-map to display (S7 出界図 結線 / FR-03). Returns
   * the project's stored `baseMap.source` + `baseMap.meta` and the loaded base-map
   * image BYTES (empty when none). Read LIVE on every composite so a project load /
   * new / replace is followed the moment the store domain + retained bytes change
   * (教訓 5.6 単一真実源 — source + bytes come straight from the store / retained bytes,
   * never a stale copy; 教訓 5.7 完了トリガー — the redraw the store change already fires
   * re-resolves it). The host guards the untrusted bytes (size / PNG・JPEG header /
   * dimension caps — base-map-image-guard, Codex #3), resolves through
   * {@link resolveDisplayedBasemap} (source='' / preset id / empty・rejected bytes →
   * the bundled preset; any other non-empty source WITH acceptable bytes → the user
   * map), decodes the bytes ONCE per distinct byte array (cached by identity —
   * 二重デコード回避), and paints the result UNDER the grid at the resolved meta. When a
   * decode resolves, the host re-checks the LIVE desired display key {kind, source,
   * bytesId, meta} and applies only on a match (Codex #1/#2 — a mid-flight load / 新規
   * can never pin a stale meta or paint a stale image).
   */
  readonly baseMap: () => BaseMapInput;
  /**
   * 利用者の画像を検査で断ったか復号できず、同梱の地図に替えたことを、バイト列ごとに 1 回だけ知らせる（B897）。
   * バイト列が空のときは知らせない。
   */
  readonly onBaseMapUnusable?: (bytes: Uint8Array) => void;
  /**
   * Decode GUARD-ACCEPTED base-map image BYTES to a paintable image (injection seam
   * for tests, S7). Defaults to {@link decodeBaseMapBitmap} (`createImageBitmap` on an
   * in-memory Blob with the sniffed MIME — CSP-safe, see its doc). Resolves null on an
   * undecodable image → preset fallback (既存規約), reported through `onBaseMapUnusable`. Injected by the host結線
   * test with a fake decoder because jsdom has no real `createImageBitmap`.
   */
  readonly decodeBaseMapImage?: DecodeBaseMapImage;
  /**
   * Load the bundled PRESET base-map image (injection seam for tests, S7 — Codex #4).
   * Defaults to {@link loadPresetBaseMap}. The fallback tests inject a resolving
   * loader so they can assert the preset is ACTUALLY drawn on a user-map failure
   * (jsdom never fires `<img>` load events, so the default never settles there).
   */
  readonly loadPresetBaseMapImage?: LoadPresetBaseMapImage;
}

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
  /** Label primitives drawn this frame (FR-86 ラベル). */
  readonly label: number;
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

export interface AddHostPorts {
  /** Pointer client coords → world coordinate (U17 transform). */
  screenToWorld(clientX: number, clientY: number): WorldCoordinate;
  /** Paint the provisional add layer (FR-78). */
  drawAdd(primitives: readonly DrawPrimitive[]): void;
  /** Paint the provisional knife layer (U26: overlay / 対象面強調 / 分断線 / 固定円). */
  drawKnife(primitives: readonly DrawPrimitive[]): void;
  /**
   * Paint the PERSISTENT survey layer (U37 / FR-14 / FR-15). A dedicated slot,
   * NOT the shared tool overlay (仕様書 §3): the confirmed survey lines must keep
   * drawing across tool-overlay pushes / resets, committed redraws and pan/zoom
   * until an explicit clear pushes `[]` (FR-15 — 解除後も線が残る).
   */
  drawSurvey(primitives: readonly DrawPrimitive[]): void;
  /**
   * **対象色の層**を差し替える（増分 7 / 設計書 §D.5）。道具のオーバーレイとは別の
   * スロットなので、道具を降りても印は残る。空配列で消える。
   */
  drawMarked(primitives: readonly DrawPrimitive[]): void;
  /**
   * Re-composite the whole frame (base + grid + COMMITTED features + the last tool
   * overlay) from the CURRENT inputs. Called by the composition root whenever the
   * committed domain / current time / selection changes so an added / edited /
   * split feature draws at once (P0-A / 教訓 5.5).
   */
  redraw(): void;
  /**
   * Inject the throttled redraw requester (FR-110 / 受け入れ基準 5). After this is
   * set, the high-frequency repaint paths — `writeCamera` (pan / wheel zoom),
   * `drawAdd` / `drawKnife` (tool-draft moves) and `resyncViewport` — stop calling
   * the synchronous full-frame recomposition directly and instead route through this
   * requester, whose draw closure re-enters {@link AddHostPorts.redraw}. That funnels
   * EVERY repaint through the single {@link FrameScheduler} the composition root owns,
   * so the configured render FPS caps even the highest-frequency interactions and N
   * input events within one frame collapse to ONE composite (受け入れ基準 5). Until it
   * is set the host paints synchronously (so the mount-time paints and tests without a
   * scheduler still draw at once).
   *
   * IMPORTANT: this throttles only the COMPOSITE (the expensive
   * buildGrid/buildFeature/selectVisible recomposition). The camera state itself is
   * still written to the renderer SYNCHRONOUSLY inside `writeCamera`, and
   * `onCameraChange` still fires synchronously, so `readCamera` / `screenToWorld` /
   * hit-tests and the observation hooks always see the live camera at once — only the
   * pixels are rate-capped (単一真実源 — the throttle never desyncs the camera truth).
   */
  setRedrawRequester(request: () => void): void;
  /** The current camera zoom (CSS px per degree) — the固定円 radius input (FR-17). */
  zoom(): number;
  /**
   * Read the LIVE camera + viewport the renderer is drawing with (HB-1 pan/zoom
   * wiring). The U40 {@link CameraPort} reads this on each pan press so a drag
   * computes against a fresh viewport, and the wheel reads it for the cursor-anchored
   * zoom — the renderer owns the only camera the draw uses (単一の真実源, 教訓 5.29).
   */
  readCamera(): { readonly camera: Camera; readonly viewport: Viewport };
  /**
   * Write a new camera and re-composite at once (HB-1). The U40 pan/wheel path calls
   * this on every move/notch; it sets the renderer camera, re-paints the frame with
   * the last overlay, and notifies {@link CreateAddHostPortsOptions.onCameraChange}
   * so the composition root can mirror the live pan/zoom into observation hooks.
   */
  writeCamera(camera: Camera): void;
  /**
   * Supply the currently-effective zoom CLAMP range to U17 (FR-10 / U39). The
   * camera applies the clamp; this only hands it the {minZoom, maxZoom} value so
   * a settings change takes effect at once (FR-109 即時反映). U39's `zoomRangeOf`
   * derives the value; the bridge calls this on every settings change.
   */
  setZoomRange(range: ZoomRange): void;
  /**
   * The zoom clamp ACTUALLY in effect (the U16-supplied range with the fit-world
   * floor applied). The U40 wheel path reads this live on every notch so a settings
   * change AND the fit floor reach the wheel zoom against the SAME range the
   * renderer draws with (HB-1 / FR-10, 単一真実源 — no second clamp source).
   */
  effectiveZoomRange(): ZoomRange;
  /**
   * Re-sync the renderer VIEWPORT (CSS width/height + device-pixel-ratio) to the
   * canvas's LIVE on-screen box and re-composite at once (P1 リサイズ座標ズレ root
   * fix). The viewport is otherwise fixed at mount, so after a window / layout
   * resize the renderer's screen↔world transform AND every hit-test still used the
   * STALE mount-time box — a click at a known screen position then resolved to the
   * wrong world point (add / select 両経路の同根). This reads the canvas box (the
   * SAME box `screenToWorld` subtracts for the client→surface offset) so the
   * transform and the hit-test always match the live canvas (単一真実源 — the
   * renderer viewport is the only size truth, re-derived from the live box, never a
   * second cached dimension). The camera (center + zoom) is PRESERVED — only the
   * viewport box changes — so the same world point stays under the surface centre.
   * Idempotent: a no-op when the box is unchanged, so it is cheap to call on every
   * ResizeObserver tick.
   */
  resyncViewport(): void;
  /** Tear down the renderer + canvas on unmount. */
  dispose(): void;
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
 * committed features go through U19's `buildFeaturePrimitivesWithVisible`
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

/**
 * Create the live add host ports for a mount element. A `<canvas>` is inserted
 * into `mount`, sized to its client box, and driven by a {@link Canvas2DMapRenderer}.
 * The element's bounding rect converts client pointer coords to canvas-relative
 * screen px before the world transform. On `dispose` the canvas is removed.
 *
 * In environments without a 2D context (e.g. some headless test runners) the
 * renderer construction throws; callers that may run there should guard. The app
 * always runs in Electron's Chromium where a 2D context is available.
 */
export function createAddHostPorts(
  mount: HTMLElement,
  options: CreateAddHostPortsOptions,
): AddHostPorts {
  const canvas = mount.ownerDocument.createElement('canvas');
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  mount.appendChild(canvas);

  // Size the renderer from the CANVAS box (not the mount box) so the construction
  // viewport, the resync viewport, and the `screenToWorld` client→surface offset all
  // measure the SAME element — one size truth, no mount-vs-canvas mismatch.
  const initialRect = canvas.getBoundingClientRect();
  const widthCss = initialRect.width || canvas.clientWidth || mount.clientWidth || 0;
  const heightCss = initialRect.height || canvas.clientHeight || mount.clientHeight || 0;
  const dpr = mount.ownerDocument.defaultView?.devicePixelRatio ?? 1;

  const renderer = new Canvas2DMapRenderer(canvas, {
    viewport: { widthCss, heightCss, devicePixelRatio: dpr },
    // `drawBatch` の中から描き直しを頼むと、同期の描画では入れ子になる。次の機会に回す。
    onUnfinished: () => {
      cancelNameRepaint ??= later(() => {
        cancelNameRepaint = null;
        requestPaint();
      }, 0);
    },
  });
  const later = (run: () => void, delayMs: number): (() => void) => {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  };
  let cancelNameRepaint: (() => void) | null = null;
  const names = new NamePlanner({
    schedule: later,
    now: () => performance.now(),
    onReady: () => requestPaint(),
  });

  // The base layer (出界図 / グリッド): the FR-03 background drawn under everything.
  // `drawBatch` clears the surface every call (canvas2d-renderer), so the add /
  // knife provisional draws would otherwise WIPE the map to blank between frames.
  // We hold the base primitives here and re-composite them UNDER every overlay
  // draw (single base source, 教訓 §4), and paint them once on mount so the central
  // map area is never empty.
  //
  // BASE MAP IMAGE (FR-03 陸地輪郭 / S7 出界図 結線): the displayed base map is decoded
  // asynchronously; until it is ready we paint the graticule alone, and once the decode
  // resolves we store the decoded image + its meta and re-composite so the land appears
  // UNDER the grid (背景 → 最背面). A decode failure leaves `baseImage` null →
  // graticule-only fallback (読込失敗 → グリッド維持), no console noise.
  //
  // WHICH base map: the `baseMap` getter gives the project's stored source + retained
  // bytes each composite, and the host resolves the PROJECT map (the loaded user
  // 4096×2048 image, perfectly feature-aligned) vs the bundled preset via
  // `resolveDisplayedBasemap` (S7).
  let baseImage: CanvasImageSource | null = null;
  // The world rectangle `baseImage` is pasted onto (the resolved user meta or the
  // preset full-world meta). Defaults to the preset meta until the first decode lands.
  let baseMeta: EquirectangularMeta = PRESET_BASEMAP_META;
  // S7 display/decode bookkeeping (Codex #1: the DECODE cache and the DISPLAY-PLACEMENT
  // key are SEPARATE concerns):
  //   - `baseAppliedKey` identifies WHAT is currently painted (kind + bytes identity +
  //     source + meta tuple — see DesiredBaseMap.key), so a redraw with the same desired
  //     display is a no-op, while a load that changes ONLY the meta/source (the
  //     bytes-forwarded-before-domain-reflect window) still re-applies;
  //   - `basePendingKey` dedups a resolution already in flight for that display key;
  //     staleness is decided at RESOLUTION time against the LIVE desired key (see
  //     ensureBaseMap), so an in-flight decode superseded by a load / 新規 can never
  //     apply (Codex #1/#2) — there is no seq counter to miss a re-arm;
  //   - `decodedUserImages` caches bytes → decoded-image PROMISE per byte-array
  //     reference (二重デコード回避): a meta/source change over the same bytes re-applies
  //     without a second `createImageBitmap`, and a failed decode is cached too (no
  //     retry storm — the preset fallback stays stable);
  //   - `baseBytesChecks` caches the untrusted-byte guard verdict per reference
  //     (Codex #3): the O(bytes) header scan runs once per load, not per frame;
  //   - `presetImagePromise` memoizes the bundled preset load (one decode ever).
  let baseAppliedKey = '';
  let basePendingKey: string | null = null;
  const baseBytesIds = new WeakMap<Uint8Array, number>();
  let nextBaseBytesId = 1;
  const baseBytesChecks = new WeakMap<Uint8Array, BaseMapImageCheck>();
  const decodedUserImages = new WeakMap<Uint8Array, Promise<CanvasImageSource | null>>();
  // ベクター背景: バイト列 → 検証結果 / Path2D 化済みデータ。参照キーなので、地図が
  // 差し替わればどちらも自然に破棄される (全破棄の裁定を型で担保)。
  const vectorParses = new WeakMap<Uint8Array, VectorBaseMap | null>();
  const vectorPrepared = new WeakMap<Uint8Array, PreparedVectorBaseMap>();
  /** 焼き付け先キャンバス (寸法が同じなら使い回す)。 */
  let bakeCanvas: HTMLCanvasElement | null = null;
  const decodeBaseMap = options.decodeBaseMapImage ?? decodeBaseMapBitmap;
  const loadPresetImage: LoadPresetBaseMapImage =
    options.loadPresetBaseMapImage ?? loadPresetBaseMap;
  let presetImagePromise: Promise<CanvasImageSource | null> | null = null;
  let disposed = false;
  // The last tool-overlay primitives (FR-78 provisional add / knife). Held so a
  // committed-feature redraw or the async base-map decode re-composites with the
  // overlay still on top, never wiping an in-progress tool draft (教訓 5.6).
  let lastOverlay: readonly DrawPrimitive[] = [];
  // The last SURVEY-layer primitives (U37 / FR-15) — an independent persistent slot
  // beside the tool overlay, so a knife/merge/… overlay push (or its `[]` reset)
  // can never wipe the confirmed survey lines. Cleared only by drawSurvey([]).
  let lastSurvey: readonly DrawPrimitive[] = [];
  // 対象色（増分 7）。道具のオーバーレイとは別に持つので、道具を降りても消えない。
  let lastMarked: readonly DrawPrimitive[] = [];

  const paintWith = (overlay: readonly DrawPrimitive[]): void => {
    lastOverlay = overlay;
    // S7: re-resolve the displayed project base map from the live getter. A no-op
    // unless the resolved source/bytes changed (then it kicks off a decode and
    // re-composites when it lands). Runs first so a load / new
    // that already triggers this redraw picks up the new map (教訓 5.6 結果状態で検出).
    ensureBaseMap();
    // Read the committed getter fresh so the latest domain / time / selection truth
    // is drawn (single truth source, 教訓 5.6). Capture it ONCE so the
    // visible-count hook below reports the SAME list the frame composes (no drift).
    const committed = options.committedFeatures();
    const camera = renderer.getCamera();
    const viewport = renderer.getViewport();
    // Compose the frame (base → grid → COMMITTED features → overlay) for the
    // CURRENT camera/viewport, AND get back the view-clip survivor count from the
    // SAME compose pass (no second O(n) clip just for the hook, bughunt round-2).
    const editing = options.editPreviewActive();
    names.beginFrame();
    const { primitives, visibleCount } = composeFrameWithCount({
      baseImage,
      baseMeta,
      committed,
      overlay,
      // U37: the persistent survey layer rides EVERY composite (FR-15) — it is
      // stashed by drawSurvey and survives overlay/committed/camera repaints.
      survey: lastSurvey,
      marked: lastMarked,
      // HB3-9: the active feature's edit handles, recomputed fresh per frame so they
      // re-project against the live camera and stay screen-fixed (FR-17). Empty when
      // not editing / no active feature (the getter returns []). FR-110 視野内カウント:
      // the getter receives THIS frame's camera/viewport (the same pair the composite
      // uses) so the visible-handle filter and the drawn frame agree by construction.
      editHandles: options.editHandles({ camera, viewport }),
      camera,
      viewport,
      thresholds: options.labelThresholds(),
      placeAreaName: options.fitNamesToArea()
        ? (area, minFontDeg) => names.placementOf({ id: area.id, shape: area.shape, name: area.label }, minFontDeg)
        : null,
      grid: options.gridStyle(),
      // FR-13 ON/OFF: read the live gridVisible setting so a toggle reflects on the
      // next redraw.
      gridEnabled: options.gridVisible(),
    });
    renderer.drawBatch({ primitives });
    // 頂点や面を引いているあいだは、名前の計算を止めて操作に譲る。離したあとの描画で続きを進める。
    names.endFrame(editing);
    // HB3-9 観測フック: summarise the frame ACTUALLY drawn (per-kind primitive counts +
    // the tool-overlay/preview count) so a behavioural E2E can assert handles appear on
    // selection, a tool draft shows a live preview, etc. Counted over the SAME array
    // passed to drawBatch (no recomputed estimate, 教訓 5.29); `preview` is the overlay
    // primitive count (FR-78 仮表示), which the per-kind counts above also include.
    let handle = 0;
    let label = 0;
    let shape = 0;
    let point = 0;
    let line = 0;
    let dashedLine = 0;
    const vertexHandlePositions: { lon: number; lat: number }[] = [];
    for (const p of primitives) {
      switch (p.kind) {
        case 'handle':
          handle += 1;
          // HB3-4 観測フック: record vertex-handle world positions (preview positions
          // during a live drag) so an E2E can assert follow-the-cursor + no-jump.
          if (p.handleKind === 'vertex') {
            vertexHandlePositions.push({ lon: p.at.lon, lat: p.at.lat });
          }
          break;
        case 'label':
        case 'placedName':
          label += 1;
          break;
        case 'shape':
          shape += 1;
          break;
        case 'point':
          point += 1;
          break;
        case 'line':
          line += 1;
          // FR-82: the dash channel is what makes a line the 頂点選択コンテキスト outline.
          if (p.dashPx !== undefined) dashedLine += 1;
          break;
        default:
          break;
      }
    }
    // HB3-4: a live preview is present iff the tool overlay has primitives OR an edit
    // drag is in flight (the edit preview rides the editHandles layer, not the overlay).
    const editPreview = options.editPreviewActive();
    options.onFrameComposed({
      handle,
      label,
      shape,
      point,
      line,
      dashedLine,
      preview: overlay.length,
      hasLivePreview: overlay.length > 0 || editPreview,
      vertexHandlePositions,
    });
    // HB-14 観測フック: publish how many committed features survived the period-aware
    // view clip THIS frame. The count comes from the SAME `selectVisibleFeatures`
    // pass `buildFeaturePrimitivesWithVisible` already ran to build the primitives —
    // never a recomputed estimate (教訓 5.29) and never a second clip pass per frame
    // — so a zoom-in E2E can assert the candidate/clip set never wrongly drops to 0
    // while a feature is still on screen (再発防止, 既存 app-active-feature 方式).
    options.onVisibleFeatureCount(visibleCount);
  };

  // S7 — a stable identity per distinct byte array for the display key. A new load
  // swaps the retained-bytes reference → a new id → a new display key; the SAME
  // reference keeps its id (and its cached decode).
  const baseBytesIdFor = (bytes: Uint8Array): number => {
    let id = baseBytesIds.get(bytes);
    if (id === undefined) {
      id = nextBaseBytesId;
      nextBaseBytesId += 1;
      baseBytesIds.set(bytes, id);
    }
    return id;
  };

  // ベクター背景 — バイト列の検証結果を参照ごとに 1 度だけ計算する (JSON.parse + Zod は
  // 2MB 級で数十 ms なので、desiredBaseMap が毎フレーム走る以上キャッシュ必須)。
  // `null` は「ベクターではない」= ラスター経路、を意味し、それも記憶する。
  const vectorBaseMapFor = (bytes: Uint8Array): VectorBaseMap | null => {
    let parsed = vectorParses.get(bytes);
    if (parsed === undefined) {
      parsed = parseVectorBaseMap(bytes);
      vectorParses.set(bytes, parsed);
    }
    return parsed;
  };

  /**
   * ベクター背景を焼いてキャンバスを返す (焼けない環境では null)。
   *
   * Path2D の生成 (`prepareVectorBaseMap`) はバイト列ごとに 1 度だけ行い、以後の焼き直しは
   * 塗り直すだけにする。焼き付け先キャンバスも寸法が同じなら使い回す (確保と GC を避ける)。
   * ベクターデータが変われば `vectorPrepared` の鍵 (バイト列参照) が変わるので全破棄になる
   * (ユーザー裁定「ベクター地図が更新されたときは全破棄」)。
   */
  const bakeVectorToCanvas = (
    map: VectorBaseMap,
    bytes: Uint8Array,
    plan: VectorBakePlan,
  ): CanvasImageSource | null => {
    const doc = mount.ownerDocument;
    const view = doc.defaultView;
    if (view === null || typeof view.Path2D !== 'function') return null;
    let prepared = vectorPrepared.get(bytes);
    if (prepared === undefined) {
      prepared = prepareVectorBaseMap(map, (d) => new view.Path2D(d));
      vectorPrepared.set(bytes, prepared);
    }
    if (
      bakeCanvas === null ||
      bakeCanvas.width !== plan.widthPx ||
      bakeCanvas.height !== plan.heightPx
    ) {
      bakeCanvas = doc.createElement('canvas');
      bakeCanvas.width = plan.widthPx;
      bakeCanvas.height = plan.heightPx;
    }
    const ctx = bakeCanvas.getContext('2d');
    if (ctx === null) return null;
    bakeVectorBaseMap(ctx, prepared, plan.rect, plan.widthPx, plan.heightPx);
    return bakeCanvas;
  };

  // S7 — the untrusted-byte guard verdict, cached per bytes reference (Codex #3). The
  // header scan is O(bytes) worst case and desiredBaseMap runs per composite, so the
  // verdict must be computed once per load, never per frame.
  const checkedBaseBytes = (bytes: Uint8Array): BaseMapImageCheck => {
    let verdict = baseBytesChecks.get(bytes);
    if (verdict === undefined) {
      verdict = checkBaseMapImageBytes(bytes);
      baseBytesChecks.set(bytes, verdict);
    }
    return verdict;
  };

  // S7 — resolve WHAT the base layer should display RIGHT NOW from the live getter:
  // guard the bytes (rejected ⇒ not loadable ⇒ preset, 既存規約), funnel through
  // the domain's single `resolveDisplayedBasemap` decision (教訓 5.29 — 初回/新規/読込/
  // 差し替え/読込失敗 all pick the same displayed map), and derive the display-placement
  // key {kind, bytesId, source, meta} (Codex #1 — the meta/source are PART of the
  // identity, so the bytes-before-reflect window cannot pin a stale placement).
  const desiredBaseMap = (read: () => BaseMapInput): DesiredBaseMap => {
    const input = read();
    // VECTOR FIRST: the base-map asset slot carries EITHER a raster image OR a vector
    // map; `parseVectorBaseMap` returns null for anything that is not our validated
    // JSON (it early-exits on the first byte), so the raster path below is untouched
    // for every existing project.
    const vector = input.bytes.length > 0 ? vectorBaseMapFor(input.bytes) : null;
    if (vector !== null) {
      // The baked rect follows the LIVE camera, so the key carries the bake plan:
      // panning inside the padded rect and zooming within one level keep the SAME key
      // (no re-bake), while leaving either re-bakes exactly once for the new region.
      // A different vector asset changes `baseBytesIdFor`, which drops every cache.
      const bake = planVectorBake(renderer.getCamera(), renderer.getViewport());
      return {
        input,
        resolved: { kind: DISPLAYED_BASEMAP.User, source: input.source, meta: input.meta },
        key: `vector:${baseBytesIdFor(input.bytes)}:${bake.key}`,
        mimeType: null,
        vector,
        bake,
      };
    }
    const check = input.bytes.length > 0 ? checkedBaseBytes(input.bytes) : null;
    const loadable = check !== null && check.ok;
    const resolved = resolveDisplayedBasemap(input.source, loadable);
    const key =
      resolved.kind === DISPLAYED_BASEMAP.User
        ? `user:${baseBytesIdFor(input.bytes)}:${JSON.stringify([
            input.source,
            input.meta.lonWest,
            input.meta.lonEast,
            input.meta.latNorth,
            input.meta.latSouth,
          ])}`
        : 'preset';
    return {
      input,
      resolved,
      key,
      mimeType: check !== null && check.ok ? check.mimeType : null,
      vector: null,
      bake: null,
    };
  };

  // S7 — the bundled preset image, loaded/decoded at most once (memoized promise).
  const loadPreset = (): Promise<CanvasImageSource | null> => {
    presetImagePromise ??= loadPresetImage(mount.ownerDocument);
    return presetImagePromise;
  };

  // S7 — decode user bytes at most once per byte-array reference (二重デコード回避,
  // Codex #1's cache half): callers awaiting different DISPLAY keys over the same bytes
  // (e.g. the stale-meta and fresh-meta resolutions during a load) share one decode.
  const decodeUserBytes = (
    bytes: Uint8Array,
    mimeType: string,
  ): Promise<CanvasImageSource | null> => {
    let promise = decodedUserImages.get(bytes);
    if (promise === undefined) {
      promise = decodeBaseMap(bytes, mimeType);
      decodedUserImages.set(bytes, promise);
    }
    return promise;
  };

  const unusableReported = new WeakSet<Uint8Array>();
  const reportUnusable = (bytes: Uint8Array): void => {
    if (disposed || unusableReported.has(bytes)) return;
    unusableReported.add(bytes);
    options.onBaseMapUnusable?.(bytes);
  };

  // S7 — resolve the desired base map to a paintable image + the meta to paint it at.
  // A USER map decodes the retained bytes at the project's stored meta; on a decode
  // failure it FALLS BACK to the preset (既存規約 読込失敗→プリセット). The
  // preset loads the bundled asset at PRESET_BASEMAP_META; a preset load failure yields
  // a null image (graticule-only background, no console noise).
  const resolveDisplayImage = async (
    desired: DesiredBaseMap,
  ): Promise<{ image: CanvasImageSource | null; meta: EquirectangularMeta }> => {
    if (desired.vector !== null && desired.bake !== null) {
      const baked = bakeVectorToCanvas(desired.vector, desired.input.bytes, desired.bake);
      if (baked !== null) return { image: baked, meta: desired.bake.rect };
      // Bake unavailable (no canvas support) → fall through to the preset.
      return { image: await loadPreset(), meta: PRESET_BASEMAP_META };
    }
    if (desired.resolved.kind === DISPLAYED_BASEMAP.User && desired.mimeType !== null) {
      const decoded = await decodeUserBytes(desired.input.bytes, desired.mimeType);
      if (decoded !== null) return { image: decoded, meta: desired.input.meta };
      // 復号できなかった → 同梱の地図へ替える。
      reportUnusable(desired.input.bytes);
    }
    return { image: await loadPreset(), meta: PRESET_BASEMAP_META };
  };

  // S7 — ensure the painted base map matches the LIVE desired display. When the desired
  // key differs from both the applied and the pending one, kick off ONE resolution and
  // re-composite when it lands.
  //
  // STALENESS RULE (Codex #1/#2): whether a resolution may APPLY is decided when it
  // RESOLVES, by re-reading the live getter and comparing display keys — never by a
  // sequence counter armed at start. A load / 新規 that lands mid-decode changes the
  // live desired key, so the stale resolution is dropped even when no new decode was
  // started for it (新規 back to an already-applied preset re-arms nothing, yet still
  // invalidates the in-flight user decode — the exact Codex #2 hole).
  //
  // A dropped resolution does NOT re-arm itself: every path that changes the desired
  // base map (bytes push → explicit redraw, domain swap → store-subscription redraw)
  // already has a paint scheduled, and EVERY paint re-runs ensureBaseMap — so the live
  // desired is always picked up by that paint (no lost update, 教訓 5.6 結果状態で検出).
  // Recursing here instead would let a pathological getter (a new bytes reference per
  // call → a new key per call) drive a self-sustaining microtask loop (drop → re-arm →
  // new key → drop → …) that starves the event loop and exhausts the heap; without the
  // recursion such a getter costs at most one resolution per paint (bounded, FPS-capped).
  const ensureBaseMap = (): void => {
    const read = options.baseMap;
    const desired = desiredBaseMap(read);
    // 検査で断った画像は、すでに同梱の地図を描いていれば下で何もせずに戻るので、その前に知らせる。
    if (
      desired.input.bytes.length > 0 &&
      desired.resolved.kind !== DISPLAYED_BASEMAP.User &&
      resolveDisplayedBasemap(desired.input.source, true).kind === DISPLAYED_BASEMAP.User
    ) {
      reportUnusable(desired.input.bytes);
    }
    // Already painted, or a resolution for this exact display is in flight → no-op.
    if (desired.key === baseAppliedKey || desired.key === basePendingKey) return;
    basePendingKey = desired.key;
    void resolveDisplayImage(desired).then((result) => {
      if (disposed) return;
      // LIVE-DESIRED CHECK: apply ONLY when the getter still wants exactly this
      // display (kind + bytes + source + meta). A mismatch means a load / 新規
      // superseded us mid-decode — drop the result and release the pending slot if we
      // still own it (the live desired is applied, in flight, or owned by the already-
      // scheduled paint that accompanied its change — see the staleness rule above).
      const live = desiredBaseMap(read);
      if (live.key !== desired.key) {
        if (basePendingKey === desired.key) basePendingKey = null;
        return;
      }
      basePendingKey = null;
      baseImage = result.image;
      baseMeta = result.meta;
      baseAppliedKey = desired.key;
      paintWith(lastOverlay);
    });
  };

  // FR-110 throttle seam. The high-frequency repaint paths (pan / wheel via
  // writeCamera, tool-draft moves via drawAdd / drawKnife, resyncViewport, the
  // setZoomRange re-clamp) call `requestPaint()` instead of `paintWith` directly so
  // EVERY repaint can be coalesced and rate-capped by the composition root's single
  // FrameScheduler. Default: paint synchronously with the last overlay (used at mount,
  // before the composition root installs its scheduler, and in tests that build the
  // host without a scheduler). `setRedrawRequester` swaps in the
  // scheduler-backed requester, whose draw closure re-enters `redraw()` → the SAME
  // synchronous `paintWith(lastOverlay)`, so the deferred composite always uses the
  // overlay/camera/viewport state that the caller stashed synchronously BEFORE the
  // request (no second draw rule — one paint function, gated; no lost update, 教訓 5.6).
  let requestPaint = (): void => paintWith(lastOverlay);

  /**
   * Measure the canvas's LIVE on-screen box as a {@link Viewport}. This is the
   * SAME `getBoundingClientRect()` the `screenToWorld` offset uses, so the
   * transform/hit-test and the renderer viewport are derived from one source and
   * cannot drift after a resize (P1 root fix, 単一真実源). dpr is read live so a
   * window move between monitors of different density re-scales the backing buffer.
   */
  const measureViewport = (): Viewport => {
    const box = canvas.getBoundingClientRect();
    return {
      widthCss: box.width || canvas.clientWidth || 0,
      heightCss: box.height || canvas.clientHeight || 0,
      devicePixelRatio: mount.ownerDocument.defaultView?.devicePixelRatio ?? 1,
    };
  };

  /**
   * Re-sync the renderer viewport to the live canvas box and re-composite, but
   * ONLY when the box actually changed (idempotent — cheap on every observer tick).
   * The camera is preserved; `setViewport` re-sizes the backing buffer (dpr-aware)
   * and the next paint redraws through the SAME transform the hit-test reads.
   */
  const resyncViewport = (): void => {
    if (disposed) return;
    const next = measureViewport();
    const cur = renderer.getViewport();
    if (
      next.widthCss === cur.widthCss &&
      next.heightCss === cur.heightCss &&
      next.devicePixelRatio === cur.devicePixelRatio
    ) {
      return;
    }
    // Zero-size recovery: if the canvas first mounted UNMEASURED (0×0 — layout not
    // yet settled), the initial camera fit-zoom was 0 and `screenToWorld` would
    // divide by zero forever (病的入力). On the FIRST transition to a positive-size
    // box, re-seed the FR-11 fit-all camera for the real viewport so the transform
    // is well-defined. A user pan/zoom only happens after a measured mount, so this
    // cannot clobber a deliberate camera (the unmeasured camera is never interacted
    // with). Ordinary resizes (already-measured → measured) keep the camera (Codex:
    // do NOT re-fit on every resize — FR-11 fits at startup only).
    const wasUnmeasured = cur.widthCss <= 0 || cur.heightCss <= 0;
    const nowMeasured = next.widthCss > 0 && next.heightCss > 0;
    const cameraBefore = renderer.getCamera();
    renderer.setViewport(next);
    if (wasUnmeasured && nowMeasured) {
      renderer.setCamera(initialCamera(next));
      options.onCameraChange(renderer.getCamera());
    } else if (renderer.getCamera() !== cameraBefore) {
      // 第7波 setviewport-reclamp: an ordinary (already-measured) resize can move the
      // effective zoom floor, so `setViewport` may re-clamp the live camera zoom. When
      // it does, mirror the fresh camera to the observation hooks / minimap so they do
      // not go stale (setViewport keeps camera identity stable when nothing changed, so
      // this fires ONLY on an actual re-clamp — the same getCamera() diff callers use).
      options.onCameraChange(renderer.getCamera());
    }
    // Route through the throttle: a ResizeObserver can fire at raw layout rate during a
    // window drag, so the (expensive) recomposition is coalesced/capped like pan/zoom.
    // The viewport + camera are already updated synchronously above, so a deferred frame
    // composes against the fresh box (the next paint redraws through the SAME transform
    // the hit-test reads — no stale-frame gap).
    requestPaint();
  };

  // P1 ROOT FIX — keep the renderer viewport synced to the LIVE canvas box. The
  // viewport was set ONCE at mount, so any later window / layout resize left the
  // screen↔world transform AND every hit-test resolving against the STALE box: a
  // click at a known screen position then mapped to the wrong world point (add /
  // select 両経路の同根). A ResizeObserver on the canvas re-syncs on every box change
  // (the SAME signal U20's MapContainer already throttles for layout); a window
  // `resize` listener additionally catches a device-pixel-ratio change (monitor
  // move) that does not alter the CSS box. Both funnel through the idempotent
  // `resyncViewport` so there is ONE size-truth path (no double management).
  const view = mount.ownerDocument.defaultView;
  let resizeObserver: ResizeObserver | null = null;
  if (typeof view?.ResizeObserver === 'function') {
    resizeObserver = new view.ResizeObserver(() => resyncViewport());
    resizeObserver.observe(canvas);
  }
  const onWindowResize = (): void => resyncViewport();
  view?.addEventListener('resize', onWindowResize);

  // Initial paint: the graticule + any committed features are visible immediately.
  // Its ensureBaseMap kicks off the base-map resolution from the live getter (the preset
  // for a fresh project, the decoded user image for a loaded one) and repaints when it
  // lands, keeping the last overlay so an in-progress tool draft is not wiped. Every
  // later load / new / replace re-resolves through ensureBaseMap at the top of the
  // redraw the store change already fires.
  paintWith([]);
  // Seed the observation hooks with the initial camera so data-pan-x/y/zoom exist
  // from first mount (a behavioural E2E reads a baseline before it pans, HB-1).
  options.onCameraChange(renderer.getCamera());

  return {
    screenToWorld(clientX, clientY): WorldCoordinate {
      const box = canvas.getBoundingClientRect();
      const world = renderer.screenToWorld({ x: clientX - box.left, y: clientY - box.top });
      return { lon: world.lon, lat: world.lat };
    },
    drawAdd(primitives): void {
      // Stash the new overlay synchronously so a deferred frame composes it, then route
      // the (throttled) repaint through the single scheduler (FR-110). A tool-draft move
      // fires on every pointermove; coalescing keeps the draw rate at the configured cap.
      lastOverlay = primitives;
      requestPaint();
    },
    drawKnife(primitives): void {
      lastOverlay = primitives;
      requestPaint();
    },
    drawMarked(primitives): void {
      lastMarked = primitives;
      requestPaint();
    },
    drawSurvey(primitives): void {
      // The independent survey slot (U37 / FR-15): stash synchronously, then route
      // the repaint through the single throttle like every other repaint path.
      lastSurvey = primitives;
      requestPaint();
    },
    redraw(): void {
      // Re-composite with the latest committed features + the last tool overlay. This is
      // the scheduler's draw target (the throttled requester re-enters here), so it stays
      // a SYNCHRONOUS paint — the single place the composite actually runs.
      paintWith(lastOverlay);
    },
    setRedrawRequester(request): void {
      requestPaint = request;
    },
    zoom(): number {
      return renderer.getCamera().zoom;
    },
    readCamera(): { readonly camera: Camera; readonly viewport: Viewport } {
      return { camera: renderer.getCamera(), viewport: renderer.getViewport() };
    },
    writeCamera(camera: Camera): void {
      // Mirror the new camera into the renderer SYNCHRONOUSLY (the single camera the
      // draw / hit-test / screenToWorld read — they must see the live pan/zoom at once,
      // 教訓 5.29) and notify the host so it reflects the live pan/zoom into the store
      // truth + observation hooks immediately. Only the (expensive) re-composite is
      // routed through the throttle: pan fires writeCamera on EVERY pointermove and the
      // wheel on every notch, so coalescing/capping the paint here is exactly what
      // FR-110 caps — without it pan/zoom repaint at raw input rate (bughunt round-2).
      renderer.setCamera(camera);
      options.onCameraChange(camera);
      requestPaint();
    },
    setZoomRange(range: ZoomRange): void {
      // FR-10 / FR-109 即時反映: applying a new clamp may re-clamp the LIVE camera
      // (e.g. zoomed to 50× then max lowered to 10×). The renderer re-clamps its own
      // camera inside `setZoomRange`; if that changed the zoom, the screen must update
      // and U16's store mirror (via onCameraChange) must reflect the bounded zoom at
      // once — otherwise the old 50× frame lingers until the next wheel notch. We diff
      // the camera around the call (the renderer keeps identity stable on a no-op
      // change) so an in-range range update stays a silent no-op (no spurious repaint /
      // notify), while a real re-clamp repaints and mirrors through the SAME single
      // onCameraChange path the wheel/pan use (no duplicated store-mirror logic).
      const before = renderer.getCamera();
      renderer.setZoomRange(range);
      const after = renderer.getCamera();
      if (after.zoom !== before.zoom) {
        // Mirror the bounded zoom at once (FR-10 即時反映) and route the re-composite
        // through the throttle like every other repaint (single paint path).
        options.onCameraChange(after);
        requestPaint();
      }
    },
    effectiveZoomRange(): ZoomRange {
      return renderer.effectiveZoomRange();
    },
    resyncViewport(): void {
      resyncViewport();
    },
    dispose(): void {
      disposed = true;
      names.dispose();
      cancelNameRepaint?.();
      resizeObserver?.disconnect();
      view?.removeEventListener('resize', onWindowResize);
      canvas.remove();
    },
  };
}
