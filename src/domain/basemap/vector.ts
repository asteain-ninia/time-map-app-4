// ベクター背景地図（FR-03 / FR-04 の地図資産のベクター表現）の境界検証と型を定義するモジュール。
//
// ベクターを採用した理由（実測に基づく）:
// ラスター（PNG）の背景は拡大すると引き伸ばされてぼやける。
// 既定の最大ズーム 50 倍では世界幅が 18,000px 相当になり、8192px の画像でも 2.2 倍に伸びる。
// ベクターなら解像度に依存しない。さらに実測では、ベクターから描画する方が、
// 生成済みの画像を読み込むより速い。
// - 8192×4096 PNG のデコードと初回描画: 162 ms
// - 同じ地形をベクターから描画: 世界全体 19.8 ms / 10 倍ズーム 5.6 ms
// そのため、描画済みの画像を保存して持ち回る必要はない。キャッシュはメモリ上だけで足りる。
//
// 点列ではなく SVG パス定義を使う理由:
// 出界図は Illustrator 由来で曲線を含む。点列にサンプリングすると曲線が折れ線になって拡大時に角
// 張り、十分な密度にするとデータ量が数倍に膨らむ。パス定義（`d` 属性）をそのまま保持すれば、
// 曲線が維持され、データ量も ZIP 圧縮前で 2.0MB に収まる。
// 描画側は Path2D に渡すだけで、ブラウザーの曲線ラスタライズを利用できる。
//
// このモジュールはドメイン層に属し、純粋でフレームワークに依存しない。
// バイト列から検証済みの値を作るまでを担当し、実際のラスタライズは描画層
// （`render/vector-base-map.ts`）が担う。

import { z } from 'zod';

/** このビルドが対応するベクター背景地図の形式識別子。 */
export const VECTOR_BASEMAP_KIND = 'tmap/basemap-vector@1' as const;

const finite = z.number().finite();

/** 同じ塗り色を共有するパス群。元 SVG のレイヤーに相当する。宣言順に奥から手前へ描画する。 */
export const vectorBaseMapLayerSchema = z
  .object({
    /** CSS 色 (`#rrggbb`)。 */
    fill: z.string().min(1),
    /** SVG のパス定義 (`d` 属性) の配列。 */
    paths: z.array(z.string().min(1)),
  })
  .strict();

/**
 * ベクター背景地図。`viewBox` は、SVG ユーザー座標のどの矩形が世界座標の矩形（経度 ±180、緯度 ±
 * 90）に対応するかを表す。この値だけで SVG 座標から画面座標への変換が決まる。
 */
export const vectorBaseMapSchema = z
  .object({
    kind: z.literal(VECTOR_BASEMAP_KIND),
    viewBox: z
      .object({
        x: finite,
        y: finite,
        width: finite.positive(),
        height: finite.positive(),
      })
      .strict(),
    /** 下地の色 (海)。パスを塗る前に全面を塗る。 */
    background: z.string().min(1),
    layers: z.array(vectorBaseMapLayerSchema),
  })
  .strict();

export type VectorBaseMap = z.infer<typeof vectorBaseMapSchema>;

/**
 * 展開後の JSON テキストの上限（64 MB）。ベースマップ資産のバイト上限と同じ目的で、
 * 極端に大きいデータの JSON.parse がメインスレッドを長時間止めることを防ぐ。
 * 実際のデータは 2 MB 程度である。
 */
export const MAX_VECTOR_BASEMAP_BYTES = 64 * 1024 * 1024;

/**
 * ベースマップ資産のバイト列がベクター背景地図であれば検証済みの値を返し、そうでなければ `null` を
 * 返す。
 *
 * ベースマップ資産のスロットは 1 つであり、ラスター画像とベクターのどちらも格納されうる。
 * 呼び出し側はまずこの関数を試し、`null` が返った場合は従来どおり画像として扱う。
 * 画像側の `checkBaseMapImageBytes` は PNG/JPEG のマジックナンバーを検査するため、
 * 両者が取り違えられることはない。
 *
 * R8 により、外部入力はここで Zod 検証を通してからのみドメイン層・描画層へ渡される。
 * 壊れた JSON や形式違いは例外にせず `null` を返すため、呼び出し側はラスター経路へ
 * 切り替えることができる。
 */
export function parseVectorBaseMap(bytes: Uint8Array): VectorBaseMap | null {
  if (bytes.length === 0 || bytes.length > MAX_VECTOR_BASEMAP_BYTES) return null;
  // 先頭が `{` でなければ JSON ではない。画像バイト列を無駄にデコードしないための早期判定である。
  if (bytes[0] !== 0x7b) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = vectorBaseMapSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
