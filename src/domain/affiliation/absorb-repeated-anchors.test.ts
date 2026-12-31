// すぐ前と中身が同じになった歴史の錨を消す処理（`absorb-repeated-anchors.ts`）の、内容の比較。点情報・線情報は頂点の
// id だけを持つので、座標を比較しないと、後の年に動かした位置が、前の年の位置に上書きされて消える。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, type AnchorSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createLeafFeature, createLineFeature, createPointFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, timePointYearMonthDay } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { absorbAddedAnchors, absorbRepeatedAnchors } from './absorb-repeated-anchors';
import type { TimeInterval } from './series-intervals';

const calendar = getCalendar('gregorian');
const ID = asFeatureId('f');
const A = asVertexId('a');
const B = asVertexId('b');
const COLOR = createColorInfo(false, '#111111', '#222222', '#333333');
const ATTRIBUTES = createBasicAttributes('地物', 0, 9999);

const entry = (year: number, feature: Feature, lon: number) =>
  createAnchorEntry(
    createAnchor(
      asAnchorId(`f-${String(year)}`),
      createAnchorSnapshot([feature], createVertexStore([createVertex(A, { lon, lat: 0 }), createVertex(B, { lon: 2, lat: 1 })])),
    ),
    timePointYear(year),
    null,
  );

describe('absorbRepeatedAnchors: 中身の比べ', () => {
  it.each([
    ['点情報', createPointFeature(ID, ATTRIBUTES, pointLineColorOf(COLOR), A)],
    ['線情報', createLineFeature(ID, ATTRIBUTES, pointLineColorOf(COLOR), [A, B])],
  ])('%sは、頂点の座標が違う歴史の錨を残し、座標も同じ錨だけを消す', (_label, feature) => {
    const series: AnchorSeries = { entries: [entry(1000, feature, 0), entry(1500, feature, 0), entry(1800, feature, 5)] };
    const years = absorbRepeatedAnchors(series, ID, calendar, undefined).entries.map((e) => e.start.year);
    expect(years).toEqual([1000, 1800]);
  });
});

/** 四角 1 枚の面。`from` は輪の始まりの角、`circling` は世界を一周する輪郭の向き。 */
const CORNERS = ['a', 'b', 'c', 'd'].map((id, i) => createVertex(asVertexId(id), { lon: i * 10, lat: i % 2 }));
const face = (from = 0, circling?: 'north' | 'south'): Feature => {
  const ids = CORNERS.map((v) => v.id);
  return createLeafFeature(ID, ATTRIBUTES, COLOR, createShape([
    createTerritoryRing(asRingId(`r-${String(from)}`), [...ids.slice(from), ...ids.slice(0, from)], undefined, circling),
  ]));
};
const at = (year: number, feature: Feature | null, end?: number, id = `f-${String(year)}`) =>
  createAnchorEntry(
    createAnchor(asAnchorId(id), createAnchorSnapshot(feature === null ? [] : [feature], createVertexStore(feature === null ? [] : CORNERS))),
    timePointYear(year),
    end === undefined ? null : timePointYear(end),
  );
const yearsAfter = (entries: AnchorSeries['entries'], before?: AnchorSeries['entries'], within?: TimeInterval) =>
  absorbRepeatedAnchors({ entries }, ID, calendar, before === undefined ? undefined : { entries: before }, within)
    .entries.map((e) => e.start.year);

describe('absorbRepeatedAnchors: 面の中身の比べ', () => {
  it('輪の始まりの角と欄の並びだけが違う歴史の錨は、同じ中身として消す', () => {
    const { id, ...rest } = face();
    expect(yearsAfter([at(1000, face()), at(1200, face(2)), at(1400, { ...rest, id })])).toEqual([1000]);
  });

  it('世界を一周する輪郭の、土地の側が逆の歴史の錨は残す', () => {
    expect(yearsAfter([at(1000, face(0, 'north')), at(1200, face(0, 'south'))])).toEqual([1000, 1200]);
  });

  it('頂点の緯度だけが違う歴史の錨は残す', () => {
    const moved = createAnchorEntry(
      createAnchor(asAnchorId('moved'), createAnchorSnapshot([face()], createVertexStore(
        CORNERS.map((v, i) => (i === 0 ? createVertex(v.id, { lon: v.coordinate.lon, lat: 5 }) : v)),
      ))),
      timePointYear(1200),
      null,
    );
    expect(yearsAfter([at(1000, face()), moved])).toEqual([1000, 1200]);
  });
});

describe('absorbRepeatedAnchors: 消す歴史の錨の範囲', () => {
  it('編集の前は途切れていた 2 つの歴史の錨が、編集で同じ中身のまま続けば 1 つにする', () => {
    const later = at(1200, face());
    expect(yearsAfter([at(1000, face()), later], [at(1000, face(), 1100), later])).toEqual([1000]);
  });

  it('期間を渡すと、その期間の中で始まる歴史の錨だけを消す', () => {
    const entries = [at(1000, face()), at(1200, face()), at(1400, face())];
    expect(yearsAfter(entries, undefined, { start: timePointYear(1000), end: timePointYear(1400) })).toEqual([1000, 1400]);
  });

  it('この地物の記録の無い歴史の錨は、続いていてもまとめない', () => {
    expect(yearsAfter([at(1000, face()), at(1200, null), at(1400, null)])).toEqual([1000, 1200, 1400]);
  });
});

describe('absorbAddedAnchors: この確定で増えた錨だけを消す', () => {
  const years = (before: AnchorSeries, after: AnchorSeries) =>
    absorbAddedAnchors([{ featureId: ID, series: before }], [{ featureId: ID, series: after }], timePointYear(1000), calendar)[0]!
      .series.entries.map((e) => [e.start.year, e.end?.year ?? null]);

  it('前からある年と編集した年の錨は、すぐ前と同じ中身でも残す', () => {
    const before = { entries: [at(500, face()), at(1200, face())] };
    const after = { entries: [at(500, face()), at(1000, face()), at(1100, face()), at(1200, face()), at(1300, face(), 1500)] };
    expect(years(before, after)).toEqual([[500, null], [1000, null], [1200, 1500]]);
  });

  it('同じ日を月日まで書いた年でも、前からある年と編集した年の錨は残す', () => {
    const before = { entries: [at(500, face()), at(1200, face())] };
    const dated = (year: number) => timePointYearMonthDay(year, 1, 1);
    const after = { entries: [at(500, face()), { ...at(1100, face()), start: dated(1100) }, { ...at(1200, face()), start: dated(1200) }] };
    const kept = absorbAddedAnchors([{ featureId: ID, series: before }], [{ featureId: ID, series: after }], timePointYear(1100), calendar);
    expect(kept[0]!.series.entries.map((e) => e.start)).toEqual([timePointYear(500), dated(1100), dated(1200)]);
  });

  it('この確定で生まれた地物の錨は残す', () => {
    const born = [{ featureId: ID, series: { entries: [at(1000, face()), at(1500, face())] } }];
    expect(absorbAddedAnchors([], born, timePointYear(1000), calendar)).toBe(born);
  });

  it('途切れの後の錨と、中身の違う錨は残す。変わっていない記録は同じ物を返す', () => {
    const before = { entries: [at(500, face())] };
    const after = { entries: [at(500, face(), 700), at(800, face()), at(900, null)] };
    expect(years(before, after)).toEqual([[500, 700], [800, null], [900, null]]);
    const histories = [{ featureId: ID, series: before }];
    expect(absorbAddedAnchors(histories, histories, timePointYear(1000), calendar)).toBe(histories);
  });
});
