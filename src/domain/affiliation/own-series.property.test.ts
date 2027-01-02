// B58 の揃える関数の性質（B58-1 の 2）:
// **揃えても、どの年の見え方も変わらない。**
//
// 見え方 = その年に居る地物の中身（id ごと）と、各地物が参照する頂点の座標（全部の系列のその年に効く錨の
// 頂点表を、系列の並びの順に重ね、同じ id は後勝ちで引いたもの）。地物の並び順は比べない（揃えると集約
// 地物が下位領域より前に来るのが正しい）。材料の錨は参照する頂点だけを持つので、重ねた頂点表そのもの
// （id と座標の全部）も比べる。
//
// 年は、揃える前と後の両方の錨の境（始まりと終わり）を全部見る。境のあいだは状態が変わらない。
//
// 材料は `own-series.arbitraries.ts`（居候の形の系列。錨を複数・B238 の形・明示の終わり入り）。

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { validateSeries, resolveAt } from '../anchor-series';
import { referencedVertexIds, type Feature } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import { distinctAnchorTimes } from '../persistence/consistency';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { Vertex } from '../vertex';

import { buildGuestShapeHistories, guestShapePlanArb } from './own-series.arbitraries';
import { guestIdsOf, liftRecordsToOwnSeries } from './own-series';

const CAL = getCalendar('gregorian');

/** その年の頂点表（すべての系列のその年の歴史の錨の頂点表を、系列の並び順に重ねて末尾側を優先する）: id → 座標。 */
function vertexTableAt(histories: readonly FeatureHistory[], time: TimePoint): [string, string][] {
  const vertices = new Map<string, string>();
  for (const h of histories) {
    const r = resolveAt(h.series, time, CAL);
    if (r.kind !== 'present') continue;
    for (const v of r.entry.anchor.snapshot.vertices.byId.values()) vertices.set(String(v.id), JSON.stringify(v.coordinate));
  }
  return [...vertices.entries()].sort();
}

/** その年の表示状態: 地物 id → 内容と参照する頂点の座標（重ねた頂点表から末尾側を優先して取得する）。 */
function visibleAt(histories: readonly FeatureHistory[], time: TimePoint): Map<string, string[]> {
  const features: Feature[] = [];
  const vertices = new Map<VertexId, Vertex>();
  for (const h of histories) {
    const r = resolveAt(h.series, time, CAL);
    if (r.kind !== 'present') continue;
    for (const f of r.entry.anchor.snapshot.features) features.push(f);
    for (const v of r.entry.anchor.snapshot.vertices.byId.values()) vertices.set(v.id, v);
  }
  const out = new Map<string, string[]>();
  for (const f of features) {
    const coords = referencedVertexIds(f).map((id) => JSON.stringify(vertices.get(id)?.coordinate ?? null));
    const key = String(f.id);
    const list = out.get(key) ?? [];
    list.push(`${JSON.stringify(f)}|${coords.join(';')}`);
    list.sort();
    out.set(key, list);
  }
  return out;
}

describe('liftRecordsToOwnSeries — 揃えても、どの年の見え方も変わらない（性質）', () => {
  it('階層の生成器で作った居候の形（錨を複数・B238 の形・明示の終わり入り）', () => {
    // 検証が空回りしていないことを確認するため、各ケースの発生回数を数える（B238 の形・上位領域の
    // 側で畳む・下位領域の側で畳む）。
    const seen = { merged: 0, sourceCollapsed: 0, copyCollapsed: 0 };
    fc.assert(
      fc.property(guestShapePlanArb, (plan) => {
        const before = buildGuestShapeHistories(plan);
        // 材料そのものが時間の決まりを満たす（生成器の確かめ）。
        for (const h of before) expect(validateSeries(h.series, CAL).ok).toBe(true);
        const lifted = liftRecordsToOwnSeries(before, CAL);
        const after = lifted.histories;
        if (lifted.mergedIds.length > 0) seen.merged += 1;
        const countOf = (hs: readonly FeatureHistory[], id: FeatureId): number =>
          hs.find((h) => h.featureId === id)?.series.entries.length ?? 0;
        if (before.some((h) => countOf(after, h.featureId) < h.series.entries.length)) seen.sourceCollapsed += 1;
        const carried = (id: FeatureId): number =>
          before.reduce(
            (n, h) => n + h.series.entries.filter((e) => e.anchor.snapshot.features.some((f) => f.id === id)).length,
            0,
          );
        if (lifted.createdIds.some((id) => countOf(after, id) < carried(id))) seen.copyCollapsed += 1;
        const times = [...distinctAnchorTimes(before, CAL), ...distinctAnchorTimes(after, CAL)];
        for (const t of times) {
          const a = visibleAt(before, t);
          const b = visibleAt(after, t);
          expect([...b.entries()].sort()).toEqual([...a.entries()].sort());
          // 材料の錨は参照する頂点だけを持つので、重ねた頂点表そのもの（id と座標の全部）も同じになる。
          expect(vertexTableAt(after, t)).toEqual(vertexTableAt(before, t));
        }
        // 決まりを満たす: どの系列の錨にも持ち主だけ。
        for (const h of after) expect(guestIdsOf(h)).toEqual([]);
        // 時間の決まり（昇順・重なりなし・錨 id の重複なし）を壊さない。
        for (const h of after) expect(validateSeries(h.series, CAL).ok).toBe(true);
        // 持ち主の id ごとに系列は 1 本。
        const owners = after.map((h) => String(h.featureId));
        expect(new Set(owners).size).toBe(owners.length);
        // もう一度揃えても何も変わらない。
        expect(liftRecordsToOwnSeries(after, CAL).histories).toBe(after);
      }),
      { numRuns: 300, seed: fcSeed(58001) },
    );
    expect(seen.merged).toBeGreaterThan(0);
    expect(seen.sourceCollapsed).toBeGreaterThan(0);
    expect(seen.copyCollapsed).toBeGreaterThan(0);
  });
});
