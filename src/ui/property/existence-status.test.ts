// いま見ている年の地物の状態（増分 7 の手直し 2 回目 / 司令塔の決定 (12)・GPT #5）の検査。
//
// 終わった後・始まる前・居る年（終わりが先にある／無い）・後の錨で再び現れる、を分けて
// 言えること。終わりの年は「終わりのある最初の錨」ではなく、いま見ている年から決まること。

import { describe, expect, it } from 'vitest';

import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { deleteAnchor, type AnchorSeries } from '../../domain/anchor-series';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { anchorDeleteImpactView } from './AnchorList';
import { anchorDeleteOutcomeOf, existenceStatusAt } from './existence-status';
import { PROPERTY_STRINGS } from './messages';

const calendar = getCalendar('gregorian');
const a = leafTile('a', 0, 0, 10, 10);
const entry = (year: number, end: number | null = null) => ({
  anchor: anchorOf(`a-${String(year)}`, [a.feature], a.vertices),
  start: timePointYear(year),
  end: end === null ? null : timePointYear(end),
});

describe('existenceStatusAt', () => {
  const series: AnchorSeries = { entries: [entry(1000, 1500), entry(1700)] };

  it('始まる前は「まだ」', () => {
    expect(existenceStatusAt(series, fid('a'), timePointYear(900), calendar)).toEqual({
      kind: 'not-yet',
      startsAt: timePointYear(1000),
    });
  });

  it('居る年で、いま居る区間に終わりがあればその年を言う', () => {
    expect(existenceStatusAt(series, fid('a'), timePointYear(1400), calendar)).toEqual({
      kind: 'present',
      endsAt: timePointYear(1500),
    });
  });

  it('終わった年（以後）は「終わっています」。後の錨で再び現れるならその年も', () => {
    expect(existenceStatusAt(series, fid('a'), timePointYear(1500), calendar)).toEqual({
      kind: 'ended',
      endedAt: timePointYear(1500),
      reappearsAt: timePointYear(1700),
    });
  });

  it('再び現れた後は、過去の終了を「終わっています」と言わない（GPT #5）', () => {
    expect(existenceStatusAt(series, fid('a'), timePointYear(1800), calendar)).toEqual({
      kind: 'present',
      endsAt: null,
    });
  });

  it('その地物が居ない系列・選んでいないときは分からない', () => {
    expect(existenceStatusAt(series, fid('zz'), timePointYear(1400), calendar).kind).toBe('unknown');
    expect(existenceStatusAt(null, fid('a'), timePointYear(1400), calendar).kind).toBe('unknown');
  });
});

// バグ狩り 2026-11-08 の 4 回目 1-3: 錨を消す前の板は「1 つ前の記録の姿が続く」と必ず言っていたが、
// 最初の錨を消すと次の錨の年まで存在しなくなる。消した後の系列（本物の deleteAnchor）から言い分ける。
describe('anchorDeleteOutcomeOf（錨を消した後、消した錨の年にこの地物がどうなるか）', () => {
  const outcome = (entries: ReturnType<typeof entry>[], deleteIndex: number) => {
    const before: AnchorSeries = { entries };
    const target = entries[deleteIndex]!;
    const after = deleteAnchor(before, target.anchor.id, calendar);
    if (!after.ok) throw new Error('deleteAnchor rejected');
    return anchorDeleteOutcomeOf(before, after.series, fid('a'), target.start, calendar);
  };

  it('最初の錨を消すと、次の錨の年から始まるようになる（1 つ前の姿は無い）', () => {
    expect(outcome([entry(0), entry(2000)], 0)).toEqual({
      kind: 'starts-later',
      startsAt: timePointYear(2000),
    });
  });

  it('2 本目の錨を消すと、1 つ前の記録の姿が続く（終わりは変わらない）', () => {
    expect(outcome([entry(0), entry(2000)], 1)).toEqual({ kind: 'previous-continues', endChange: null, keptEnd: null });
  });

  it('終わりのある最後の錨を消すと、1 つ前の姿が続き、終わりは 1 つ前の記録が引き継ぐ（B175。所有者の裁定）', () => {
    expect(outcome([entry(0), entry(2000, 3000)], 1)).toEqual({
      kind: 'previous-continues',
      endChange: null,
      keptEnd: timePointYear(3000),
    });
    const view = anchorDeleteImpactView(timePointYear(2000), [], {
      kind: 'previous-continues',
      endChange: null,
      keptEnd: timePointYear(3000),
    });
    const lines = view.groups.flatMap((g) => g.lines);
    expect(lines).toContain(PROPERTY_STRINGS.anchorDeleteLineFallback);
    expect(lines).toContain(PROPERTY_STRINGS.anchorDeleteLineEndKept('3000年'));
  });

  it('1 つ前の記録が先に終わっている錨を消すと、その年から存在しない（後の錨で再び現れる）', () => {
    expect(outcome([entry(0, 1500), entry(2000), entry(3000)], 1)).toEqual({
      kind: 'absent',
      reappearsAt: timePointYear(3000),
    });
    expect(outcome([entry(0, 1500), entry(2000)], 1)).toEqual({ kind: 'absent', reappearsAt: null });
  });

  it('地物を載せている最後の錨を消すと、どの年にも存在しなくなる（GPT の審査 1）', () => {
    // 0 年: 空、2000 年: L、3000 年: 空。2000 年の錨を消すと、残る錨のどれにも地物が無い。
    const empty = (year: number) => ({
      anchor: anchorOf(`e-${String(year)}`, [], []),
      start: timePointYear(year),
      end: null,
    });
    expect(outcome([empty(0), entry(2000), empty(3000)], 1)).toEqual({ kind: 'gone' });
    const view = anchorDeleteImpactView(timePointYear(2000), [], { kind: 'gone' });
    const lines = view.groups.find((g) => g.testId === 'gone')?.lines ?? [];
    expect(lines).toContain(PROPERTY_STRINGS.anchorDeleteLineGone);
    expect(lines).not.toContain(PROPERTY_STRINGS.anchorDeleteLineFallback);
  });

  it('板の文: 最初の錨では「1 つ前の姿が続く」と言わず、始まる年を言う', () => {
    const view = anchorDeleteImpactView(timePointYear(0), [], {
      kind: 'starts-later',
      startsAt: timePointYear(2000),
    });
    const lines = view.groups.find((g) => g.testId === 'gone')?.lines ?? [];
    expect(lines).not.toContain(PROPERTY_STRINGS.anchorDeleteLineFallback);
    expect(lines.join('\n')).toContain('2000年から始まる');
    // 結果が分からないときは、続くとも消えるとも言わない（既定の文へ落とさない。GPT の審査 1）。
    expect(anchorDeleteImpactView(timePointYear(0)).groups[0]!.lines).not.toContain(
      PROPERTY_STRINGS.anchorDeleteLineFallback,
    );
  });
});
