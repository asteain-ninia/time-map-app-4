// 分割・結合で「座標の変わらない元の頂点の id を、新しい持ち主（新しい片・結合の結果）が使い回して
// よいか」の判定（B136 の直しへの GPT の審査の指摘。3 回目の審査で安全側へ倒した）。
//
// 新しい持ち主は終わりの無い錨で生まれる（B77）。その持ち主が使い回した id が、確定の年より後ろに
// 始まる錨（どの履歴でも。集約地物の錨に埋まった子も含む）に出てくると、後ろの年でその id の体が
// 2 つ並ぶ、付け替えの合成でその錨の記録に触る、同じ座標の別の id を畳んだ先が後ろで動いている、
// といった形で記録が崩れうる（GPT の審査 1〜3 回目）。審査のたびに新しい形が出たので、条件を
// 「後ろの錨のどれかがその id を引いていれば、座標が同じでも使い回さない」に倒した（司令塔の判断）。
// こうすれば、後ろの錨に関わる頂点は直す前（全部を新しい id にしていた形）と同じ扱いになり、
// 使い回すのは後ろの錨に一度も出てこない頂点だけになる（さらに、体が量子化の目盛りの上にあるものだけ。
// `isOnQuantizeGrid`）。

import type { AnchorSeries } from './anchor-series';
import { referencedVertexIds } from './feature';
import { quantizeCoordinate } from './geometry/quantize';
import type { VertexId } from './ids';
import type { Calendar } from './time/calendar';
import { compare as compareTime } from './time/normalized';
import type { TimePoint } from './time/time-point';
import type { Vertex } from './vertex';

/** 元の頂点（id と体）を新しい持ち主が使い回してよければ真。 */
export type VertexReuseCheck = (vertex: Vertex) => boolean;

/** 後の錨を見ない判定（後の錨が無いと分かっている場面・テスト用）。 */
export const REUSE_ALWAYS: VertexReuseCheck = () => true;

/**
 * 量子化した座標の鍵ごとに集めた古い頂点の組から、形を組み立てるときの種（鍵 → 使い回す頂点）を作る。
 * 組の全部が使い回せるときだけ先の 1 つを種にする（後のほうは旧→新の対応表で先のほうへ畳まれる）。
 * 1 つでも後ろの錨に出てくるなら種にしない（組の全部が新しい id へ寄る。畳んだ先が後ろで動いて
 * いると、畳んだ元を引く後ろの錨の記録が壊れる ―― GPT の 3 回目の審査）。分割と結合が同じ 1 本を使う。
 */
export function seedFromGroups(
  byKey: ReadonlyMap<string, readonly Vertex[]>,
  reusable: VertexReuseCheck,
): ReadonlyMap<string, Vertex> {
  const seed = new Map<string, Vertex>();
  for (const [key, vertices] of byKey) {
    if (vertices.every((v) => reusable(v) && isOnQuantizeGrid(v))) seed.set(key, vertices[0]!);
  }
  return seed;
}

/**
 * 体の座標が量子化の目盛りの上にあるか。B148 の直しより前は、面の道具で描いた頂点が画面→世界の換算のままで
 * 目盛りの外に保存されていた。そういう体を使い回すと、分けた片が「角は目盛りの外、切り口は目盛りの上」の
 * 混ざった形になり、切り口の辺の中点（目盛りのちょうど半分）に頂点を足したとき、重なりの検出が 2 片の間に
 * 細い重なりを見つけて確定が止まった（探索の E2E explore-r1）。目盛りの外の体は使い回さず、作り直す。
 *
 * **B148 の直しのあとも残す**。新しく置く頂点は全部 `storedCoordinate` で目盛りに揃うので、この判定は
 * ふつう真になる。偽になるのは、直す前に保存したファイルの頂点（読み込みは揃えない）と、その体を吸着で
 * そのまま写した頂点である。
 */
function isOnQuantizeGrid(vertex: Vertex): boolean {
  const q = quantizeCoordinate(vertex.coordinate);
  return q.lon === vertex.coordinate.lon && q.lat === vertex.coordinate.lat;
}

/**
 * `anchorTime` より後ろに始まる錨を全履歴から集め、「その id を引く（体を持つか、地物が参照する）錨が
 * 1 つでもあれば使い回さない」判定を返す。集めるのは最初に呼ばれたときだけ（確定 1 回につき 1 回の
 * 走査）。純関数。
 */
export function createVertexReuseCheck(
  histories: readonly { readonly series: AnchorSeries }[],
  anchorTime: TimePoint,
  calendar: Calendar,
): VertexReuseCheck {
  let laterIds: Set<VertexId> | null = null;
  const collect = (): Set<VertexId> => {
    const out = new Set<VertexId>();
    for (const { series } of histories) {
      for (const entry of series.entries) {
        if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
        for (const id of entry.anchor.snapshot.vertices.byId.keys()) out.add(id);
        for (const f of entry.anchor.snapshot.features) {
          for (const id of referencedVertexIds(f)) out.add(id);
        }
      }
    }
    return out;
  };
  return (vertex) => {
    laterIds ??= collect();
    return !laterIds.has(vertex.id);
  };
}
