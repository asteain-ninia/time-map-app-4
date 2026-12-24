// B58 の揃える関数の性質テストの材料: 居候の形（上位領域の錨の中に下位領域の記録がある形）の系列を作る生成器。
//
// 生成器: `__bughunt__` の階層の生成器（`mixedForestArb`。平らな集約地物と、集約地物の中に集約地物が
// ある深い形が混ざる）。森を最上位の地物ごとの系列に包み、居候の形（上位領域の錨の中に全部の子孫）にする。
// 錨を複数にして、次の変化を混ぜる: 何も変えない（「この年に歴史の錨を作成」だけ）・名前を変える・頂点を動かす・
// 末端地物を外す（途中で消えて戻る）・元に戻す。さらに、ある末端地物の一部の年だけを自分の系列へ出した
// 形（B238）と、最上位の地物の系列に明示の終わりを打った形を混ぜる。
//
// 揃える関数が見え方を変えないこと（`own-series.property.test.ts`）と、揃えた形から編集しても置き場が
// 1 通りのままであること（`own-series-after-edits.property.test.ts`）が、同じこの材料を使う。

import fc from 'fast-check';

import type { AnchorEntry } from '../anchor-series';
import { createBasicAttributes } from '../attributes';
import { createCoordinate } from '../coordinate';
import { anchorOf } from '../deletion/fixtures';
import { FEATURE_KIND, referencedVertexIds, withAttributes, type Feature } from '../feature';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { timePointYear } from '../time/time-point';
import { createVertex, type Vertex } from '../vertex';
import { mixedForestArb, type ModelState } from '../__bughunt__/hierarchy-parent-aggregate-affiliation.arbitraries';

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

export interface GuestShapePlan {
  readonly forest: ModelState;
  readonly years: readonly number[];
  readonly ops: readonly Op[];
  /** 一部の年だけ自分の系列へ出す末端地物（B238）: 選ぶ番号と、出す錨の範囲 [from, to)。 */
  readonly split: { readonly pick: number; readonly from: number; readonly span: number } | null;
  /** 最上位の地物の系列の最後の錨に、明示の終わりを打つか。 */
  readonly endLast: boolean;
}

export const guestShapePlanArb: fc.Arbitrary<GuestShapePlan> = fc.record({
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
export function buildGuestShapeHistories(plan: GuestShapePlan): FeatureHistory[] {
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
