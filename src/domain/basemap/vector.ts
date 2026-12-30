// 線で描く背景地図の形式と検証。画像と違い、拡大してもぼやけない。世界全体を描いても約
// 20 ミリ秒で、8192×4096 の PNG を開く（約 160 ミリ秒）より速い。
//
// 点の並びではなく SVG のパスで持つ。出界図の曲線を点の並びにすると、拡大したときに角張り、
// 細かくするとデータが数倍になる。

import { z } from 'zod';

/** このビルドが対応するベクター背景地図の形式識別子。 */
export const VECTOR_BASEMAP_KIND = 'tmap/basemap-vector@1' as const;

const finite = z.number().finite();

/** 同じ色で塗るパスの集まり。前のものから順に描く。 */
export const vectorBaseMapLayerSchema = z
  .object({
    fill: z.string().min(1),
    /** SVG のパス定義 (`d` 属性) の配列。 */
    paths: z.array(z.string().min(1)),
  })
  .strict();

/** 線で描く背景地図。`viewBox` は、世界全体（経度 ±180、緯度 ±90）にあたる SVG の範囲。 */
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
 * JSON の上限（バイト）。大きすぎるデータの読み取りで、画面が長く止まるのを防ぐ。実際のデータは
 * 約 2 MB。
 */
export const MAX_VECTOR_BASEMAP_BYTES = 64 * 1024 * 1024;

/**
 * 背景地図のファイルが線で描くものなら、検証した値を返す。そうでなければ `null` を返し、
 * 呼び出し側は画像として扱う。
 */
export function parseVectorBaseMap(bytes: Uint8Array): VectorBaseMap | null {
  if (bytes.length === 0 || bytes.length > MAX_VECTOR_BASEMAP_BYTES) return null;
  // 画像を文字として読む手間を省く。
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
