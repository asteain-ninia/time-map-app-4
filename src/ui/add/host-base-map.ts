// 背景地図の解決・復号・描画位置と、その寿命を管理する。
import type { Canvas2DMapRenderer } from '../../render/canvas2d-renderer';
import type { CreateAddHostPortsOptions } from './host-ports';
import { loadPresetBaseMap, PRESET_BASEMAP_META } from '../map/base-map-asset';
import {
  DISPLAYED_BASEMAP,
  resolveDisplayedBasemap,
  type EquirectangularMeta,
  type DisplayedBasemapKind,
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
 * 表示する背景地図を決めるための入力。`source` が空か同梱の地図の id、または `bytes` が空か検査で
 * 拒否されたものなら、同梱の地図を表示する。
 */
export interface BaseMapInput {
  /** プロジェクトに保存された、背景地図の名前。 */
  readonly source: string;
  /** プロジェクトに保存された、背景地図の範囲。 */
  readonly meta: EquirectangularMeta;
  /** 読み込んだ画像。空なら無し。 */
  readonly bytes: Uint8Array;
}

/**
 * 検査を通った画像を、描ける形に直す。直せなければ null。`mimeType` は、検査で中身から読み取った
 * 種類。
 */
export type DecodeBaseMapImage = (
  bytes: Uint8Array,
  mimeType: string,
) => Promise<CanvasImageSource | null>;

/** 同梱の地図を読み込む。テストでは、別のものを渡す。 */
export type LoadPresetBaseMapImage = (doc: Document) => Promise<CanvasImageSource | null>;

/**
 * 画像を描ける形に直す既定の処理。`blob:` の URL を使う `<img>` は CSP に止められるので、
 * `createImageBitmap` を使う。失敗したら null。
 */
async function decodeBaseMapBitmap(
  bytes: Uint8Array,
  mimeType: string,
): Promise<CanvasImageSource | null> {
  if (typeof createImageBitmap !== 'function' || bytes.length === 0) return null;
  try {
    // 大きなバッファの一部のことがあるので、写してから Blob にする。
    const copy = new Uint8Array(bytes.length);
    copy.set(bytes);
    return await createImageBitmap(new Blob([copy], { type: mimeType }));
  } catch {
    return null;
  }
}

/**
 * いま表示すべき背景地図。`key` は、種類・画像・名前・範囲を合わせたもの。画像が同じでも範囲が
 * 変われば、描き直す。
 */
interface DesiredBaseMap {
  readonly input: BaseMapInput;
  readonly displayed: DisplayedBasemapKind;
  readonly key: string;
  /** 検査で読み取った画像の種類。同梱の地図なら null。 */
  readonly mimeType: string | null;
  /** ベクター形式の背景地図。あれば、現在の表示範囲に合わせて画像に変換するため、拡大してもぼやけない。 */
  readonly vector: VectorBaseMap | null;
  /** ベクターの背景地図を焼く範囲と大きさ。 */
  readonly bake: VectorBakePlan | null;
}

export function createHostBaseMap(
  mount: HTMLElement,
  renderer: Pick<Canvas2DMapRenderer, 'getCamera' | 'getViewport'>,
  options: Pick<CreateAddHostPortsOptions, 'baseMap' | 'onBaseMapUnusable' | 'decodeBaseMapImage' | 'loadPresetBaseMapImage'>,
  isDisposed: () => boolean,
  repaint: () => void,
) {
  // 背景地図の画像。用意できるまでは null で、グリッドだけを描く。用意できたら描き直す。
  let baseImage: CanvasImageSource | null = null;
  // `baseImage` を貼る範囲。
  let baseMeta: EquirectangularMeta = PRESET_BASEMAP_META;
  // 背景地図の状態。
  //
  // - `baseAppliedKey`: いま描いている背景地図のキー。
  // - `basePendingKey`: 用意している途中の背景地図のキー。
  // - `decodedUserImages`: 画像ごとの、直した結果。失敗も覚え、やり直さない。
  // - `baseBytesChecks`: 画像ごとの、検査の結果。
  // - `presetImagePromise`: 同梱の地図。1 度だけ読み込む。
  let baseAppliedKey = '';
  let basePendingKey: string | null = null;
  const baseBytesIds = new WeakMap<Uint8Array, number>();
  let nextBaseBytesId = 1;
  const baseBytesChecks = new WeakMap<Uint8Array, BaseMapImageCheck>();
  const decodedUserImages = new WeakMap<Uint8Array, Promise<CanvasImageSource | null>>();
  // ベクター形式の背景地図の検査結果と、描画用に準備したデータ。画像データごとに保持するため、
  // 地図が替わればどちらも破棄される。
  const vectorParses = new WeakMap<Uint8Array, VectorBaseMap | null>();
  const vectorPrepared = new WeakMap<Uint8Array, PreparedVectorBaseMap>();
  /** 焼き付け先キャンバス (寸法が同じなら使い回す)。 */
  let bakeCanvas: HTMLCanvasElement | null = null;
  const decodeBaseMap = options.decodeBaseMapImage ?? decodeBaseMapBitmap;
  const loadPresetImage: LoadPresetBaseMapImage =
    options.loadPresetBaseMapImage ?? loadPresetBaseMap;
  let presetImagePromise: Promise<CanvasImageSource | null> | null = null;

  // 画像のデータごとの番号。同じオブジェクトなら、同じ番号になる。
  const baseBytesIdFor = (bytes: Uint8Array): number => {
    let id = baseBytesIds.get(bytes);
    if (id === undefined) {
      id = nextBaseBytesId;
      nextBaseBytesId += 1;
      baseBytesIds.set(bytes, id);
    }
    return id;
  };

  // ベクター形式の背景地図として読み込んだ結果。読み込みに数十ミリ秒掛かり、毎フレーム呼ばれるため
  // 保持しておく。`null` はベクターではないことを示す。
  const vectorBaseMapFor = (bytes: Uint8Array): VectorBaseMap | null => {
    let parsed = vectorParses.get(bytes);
    if (parsed === undefined) {
      parsed = parseVectorBaseMap(bytes);
      vectorParses.set(bytes, parsed);
    }
    return parsed;
  };

  /**
   * ベクター形式の背景地図をキャンバスに描画する。描画できなければ null。描画の準備はデータごとに 1
   * 度だけ行い、大きさが同じならキャンバスも使い回す。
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

  // 画像の検査の結果。毎フレーム呼ばれるので、覚えておく。
  const checkedBaseBytes = (bytes: Uint8Array): BaseMapImageCheck => {
    let verdict = baseBytesChecks.get(bytes);
    if (verdict === undefined) {
      verdict = checkBaseMapImageBytes(bytes);
      baseBytesChecks.set(bytes, verdict);
    }
    return verdict;
  };

  // いま表示すべき背景地図を決める。検査で断られた画像は、同梱の地図に替える。
  const desiredBaseMap = (read: () => BaseMapInput): DesiredBaseMap => {
    const input = read();
    // 先にベクターとして読んでみる。ベクターでなければ null が返る。
    const vector = input.bytes.length > 0 ? vectorBaseMapFor(input.bytes) : null;
    if (vector !== null) {
      // 焼き付ける範囲をキーに入れる。余白内の移動と、同じ段の中での拡大では焼き直さない。
      const bake = planVectorBake(renderer.getCamera(), renderer.getViewport());
      return {
        input,
        displayed: DISPLAYED_BASEMAP.User,
        key: `vector:${baseBytesIdFor(input.bytes)}:${bake.key}`,
        mimeType: null,
        vector,
        bake,
      };
    }
    const check = input.bytes.length > 0 ? checkedBaseBytes(input.bytes) : null;
    const loadable = check !== null && check.ok;
    const displayed = resolveDisplayedBasemap(input.source, loadable);
    const key =
      displayed === DISPLAYED_BASEMAP.User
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
      displayed,
      key,
      mimeType: check !== null && check.ok ? check.mimeType : null,
      vector: null,
      bake: null,
    };
  };

  const loadPreset = (): Promise<CanvasImageSource | null> => {
    presetImagePromise ??= loadPresetImage(mount.ownerDocument);
    return presetImagePromise;
  };

  // 画像を直した結果。同じ画像は、1 度だけ直す。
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

  // 表示する背景地図の画像と範囲を用意する。利用者の画像を直せなければ、同梱の地図にする。
  // 同梱の地図も読めなければ、画像は null。
  const resolveDisplayImage = async (
    desired: DesiredBaseMap,
  ): Promise<{ image: CanvasImageSource | null; meta: EquirectangularMeta }> => {
    if (desired.vector !== null && desired.bake !== null) {
      const baked = bakeVectorToCanvas(desired.vector, desired.input.bytes, desired.bake);
      if (baked !== null) return { image: baked, meta: desired.bake.rect };
      // 焼けないときは、同梱の地図にする。
      return { image: await loadPreset(), meta: PRESET_BASEMAP_META };
    }
    if (desired.displayed === DISPLAYED_BASEMAP.User && desired.mimeType !== null) {
      const decoded = await decodeUserBytes(desired.input.bytes, desired.mimeType);
      if (decoded !== null) return { image: decoded, meta: desired.input.meta };
      // 復号できなかった → 同梱の地図へ替える。
      reportUnusable(desired.input.bytes);
    }
    return { image: await loadPreset(), meta: PRESET_BASEMAP_META };
  };

  // 描いている背景地図が、いま表示すべきものと違えば、用意を始める。用意できたら描き直す。
  //
  // 用意できた時点で、まだ同じ背景地図が要るかを確かめる。用意の途中で、別のファイルを
  // 開くことがあるためである。要らなくなっていれば捨て、ここではやり直さない。
  // 背景地図が変わるときは必ず描き直しが起き、そこでまた呼ばれる。やり直すと、呼ぶたびに違うものを
  // 返す取得関数で、いつまでも終わらない。
  const ensureBaseMap = (): void => {
    const read = options.baseMap;
    const desired = desiredBaseMap(read);
    // 画像を断ったことを、下で戻る前に知らせる。
    if (
      desired.input.bytes.length > 0 &&
      desired.displayed !== DISPLAYED_BASEMAP.User &&
      resolveDisplayedBasemap(desired.input.source, true) === DISPLAYED_BASEMAP.User
    ) {
      reportUnusable(desired.input.bytes);
    }
    if (desired.key === baseAppliedKey || desired.key === basePendingKey) return;
    basePendingKey = desired.key;
    void resolveDisplayImage(desired).then((result) => {
      if (isDisposed()) return;
      // 要るものが変わっていれば、結果を捨てる。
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
