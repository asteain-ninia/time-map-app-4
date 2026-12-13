// すぐ前と中身が同じになった歴史の錨を消す部品（`absorb-repeated-anchors.ts`）の、中身の比べ。点情報・線情報は頂点の id だけを
// 持つので、座標を比べないと、後の年に動かした位置が、前の年の位置に上書きされて消える。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, type AnchorSeries } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLineFeature, createPointFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asVertexId } from '../ids';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { absorbRepeatedAnchors } from './absorb-repeated-anchors';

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
    ['点情報', createPointFeature(ID, ATTRIBUTES, COLOR, A)],
    ['線情報', createLineFeature(ID, ATTRIBUTES, COLOR, [A, B])],
  ])('%sは、頂点の座標が違う歴史の錨を残し、座標も同じ錨だけを消す', (_label, feature) => {
    const series: AnchorSeries = { entries: [entry(1000, feature, 0), entry(1500, feature, 0), entry(1800, feature, 5)] };
    const years = absorbRepeatedAnchors(series, ID, calendar, undefined).entries.map((e) => e.start.year);
    expect(years).toEqual([1000, 1800]);
  });
});
