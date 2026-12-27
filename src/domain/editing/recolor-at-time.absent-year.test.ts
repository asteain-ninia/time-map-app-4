// 色の書き込み（`recolor-at-time.ts`）は、その年に地物が載っていなければ何も書かない（B412）。地物が存在しない年に
// 空の歴史の錨を追加しないことを、まとめ書きと 1 件ずつの両方の入口で確かめる。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, type ColorInfo } from '../attributes';
import { createLeafFeature, referencedVertexIds, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { rewriteFeatureColorAtTime, rewriteFeatureColorsAtTime } from './recolor-at-time';

const calendar = getCalendar('gregorian');

function color(fill: string): ColorInfo {
  return createColorInfo(true, fill, fill, '#0d0d0d');
}

function leaf(id: string): Feature {
  const vids = [0, 1, 2].map((k) => asVertexId(`${id}-v${String(k)}`));
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    color('#90caf9'),
    createShape([createTerritoryRing(asRingId(`${id}-r`), vids)]),
  );
}

function verticesOf(features: readonly Feature[]): ReturnType<typeof createVertexStore> {
  return createVertexStore(
    [...new Set(features.flatMap((f) => referencedVertexIds(f)))].map((v, i) =>
      createVertex(v, { lon: i, lat: 0 }),
    ),
  );
}

function entry(
  anchorId: string,
  features: readonly Feature[],
  start: number,
  end: number | null = null,
): AnchorEntry {
  return createAnchorEntry(
    createAnchor(asAnchorId(anchorId), createAnchorSnapshot([...features], verticesOf(features))),
    timePointYear(start),
    end === null ? null : timePointYear(end),
  );
}

function history(owner: string, entries: AnchorEntry[]): FeatureHistory {
  return { featureId: asFeatureId(owner), series: { entries } };
}

const RED = color('#ff0000');

/** まとめ書きと 1 件ずつの両方で、`id` を `year` 年に塗った結果。 */
function recolorBoth(base: readonly FeatureHistory[], id: string, year: number): readonly (readonly FeatureHistory[])[] {
  const at = timePointYear(year);
  return [
    rewriteFeatureColorsAtTime(base, [{ featureId: asFeatureId(id), color: RED }], at, calendar),
    rewriteFeatureColorAtTime(base, asFeatureId(id), RED, at, calendar),
  ];
}

describe('色の書き込みは、地物が居ない年に空の錨を足さない（B412）', () => {
  it('地物が居ない年（始まりの前・終わりの後）には空の錨を足さない', () => {
    const base: readonly FeatureHistory[] = [
      history('G', [entry('G@1000', [leaf('G')], 1000)]),
      history('E', [entry('E@0', [leaf('E')], 0, 1500)]),
    ];
    for (const result of recolorBoth(base, 'G', 0)) expect(result).toEqual(base);
    for (const result of recolorBoth(base, 'E', 2000)) expect(result).toEqual(base);
  });
});
