// 先読み審査（範囲1・止める指摘）: 下位領域の開始年を後ろへ動かして上位領域が
// 1 枚の面として差し込まれると、その上位領域（祖父）の一覧に差し込んだ地物が
// 入らないまま確定していた。
import { describe, expect, it } from 'vitest';
import { changeStart } from '../anchor-series';
import { editFeatureInterval } from '../affiliation/interval-edit';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

const calendar = getCalendar('gregorian');
const y = timePointYear;

function entry(
  id: string,
  year: number,
  features: readonly Feature[],
  vertices: Parameters<typeof anchorOf>[2],
  end: number | null = null,
) {
  return { anchor: anchorOf(`anchor-${id}-${year}`, features, vertices), start: y(year), end: end === null ? null : y(end) };
}

function hist(id: string, entries: ReturnType<typeof entry>[]): FeatureHistory {
  return { featureId: fid(id), series: { entries } };
}

/**
 * A0: 1200 年から集約[L0]、1400 年から集約[L0,A1]、1800 年から集約[L0]。
 * A1: 1400〜1600 年は 1 枚の面（親 A0）、1600〜1800 年は集約[L1]（親 A0）。
 * L0: 1200 年から面（親 A0）。L1: 1600 年から面（親 A1、形は A1 の面と同じ）、
 * 1800 年から最上位。
 */
function base(): FeatureHistory[] {
  const l0 = leafTile('L0', 0, 0, 10, 10, 'A0');
  const a1Leaf = leafTile('A1', 10, 0, 10, 10, 'A0', [l0]);
  const l1 = leafTile('L1', 10, 0, 10, 10, 'A1', [l0, a1Leaf]);
  const l1Top = leafTile('L1', 10, 0, 10, 10, undefined, [l0, a1Leaf]);
  return [
    hist('A0', [
      entry('A0', 1200, [aggregate('A0', ['L0'])], []),
      entry('A0', 1400, [aggregate('A0', ['L0', 'A1'])], []),
      entry('A0', 1800, [aggregate('A0', ['L0'])], []),
    ]),
    hist('A1', [
      entry('A1', 1400, [a1Leaf.feature], a1Leaf.vertices, 1600),
      entry('A1', 1600, [aggregate('A1', ['L1'], 'A0')], [], 1800),
    ]),
    hist('L0', [entry('L0', 1200, [l0.feature], l0.vertices)]),
    hist('L1', [
      entry('L1', 1600, [l1.feature], l1.vertices, 1800),
      entry('L1', 1800, [l1Top.feature], l1Top.vertices),
    ]),
  ];
}

describe('差し込んだ 1 枚の面の上位領域の一覧', () => {
  it('L1 の開始年を 1600→1750 年へ動かしても、A0 の 1600 年の一覧に A1 が入る', () => {
    const histories = base();
    const l1Anchor = histories.find((h) => h.featureId === fid('L1'))!.series.entries[0]!.anchor.id;
    const r = editFeatureInterval(histories, fid('L1'), (s) => changeStart(s, l1Anchor, y(1750), calendar), calendar);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const a0 = r.histories.find((h) => h.featureId === fid('A0'))!;
    const at1600 = a0.series.entries.find(
      (e, i) =>
        e.start.year <= 1600 &&
        (a0.series.entries[i + 1] === undefined || a0.series.entries[i + 1]!.start.year > 1600) &&
        (e.end === null || e.end.year > 1600),
    );
    const feature = at1600?.anchor.snapshot.features.find((f) => f.id === fid('A0'));
    expect(feature?.kind).toBe('aggregate');
    if (feature?.kind === 'aggregate') {
      expect([...feature.childIds].sort()).toEqual([fid('A1'), fid('L0')].sort());
    }
    // A1 は 1600〜1750 年に 1 枚の面（親 A0）として居る。
    const a1 = r.histories.find((h) => h.featureId === fid('A1'))!;
    const a1At1600 = a1.series.entries
      .flatMap((e) => e.anchor.snapshot.features)
      .find((f) => f.id === fid('A1') && f.kind === 'leaf' && f.parentId === fid('A0'));
    expect(a1At1600).toBeDefined();
  });
});
