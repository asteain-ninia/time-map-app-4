// 上位領域と一緒に終わったままだった地物（`hierarchy/existence.ts` の決まり 6）が、存続期間の編集で再び存在するときに、隣と
// 食い違った共有頂点を別の頂点に分ける。
//
// 終わったままの年に隣が共有頂点を動かしても、州の記録は変わらない（`ended-records.ts`）。その年に州が戻ると、同じ番号の頂点が
// 州と隣で別の座標になる。触っていない歴史の錨の形は変えないので、どちらの座標にも合わせず、州の側の頂点に新しい番号を付ける。
// 分けるのは食い違う年だけで、隣と同じ位置に居る頂点と年は共有のまま残す。純粋。

import { createAnchorSnapshot } from '../anchor';
import { effectiveEnd, endTime, resolveAt, withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import { repointThroughRemap } from '../editing/vertex-repoint';
import { referencedVertexIds } from '../feature';
import { quantizedEqual } from '../geometry/index';
import { endedWithParentDiff, endedWithParentIntervals, existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { asVertexId, type FeatureId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, hasVertex, type Vertex } from '../vertex';

import { boundariesOf, insideAny, intersectIntervals, splitSeriesAt, type TimeInterval } from './series-intervals';

type Remap = ReadonlyMap<VertexId, VertexId>;
const NO_REMAP: Remap = new Map();

/** `before` では上位領域と一緒に終わったままで、`after` では存在する区間（地物ごと。該当がある地物だけ）。 */
export function returnedWithParentIntervals(
  before: readonly FeatureHistory[], after: readonly FeatureHistory[], calendar: Calendar,
): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const out = new Map<FeatureId, readonly TimeInterval[]>();
  for (const { featureId, returned } of endedWithParentDiff(before, after, calendar)) {
    const back = returned.length === 0
      ? returned
      : intersectIntervals(returned, existenceIntervals(existenceIndexOf(after, calendar), featureId), calendar);
    if (back.length > 0) out.set(featureId, back);
  }
  return out;
}

/** 編集の後の記録 `after` で、戻った地物の食い違う頂点を分ける（先頭の注記）。無ければ `after` をそのまま返す。 */
export function separateReturnedCorners(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
  mintFor: () => (prefix: string) => string,
): readonly FeatureHistory[] {
  const returned = returnedWithParentIntervals(before, after, calendar);
  if (returned.size === 0) return after;

  // 戻った年に効いている頂点と、それを持つほかの地物だけを見る。
  const held = new Set<VertexId>();
  for (const h of after) {
    const spans = returned.get(h.featureId);
    if (spans === undefined) continue;
    h.series.entries.forEach((entry, i) => {
      const life = [{ start: entry.start, end: effectiveEnd(h.series.entries, i, calendar) }];
      if (intersectIntervals(life, spans, calendar).length === 0) return;
      for (const f of entry.anchor.snapshot.features) for (const id of referencedVertexIds(f)) held.add(id);
    });
  }
  const holds = (entry: AnchorEntry): boolean => [...held].some((id) => hasVertex(entry.anchor.snapshot.vertices, id));
  const involved = after.filter((h) => returned.has(h.featureId) || h.series.entries.some(holds));
  const index = existenceIndexOf(after, calendar);
  const times = [
    ...boundariesOf([...returned.values()].flat()),
    ...involved.flatMap((h) => [
      ...boundariesOf(h.series.entries.map((e) => ({ start: e.start, end: endTime(e.end) }))),
      ...boundariesOf(existenceIntervals(index, h.featureId)),
    ]),
  ].sort((a, b) => compare(a, b, calendar)).filter((t, i, all) => i === 0 || compare(all[i - 1]!, t, calendar) !== 0);

  let mint: ((prefix: string) => string) | undefined;
  const minted = new Map<string, VertexId>();
  const separated = ({ id, coordinate }: Vertex): VertexId => {
    const key = `${id} ${String(coordinate.lon)},${String(coordinate.lat)}`;
    let next = minted.get(key);
    if (next === undefined) minted.set(key, (next = asVertexId((mint ??= mintFor())('v'))));
    return next;
  };

  /** 戻った地物ごとの、年の区切りごとの付け替え（年の古い順）。 */
  const cells = new Map<FeatureId, { readonly at: TimePoint; readonly remap: Remap }[]>([...returned.keys()].map((id) => [id, []]));
  for (const at of times) {
    const back = (h: FeatureHistory): boolean => insideAny(at, returned.get(h.featureId) ?? [], calendar);
    const bodies = new Map<VertexId, Vertex[]>();
    const citedBy = (h: FeatureHistory): readonly Vertex[] => {
      const now = resolveAt(h.series, at, calendar);
      if (now.kind !== 'present' || !insideAny(at, existenceIntervals(index, h.featureId), calendar)) return [];
      const { features, vertices } = now.entry.anchor.snapshot;
      return [...new Set(features.flatMap(referencedVertexIds))].flatMap((id) => (held.has(id) ? getVertex(vertices, id) ?? [] : []));
    };
    const keep = (v: Vertex): void => { bodies.set(v.id, [...(bodies.get(v.id) ?? []), v]); };
    for (const h of involved) if (!back(h)) citedBy(h).forEach(keep);
    for (const h of involved) {
      const list = cells.get(h.featureId);
      if (list === undefined) continue;
      // 再び終わったままになる年に歴史の錨を足すと、そこから存在することになるので、次に存在する年まで番号を戻さない。
      if (insideAny(at, endedWithParentIntervals(index, h.featureId), calendar)) {
        list.push({ at, remap: list.at(-1)?.remap ?? NO_REMAP });
        continue;
      }
      const remap = new Map<VertexId, VertexId>();
      if (back(h)) {
        for (const v of citedBy(h)) {
          if ((bodies.get(v.id) ?? []).some((w) => !quantizedEqual(w.coordinate, v.coordinate))) remap.set(v.id, separated(v));
          else keep(v);
        }
      }
      list.push({ at, remap });
    }
  }
  if (minted.size === 0) return after;
  return after.map((h) => {
    const list = cells.get(h.featureId);
    if (list === undefined || list.every(({ remap }) => remap.size === 0)) return h;
    const keyOf = (remap: Remap): string => [...remap].map((pair) => pair.join(' ')).sort().join('|');
    const series = list.reduce((out, { at, remap }, i) =>
      keyOf(remap) === keyOf(list[i - 1]?.remap ?? NO_REMAP) ? out : splitSeriesAt(out, h.featureId, at, calendar), h.series);
    return {
      featureId: h.featureId,
      series: {
        entries: series.entries.map((entry) => {
          const remap = list.filter(({ at }) => compare(at, entry.start, calendar) <= 0).at(-1)?.remap ?? NO_REMAP;
          return remap.size === 0 ? entry : renumbered(entry, remap);
        }),
      },
    };
  });
}

function renumbered(entry: AnchorEntry, remap: Remap): AnchorEntry {
  const { features, vertices } = entry.anchor.snapshot;
  return withEntrySnapshot(entry, createAnchorSnapshot(
    features.map((f) => repointThroughRemap(f, remap)),
    createVertexStore([...vertices.byId.values()].map((v) => {
      const id = remap.get(v.id);
      return id === undefined ? v : createVertex(id, v.coordinate);
    })),
  ));
}
