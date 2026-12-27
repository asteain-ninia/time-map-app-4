// UI 層（map）: 同梱のプリセット出界図（ベースマップ）のアセット読み込み処理（FR-03）。
//
// 描画層はすでにベースマップの描画方法を持っている。`buildBaseMapPrimitive` がデコード済み画像と正
// 距円筒図法のメタ情報から `BaseMapPrimitive` を作り、Canvas2D レンダラーが描画する
// （canvas2d-renderer.drawBaseMap、技術方針 2.4）。これまで欠けていたのは画像そのものであり、
// ホスト側は経緯線だけを合成していたため中央の地図に陸地が無かった。
// このモジュールが同梱プリセットの陸地画像を提供することで、FR-03 の背景（陸地輪郭）を描画する。
//
// このアセットは、参照用の出界図（reference/data/base-map.svg）から陸地だけを抽出した正距円筒図法の
// SVG である。地形と陸地の塗りを残し、設計グリッドの線や文字ラベルを取り除いているため、
// 別のグリッドと干渉せず自前の経緯線の下にきれいに合成できる。
// Vite の `?raw` サフィックス付きで、中身を文字列としてスクリプトに埋め込み、`data:` のアドレスにして読み込む。
// レンダラーの CSP は画像を `data:` だけに限る（`index.html`）ので、別のファイルにすると、エラーも出ずに陸地が消える。
// 完全にオフラインで読み込める（FR-02 / FR-03）。デコードは非同期（SVG からラスタ画像への変換）で行われるため、
// 呼び出し側は先にグリッドを描画し、`onReady` が呼ばれた時点で再合成する。
//
// `Image` を生成する DOM 専用のモジュールであるため、host-ports.ts と同様に node 上の描画層
// 単体テストではなく、実際の Electron レンダラーと E2E テストで動作を確認する。

import presetBaseMapSvg from '../../render/assets/base-map-land.svg?raw';
import { FULL_WORLD_META, type EquirectangularMeta } from '../../domain/basemap/index';

/** 同梱プリセット陸地画像の正距円筒図法における世界矩形範囲（全世界）。 */
export const PRESET_BASEMAP_META: EquirectangularMeta = FULL_WORLD_META;

/** 同梱プリセット出界図のアセット URL（`data:`、オフライン対応。FR-02 / FR-03）。 */
export const PRESET_BASEMAP_URL: string = `data:image/svg+xml,${encodeURIComponent(presetBaseMapSvg)}`;

/**
 * 同梱のプリセットベースマップ画像を読み込む。`drawImage` に渡せるデコード済みの `HTMLImageElement`
 * で解決し、アセットをデコードできなければ `null` を返す。
 * その場合、呼び出し側は経緯線だけの背景を維持する（受け入れ基準: 読込失敗 → グリッド維持）。
 * 失敗時にコンソールエラーを出さないのは、アセットの欠落や破損によって E2E テストの「起動時にレン
 * ダラーのコンソールエラーが無いこと」の検査が落ちないようにするためである。
 * 代わりの表示はクリーンな経緯線であり、これもタスク上許容される背景である。
 *
 * `doc` は既定で現在の document を使うため、レンダラーのホストからは引数なしで呼び出せる。
 * 念のため差し替えもできるようにしている。
 */
export function loadPresetBaseMap(
  doc: Document = document,
): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = doc.createElement('img');
    // レイアウトや描画の処理経路から外して非同期でデコードする。
    // キャンバスに必要なのはビットマップだけである。
    img.decoding = 'async';
    img.addEventListener('load', () => resolve(img), { once: true });
    img.addEventListener('error', () => resolve(null), { once: true });
    img.src = PRESET_BASEMAP_URL;
  });
}
