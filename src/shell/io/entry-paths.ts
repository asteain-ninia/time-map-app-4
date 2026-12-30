// `.gimoza`（ZIP）の中のファイルの名前。書く側と読む側の両方がここから読む。
//
// - `manifest.json`: プロジェクトの中身。先頭に版がある。
// - `assets/basemap.img`: 背景地図の画像。
//
// ほかのファイルが入っていても、読むときに無視し、次の保存では書かない。

export const MANIFEST_ENTRY = 'manifest.json';

/** ベースマップ画像エントリの固定パス。 */
export const BASEMAP_ENTRY = 'assets/basemap.img';
