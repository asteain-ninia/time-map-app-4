// B259: 断面を実際に読んだ答えを、削除の予告の区間による答えと比較する。
import { describe, expect, it } from 'vitest';
import { existingSliceAt } from '../hierarchy/existence';
import { effectiveParentId } from '../hierarchy/effective-parent';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear as y } from '../time/time-point';
import { aggregate, fid, history, leafTile } from './fixtures';
import { describeDeletionImpact } from './impact';

const calendar = getCalendar('gregorian');

function byReading(histories: readonly FeatureHistory[], years: readonly number[]): string[] {
  const children = new Set<string>();
  for (const year of years) {
    const features = existingSliceAt(histories, y(year), calendar).features;
    const present = new Set(features.map((f) => f.id));
    for (const f of features) if (effectiveParentId(f, present) === fid('P')) children.add(String(f.id));
  }
  return [...children].sort();
}

describe('B259: 予告と断面の下位領域の集合が一致する', () => {
  it('同じ所属記録の内側でも、親と集約の子の存在が前後に分かれて接するだけなら数えない', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'Q');
    const r = leafTile('r', 10, 0, 10, 10, 'P', [a]);
    const histories = [
      history('P', [{ year: 1400, features: [aggregate('P', ['Q', 'r'])], vertices: [] }]),
      history('Q', [{ year: 1000, features: [aggregate('Q', ['a'], 'P')], vertices: [] }]),
      history('a', [{ year: 1000, end: 1400, features: [a.feature], vertices: a.vertices }]),
      history('r', [{ year: 1400, features: [r.feature], vertices: r.vertices }]),
    ];
    expect(byReading(histories, [1000, 1399, 1400, 2000])).toEqual(['r']);
    expect(describeDeletionImpact(histories, null, fid('P'), calendar).promotedChildIds).toEqual([fid('r')]);
  });

  it('固定種の160組：存在する親、空の集約の子、途中だけ所属する末端、直轄領、途切れを照合', () => {
    let seed = 0x259b259;
    const coin = (): boolean => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return ((seed >>> 29) & 1) === 1;
    };
    let excluded = 0;
    let included = 0;
    const years = Array.from({ length: 8 }, (_, i) => 1000 + i);
    for (let n = 0; n < 160; n += 1) {
      const b = leafTile('b', 0, 0, 1, 1, 'P');
      const bTop = leafTile('b', 0, 0, 1, 1);
      const d = leafTile('d', 1, 0, 1, 1, 'P', [b]);
      if (d.feature.kind !== 'leaf') throw new Error('leaf');
      const a = leafTile('a', 2, 0, 1, 1, 'Q', [d]);
      const p = aggregate('P', ['Q', 'b', 'd']);
      const q = aggregate('Q', ['a'], 'P');
      const histories = [
        history('P', years.flatMap((year) => coin() ? [{ year, end: year + 1, features: [p], vertices: [] }] : [])),
        history('Q', years.flatMap((year) => coin() ? [{ year, end: year + 1, features: [q], vertices: [] }] : [])),
        history('a', years.flatMap((year) => coin() ? [{ year, end: year + 1, features: [a.feature], vertices: a.vertices }] : [])),
        history('b', years.flatMap((year) => coin() ? [{ year, end: year + 1, features: [coin() ? b.feature : bTop.feature], vertices: b.vertices }] : [])),
        history('d', years.flatMap((year) => coin() ? [{ year, end: year + 1, features: [{ ...d.feature, directDomain: true as const }], vertices: d.vertices }] : [])),
      ];
      const expected = byReading(histories, years);
      const impact = describeDeletionImpact(histories, null, fid('P'), calendar);
      expect([...impact.promotedChildIds].map(String).sort(), `case ${String(n)}`).toEqual(expected);
      const raw = new Set(histories.flatMap((h) => h.series.entries.flatMap((e) => e.anchor.snapshot.features
        .filter((f) => f.parentId === fid('P')).map((f) => f.id))));
      included += expected.length;
      excluded += [...raw].filter((id) => !expected.includes(String(id))).length;
    }
    expect(included).toBeGreaterThan(0);
    expect(excluded).toBeGreaterThan(0);
  });
});
