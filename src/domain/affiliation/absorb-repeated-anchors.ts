// 存続期間の編集と所属変更の後、すぐ前と中身が同じになった歴史の錨を消す（原則 1「アプリは歴史の錨を増やさない」。所有者の答え
// 2026-12-13、仮決定 64）。利用者が置いた歴史の錨でも、編集の前からあった歴史の錨でも、中身が同じになれば消す。
//
// 例: 1000 年に国 P を描き、1200 年に P の中へ州 C を描くと、P に 1200 年の歴史の錨ができる。C の開始年を 1300 年に
// 動かすと、P の 1200 年の記録は 1000 年と同じ 1 枚の面に戻るので消え、P の歴史の錨は 1000・1300 年の 2 本になる。
//
// 消さないもの:
//   - その編集で中身が変わっておらず、編集の前からすぐ前と同じ中身だった歴史の錨（［この年に歴史の錨を作成］を押した直後の錨など。
//     編集の影響を受けていない年の記録）。
//   - 存続期間の端: 始まりの錨、途切れの後の錨。その終わりの年から地物が居なくなる錨は、消すときに前の錨が終わりを
//     引き継ぐので端とは数えない（終わりのある国で州の開始年を動かして戻す往復で、同じ中身の錨が残っていた）。
//
// すぐ前の錨に「次の錨の始まりと同じ年」の明示の終わりがあっても、端とは数えない。終わりのある国の中に州を描くと、
// アプリがその終わりを打つ（錨の挿入が、割った前の錨を縮める）ので、利用者が打ったものと記録から見分けられない。

import { normalizeSeries, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { FEATURE_KIND, isDirectDomainLeaf, referencedVertexIds, type Feature } from '../feature';
import { idToString, type AnchorId, type FeatureId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, isWithin, normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { endingChildrenIntervals, existenceIndexOf, existenceIntervals, hasEndWithChildren } from '../hierarchy/existence';
import { subtractIntervals, type TimeInterval } from './series-intervals';
import { getVertex, type VertexStore } from '../vertex';

/**
 * 値の中のオブジェクトのプロパティを名前順に並べ直したコピーを返す（`JSON.stringify` の結果がプロパティの
 * 並びに依存しなくなる）。
 */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/** 地物を、欄の並びに依らない形にする（中身の比べの鍵の材料）。 */
export function canonicalFeature(feature: Feature): unknown {
  return canonical(feature);
}

/** 記録の中身の鍵（輪の id と、輪の始まりの点に依らない。頂点は id と座標で見る）。 */
function recordKey(feature: Feature, store: VertexStore): string {
  const pointOf = (id: VertexId): string => {
    const c = getVertex(store, id)?.coordinate;
    return `${idToString(id)}@${String(c?.lon)},${String(c?.lat)}`;
  };
  if (feature.kind === FEATURE_KIND.Leaf) {
    const ringIndex = new Map(feature.shape.rings.map((r, i) => [r.id, i]));
    const rings = feature.shape.rings.map((r) => {
      const points = r.vertexIds.map(pointOf);
      let start = 0;
      points.forEach((p, i) => {
        if (p < points[start]!) start = i;
      });
      return {
        kind: r.kind,
        circlingSide: r.circlingSide ?? null,
        parent: r.parentRingId === undefined ? null : (ringIndex.get(r.parentRingId) ?? null),
        points: [...points.slice(start), ...points.slice(0, start)],
      };
    });
    return JSON.stringify(canonical({ ...feature, shape: rings }));
  }
  // 点情報と線情報は頂点の id だけを持つので、動かした年を見分けられるように座標も入れる。
  return JSON.stringify([canonicalFeature(feature), referencedVertexIds(feature).map(pointOf)]);
}

/** 錨 1 本の中身の鍵（載る地物全部。頂点の座標まで見る。欄・一覧の並びには依らない）。 */
export function anchorRecordKey(entry: AnchorEntry): string {
  return JSON.stringify(
    [...entry.anchor.snapshot.features]
      .sort((a, b) => (idToString(a.id) < idToString(b.id) ? -1 : idToString(a.id) > idToString(b.id) ? 1 : 0))
      .map((f) => recordKey(f, entry.anchor.snapshot.vertices)),
  );
}

/** 錨に載る `ownerId` の記録の鍵（載っていなければ undefined）。 */
function ownerKeyOf(entry: AnchorEntry, ownerId: FeatureId): string | undefined {
  const self = entry.anchor.snapshot.features.find((f) => f.id === ownerId);
  return self === undefined ? undefined : recordKey(self, entry.anchor.snapshot.vertices);
}

/** `entry` が、すぐ前の錨 `prev` から途切れずに始まるか。 */
function follows(prev: AnchorEntry, entry: AnchorEntry, calendar: Calendar): boolean {
  return prev.end === null || compare(prev.end, entry.start, calendar) === 0;
}

/** 編集の前の錨 1 本: 中身の鍵と、途切れずに続くすぐ前の錨と同じ中身だったか。 */
interface AnchorBefore {
  readonly key: string | undefined;
  readonly repeated: boolean;
}

function anchorsBefore(series: AnchorSeries | undefined, ownerId: FeatureId, calendar: Calendar): ReadonlyMap<AnchorId, AnchorBefore> {
  const out = new Map<AnchorId, AnchorBefore>();
  let prev: { readonly entry: AnchorEntry; readonly key: string | undefined } | undefined;
  for (const entry of series?.entries ?? []) {
    const key = ownerKeyOf(entry, ownerId);
    out.set(entry.anchor.id, { key, repeated: prev !== undefined && prev.key === key && follows(prev.entry, entry, calendar) });
    prev = { entry, key };
  }
  return out;
}

/**
 * `ownerId` の系列 `series` で、直前の連続する歴史の錨と同じ内容になった錨を削除し、直前の錨に統合する（先頭の
 * 注記）。直前の錨は削除した錨の終わりを引き継ぐため、地物が存在する年は変わらない。`before` は編集前のこの地物の系列
 * （無ければ、すべてをこの編集が作成した錨とみなす）。`keepsExistence` が偽を返す統合は
 * しない（つないだ錨 `merged`・つなぐ錨 `entry`・つないだ系列を作る関数を渡す）。純粋関数。
 */
export function absorbRepeatedAnchors(
  series: AnchorSeries,
  ownerId: FeatureId,
  calendar: Calendar,
  before: AnchorSeries | undefined,
  onlyWithin?: TimeInterval,
  keepsExistence?: (merged: AnchorEntry, entry: AnchorEntry, seriesOf: () => AnchorSeries) => boolean,
): AnchorSeries {
  if (series.entries.length < 2) return series;
  const was = anchorsBefore(before, ownerId, calendar);
  const out: AnchorEntry[] = [];
  let prevKey: string | undefined;
  series.entries.forEach((entry, i) => {
    const key = ownerKeyOf(entry, ownerId);
    const prev = out[out.length - 1];
    const own = was.get(entry.anchor.id);
    const untouchedRepeat = own !== undefined && own.repeated && own.key === key;
    // B700: 錨編集では、選んだ錨の期間の外にある錨を前の錨に吸収しない。
    const mayAbsorb = onlyWithin === undefined || isWithin(entry.start, onlyWithin.start, onlyWithin.end, calendar);
    if (mayAbsorb && prev !== undefined && key !== undefined && key === prevKey && follows(prev, entry, calendar) && !untouchedRepeat) {
      const merged = { anchor: prev.anchor, start: prev.start, end: entry.end };
      const seriesOf = (): AnchorSeries => ({ entries: [...out.slice(0, -1), merged, ...series.entries.slice(i + 1)] });
      if (keepsExistence === undefined || keepsExistence(merged, entry, seriesOf)) {
        out[out.length - 1] = merged;
        return;
      }
    }
    out.push(entry);
    prevKey = key;
  });
  return out.length === series.entries.length ? series : normalizeSeries(out, calendar);
}

/**
 * 編集の前 `before` と後 `after` で書き換わった地物（系列の参照が違う地物）に {@link absorbRepeatedAnchors} を当てる。
 *
 * 下位領域ごと終わった上位領域の下では、終わりより新しい歴史の錨は、中身が同じでも「その年から居る」という記録になる
 * （`hierarchy/existence.ts` の決まり 6）。まとめると居なくなる錨は残す。
 */
export function absorbRepeatedAnchorsAfterEdit(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
  onlyWithin?: TimeInterval,
): readonly FeatureHistory[] {
  const seriesBefore = new Map(before.map((h) => [h.featureId, h.series]));
  const index = hasEndWithChildren(after) ? existenceIndexOf(after, calendar) : undefined;
  const lifeOf = (histories: readonly FeatureHistory[], id: FeatureId): readonly TimeInterval[] =>
    existenceIntervals(existenceIndexOf(histories, calendar), id);
  return after.map((h) => {
    const was = seriesBefore.get(h.featureId);
    if (was === h.series) return h;
    const keepsExistence = index === undefined ? undefined : (merged: AnchorEntry, entry: AnchorEntry, seriesOf: () => AnchorSeries): boolean => {
      // つないで替わるのは、前の錨の途中で上位領域が下位領域ごと終わり、つなぐ錨の始まりより後まで戻らないときだけ。
      const [own, ...others] = entry.anchor.snapshot.features;
      if (own !== undefined && others.length + merged.anchor.snapshot.features.length === 1) {
        const parentId = own.parentId;
        const ends = parentId !== undefined && endingChildrenIntervals(index, parentId).some(({ start, end }) =>
          compare(start, merged.start, calendar) > 0 && compare(start, entry.start, calendar) <= 0 &&
          (end === null || compare(end, entry.start, calendar) > 0));
        if (!ends) return true;
        // 記録があれば居る地物は、この錨の年から居なくなる。ほかの地物は、存在を読み直して比べる。
        if (own.kind !== FEATURE_KIND.Aggregate && !isDirectDomainLeaf(own)) return false;
      }
      const joined = after.map((other) => (other === h ? { ...h, series: seriesOf() } : other));
      return subtractIntervals(lifeOf(after, h.featureId), lifeOf(joined, h.featureId), calendar).length === 0;
    };
    const series = absorbRepeatedAnchors(h.series, h.featureId, calendar, was, onlyWithin, keepsExistence);
    return series === h.series ? h : { featureId: h.featureId, series };
  });
}

/**
 * この確定で増えた歴史の錨のうち、途切れずに続くすぐ前の錨と同じ中身のものを消す。前からある年の錨と、編集した年 `at` の錨は
 * 消さない。この確定で生まれた地物の錨も消さない（直轄領は、国の歴史の錨と同じ年に錨を持つ）。隣の頂点が動く年や番号の替わる年で分けた後に、分けた理由の頂点が入らないと、同じ中身の錨が残る。
 */
export function absorbAddedAnchors(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const seriesBefore = new Map(before.map((h) => [h.featureId, h.series]));
  let absorbed = false;
  const next = after.map((h) => {
    const was = seriesBefore.get(h.featureId);
    if (was === undefined || was === h.series) return h;
    const known = new Set([at, ...was.entries.map(({ start }) => start)].map((t) => normalize(t, calendar)));
    const entries: AnchorEntry[] = [];
    for (const entry of h.series.entries) {
      const prev = entries.at(-1);
      if (prev !== undefined && !known.has(normalize(entry.start, calendar)) && follows(prev, entry, calendar) &&
          anchorRecordKey(prev) === anchorRecordKey(entry)) entries[entries.length - 1] = { ...prev, end: entry.end };
      else entries.push(entry);
    }
    if (entries.length === h.series.entries.length) return h;
    absorbed = true;
    return { featureId: h.featureId, series: { entries } };
  });
  return absorbed ? next : after;
}
