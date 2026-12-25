// U22 選択処理のテスト用共通フィクスチャ（教訓 5.39: 手書きのリテラルではなく実際の生成関数を
// 使う）。`*.test.ts` ファイルのみから使用する。

import { createCoordinate } from '../coordinate';
import { asFeatureId, asVertexId, type FeatureId, type VertexId } from '../ids';

export function fid(raw: string): FeatureId {
  return asFeatureId(raw);
}

export function vid(raw: string): VertexId {
  return asVertexId(raw);
}

export function coord(lon: number, lat: number) {
  return createCoordinate(lon, lat);
}

/** 生の頂点 ID 文字列から `VertexId` の集合を作る。 */
export function vidSet(...raws: readonly string[]): Set<VertexId> {
  return new Set(raws.map(vid));
}

/** `[vertex, feature]` の生 ID のペア一覧から所有者のマップを作る。 */
export function owners(
  ...pairs: ReadonlyArray<readonly [string, string]>
): Map<VertexId, FeatureId> {
  const m = new Map<VertexId, FeatureId>();
  for (const [v, f] of pairs) m.set(vid(v), fid(f));
  return m;
}
