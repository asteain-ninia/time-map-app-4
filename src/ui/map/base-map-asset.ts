// 同梱の出界図の、陸地の画像を読み込む（FR-03）。グリッドの線と文字を除いた、正距円筒図法の SVG。
// Vite の `?raw` で文字列として埋め込み、`data:` のアドレスにして読む。レンダラーの CSP は画像を
// `data:` だけに限る（`index.html`）ので、別のファイルにすると、エラーも出ずに陸地が消える。

import presetBaseMapSvg from '../../render/assets/base-map-land.svg?raw';
import { FULL_WORLD_META, type EquirectangularMeta } from '../../domain/basemap/index';

/** 同梱プリセット陸地画像の正距円筒図法における世界矩形範囲（全世界）。 */
export const PRESET_BASEMAP_META: EquirectangularMeta = FULL_WORLD_META;

export const PRESET_BASEMAP_URL: string = `data:image/svg+xml,${encodeURIComponent(presetBaseMapSvg)}`;

/**
 * デコードした画像を返す。できなければ `null` で、呼び出し側はグリッドだけを描く。コンソールには
 * エラーを出さない。
 */
export function loadPresetBaseMap(
  doc: Document = document,
): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = doc.createElement('img');
    img.decoding = 'async';
    img.addEventListener('load', () => resolve(img), { once: true });
    img.addEventListener('error', () => resolve(null), { once: true });
    img.src = PRESET_BASEMAP_URL;
  });
}
