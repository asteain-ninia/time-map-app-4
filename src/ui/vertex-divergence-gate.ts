// 確定で新しくできる、共有頂点の座標の食い違いを探す。
//
// 存続期間を延ばすと、延ばした年に、同じ頂点を別の座標で持つ地物と食い違うことがある。
// より新しい年で吸着した後、古い年で吸着したときも同じ。もとからある食い違いでは、断らない。

import { resolveAt } from '../domain/anchor-series';
import type { Anchor } from '../domain/anchor';
import {
  FEATURE_KIND,
  featureDisplayName,
  isDirectDomainLeaf,
  referencedVertexIds,
  type Feature,
} from '../domain/feature';
import { quantizedEqual } from '../domain/geometry/index';
import { idToString, type FeatureId, type VertexId } from '../domain/ids';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import type { FeatureHistory } from '../domain/persistence/index';
import { endedWithParentTimes, existenceDiff, existingSliceAt } from '../domain/hierarchy/existence';
import { buildForest, descendantIds, walkToRoot } from '../domain/hierarchy/forest';
import { compare as compareTime, isWithin } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { getVertex, type Vertex } from '../domain/vertex';
import { returnedWithParentIntervals } from '../domain/affiliation/returned-corners';
import type { TimeInterval } from '../domain/affiliation/series-intervals';
import { type DomainRoot, calendar } from './consistency-context';
import { displayedFeatureAt, existingFeaturesAt, featureByIdAt, liveExistenceIndex } from './live-lookup';

/** 確定で新しくできた、共有頂点の座標の食い違い。 */
export const VERTEX_DIVERGENCE_KIND = 'interval-vertex-divergence';
export interface VertexDivergence {
  readonly kind: typeof VERTEX_DIVERGENCE_KIND;
  readonly vertexId: VertexId;
  /** 利用者が編集した地物の名前。 */
  readonly featureName: string;
  /**
   * 食い違う頂点を持つ地物が、編集した地物の下位にあれば、その名前。集約地物を延ばして、
   * 下位領域の頂点が食い違うときである。下位になければ `null`。
   */
  readonly partName: string | null;
  /** 同じ頂点を別の座標で持っている側の地物の名前。 */
  readonly otherName: string;
  readonly at: TimePoint;
}

export function isVertexDivergence(v: unknown): v is VertexDivergence {
  return typeof v === 'object' && v !== null && (v as { kind?: unknown }).kind === VERTEX_DIVERGENCE_KIND;
}

type AnchorSnapshotOf = Anchor['snapshot'];

/** `id` の頂点を引いている地物（引いている地物が無ければ先頭の地物）。 */
function citingFeature(snapshot: AnchorSnapshotOf, id: VertexId): Feature | undefined {
  return snapshot.features.find((f) => referencedVertexIds(f).includes(id)) ?? snapshot.features[0];
}

/** `at` の年に、`feature` が `ancestorId` の下位にあるか。所属が輪になっていても止まる。 */
function isDescendantAt(
  result: DomainRoot,
  at: TimePoint,
  feature: Feature,
  ancestorId: FeatureId,
): boolean {
  if (feature.id === ancestorId) return false;
  const forest = buildForest(existingFeaturesAt(result, at));
  const walk = walkToRoot(forest, feature.id);
  if (!walk.cyclic) return walk.chain.includes(ancestorId);
  // 所属が輪になっていると、`walkToRoot` は輪の中だけを返し、輪に入るまでの上位領域を返さない。
  // 下位の一覧で確かめる。
  return walk.cycle.includes(ancestorId) || descendantIds(forest, ancestorId).includes(feature.id);
}

/** `at` の年に、持ち主が存在する歴史の錨のどれか 2 つが、頂点 `id` を別の座標で持っているか。 */
function divergesAt(
  histories: readonly FeatureHistory[],
  at: TimePoint,
  id: VertexId,
  existingOwners: ReadonlySet<FeatureId>,
): boolean {
  let first: Vertex | undefined;
  for (const history of histories) {
    if (!existingOwners.has(history.featureId)) continue;
    const r = resolveAt(history.series, at, calendar);
    if (r.kind !== 'present') continue;
    const body = getVertex(r.entry.anchor.snapshot.vertices, id);
    if (body === undefined) continue;
    if (first === undefined) first = body;
    else if (!quantizedEqual(first.coordinate, body.coordinate)) return true;
  }
  return false;
}

/**
 * 次のどれかに当たる系列を、確定の前と後のそれぞれで返す。
 *
 * - 書き換えた系列。
 * - 持ち主が `alsoSeed` にある系列。
 * - それらと、頂点の id を共有する系列。
 */
function historiesSharingVertices(
  committed: DomainRoot,
  result: DomainRoot,
  alsoSeed: ReadonlyMap<FeatureId, unknown>,
): { readonly result: readonly FeatureHistory[]; readonly committed: readonly FeatureHistory[] } {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  const rewritten = result.histories.filter((h) => priorById.get(h.featureId) !== h || alsoSeed.has(h.featureId));
  const rewrittenIds = new Set(rewritten.map((h) => h.featureId));
  const ids = new Set<VertexId>();
  const collect = (history: FeatureHistory | undefined): void => {
    for (const entry of history?.series.entries ?? []) {
      for (const id of entry.anchor.snapshot.vertices.byId.keys()) ids.add(id);
    }
  };
  for (const history of rewritten) {
    collect(history);
    collect(priorById.get(history.featureId));
  }
  const seen = new Map<AnchorSnapshotOf, boolean>();
  const snapshotShares = (snapshot: AnchorSnapshotOf): boolean => {
    const known = seen.get(snapshot);
    if (known !== undefined) return known;
    const store = snapshot.vertices.byId;
    let hit = false;
    if (store.size <= ids.size) {
      for (const id of store.keys()) {
        if (ids.has(id)) {
          hit = true;
          break;
        }
      }
    } else {
      for (const id of ids) {
        if (store.has(id)) {
          hit = true;
          break;
        }
      }
    }
    seen.set(snapshot, hit);
    return hit;
  };
  const keep = (history: FeatureHistory): boolean =>
    rewrittenIds.has(history.featureId) || history.series.entries.some((e) => snapshotShares(e.anchor.snapshot));
  return { result: result.histories.filter(keep), committed: committed.histories.filter(keep) };
}

/**
 * 確定の前には存在せず、後には存在する期間を持つ、直轄領などの持ち主と、その期間（古い順）。
 *
 * 直轄領が存在するかは、上位領域の記録で決まる。上位領域と一緒に終わった地物も、終わりが外れると
 * 戻る。どちらも、自分の歴史の錨が変わらないまま存在し始める。前に直轄領だった持ち主も数える。
 */
function existenceGained(committed: DomainRoot, result: DomainRoot): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const owners = new Set<FeatureId>();
  for (const root of [committed, result]) {
    for (const h of root.histories) {
      if (h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => isDirectDomainLeaf(f)))) owners.add(h.featureId);
    }
  }
  for (const id of returnedWithParentIntervals(committed.histories, result.histories, calendar).keys()) owners.add(id);
  if (owners.size === 0) return new Map();
  const changes = existenceDiff(liveExistenceIndex(committed, calendar), liveExistenceIndex(result, calendar), owners);
  return new Map(changes.filter((c) => c.gained.length > 0).map((c) => [c.featureId, c.gained]));
}

/**
 * `from` の年から後に、確定の前には無かった、共有頂点の座標の食い違いを探す。最初の
 * 1 件で止める。`subjectId` は、利用者が編集した地物。
 *
 * - 比べるのは、その年に存在する地物の歴史の錨どうし。座標は目盛りに丸める。
 * - 見るのは、書き換えた系列と、それと頂点を共有する系列だけ。年も、これらの系列が変わる年だけを
 *   見る。全部を見ると、関係のない歴史の錨の数の二乗で遅くなる。
 * - 直轄領が `from` より前から存在し始めるなら、その年から調べる。
 * - 座標の違う頂点は、歴史の錨の組ごとに 1 度だけ求める。確定の前にも同じ食い違いがあったかは、
 *   年ごとに調べる。組ごとに覚えると、前からの食い違いが終わった後の、新しい食い違いを見落とす。
 */
export function vertexDivergencesIntroduced(
  committed: DomainRoot,
  result: DomainRoot,
  from: TimePoint,
  subjectId: FeatureId,
): readonly VertexDivergence[] {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  // 存在し始める直轄領と、上位領域と一緒に終わっていた地物は、歴史の錨が変わらなくても比べる。
  const gained = existenceGained(committed, result);
  const relevant = historiesSharingVertices(committed, result, gained);
  if (relevant.result.length === 0) return [];
  let start = from;
  for (const intervals of gained.values()) {
    for (const iv of intervals) if (compareTime(iv.start, start, calendar) < 0) start = iv.start;
  }
  const gainsAt = (ownerId: FeatureId, at: TimePoint): boolean =>
    gained.get(ownerId)?.some((iv) => isWithin(at, iv.start, iv.end, calendar)) ?? false;
  // 直轄領の錨が変わらなくても、上位領域が集約地物になる年から頂点が断面に出る。
  const domainParents = new Set<FeatureId>();
  const scopedHistories = [...relevant.result, ...relevant.committed];
  for (const h of scopedHistories) for (const e of h.series.entries) {
    for (const feature of e.anchor.snapshot.features) {
      if (isDirectDomainLeaf(feature) && feature.parentId !== undefined) domainParents.add(feature.parentId);
    }
  }
  const extraBoundaries = domainParents.size === 0 ? [] : [...result.histories, ...committed.histories].filter(
    (h) => h.series.entries.some((e) => e.anchor.snapshot.features.some(
      (f) => f.kind === FEATURE_KIND.Aggregate && domainParents.has(f.id),
    )),
  );
  // 上位領域と一緒に終わる年・戻る年には、記録の境目でなくても地物が現れる。
  const endedTimes = [result, committed].flatMap(({ histories }) =>
    endedWithParentTimes(histories, scopedHistories.map((h) => h.featureId), calendar));
  // 編集が効く年 `from` は、調べ始める年を早めても、必ず見る。
  const times = [start, from, ...endedTimes, ...distinctAnchorTimes([...scopedHistories, ...extraBoundaries], calendar)]
    .filter((t) => compareTime(t, start, calendar) >= 0)
    .sort((a, b) => compareTime(a, b, calendar))
    .filter((t, i, all) => i === 0 || compareTime(all[i - 1]!, t, calendar) !== 0);
  const differing = new Map<AnchorSnapshotOf, Map<AnchorSnapshotOf, readonly VertexId[]>>();
  const differingIds = (mine: AnchorSnapshotOf, other: AnchorSnapshotOf): readonly VertexId[] => {
    let byOther = differing.get(mine);
    if (byOther === undefined) differing.set(mine, (byOther = new Map()));
    const known = byOther.get(other);
    if (known !== undefined) return known;
    const [small, large] = mine.vertices.byId.size <= other.vertices.byId.size ? [mine, other] : [other, mine];
    const ids: VertexId[] = [];
    for (const v of small.vertices.byId.values()) {
      const w = getVertex(large.vertices, v.id);
      if (w !== undefined && !quantizedEqual(v.coordinate, w.coordinate)) ids.push(v.id);
    }
    byOther.set(other, ids);
    return ids;
  };
  for (const at of times) {
    type OwnedSnapshot = { readonly ownerId: FeatureId; readonly snapshot: AnchorSnapshotOf };
    const present: OwnedSnapshot[] = [];
    const changed: OwnedSnapshot[] = [];
    const existingOwnersOf = (root: DomainRoot): ReadonlySet<FeatureId> =>
      new Set(existingSliceAt(root.histories, at, calendar).entries.map((entry) => entry.ownerId));
    let existingResultOwners: ReadonlySet<FeatureId> | undefined;
    let existingCommittedOwners: ReadonlySet<FeatureId> | undefined;
    for (const history of relevant.result) {
      const now = resolveAt(history.series, at, calendar);
      if (now.kind !== 'present') continue;
      const prior = priorById.get(history.featureId);
      const before = prior === undefined ? undefined : resolveAt(prior.series, at, calendar);
      const current = { ownerId: history.featureId, snapshot: now.entry.anchor.snapshot };
      present.push(current);
      if (before?.kind !== 'present' || before.entry.anchor !== now.entry.anchor || gainsAt(history.featureId, at)) {
        changed.push(current);
      }
    }
    for (const current of changed) {
      for (const peer of present) {
        const mine = current.snapshot;
        const other = peer.snapshot;
        if (other === mine) continue;
        const ids = differingIds(mine, other);
        if (ids.length === 0) continue;
        // その年に存在する持ち主どうしだけを比べる。一覧は、食い違う組が見つかった年にだけ作る。
        existingResultOwners ??= existingOwnersOf(result);
        if (!existingResultOwners.has(current.ownerId) || !existingResultOwners.has(peer.ownerId)) continue;
        existingCommittedOwners ??= existingOwnersOf(committed);
        for (const id of ids) {
          if (divergesAt(relevant.committed, at, id, existingCommittedOwners)) continue;
          const shown = (f: Feature | undefined): Feature | undefined => f && (displayedFeatureAt(result, at, f.id) ?? f);
          const part = shown(citingFeature(mine, id));
          const peerFeature = shown(citingFeature(other, id));
          const subject = featureByIdAt(result, at, subjectId);
          // 名前の無い地物は空でなく id で呼ぶ（仮決定 74。その年に存在する地物の呼び方）。
          const subjectName =
            subject !== undefined
              ? featureDisplayName(subject)
              : part !== undefined
                ? featureDisplayName(part)
                : idToString(subjectId);
          // 「下位領域」と呼ぶのは、頂点を持つ地物が編集した地物の下位にあり、相手が編集した
          // 地物自身でないときだけ。相手が編集した地物自身なら、頂点を持つ地物のほうを相手として
          // 扱う。
          const partIsDescendant =
            part !== undefined && part.id !== subjectId && isDescendantAt(result, at, part, subjectId);
          const swapPair =
            peerFeature?.id === subjectId && part !== undefined && part.id !== subjectId;
          return [
            {
              kind: VERTEX_DIVERGENCE_KIND,
              vertexId: id,
              featureName: subjectName,
              partName: partIsDescendant && !swapPair ? featureDisplayName(part) : null,
              otherName: (() => {
                const other = swapPair ? part : peerFeature;
                return other !== undefined
                  ? featureDisplayName(other)
                  : idToString(swapPair ? current.ownerId : peer.ownerId);
              })(),
              at,
            },
          ];
        }
      }
    }
  }
  return [];
}
