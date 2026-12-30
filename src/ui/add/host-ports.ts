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
import type { Camera, Viewport, ZoomRange } from '../../render/camera';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { GridStyle } from '../../render/grid-layer';
import type { EvaluatedArea, EvaluatedFeature, LabelThresholds } from '../../render/feature-layer';
import { NameRelocationSession } from '../../render/name-pan-seat';
import { NamePlanner, type NameRequest } from '../../render/name-planner';
import { NameReselector } from '../../render/name-reselect';
import { initialCamera } from '../../render/vtransform';
import { createHostBaseMap, type BaseMapInput, type DecodeBaseMapImage, type LoadPresetBaseMapImage } from './host-base-map';
import { composeFrameWithCount, type FrameSummary } from './host-frame';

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
   * 利用者の画像を検査で拒否したか復号できず、同梱の地図に替えたことを、バイト列ごとに 1 回だけ通知する
   * （B897）。バイト列が空のときは通知しない。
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
  /** Tear down the renderer + canvas on unmount. */
  dispose(): void;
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
  const nameRelocations = new NameRelocationSession();
  let lastNamedFeatures: ReturnType<typeof options.committedFeatures> | undefined;
  const names = new NamePlanner({
    schedule: later,
    now: () => performance.now(),
    onReady: () => requestPaint(),
  });
  const reselected = new NameReselector({
    schedule: later,
    now: () => performance.now(),
    repaint: () => requestPaint(),
    reducedMotion: () =>
      mount.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  });

  let disposed = false;
  const baseMap = createHostBaseMap(mount, renderer, options, () => disposed, () => paintWith(lastOverlay));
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
    baseMap.ensureBaseMap();
    // Read the committed getter fresh so the latest domain / time / selection truth
    // is drawn (single truth source, 教訓 5.6). Capture it ONCE so the
    // visible-count hook below reports the SAME list the frame composes (no drift).
    const committed = options.committedFeatures();
    // 年・地物・表示対象が変わると旧座の履歴を持ち出さない。パン・ズームでは同じ確定地物を使う。
    if (lastNamedFeatures !== committed) { nameRelocations.clear(); lastNamedFeatures = committed; }
    const camera = renderer.getCamera();
    const viewport = renderer.getViewport();
    // Compose the frame (base → grid → COMMITTED features → overlay) for the
    // CURRENT camera/viewport, AND get back the view-clip survivor count from the
    // SAME compose pass (no second O(n) clip just for the hook, bughunt round-2).
    const editing = options.editPreviewActive();
    names.beginFrame();
    nameRelocations.beginFrame();
    reselected.beginFrame(camera, viewport);
    const nameRequest = (area: EvaluatedArea): NameRequest => ({
      id: area.id, shape: area.shape, name: area.label, ...(area.world === undefined ? {} : { world: area.world }),
    });
    const { primitives, visibleCount } = composeFrameWithCount({
      baseImage: baseMap.baseImage,
      baseMeta: baseMap.baseMeta,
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
      measureLabel: renderer.measureLabel,
      nameRelocations,
      shownAreaNames: (area, whole) => reselected.shown(nameRequest(area), whole),
      placeAreaName: options.fitNamesToArea()
        ? (area, minFontDeg) => names.placementOf(nameRequest(area), minFontDeg)
        : null,
      grid: options.gridStyle(),
      // FR-13 ON/OFF: read the live gridVisible setting so a toggle reflects on the
      // next redraw.
      gridEnabled: options.gridVisible(),
    });
    renderer.drawBatch({ primitives });
    // 頂点や面をドラッグしている間は、名前の計算を止めて操作を優先する。離したあとの描画で続きを
    // 進める。
    names.endFrame(editing);
    reselected.endFrame(editing);
    nameRelocations.endFrame();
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
          label += 1;
          break;
        case 'placedName':
          if (p.leaving !== true) label += 1;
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
      namesSettled: names.idle && reselected.idle,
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
    dispose(): void {
      disposed = true;
      names.dispose();
      reselected.dispose();
      cancelNameRepaint?.();
      resizeObserver?.disconnect();
      view?.removeEventListener('resize', onWindowResize);
      canvas.remove();
    },
  };
}
