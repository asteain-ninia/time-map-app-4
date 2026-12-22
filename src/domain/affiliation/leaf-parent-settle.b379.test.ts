// B379: 直轄領の開始年を上位領域の生まれる前まで動かすと、直轄領だけを束ねる集約地物が残っていた。
import { describe, expect, it } from 'vitest';
import { changeStart } from '../anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { editFeatureInterval } from './interval-edit';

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

/** P は 1000〜1200 年は 1 枚の面、1200 年から州 S と直轄領 D を束ねる。 */
function base(): FeatureHistory[] {
  const pLeaf = leafTile('P', 0, 0, 20, 10);
  const s = leafTile('S', 0, 0, 10, 10, 'P', [pLeaf]);
  const d = leafTile('D', 10, 0, 10, 10, 'P', [pLeaf, s]);
  return [
    hist('P', [entry('P', 1000, [pLeaf.feature], pLeaf.vertices), entry('P', 1200, [aggregate('P', ['S', 'D'])], [])]),
    hist('S', [entry('S', 1200, [s.feature], s.vertices)]),
    hist('D', [entry('D', 1200, [{ ...d.feature, directDomain: true as const }], d.vertices)]),
  ];
}

function moveDirectDomainStart(toYear: number) {
  const histories = base();
  const dAnchor = histories.find((h) => h.featureId === fid('D'))!.series.entries[0]!.anchor.id;
  return editFeatureInterval(histories, fid('D'), (s) => changeStart(s, dAnchor, y(toYear), calendar), calendar);
}

describe('B379: 直轄領だけが指す年は作らない', () => {
  it('直轄領の開始年を上位領域の生まれる前まで動かしても断る', () => {
    const r = moveDirectDomainStart(900);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason?.code).toBe('parentLeafWithChildren');
  });

  it('直轄領の開始年を上位領域が 1 枚の面の期間へ動かす形も断る（対照）', () => {
    const r = moveDirectDomainStart(1100);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason?.code).toBe('parentLeafWithChildren');
  });

  it('作り替えが別の直轄領を使い回して、直轄領が 2 つ居る年を作る形も断る', () => {
    // P は 1000〜1200 年は 1 枚の面、1200〜1400 年は州 S と直轄領 D を束ね、1400〜1500 年は
    // 1 枚の面。S・D は 1200〜1300 年、別の直轄領 E は 1300〜1500 年（1300〜1400 年は E だけの
    // 集約地物、1400〜1500 年は 1 枚の面の P を E が指す記録）。P の集約地物の錨の開始年を
    // 1200→1350 年へ動かすと、作り替えが D を使い回して 1300〜1350 年に D の記録を作り、
    // E と合わせて直轄領が 2 つ居る年ができる。編集の前から直轄領だけが指していた区間
    // （1300〜1500 年）に覆われていても、作り替えが新しい記録を作る形は断る。
    const pLeaf = leafTile('P', 0, 0, 20, 10);
    const s = leafTile('S', 0, 0, 10, 10, 'P', [pLeaf]);
    const d = leafTile('D', 10, 0, 10, 10, 'P', [pLeaf, s]);
    const e = leafTile('E', 10, 0, 10, 10, 'P', [pLeaf, s]);
    const histories = [
      hist('P', [
        entry('P', 1000, [pLeaf.feature], pLeaf.vertices),
        entry('P', 1200, [aggregate('P', ['S', 'D'])], []),
        entry('P', 1400, [pLeaf.feature], pLeaf.vertices, 1500),
      ]),
      hist('S', [entry('S', 1200, [s.feature], s.vertices, 1300)]),
      hist('D', [entry('D', 1200, [{ ...d.feature, directDomain: true as const }], d.vertices, 1300)]),
      hist('E', [entry('E', 1300, [{ ...e.feature, directDomain: true as const }], e.vertices, 1500)]),
    ];
    const aggAnchor = histories[0]!.series.entries[1]!.anchor.id;
    const r = editFeatureInterval(histories, fid('P'), (ser) => changeStart(ser, aggAnchor, y(1350), calendar), calendar);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason?.code).toBe('parentLeafWithChildren');
  });
});
