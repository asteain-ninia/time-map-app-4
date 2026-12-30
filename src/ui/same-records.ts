// 編集の前後の記録が同じかの判定。何も変わらない編集を、元に戻すの 1 回として積まないために使う（教訓 5.24）。
// 存続期間の編集のチェック（`consistency-interval-binding.ts`）と、重なりを解決した後の確定
// （`useConflictHandlers.ts`）が共通でこの関数を通る。

import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { effectiveEnd, endMarked, endsWithChildren, resolveAt, type AnchorEnd, type AnchorEntry } from '../domain/anchor-series';
import { changedAnchorEntries } from '../domain/editing/changed-anchor-entries';
import { FEATURE_KIND, withLeafShape, type Feature, type LeafFeature } from '../domain/feature';
import { asRingId, type RingId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/index';
import { projectsEqual } from '../domain/persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing, RING_KIND, type Shape } from '../domain/ring';
import { sameRecordedShape } from '../domain/shape-record';
import { normalize } from '../domain/time/normalized';
import { getVertex, type VertexStore } from '../domain/vertex';
import { calendar, type DomainRoot } from './consistency-context';

/**
 * 編集の前後の記録が同じか。編集が触らなかった歴史と歴史の錨は同じ参照のまま返るので、参照の違うものだけを中身で比べ、
 * 1 つでも違えばそこで終える。次の違いは「変わった」と数えない（どれも画面に出ない。画面に出るのは年と中身）。
 * - **歴史の錨の id**: 消した・動かした歴史の錨と同じ年に作り直された歴史の錨は、中身が同じでも id が違うことがある。
 * - **輪の id・並び・始まりの頂点・回る向き**: 形を組み直した面は、同じ形へ戻っても輪の id や並びが違うことがある。頂点の id と
 *   つながり方・穴の入れ子は比べる。
 *
 * `endsAsRead` なら、終わりを実際に効く終わりで比べる（開始年の移動と歴史の錨の削除）。どちらも 1 つ前の歴史の錨の終わりを
 * 書き直すので、次の歴史の錨の始まりと同じ年を終わりに書いてあるかどうかだけが変わることがある。ほかの編集では、
 * 書かれたとおりに比べる（終わりの編集では、その書き方そのものが編集の対象）。
 */
export function sameRecords(before: DomainRoot, after: DomainRoot, endsAsRead: boolean): boolean {
  if (before === after) return true;
  if (before.histories.length !== after.histories.length) return false;
  if (!projectsEqual({ ...before, histories: [] }, { ...after, histories: [] })) return false;
  return before.histories.every((a, i) => {
    const b = after.histories[i]!;
    if (a === b) return true;
    const [was, now] = [a.series.entries, b.series.entries];
    if (a.featureId !== b.featureId || was.length !== now.length) return false;
    return was.every((entry, k) => {
      if (entry === now[k] && !endsAsRead) return true;
      const only = (history: FeatureHistory): DomainRoot => ({
        ...before,
        histories: [{ featureId: a.featureId, series: { entries: [comparable(history.series.entries, k, entry, endsAsRead)] } }],
      });
      return projectsEqual(only(a), only(b));
    });
  });
}

/**
 * 書き換わった歴史の錨のどの年でも、地物の中身・座標・存続期間が編集の前と同じか。{@link sameRecords} と違い、
 * 歴史の錨が増えただけの確定と、頂点の番号だけが替わった確定も同じとみなす。
 */
export function sameShapes(before: DomainRoot, after: DomainRoot): boolean {
  if (before.histories.length !== after.histories.length) return false;
  return changedAnchorEntries(before, after).every(({ entry, history, priorHistory }) => {
    const found = priorHistory === undefined ? undefined : resolveAt(priorHistory.series, entry.start, calendar);
    if (priorHistory === undefined || found?.kind !== 'present') return false;
    const [was, now] = [found.entry.anchor.snapshot, entry.anchor.snapshot];
    const endOf = (entries: readonly AnchorEntry[], at: AnchorEntry): number | null => {
      const end = effectiveEnd(entries, entries.indexOf(at), calendar);
      return end === null ? null : normalize(end, calendar);
    };
    const { entries } = history.series;
    const next = entries[entries.indexOf(entry) + 1];
    const end = endOf(entries, entry);
    const continues = next !== undefined && end === normalize(next.start, calendar);
    return (continues || end === endOf(priorHistory.series.entries, found.entry)) &&
      was.features.length === now.features.length &&
      now.features.every((feature) => {
        const old = was.features.find((f) => f.id === feature.id);
        if (old?.kind !== FEATURE_KIND.Leaf || feature.kind !== FEATURE_KIND.Leaf) return JSON.stringify(old) === JSON.stringify(feature);
        return JSON.stringify({ ...old, shape: null }) === JSON.stringify({ ...feature, shape: null }) &&
          sameLeafCoordinates(old, was.vertices, feature, now.vertices);
      });
  });
}

/** `entries` の `k` 番目を比べるための形にする。歴史の錨の id は `named` のものにする。 */
function comparable(entries: readonly AnchorEntry[], k: number, named: AnchorEntry, endsAsRead: boolean): AnchorEntry {
  const entry = entries[k]!;
  const { features, vertices } = entry.anchor.snapshot;
  return {
    ...entry,
    end: endsAsRead ? readEnd(entries, k) : entry.end,
    anchor: createAnchor(named.anchor.id, createAnchorSnapshot(features.map(comparableFeature), vertices)),
  };
}

/** 実際に効く終わり（下位領域ごと終わる印は残す）。 */
function readEnd(entries: readonly AnchorEntry[], k: number): AnchorEnd | null {
  const end = effectiveEnd(entries, k, calendar);
  return end && endMarked(end, endsWithChildren(entries[k]!.end));
}

/** 2 つの面の形が同じか（輪の id・並び・始まりの頂点・回る向きは見ない。{@link sameRecords} と同じ見方）。 */
export function sameLeafShape(a: LeafFeature, aStore: VertexStore, b: LeafFeature, bStore: VertexStore): boolean {
  return sameRecordedShape(
    withLeafShape(a, comparableShape(a.shape)), aStore, withLeafShape(b, comparableShape(b.shape)), bStore,
  );
}

/**
 * 2つの面の輪郭が座標と入れ子まで同じか。重なりの解決では同じ点に頂点を新しく採番することがあるので、移動の
 * 結果の通知にはこちらも使う。頂点の数・並び・輪の種類・世界を一周する輪の内側の極・親の輪は照合し、近似面積では
 * 同じと判定しない。体が引けない形は同じと断定しない。
 */
export function sameLeafCoordinates(a: LeafFeature, aStore: VertexStore, b: LeafFeature, bStore: VertexStore): boolean {
  const key = (leaf: LeafFeature, store: VertexStore): string | undefined => {
    const cycles = new Map<RingId, string>();
    for (const ring of leaf.shape.rings) {
      const points: string[] = [];
      for (const id of ring.vertexIds) {
        const coordinate = getVertex(store, id)?.coordinate;
        if (coordinate === undefined) return undefined;
        points.push(JSON.stringify([coordinate.lon, coordinate.lat]));
      }
      cycles.set(ring.id, JSON.stringify(comparableCycle(points)));
    }
    const keys: string[] = [];
    for (const ring of leaf.shape.rings) {
      const parent = ring.parentRingId === undefined ? null : cycles.get(ring.parentRingId);
      if (parent === undefined) return undefined;
      keys.push(JSON.stringify([ring.kind, ring.circlingSide ?? null, cycles.get(ring.id), parent]));
    }
    return JSON.stringify(keys.sort());
  };
  const was = key(a, aStore);
  return was !== undefined && was === key(b, bStore);
}

function comparableFeature(feature: Feature): Feature {
  return feature.kind === FEATURE_KIND.Leaf ? withLeafShape(feature, comparableShape(feature.shape)) : feature;
}

/** 輪の id を頂点の並びから付け直し、その順に並べた形。親の輪も同じ付け直しで指す。 */
function comparableShape(shape: Shape): Shape {
  const cycles = new Map(shape.rings.map((ring) => [ring.id, comparableCycle(ring.vertexIds)]));
  const idOf = (id: RingId): RingId => {
    const cycle = cycles.get(id);
    return cycle === undefined ? id : asRingId(cycle.join(' '));
  };
  return createShape(
    shape.rings
      .map((ring) => {
        const cycle = cycles.get(ring.id)!;
        return ring.kind === RING_KIND.Hole
          ? createHoleRing(idOf(ring.id), cycle, idOf(ring.parentRingId), ring.circlingSide)
          : createTerritoryRing(idOf(ring.id), cycle, ring.parentRingId === undefined ? undefined : idOf(ring.parentRingId), ring.circlingSide);
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  );
}

/** 輪の頂点を、id がいちばん小さい頂点から、隣の id が小さい方へ回る並びにする。 */
export function comparableCycle<T extends string>(ids: readonly T[]): readonly T[] {
  const n = ids.length;
  if (n === 0) return ids;
  const start = ids.reduce((best, id, i) => (id < ids[best]! ? i : best), 0);
  const step = ids[(start + 1) % n]! <= ids[(start + n - 1) % n]! ? 1 : n - 1;
  return ids.map((_, i) => ids[(start + i * step) % n]!);
}
