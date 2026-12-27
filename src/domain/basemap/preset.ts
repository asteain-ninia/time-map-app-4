// プリセット出界図（ベースマップ）の参照と、表示するベースマップの選択を扱うモジュール（U18 /
// FR-03）。ドメイン層に属し、純粋でフレームワークに依存しない。
//
// 範囲（仕様 §プリセット出界図 FR-03）:
// - 同梱プリセット出界図の固定の識別子。アプリ内アセットとしてオフラインで読み込まれる。
//   画像のバイト列自体はビルドで同梱し、描画アダプターが読み込む。
//   このモジュールは参照と正距円筒のメタデータだけを定義する。
// - プロジェクトのベースマップ参照から、現在表示するベースマップを決定する処理。
//   初回起動・新規・読込失敗の 3 つのプリセット表示契機を、1 つの判定に集約する（受け入れ基準 1、
//   教訓 5.29）。
//
// 扱わないこと（仕様 §やらないこと）:
// - 画像のデコードや描画、ZIP の読み込みは行わない。参照と正距円筒のメタデータを保持するだけで、
//   描画できる画像への変換は描画アダプターが担う。

/**
 * 同梱プリセット出界図の参照 ID（仕様 FR-03 同梱アセット）。
 * 利用者が指定するどの参照文字列とも区別される、空でない予約済みの値である。
 * プロジェクトがこの ID を保存している場合、プリセットを使用していることを示す。
 * アプリ同梱アセットとしてオフラインで読み込まれる（FR-02 / FR-03）。
 * 描画アダプターがこの ID を同梱アセットへ対応付ける。
 */
export const PRESET_BASEMAP_ID = '@preset/equirectangular-world' as const;

/**
 * ベースマップ共通の正距円筒図法のメタデータ（仕様 §正距円筒メタ）。画像を貼り付ける世界座標の
 * 矩形を表す。プリセットは全世界（経度 −180〜180、緯度 −90〜90）を覆うため、縦横比 2:1 の
 * 画像がちょうど収まる（受け入れ基準 2）。描画層はこの範囲を `BaseMapPrimitive` に渡す。
 */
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

/**
 * 現在表示しているベースマップの種別。`Preset` は初回起動・新規・読込失敗の 3 つの場合に対応する。
 * `User` は採用済みの地図（補正済みのものを含む）を表す。
 */
export const DISPLAYED_BASEMAP = {
  Preset: 'preset',
  User: 'user',
} as const;

export type DisplayedBasemapKind =
  (typeof DISPLAYED_BASEMAP)[keyof typeof DISPLAYED_BASEMAP];

/**
 * 決定済みの表示ベースマップ。描画するアセット参照と世界座標のメタデータを持つ。描画アダプターが
 * `source` を画像へ変換する。プリセット ID は同梱アセットに、利用者の参照はプロジェクトに
 * コピーされたアセットに対応する。
 */
export interface ResolvedBasemap {
  readonly kind: DisplayedBasemapKind;
  readonly source: string;
  readonly meta: EquirectangularMeta;
}

/**
 * プロジェクトに保存されたベースマップ参照から、表示するベースマップを決定する（仕様
 * 受け入れ基準 1）。すべての契機を 1 つの判定で処理する。
 * - 空文字列またはプリセット参照は `Preset` になる。初回起動は既定の空文字列、新規はプリセット ID、
 *   読込失敗は呼び出し側が代わりの処理として空文字列を渡す。
 * - それ以外の空でない参照は、全世界のメタデータを持つ `User` の地図になる。
 *
 * `loadable` は、ファイルの欠落や破損による読み込み失敗を呼び出し側が伝えるための引数である。
 * 利用者指定の参照が読み込めない場合は `Preset` を返す（読込失敗 → プリセット、FR-03）。
 * 純粋関数であり、同じ入力からは常に同じ表示種別が返る。
 * そのため、3 つの契機の経路を「入力 → 表示種別」としてテストできる（受け入れ基準 1）。
 */
export function resolveDisplayedBasemap(
  baseMapRef: string,
  loadable = true,
): ResolvedBasemap {
  if (baseMapRef === '' || baseMapRef === PRESET_BASEMAP_ID || !loadable) {
    return {
      kind: DISPLAYED_BASEMAP.Preset,
      source: PRESET_BASEMAP_ID,
      meta: FULL_WORLD_META,
    };
  }
  return {
    kind: DISPLAYED_BASEMAP.User,
    source: baseMapRef,
    meta: FULL_WORLD_META,
  };
}
