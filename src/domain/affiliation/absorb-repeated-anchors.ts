// 存続期間の編集と所属変更の後、すぐ前と中身が同じになった歴史の錨を消す。利用者が作ったものでも、
// 編集の前からあるものでも消す。
//
// 例: 1000 年に国 P を描き、1200 年に P の中へ州 C を描くと、P に 1200 年の歴史の錨ができる。
// C の開始年を 1300 年に動かすと、P の 1200 年の記録は 1000 年と同じ 1 枚の面に戻るので消え、
// 残るのは 1000 年と 1300 年の 2 つ。
//
// 次は消さない。
//
// - 編集の前からすぐ前と同じ中身で、その編集で中身が変わっていないもの（［この年に歴史の錨を
//   作成］の直後など）。
// - 存在する期間の始まりと、途切れた後の始まり。
//
// すぐ前の歴史の錨に、次の始まりと同じ年の終わりが書いてあっても、途切れとは数えない。終わりのある
// 国の中に州を描くと、アプリがその終わりを書くので、利用者が書いたものと見分けられない。

import { normalizeSeries, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { FEATURE_KIND, referencedVertexIds, type Feature } from '../feature';
import { idToString, type AnchorId, type FeatureId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, isWithin, normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { joinableAnchors } from '../hierarchy/existence';
import type { TimeInterval } from './series-intervals';
import { getVertex, type VertexStore } from '../vertex';

/** プロパティを名前順に並べ直した写し。`JSON.stringify` の結果が並び順によらなくなる。 */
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

/** 地物を、プロパティの並びによらない形にする。中身を比べるキーに使う。 */
export function canonicalFeature(feature: Feature): unknown {
  return canonical(feature);
}

/** 記録の中身のキー。輪の id と始まりの点によらず、頂点は id と座標で比べる。 */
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

/** 歴史の錨の中身のキー。載る地物の全部と、頂点の座標を含む。並びにはよらない。 */
export function anchorRecordKey(entry: AnchorEntry): string {
  return JSON.stringify(
    [...entry.anchor.snapshot.features]
      .sort((a, b) => (idToString(a.id) < idToString(b.id) ? -1 : idToString(a.id) > idToString(b.id) ? 1 : 0))
      .map((f) => recordKey(f, entry.anchor.snapshot.vertices)),
  );
}

/** 歴史の錨に載る `ownerId` の記録のキー（無ければ undefined）。 */
function ownerKeyOf(entry: AnchorEntry, ownerId: FeatureId): string | undefined {
  const self = entry.anchor.snapshot.features.find((f) => f.id === ownerId);
  return self === undefined ? undefined : recordKey(self, entry.anchor.snapshot.vertices);
}

/** `entry` が、すぐ前の錨 `prev` から途切れずに始まるか。 */
function follows(prev: AnchorEntry, entry: AnchorEntry, calendar: Calendar): boolean {
  return prev.end === null || compare(prev.end, entry.start, calendar) === 0;
}

/** 編集の前の歴史の錨の、中身のキーと、途切れずに続くすぐ前と同じ中身だったか。 */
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
 * `ownerId` の系列で、直前と途切れずに続き、内容が同じ歴史の錨を消して、直前のものにつなぐ。
 * 終了年も引き継ぐので、存在する年は変わらない。`before` は編集前の系列で、無ければすべてこの編集で
 * 作成したとみなす。`joinable` が偽を返すものはつながない。
 */
export function absorbRepeatedAnchors(
  series: AnchorSeries,
  ownerId: FeatureId,
  calendar: Calendar,
  before: AnchorSeries | undefined,
  onlyWithin?: TimeInterval,
  joinable?: (older: AnchorEntry, entry: AnchorEntry) => boolean,
): AnchorSeries {
  if (series.entries.length < 2) return series;
  const was = anchorsBefore(before, ownerId, calendar);
  const out: AnchorEntry[] = [];
  let prevKey: string | undefined;
  series.entries.forEach((entry) => {
    const key = ownerKeyOf(entry, ownerId);
    const prev = out[out.length - 1];
    const own = was.get(entry.anchor.id);
    const untouchedRepeat = own !== undefined && own.repeated && own.key === key;
    // 錨編集では、選んだ錨の期間の外にある錨を前の錨に吸収しない。
    const mayAbsorb = onlyWithin === undefined || isWithin(entry.start, onlyWithin.start, onlyWithin.end, calendar);
    if (mayAbsorb && prev !== undefined && key !== undefined && key === prevKey && follows(prev, entry, calendar) && !untouchedRepeat &&
        joinable?.(prev, entry) !== false) {
      out[out.length - 1] = { anchor: prev.anchor, start: prev.start, end: entry.end };
      return;
    }
    out.push(entry);
    prevKey = key;
  });
  return out.length === series.entries.length ? series : normalizeSeries(out, calendar);
}

/**
 * 編集で書き換わった地物（系列の参照が違うもの）に {@link absorbRepeatedAnchors} を適用する。
 * 上位領域と一緒に終わったままの年に始まる歴史の錨は、内容が同じでも残す
 * （{@link joinableAnchors}）。
 */
export function absorbRepeatedAnchorsAfterEdit(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
  onlyWithin?: TimeInterval,
): readonly FeatureHistory[] {
  const seriesBefore = new Map(before.map((h) => [h.featureId, h.series]));
  const joinable = joinableAnchors(after, calendar);
  return after.map((h) => {
    const was = seriesBefore.get(h.featureId);
    if (was === h.series) return h;
    const series = absorbRepeatedAnchors(h.series, h.featureId, calendar, was, onlyWithin, joinable);
    return series === h.series ? h : { featureId: h.featureId, series };
  });
}

/**
 * この確定で増えた歴史の錨のうち、途切れずに続くすぐ前と同じ中身のものを消す。
 * 前からある年のもの、編集した年 `at` のもの、この確定でできた地物のものは消さない（直轄領は、
 * 国と同じ年に歴史の錨を持つ）。
 *
 * 隣の頂点が動く年や番号の替わる年で分けた後、その頂点が結局入らないと、同じ中身の歴史の錨が
 * 残るため。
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
