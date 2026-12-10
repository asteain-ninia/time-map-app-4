// B58 の揃える関数の性質（計画 `docs/ui-redesign/案/実装計画-2026-12-10-B58-B74.md` §3.2 の B58-1 の 2）:
// **揃えても、どの年の見え方も変わらない。**
//
// 見え方 = その年に居る地物の中身（id ごと）と、各地物が参照する頂点の座標（全部の系列のその年に効く錨の
// 頂点表を、系列の並びの順に重ね、同じ id は後勝ちで引いたもの）。地物の並び順は比べない（揃えると集約
// 地物が下位領域より前に来るのが正しい）。材料の錨は参照する頂点だけを持つので、重ねた頂点表そのもの
// （id と座標の全部）も比べる。
//
// 年は、揃える前と後の両方の錨の境（始まりと終わり）を全部見る。境のあいだは状態が変わらない。
//
// 生成器: `__bughunt__` の階層の生成器（`mixedForestArb`。平らな集約地物と、集約地物の中に集約地物が
// ある深い形が混ざる）。森を最上位の地物ごとの系列に包み、居候の形（上位領域の錨の中に全部の子孫）にする。
// 錨を複数にして、次の変化を混ぜる: 何も変えない（「この年に錨を作る」だけ）・名前を変える・頂点を動かす・
// 末端地物を外す（途中で消えて戻る）・元に戻す。さらに、ある末端地物の一部の年だけを自分の系列へ出した
// 形（B238）と、最上位の地物の系列に明示の終わりを打った形を混ぜる。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { validateSeries, resolveAt, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes } from '../attributes';
import { createCoordinate } from '../coordinate';
import { anchorOf } from '../deletion/fixtures';
import { FEATURE_KIND, referencedVertexIds, withAttributes, type Feature } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import { distinctAnchorTimes } from '../persistence/consistency';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';
import { createVertex, type Vertex } from '../vertex';
import { mixedForestArb, type ModelState } from '../__bughunt__/hierarchy-parent-aggregate-affiliation.arbitraries';

import { guestIdsOf, liftRecordsToOwnSeries } from './own-series';

const CAL = getCalendar('gregorian');

type Op =
  | { readonly kind: 'same' }
  | { readonly kind: 'rename'; readonly pick: number }
  | { readonly kind: 'move'; readonly pick: number }
  | { readonly kind: 'drop'; readonly pick: number }
  | { readonly kind: 'restore' };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.constant<Op>({ kind: 'same' }),
  fc.nat().map<Op>((pick) => ({ kind: 'rename', pick })),
  fc.nat().map<Op>((pick) => ({ kind: 'move', pick })),
  fc.nat().map<Op>((pick) => ({ kind: 'drop', pick })),
  fc.constant<Op>({ kind: 'restore' }),
);

interface Plan {
  readonly forest: ModelState;
  readonly years: readonly number[];
  readonly ops: readonly Op[];
  /** 一部の年だけ自分の系列へ出す末端地物（B238）: 選ぶ番号と、出す錨の範囲 [from, to)。 */
  readonly split: { readonly pick: number; readonly from: number; readonly span: number } | null;
  /** 最上位の地物の系列の最後の錨に、明示の終わりを打つか。 */
  readonly endLast: boolean;
}

const planArb: fc.Arbitrary<Plan> = fc.record({
  forest: mixedForestArb(),
  years: fc.uniqueArray(fc.integer({ min: 0, max: 30 }), { minLength: 1, maxLength: 5 }),
  ops: fc.array(opArb, { minLength: 4, maxLength: 4 }),
  split: fc.option(fc.record({ pick: fc.nat(), from: fc.nat({ max: 4 }), span: fc.integer({ min: 1, max: 3 }) }), {
    nil: null,
  }),
  endLast: fc.boolean(),
});

function rootOf(byId: ReadonlyMap<FeatureId, Feature>, id: FeatureId): FeatureId {
  let cur = byId.get(id);
  while (cur?.parentId !== undefined) {
    const next = byId.get(cur.parentId);
    if (next === undefined) break;
    cur = next;
  }
  return cur?.id ?? id;
}

function storeFor(features: readonly Feature[], vertices: ReadonlyMap<VertexId, Vertex>): Vertex[] {
  const out = new Map<VertexId, Vertex>();
  for (const f of features) {
    for (const id of referencedVertexIds(f)) {
      const v = vertices.get(id);
      if (v !== undefined) out.set(id, v);
    }
  }
  return [...out.values()];
}

/** 計画から、居候の形の系列を組み立てる。 */
function buildHistories(plan: Plan): FeatureHistory[] {
  const years = [...plan.years].sort((a, b) => a - b).map((y) => y * 10);
  const byId = new Map<FeatureId, Feature>(plan.forest.features.map((f) => [f.id, f]));
  const baseVertices = new Map<VertexId, Vertex>(plan.forest.vertices.map((v) => [v.id, v]));
  const roots: FeatureId[] = [];
  const members = new Map<FeatureId, Feature[]>();
  for (const f of plan.forest.features) {
    const root = rootOf(byId, f.id);
    if (!members.has(root)) {
      roots.push(root);
      members.set(root, []);
    }
    members.get(root)!.push(f);
  }
  const leaves = plan.forest.features.filter((f) => f.kind === FEATURE_KIND.Leaf && f.parentId !== undefined);
  const splitLeaf = plan.split === null || leaves.length === 0 ? undefined : leaves[plan.split.pick % leaves.length];
  const splitRoot = splitLeaf === undefined ? undefined : rootOf(byId, splitLeaf.id);
  const splitFrom = plan.split?.from ?? 0;
  const splitTo = splitFrom + (plan.split?.span ?? 0);

  const rootHistories: FeatureHistory[] = [];
  const ownEntries: AnchorEntry[] = [];
  for (const root of roots) {
    const base = members.get(root)!;
    let cur: Feature[] = [...base];
    let vertices = new Map(baseVertices);
    const entries: AnchorEntry[] = [];
    years.forEach((year, j) => {
      if (j > 0) {
        const op = plan.ops[(j - 1) % plan.ops.length]!;
        if (op.kind === 'rename' && cur.length > 0) {
          const k = op.pick % cur.length;
          cur = cur.map((f, i) => (i === k ? withAttributes(f, createBasicAttributes(`${f.attributes.name}-${String(j)}`, 0, 1)) : f));
        } else if (op.kind === 'move') {
          const leafList = cur.filter((f) => f.kind === FEATURE_KIND.Leaf);
          const leaf = leafList[op.pick % Math.max(1, leafList.length)];
          const vid = leaf === undefined ? undefined : referencedVertexIds(leaf)[0];
          const v = vid === undefined ? undefined : vertices.get(vid);
          if (v !== undefined) {
            vertices = new Map(vertices);
            vertices.set(v.id, createVertex(v.id, createCoordinate(v.coordinate.lon + 0.5, v.coordinate.lat)));
          }
        } else if (op.kind === 'drop') {
          const kids = cur.filter((f) => f.kind === FEATURE_KIND.Leaf && f.id !== root);
          const gone = kids[op.pick % Math.max(1, kids.length)];
          if (gone !== undefined) cur = cur.filter((f) => f.id !== gone.id);
        } else if (op.kind === 'restore') {
          cur = [...base];
          vertices = new Map(baseVertices);
        }
      }
      const inSplit = splitLeaf !== undefined && splitRoot === root && j >= splitFrom && j < splitTo;
      const here = inSplit ? cur.filter((f) => f.id !== splitLeaf.id) : cur;
      const last = j === years.length - 1;
      entries.push({
        anchor: anchorOf(`${String(root)}@${String(year)}`, here, storeFor(here, vertices)),
        start: timePointYear(year),
        end: last && plan.endLast ? timePointYear(year + 5) : null,
      });
      if (inSplit) {
        const mine = cur.find((f) => f.id === splitLeaf.id);
        if (mine !== undefined) {
          const closes = j === splitTo - 1 && j + 1 < years.length;
          ownEntries.push({
            anchor: anchorOf(`own-${String(splitLeaf.id)}@${String(year)}`, [mine], storeFor([mine], vertices)),
            start: timePointYear(year),
            end: closes ? timePointYear(years[j + 1]!) : last && plan.endLast ? timePointYear(year + 5) : null,
          });
        } else if (ownEntries.length > 0) {
          // 外していた年に、自分の系列を途切れさせる（その年は居ない）。
          const prev = ownEntries[ownEntries.length - 1]!;
          if (prev.end === null) ownEntries[ownEntries.length - 1] = { ...prev, end: timePointYear(year) };
        }
      }
    });
    rootHistories.push({ featureId: root, series: { entries } });
  }
  if (splitLeaf !== undefined && ownEntries.length > 0) {
    rootHistories.push({ featureId: splitLeaf.id, series: { entries: ownEntries } });
  }
  return rootHistories;
}

/** その年の頂点表（全部の系列のその年の錨の頂点表を、系列の並びの順に重ねて後勝ち）: id → 座標。 */
function vertexTableAt(histories: readonly FeatureHistory[], time: TimePoint): [string, string][] {
  const vertices = new Map<string, string>();
  for (const h of histories) {
    const r = resolveAt(h.series, time, CAL);
    if (r.kind !== 'present') continue;
    for (const v of r.entry.anchor.snapshot.vertices.byId.values()) vertices.set(String(v.id), JSON.stringify(v.coordinate));
  }
  return [...vertices.entries()].sort();
}

/** その年の見え方: 地物 id → 中身と参照する頂点の座標（重ねた頂点表から後勝ちで引く）。 */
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
    // 検査が空回りしていないことを数える（B238 の形・上位領域の側で畳む・下位領域の側で畳む）。
    const seen = { merged: 0, sourceCollapsed: 0, copyCollapsed: 0 };
    fc.assert(
      fc.property(planArb, (plan) => {
        const before = buildHistories(plan);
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
      { numRuns: 300, seed: 58001 },
    );
    expect(seen.merged).toBeGreaterThan(0);
    expect(seen.sourceCollapsed).toBeGreaterThan(0);
    expect(seen.copyCollapsed).toBeGreaterThan(0);
  });
});
