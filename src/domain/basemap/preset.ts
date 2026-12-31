// 同梱の出界図の参照と、どの背景地図を出すかの判定。

/** 同梱の出界図を表す参照。プロジェクトにこの値が入っていれば、出界図を使う。 */
export const PRESET_BASEMAP_ID = '@preset/equirectangular-world' as const;

/** 背景地図の画像を貼る、世界の範囲。 */
export interface EquirectangularMeta {
  readonly lonWest: number;
  readonly lonEast: number;
  readonly latNorth: number;
  readonly latSouth: number;
}

/** 全世界を覆う正距円筒のメタデータ。縦横比 2:1 の地図で有効な唯一の配置である。 */
export const FULL_WORLD_META: EquirectangularMeta = {
  lonWest: -180,
  lonEast: 180,
  latNorth: 90,
  latSouth: -90,
};

/** 表示している背景地図の種類。 */
export const DISPLAYED_BASEMAP = {
  Preset: 'preset',
  User: 'user',
} as const;

export type DisplayedBasemapKind =
  (typeof DISPLAYED_BASEMAP)[keyof typeof DISPLAYED_BASEMAP];

/**
 * プロジェクトの背景地図の参照から、どの背景地図を表示するかを決める。参照が空か出界図のもの、
 * または `loadable` が偽（ファイルが無い・壊れている）なら、出界図を表示する。
 */
export function resolveDisplayedBasemap(
  baseMapRef: string,
  loadable = true,
): DisplayedBasemapKind {
  return baseMapRef === '' || baseMapRef === PRESET_BASEMAP_ID || !loadable
    ? DISPLAYED_BASEMAP.Preset
    : DISPLAYED_BASEMAP.User;
}
