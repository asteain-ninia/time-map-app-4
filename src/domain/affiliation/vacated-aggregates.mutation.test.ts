// どの年にも存在しなくなった上位領域と直轄領の記録を整理する処理の変異検査で、ほかのテストでは検出されなかった分岐を
// 固定する。

import { describe, expect, it } from 'vitest';

import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { dropVacatedAggregates, dropVacatedDirectDomains, keepReleasedDirectDomains, settleVacatedAggregates } from './vacated-aggregates';

const CAL = getCalendar('gregorian');
type Row = readonly [year: number, feature: Feature | null, end?: number];
const own = (id: string, ...rows: readonly Row[]): FeatureHistory =>
  history(id, rows.map(([year, f, end]) => ({
    year,
    ...(end === undefined ? {} : { end }),
    features: f === null ? [] : [f],
    vertices: f === null || f.kind === 'aggregate' ? [] : leafTile(id, 0, 0, 8, 8).vertices,
  })));
const leaf = (id: string, parentId?: string) => leafTile(id, 0, 0, 8, 8, parentId).feature;
const domain = (parentId: string) => ({ ...leaf('d', parentId), directDomain: true as const });
const ids = (histories: readonly FeatureHistory[]) => histories.map((h) => String(h.featureId)).sort();
const drop = (before: readonly FeatureHistory[], after: readonly FeatureHistory[]) =>
  ids(dropVacatedAggregates(before, after, [fid('U'), fid('A')], CAL));

describe('dropVacatedAggregates', () => {
  const A = own('A', [1000, aggregate('A', 'U')]);
  const U = own('U', [1000, aggregate('U')]);
  const before = own('x', [1000, leaf('x', 'A')]);
  const after = own('x', [1000, leaf('x')]);

  it('下位領域の記録が残る国を残すなら、国を下位領域に持つ連合も残す（記録の並びによらない）', () => {
    const C = own('C', [1000, aggregate('C', 'A')]);
    expect(drop([before, U, A, C], [after, U, A, C])).toEqual(['A', 'C', 'U', 'x']);
    expect(drop([before, A, U, C], [after, A, U, C])).toEqual(['A', 'C', 'U', 'x']);
  });

  it('下位領域が国を離れて戻る記録では、国の記録がある年のどれか 1 つに指していれば残す', () => {
    const short = own('A', [1000, aggregate('A'), 1100]);
    const C = own('C', [1000, aggregate('C', 'A'), 1100], [1200, aggregate('C', 'A')]);
    expect(drop([before, short, C], [after, short, C])).toEqual(['A', 'C', 'x']);
  });

  it('途中に中身の無い歴史の錨がある国も落とす', () => {
    const gap = own('A', [1000, aggregate('A')], [1100, null], [1200, aggregate('A')]);
    expect(drop([before, gap], [after, gap])).toEqual(['x']);
  });

  it('確定の後に解散の年の面として存在する直轄領は、確定の前に存在しなかった年でも、国の記録を落として印の無い面として残す', () => {
    // 国の記録を前へ動かしたので、直轄領は確定の前には存在せず、確定の後には解散の年の面として存在する。
    const d = own('d', [1200, domain('A'), 1300]);
    const was = [before, own('A', [1300, aggregate('A'), 1400]), d];
    const now = [after, own('A', [1100, aggregate('A'), 1200]), d];
    const years = (histories: readonly FeatureHistory[]) =>
      existenceIntervals(existenceIndexOf(histories, CAL), fid('d')).map((iv) => [iv.start.year, iv.end?.year]);
    expect(years(now)).toEqual([[1200, 1300]]);
    const settled = settleVacatedAggregates(was, now, CAL);
    expect(ids(settled)).toEqual(['d', 'x']);
    expect(years(settled)).toEqual([[1200, 1300]]);
    expect(settled.find((h) => h.featureId === fid('d'))!.series.entries.map((e) => e.anchor.snapshot.features.map((f) => [f.directDomain, f.parentId])))
      .toEqual([[[undefined, undefined]]]);
  });
});

it('dropVacatedDirectDomains: 指す上位領域の記録が無い直轄領は残し、上位領域の記録はあるが存在しない直轄領は落とす', () => {
  const d = own('d', [1000, domain('P'), 1100]);
  const before = [own('P', [1000, aggregate('P')]), d];
  expect(ids(dropVacatedDirectDomains(before, [d], CAL))).toEqual(['d']);
  expect(ids(dropVacatedDirectDomains(before, [own('P', [1200, aggregate('P')]), d], CAL))).toEqual(['P']);
});

it('dropVacatedDirectDomains: ほかの年に存在し続ける直轄領は、一部の年だけ存在しなくなっても落とさない', () => {
  const d = own('d', [1000, domain('P')]);
  const after = [own('P', [1200, aggregate('P')]), d];
  expect(dropVacatedDirectDomains([own('P', [1000, aggregate('P')]), d], after, CAL)).toBe(after);
});

it('keepReleasedDirectDomains: 上位領域が 2 度目に終わった後の面は、1 度目の終わりに下位領域が居ても残す', () => {
  const x = own('x', [1000, leaf('x', 'P'), 1100]);
  const d = own('d', [1350, domain('P'), 1400]);
  const first: Row = [1000, leaf('P'), 1100];
  const before = [own('P', first, [1200, aggregate('P'), 1300]), x, d];
  const after = [own('P', first, [1200, leaf('P'), 1300]), x, d];
  const kept = keepReleasedDirectDomains(before, after, CAL)[2]!.series.entries;
  expect(kept.map((e) => [e.start.year, e.end?.year, e.anchor.snapshot.features[0]!.directDomain, e.anchor.snapshot.features[0]!.parentId]))
    .toEqual([[1350, 1400, undefined, undefined]]);
});
