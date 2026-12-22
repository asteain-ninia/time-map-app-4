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

function entry(id: string, year: number, features: readonly Feature[], vertices: Parameters<typeof anchorOf>[2]) {
  return { anchor: anchorOf(`anchor-${id}-${year}`, features, vertices), start: y(year), end: null };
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
});
