/** 上位領域を終わらせる・記録を消すときに、「最上位になる子」・一緒に終わる集約地物・戻り方をどう数えるか。 */
import { describe, expect, it } from 'vitest';

import { deleteAnchor, resolveAt, type AnchorSeries } from '../anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, type Feature } from '../feature';
import { existingSliceAt } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { editFeatureInterval } from './interval-edit';
import { endRunAt } from './series-intervals';

const calendar = getCalendar('gregorian');
const y = timePointYear;

function entryOf(id: string, year: number, features: readonly Feature[], vertices: Parameters<typeof anchorOf>[2], end: number | null = null) {
  return { anchor: anchorOf(`anchor-${id}-${year}`, features, vertices), start: y(year), end: end === null ? null : y(end) };
}

function hist(id: string, entries: ReturnType<typeof entryOf>[]): FeatureHistory {
  return { featureId: fid(id), series: { entries } };
}

function directTile(id: string, x: number, parentId: string) {
  const tile = leafTile(id, x, 0, 10, 10, parentId);
  if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('leaf');
  const feature = createLeafFeature(tile.feature.id, tile.feature.attributes, tile.feature.color, tile.feature.shape, {
    parentId: fid(parentId),
    directDomain: true,
  });
  return { feature, vertices: tile.vertices };
}

/** P を `year` 年で終わらせる編集。結果が断られたら投げる。 */
function endP(histories: readonly FeatureHistory[], year = 3500) {
  const own = histories.find((h) => h.featureId === fid('P'))!;
  const r = resolveAt(own.series, y(year), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const result = editFeatureInterval(histories, fid('P'), (s: AnchorSeries) => endRunAt(s, fid('P'), r.entry.anchor.id, y(year), calendar), calendar);
  if (!result.ok) throw new Error(JSON.stringify(result.reason));
  return result;
}

const promotedIds = (result: ReturnType<typeof endP>): string[] => result.promoted.map(String).sort();

function featureAt(histories: readonly FeatureHistory[], id: string, year: number): Feature | undefined {
  return existingSliceAt(histories, y(year), calendar).features.find((f) => f.id === fid(id));
}

describe('editFeatureInterval — 終了の知らせの数え方', () => {
  it('集約地物の記録を丸ごと消すと、その直轄領の記録も解散の年より前は落ちる', () => {
    // P の記録は 1000 年の集約地物と 2000 年の中身の無い錨。1000 年の錨を
    // 消すと P の歴史ごと落ち、その直轄領 DD の記録も解散の年より前は一緒に落ちる。
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const dd = directTile('DD', 20, 'P');
    const before: readonly FeatureHistory[] = [
      hist('P', [entryOf('P', 1000, [aggregate('P')], []), entryOf('P', 2000, [], [])]),
      hist('C', [entryOf('C', 1000, [c.feature], c.vertices)]),
      hist('DD', [entryOf('DD', 1000, [dd.feature], dd.vertices)]),
    ];
    const anchorId = before[0]!.series.entries[0]!.anchor.id;
    const result = editFeatureInterval(before, fid('P'), (s) => deleteAnchor(s, anchorId, calendar), calendar);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.histories.some((h) => h.featureId === fid('P'))).toBe(false);
    // 解散した年（2000 年）からの分は、ふつうの最上位の地物として残る。
    const ddAfter = result.histories.find((h) => h.featureId === fid('DD'));
    expect(ddAfter?.series.entries.map((e) => e.start.year)).toEqual([2000]);
    expect(featureAt(result.histories, 'C', 1500)).toBeDefined();
  });

  it('P を終わらせる年に既に存在しない集約の子は、最上位になる数に入れない', () => {
    // A は P の子だが、A の子 Q は 3400 年で終わるので、P を終わらせる
    // 3500 年には A 自身が存在しない。C だけが最上位になる。
    const q = leafTile('Q', 0, 0, 10, 10, 'A');
    const c = leafTile('C', 20, 0, 10, 10, 'P');
    const before: readonly FeatureHistory[] = [
      hist('P', [entryOf('P', 1000, [aggregate('P')], [])]),
      hist('A', [entryOf('A', 1000, [aggregate('A', 'P')], [])]),
      hist('Q', [entryOf('Q', 1000, [q.feature], q.vertices, 3400)]),
      hist('C', [entryOf('C', 1000, [c.feature], c.vertices)]),
    ];
    const result = endP(before);
    expect(promotedIds(result)).toEqual(['C']);
    expect(featureAt(result.histories, 'A', 3600)).toBeUndefined();
  });

  it('集約地物自身を終わらせても、自分は一緒に終わる集約地物に数えない', () => {
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const before: readonly FeatureHistory[] = [
      hist('P', [entryOf('P', 1000, [aggregate('P')], [])]),
      hist('C', [entryOf('C', 1000, [c.feature], c.vertices)]),
    ];
    const result = endP(before);
    expect(result.cascaded).toEqual([]);
    expect(promotedIds(result)).toEqual(['C']);
  });

  it('子を終わらせて集約地物が末端地物として戻るなら、戻り方も知らせる', () => {
    // A は F の子。A を 1500 年で終わらせると F はその年から存在せず、
    // 2000 年の末端地物の記録で戻る。
    const a = leafTile('A', 0, 0, 10, 10, 'F');
    const fLeaf = leafTile('F', 20, 0, 10, 10);
    const before: readonly FeatureHistory[] = [
      hist('F', [
        entryOf('F', 1200, [aggregate('F')], []),
        entryOf('F', 2000, [fLeaf.feature], fLeaf.vertices),
      ]),
      hist('A', [entryOf('A', 1200, [a.feature], a.vertices)]),
    ];
    const own = before.find((h) => h.featureId === fid('A'))!;
    const r = resolveAt(own.series, y(1500), calendar);
    if (r.kind !== 'present') throw new Error('absent');
    const result = editFeatureInterval(before, fid('A'), (s: AnchorSeries) => endRunAt(s, fid('A'), r.entry.anchor.id, y(1500), calendar), calendar);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.cascaded.map((x) => [String(x.featureId), x.at.year, x.returnsAt?.year ?? null, x.returnsAsLeaf])).toEqual([
      ['F', 1500, 2000, true],
    ]);
  });

  it('前に直轄領だった期間があっても、終わらせる年に通常の下位領域なら最上位になる数に入る', () => {
    // F は 1000〜2000 年が P の直轄領、2000 年からは P の下の集約地物（子 Q）。
    // P を 3500 年で終わらせると、F はその年から最上位になる下位領域。
    const fDirect = directTile('F', 0, 'P');
    const q = leafTile('Q', 20, 0, 10, 10, 'F');
    const c = leafTile('C', 40, 0, 10, 10, 'P');
    const before: readonly FeatureHistory[] = [
      hist('P', [entryOf('P', 1000, [aggregate('P')], [])]),
      hist('F', [
        entryOf('F', 1000, [fDirect.feature], fDirect.vertices),
        entryOf('F', 2000, [aggregate('F', 'P')], []),
      ]),
      hist('Q', [entryOf('Q', 2000, [q.feature], q.vertices)]),
      hist('C', [entryOf('C', 1000, [c.feature], c.vertices)]),
    ];
    const result = endP(before);
    expect(promotedIds(result)).toEqual(['C', 'F']);
    expect(featureAt(result.histories, 'F', 3600)?.parentId).toBe(fid('P'));
  });

  it('上位領域が自分の下に居ることになる編集は断る', () => {
    // F は 1500 年から B の下、2500 年から最上位。B は 2500 年から F の下。
    // F の 2500 年の錨を消すと、1500 年の記録が 2500 年より後も効いて輪になる。
    const fTop = leafTile('F', 0, 0, 10, 10);
    const fUnderB = leafTile('F', 0, 0, 10, 10, 'B');
    const bTop = leafTile('B', 20, 0, 10, 10);
    const bUnderF = leafTile('B', 20, 0, 10, 10, 'F');
    const before: readonly FeatureHistory[] = [
      hist('F', [entryOf('F', 1500, [fUnderB.feature], fUnderB.vertices), entryOf('F', 2500, [fTop.feature], fTop.vertices)]),
      hist('B', [entryOf('B', 1000, [bTop.feature], bTop.vertices), entryOf('B', 2500, [bUnderF.feature], bUnderF.vertices)]),
    ];
    const anchorId = before[0]!.series.entries[1]!.anchor.id;
    const result = editFeatureInterval(before, fid('F'), (s) => deleteAnchor(s, anchorId, calendar), calendar);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatchObject({ code: 'parentBelowSelf', parentId: fid('B') });
      if (result.reason?.code === 'parentBelowSelf') expect(result.reason.at.year).toBe(2500);
    }
  });
});
