// 色の書き込み（`recolor-at-time.ts`）は、書く先をその地物自身の歴史だけから引き、その年にその地物を載せている歴史が
// 無ければ何も書かない（B412。B58 の残りの (2)「確定は書く先をその地物自身の歴史だけから引く」）。
// 揃っていない記録（下位領域 C の記録が上位領域 P の歴史の錨の中にある形）で、P の歴史に錨を足したり C の色を
// 書いたりしないこと、地物が居ない年に空の錨を足さないことを、まとめ書きと 1 件ずつの両方の入口で確かめる。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, type ColorInfo } from '../attributes';
import { createAggregateFeature, createLeafFeature, referencedVertexIds, type Feature } from '../feature';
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

function leaf(id: string, parent?: string): Feature {
  const vids = [0, 1, 2].map((k) => asVertexId(`${id}-v${String(k)}`));
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    color('#90caf9'),
    createShape([createTerritoryRing(asRingId(`${id}-r`), vids)]),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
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

function aggregate(id: string, children: readonly string[]): Feature {
  return createAggregateFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    color('#000000'),
    children.map((c) => asFeatureId(c)),
  );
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

describe('色の書き込みは、その地物自身の歴史だけに書く（B412）', () => {
  it('自分の歴史を持たない下位領域 C の色を塗っても、上位領域 P の歴史は変わらない', () => {
    const base: readonly FeatureHistory[] = [
      history('P', [entry('P@0', [leaf('C', 'P'), aggregate('P', ['C'])], 0)]),
    ];
    for (const result of recolorBoth(base, 'C', 500)) expect(result).toEqual(base);
  });

  it('C の自分の歴史がその年に C を載せていなければ、P の歴史に載る C の記録へは書かない', () => {
    const base: readonly FeatureHistory[] = [
      history('C', [entry('C@0', [leaf('C', 'P')], 0, 500)]),
      history('P', [entry('P@0', [leaf('C', 'P'), aggregate('P', ['C'])], 0)]),
    ];
    for (const result of recolorBoth(base, 'C', 1000)) expect(result).toEqual(base);
  });

  it('揃った記録でも、地物が居ない年（始まりの前・終わりの後）には空の錨を足さない', () => {
    const base: readonly FeatureHistory[] = [
      history('G', [entry('G@1000', [leaf('G')], 1000)]),
      history('E', [entry('E@0', [leaf('E')], 0, 1500)]),
    ];
    for (const result of recolorBoth(base, 'G', 0)) expect(result).toEqual(base);
    for (const result of recolorBoth(base, 'E', 2000)) expect(result).toEqual(base);
  });

  it('持ち主が同じ歴史が 2 本ある壊れた形では、その年に地物を載せている方へ書く', () => {
    const base: readonly FeatureHistory[] = [
      history('D', [entry('D@0', [leaf('D')], 0, 1000)]),
      history('D', [entry('D@1000', [leaf('D')], 1000)]),
    ];
    for (const result of recolorBoth(base, 'D', 1200)) {
      expect(result[0]).toBe(base[0]);
      const written = result[1]!.series.entries.find((e) => e.start.year === 1200);
      expect(written?.anchor.snapshot.features.find((f) => f.id === asFeatureId('D'))?.color).toEqual(RED);
    }
  });
});
