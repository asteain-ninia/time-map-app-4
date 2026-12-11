// 単体の確かめ: 存在する地物の断面と記録の断面の違いは、データ整合性チェックが言う形だけ（問 2 の段 Q2-1 の
// 受け入れ 3）。今の確定は自動の消滅を記録へ書く（記録を切る）ので、正しい記録では 2 つの断面は同じになる。
//
// 落ちてよい地物:
// - その年に `aggregate-no-children` と言われた集約地物（下位領域を指す記録が 1 つも無い）。
// - その年に `direct-domain-parent-absent` と言われた直轄領（上位領域の記録がその年に無い）。
// - 集約地物のうち、その年にこの地物を指す記録が全部、落ちた集約地物のもの（上の形の上位領域）。
// - 直轄領のうち、上位領域がその年に `leaf-with-children` と言われたもの（上位領域の記録が末端地物の年。計画の
//   受け入れ 3 の 2 つの `detail` の外だが、決まり 3 のとおり存在しない。今の確定が残す形で、性質テストが見つけた）。
//
// 残した地物が引く頂点の体が変わってよい所: その年にその頂点の体の食い違い（`vertex-coordinate-divergence`）が
// 言われているとき。同じ id の体を錨ごとに違えて持つ記録では、落とした錨の体が後勝ちで効いていた（探針 6 の形。
// 前後の比べで見つけた）。

import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, type Feature } from '../feature';
import {
  checkConsistency,
  checkHierarchyOverTime,
  distinctAnchorTimes,
  HIERARCHY_DETAIL_DIRECT_DOMAIN_PARENT_ABSENT,
  INCONSISTENCY,
  SHAPE_DETAIL_LEAF_WITH_CHILDREN,
} from '../persistence/consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

import { existingSlice, recordedSliceAt, sliceVertexStore } from './existence';

const EXPLAINING_DETAILS = new Set<string>(['aggregate-no-children', HIERARCHY_DETAIL_DIRECT_DOMAIN_PARENT_ABSENT]);

/** 検査の言うことを、年ごとに `detail:地物 id` の集まりにする。 */
function byYear(incs: readonly { readonly atTime?: unknown; readonly detail?: string; readonly featureIds: readonly unknown[] }[]) {
  const out = new Map<string, Set<string>>();
  for (const inc of incs) {
    if (inc.atTime === undefined || inc.detail === undefined) continue;
    const k = JSON.stringify(inc.atTime);
    let set = out.get(k);
    if (set === undefined) out.set(k, (set = new Set()));
    for (const id of inc.featureIds) set.add(`${inc.detail}:${String(id)}`);
  }
  return out;
}

/**
 * 記録 `histories` の全部の境目の年で、存在する地物の断面が記録の断面と違う所のうち、上の形で説明できないもの
 * （`年 id …` の文字列。無ければ空）。
 */
export function unexplainedSliceDifferences(histories: readonly FeatureHistory[], calendar: Calendar): string[] {
  let hierarchy: Map<string, Set<string>> | undefined;
  let divergence: Map<string, Set<string>> | undefined;
  const out: string[] = [];
  for (const t of distinctAnchorTimes(histories, calendar)) {
    const recorded = recordedSliceAt(histories, t, calendar);
    const existing = existingSlice(recorded);
    if (existing === recorded) continue;
    const key = JSON.stringify(t);
    hierarchy ??= byYear(checkHierarchyOverTime(histories, calendar));
    const here = hierarchy.get(key) ?? new Set<string>();
    const kept = new Set<Feature>(existing.features);
    const dropped = recorded.features.filter((f) => !kept.has(f));
    const droppedAggregateIds = new Set(dropped.filter((f) => f.kind === FEATURE_KIND.Aggregate).map((f) => f.id));
    for (const f of dropped) {
      if ([...EXPLAINING_DETAILS].some((d) => here.has(`${d}:${String(f.id)}`))) continue;
      if (isDirectDomainLeaf(f) && f.parentId !== undefined && here.has(`${SHAPE_DETAIL_LEAF_WITH_CHILDREN}:${String(f.parentId)}`)) {
        continue;
      }
      if (f.kind === FEATURE_KIND.Aggregate) {
        const pointing = recorded.features.filter((r) => r.id !== f.id && r.parentId === f.id);
        if (pointing.length > 0 && pointing.every((r) => r.kind === FEATURE_KIND.Aggregate && droppedAggregateIds.has(r.id))) {
          continue;
        }
      }
      const notes = [...here].filter((n) => n.endsWith(`:${String(f.id)}`) || (f.parentId !== undefined && n.endsWith(`:${String(f.parentId)}`)));
      out.push(`${key} ${String(f.id)} ${f.kind} [${notes.join(' ')}]`);
    }
    const before = sliceVertexStore(recorded);
    const after = sliceVertexStore(existing);
    for (const f of existing.features) {
      for (const v of referencedVertexIds(f)) {
        const a = before.byId.get(v);
        const b = after.byId.get(v);
        if (a === b || (a !== undefined && b !== undefined && a.coordinate.lon === b.coordinate.lon && a.coordinate.lat === b.coordinate.lat)) continue;
        divergence ??= byYear(
          checkConsistency({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP }, calendar).inconsistencies.filter(
            (x) => x.kind === INCONSISTENCY.VertexCoordinateDivergence,
          ),
        );
        const diverged = [...(divergence.get(key) ?? [])].some((n) => n.startsWith(`vertex:${String(v)}:`));
        if (!diverged) out.push(`${key} ${String(f.id)} 頂点 ${String(v)} ${JSON.stringify(a?.coordinate)} → ${JSON.stringify(b?.coordinate)}`);
      }
    }
  }
  return out;
}
