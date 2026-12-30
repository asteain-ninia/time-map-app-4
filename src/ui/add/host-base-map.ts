// 背景地図の解決・復号・描画位置と、その寿命を管理する。
import type { Canvas2DMapRenderer } from '../../render/canvas2d-renderer';
import type { CreateAddHostPortsOptions } from './host-ports';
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

/** The displayed base-map state for one mounted host. */
export function createHostBaseMap(
  mount: HTMLElement,
  renderer: Pick<Canvas2DMapRenderer, 'getCamera' | 'getViewport'>,
  options: Pick<CreateAddHostPortsOptions, 'baseMap' | 'onBaseMapUnusable' | 'decodeBaseMapImage' | 'loadPresetBaseMapImage'>,
  isDisposed: () => boolean,
  repaint: () => void,
) {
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
    if (isDisposed() || unusableReported.has(bytes)) return;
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
    // 検査で拒否した画像は、すでに同梱の地図を描画していれば下の処理で何もせずに戻るため、その前に
    // 通知する。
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
      if (isDisposed()) return;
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
      repaint();
    });
  };

  return {
    ensureBaseMap,
    get baseImage() { return baseImage; },
    get baseMeta() { return baseMeta; },
  };
}
