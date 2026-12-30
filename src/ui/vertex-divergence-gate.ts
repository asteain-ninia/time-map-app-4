// 確定の関門: この確定で **新しく生まれる** 共有頂点の座標の食い違いを探す（B131・B426）。
//
// 存続期間の編集では、存在する年を延ばすと、延ばした先の年に同じ頂点を別の座標で持つ地物と
// 食い違うことがある（B131）。吸着でも、年の逆の順で確定すると、後の年に同じ id の体が
// 別の座標で残ることがある（B426。B213 の「年の順の素直な形だけを守る」約束の外だが、
// 開き直したときのデータ整合性チェックが言う記録は作らない）。判定は 1 本にして、
// どちらの確定も同じ比べで断る。もとからある食い違いは断らない（直していないものを
// 理由に、関係のない編集を断らない）。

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

/**
 * 確定が作った、共有頂点の座標の食い違い（確定で断る理由）。存続期間の編集（B131）と、
 * 吸着を年の逆の順で確定する形（B426）など、ほかの確定が同じ判定を使う。
 */
export const VERTEX_DIVERGENCE_KIND = 'interval-vertex-divergence';
export interface VertexDivergence {
  readonly kind: typeof VERTEX_DIVERGENCE_KIND;
  readonly vertexId: VertexId;
  /** 利用者が編集した地物の名前。 */
  readonly featureName: string;
  /**
   * 食い違う頂点を参照している地物が、編集した地物の子孫ならその名前（集約地物を延ばして、その
   * 下位領域の頂点が食い違うケース。B131 の審査 5）。子孫でなければ `null`（同じ上位領域の
   * 直轄領などは「下位領域」と呼ばず、相手として表示する。B419）。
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

/** `at` の断面で `feature` が `ancestorId` の子孫か（森の親のたどりを使う。輪があっても止まる）。 */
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
  // 輪があるとき `walkToRoot` の答えは輪の中身だけで、輪へ入るまでの道に居た
  // 上位領域が入らない。その形だけ、子孫の一覧で確かめる。
  return walk.cycle.includes(ancestorId) || descendantIds(forest, ancestorId).includes(feature.id);
}

/**
 * `at` に適用されている `histories` の歴史の錨のうち、持ち主がその年に存在する（`existingOwners`）いずれか 2 つが、
 * `id` の頂点を別の座標で持っているかどうかを判定する。
 */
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
 * 次のいずれかに該当する系列を、結果側と確定済み側のそれぞれについて返す。(1) 書き換えた系列（結果側で
 * 確定済みとは別のオブジェクト）、(2) 持ち主が `alsoSeed` に含まれる系列、(3) それらのいずれかの歴史の錨と頂点
 * id を共有する系列。頂点の表は歴史の錨ごとに 1 度だけ参照する。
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
 * 確定済みの根では存在せず、結果の根では存在する区間を持つ、直轄領の記録の持ち主などと、その区間（古い順）。直轄領の
 * 存在は上位領域の記録で決まるので、直轄領の錨が書き換わらなくても、編集で頂点が年の断面に出入りする（B410）。
 * 直轄領の印を外した記録も、前に直轄領だった持ち主として数える。直轄領の記録が無ければ、存在の索引を作らない。
 * 上位領域と一緒に終わったままだった年に戻る地物も、記録が書き換わらずに存在し始めるので、同じに数える。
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
 * 結果の根で、`from` 以後の切れ目に **確定済みには無かった** 共有頂点の座標の食い違いを探す。読み込みの検査
 * （`detectVertexDivergence`）と同じく、その年に存在する地物の、その年に効いている錨どうしで同じ id の体を量子化して比べる。
 * 調べるのは、その年に効いている錨が確定済みと違う系列と、その年に存在し始める直轄領の頂点だけ（ほかの組は確定済みの
 * まま）。直轄領が `from` より前から存在し始めるなら、その年から調べる。
 *
 * 2 つの錨の組で座標の違う頂点の id は、年に依らないので 1 度だけ求めて覚える（切れ目の多くは遠くの地物の
 * 改名で、錨の組はほとんど変わらない）。確定済みにも同じ食い違いがあるかは年で変わるので、年ごとに見る
 * （B131 の審査 3。組ごと覚えて飛ばすと、前からの食い違いが終わった後の年の新しい食い違いを見落とす）。
 * 最初の 1 件で止める。`subjectId` は利用者が編集した地物（文はこの地物の名前で言う）。
 *
 * 見るのは、書き換えた系列と、その系列の錨と頂点 id を 1 つでも共有する系列だけ（B131 の GPT の審査 2）。
 * 食い違いは同じ id の体どうしでしか起きないので、ほかの系列は結果に響かない。年もこの系列たちの境目だけを
 * 見る（ほかの系列の境目では、この系列たちの効いている錨は変わらない）。全部の系列を全部の境目で引くと、
 * 関係の無い錨の数に対して二乗で増える。
 */
export function vertexDivergencesIntroduced(
  committed: DomainRoot,
  result: DomainRoot,
  from: TimePoint,
  subjectId: FeatureId,
): readonly VertexDivergence[] {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  // 編集で存在し始める直轄領と、上位領域と一緒に終わったままだった地物は、錨が書き換わらなくても比べの相手にし、存在し始める年から調べる（B410）。
  const gained = existenceGained(committed, result);
  const relevant = historiesSharingVertices(committed, result, gained);
  if (relevant.result.length === 0) return [];
  let start = from;
  for (const intervals of gained.values()) {
    for (const iv of intervals) if (compareTime(iv.start, start, calendar) < 0) start = iv.start;
  }
  const gainsAt = (ownerId: FeatureId, at: TimePoint): boolean =>
    gained.get(ownerId)?.some((iv) => isWithin(at, iv.start, iv.end, calendar)) ?? false;
  // 直轄領の錨が変わらなくても、上位領域が集約地物になる年から頂点が断面に出る（B410）。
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
  // 編集の効く年 `from` は、前へずらしても必ず見る（境目でなくても、その年から効く錨が変わる）。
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
        // その年に存在する持ち主どうしだけを比較する（開くときの検査と同じ範囲。`existence.ts` の決まり 5）。存在する
        // 持ち主の一覧は、頂点が異なる組が見つかった年にだけ作成する（通常の編集や記録上の食い違いがない年には
        // 作成しない）。
        existingResultOwners ??= existingOwnersOf(result);
        if (!existingResultOwners.has(current.ownerId) || !existingResultOwners.has(peer.ownerId)) continue;
        existingCommittedOwners ??= existingOwnersOf(committed);
        for (const id of ids) {
          if (divergesAt(relevant.committed, at, id, existingCommittedOwners)) continue;
          const shown = (f: Feature | undefined): Feature | undefined => f && (displayedFeatureAt(result, at, f.id) ?? f);
          const part = shown(citingFeature(mine, id));
          const peerFeature = shown(citingFeature(other, id));
          const subject = featureByIdAt(result, at, subjectId);
          // 名前の無い地物は空でなく id で呼ぶ（仮決定 74。その年に居る地物の呼び方）。
          const subjectName =
            subject !== undefined
              ? featureDisplayName(subject)
              : part !== undefined
                ? featureDisplayName(part)
                : idToString(subjectId);
          // 「下位領域」と呼ぶのは、頂点を引いている地物が編集した地物の子孫で、相手が編集した
          // 地物自身でないときだけ（B419）。相手が編集した地物自身の組（例: 同じ上位領域の直轄領と
          // 食い違う形）では、頂点を引いている地物を相手として言い、編集した地物自身を相手にしない。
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
