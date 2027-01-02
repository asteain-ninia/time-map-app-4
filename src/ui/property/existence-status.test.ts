// いま見ている年の地物の状態（司令塔の決定 (12)）の検査。
//
// 終わった後・始まる前・居る年（終わりが先にある／無い）・後の錨で再び現れる、を分けて
// 言えること。終わりの年は「終わりのある最初の錨」ではなく、いま見ている年から決まること。
// 材料は、その地物が存在する区間（地図・一覧と同じ読み取り。問 2 の段 Q2-2）。歴史の錨が年を覆っていても、
// 下位領域が 1 つも存在しない年の集約地物は存在しないと答え、終了年で終わった年と言い分けること。

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { deleteAnchor, type AnchorSeries } from '../../domain/anchor-series';
import { createLeafFeature, FEATURE_KIND } from '../../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../../domain/hierarchy/existence';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { anchorDeleteImpactView } from './AnchorList';
import { absentStateText, existenceLabelOf, upcomingEndText } from './existence-label';
import { anchorDeleteOutcomeAcross, existenceStatusAt } from './existence-status';
import { PROPERTY_STRINGS } from './messages';

const calendar = getCalendar('gregorian');
const a = leafTile('a', 0, 0, 10, 10);
const entry = (year: number, end: number | null = null) => ({
  anchor: anchorOf(`a-${String(year)}`, [a.feature], a.vertices),
  start: timePointYear(year),
  end: end === null ? null : timePointYear(end),
  secondary: false,
});

const worldOf = (series: AnchorSeries): readonly FeatureHistory[] => [{ featureId: fid('a'), series }];
const indexOf = (histories: readonly FeatureHistory[]) => existenceIndexOf(histories, calendar);

describe('existenceStatusAt', () => {
  const index = indexOf(worldOf({ entries: [entry(1000, 1500), entry(1700)] }));

  it('始まる前は「まだ」', () => {
    expect(existenceStatusAt(index, fid('a'), timePointYear(900))).toEqual({
      kind: 'not-yet',
      startsAt: timePointYear(1000),
      cause: null,
    });
  });

  it('居る年で、いま居る区間に終わりがあればその年を言う', () => {
    expect(existenceStatusAt(index, fid('a'), timePointYear(1400))).toEqual({
      kind: 'present',
      endsAt: timePointYear(1500),
      endCause: null,
    });
  });

  it('終わった年（以後）は「終わっています」。後の錨で再び現れるならその年も', () => {
    expect(existenceStatusAt(index, fid('a'), timePointYear(1500))).toEqual({
      kind: 'ended',
      endedAt: timePointYear(1500),
      reappearsAt: timePointYear(1700),
      cause: null,
    });
  });

  it('再び現れた後は、過去の終了を「終わっています」と言わない（GPT #5）', () => {
    expect(existenceStatusAt(index, fid('a'), timePointYear(1800))).toEqual({
      kind: 'present',
      endsAt: null,
      endCause: null,
    });
  });

  it('その地物の記録が無い・選んでいないときは分からない', () => {
    expect(existenceStatusAt(index, fid('zz'), timePointYear(1400)).kind).toBe('unknown');
    expect(existenceStatusAt(null, fid('a'), timePointYear(1400)).kind).toBe('unknown');
    expect(existenceStatusAt(index, null, timePointYear(1400)).kind).toBe('unknown');
  });
});

// 問 2 の段 Q2-2: 連合 U ＞ 国 N ＞ 州 A（1000 年〜）。国 N だけを 1500 年で終わらせた記録。確定しても連合 U の
// 歴史の錨は区切らず、地図・一覧と同じく「U は 1500 年から存在しない」と扱う。
describe('歴史の錨はあるのに存在しない年は、理由を付けて答える（問 2 の段 Q2-2）', () => {
  const a = leafTile('A', 0, 0, 10, 10, 'N');
  const chain = (nEnd: number | null): readonly FeatureHistory[] => [
    { featureId: fid('U'), series: { entries: [{ anchor: anchorOf('u-1000', [aggregate('U')], []), start: timePointYear(1000), end: null, secondary: false }] } },
    {
      featureId: fid('N'),
      series: {
        entries: [
          {
            anchor: anchorOf('n-1000', [aggregate('N', 'U')], []),
            start: timePointYear(1000),
            end: nEnd === null ? null : timePointYear(nEnd),
            secondary: false,
          },
        ],
      },
    },
    { featureId: fid('A'), series: { entries: [{ anchor: anchorOf('a-1000', [a.feature], a.vertices), start: timePointYear(1000), end: null, secondary: false }] } },
  ];
  const uncut = indexOf(chain(1500));
  const whole = indexOf(chain(null));

  it('連合 U は 1500 年から存在しない（終了年ではなく、下位領域が存在しないので）', () => {
    const status = existenceStatusAt(uncut, fid('U'), timePointYear(1600));
    expect(status).toEqual({ kind: 'ended', endedAt: timePointYear(1500), reappearsAt: null, cause: 'no-children' });
    expect(absentStateText(status)).toBe(
      PROPERTY_STRINGS.derivedEndedState(PROPERTY_STRINGS.derivedAbsenceCause('no-children', false), '1500年'),
    );
    // 「終わっています」とは言わない（U の終了年の欄は空）。
    expect(absentStateText(status)).not.toBe(PROPERTY_STRINGS.endHereState('1500年'));
  });

  it('国 N は終了年で終わっているので、今までどおり「終わっています」', () => {
    const status = existenceStatusAt(uncut, fid('N'), timePointYear(1600));
    expect(status).toEqual({ kind: 'ended', endedAt: timePointYear(1500), reappearsAt: null, cause: null });
    expect(absentStateText(status)).toBe(PROPERTY_STRINGS.endHereState('1500年'));
  });

  it('存在する年の連合 U は、1500 年から存在しなくなると言う（「終わります」とは言わない）', () => {
    const status = existenceStatusAt(uncut, fid('U'), timePointYear(1400));
    expect(status).toEqual({ kind: 'present', endsAt: timePointYear(1500), endCause: 'no-children' });
    expect(upcomingEndText(status)).toBe(
      PROPERTY_STRINGS.derivedEndFuture(PROPERTY_STRINGS.derivedAbsenceCause('no-children', true), '1500年'),
    );
    expect(upcomingEndText(existenceStatusAt(uncut, fid('N'), timePointYear(1400)))).toBe(
      PROPERTY_STRINGS.endHereFuture('1500年'),
    );
  });

  it('「続く」の行は読み取った年（1000年 → 1500年）。N の終了年を消した記録では継続中', () => {
    expect(existenceLabelOf(existenceIntervals(uncut, fid('U')))).toBe('1000年 → 1500年');
    expect(existenceLabelOf(existenceIntervals(whole, fid('U')))).toBe('1000年 → 継続中');
    expect(existenceStatusAt(whole, fid('U'), timePointYear(1600))).toEqual({ kind: 'present', endsAt: null, endCause: null });
    expect(upcomingEndText(existenceStatusAt(whole, fid('U'), timePointYear(1600)))).toBeNull();
  });

  it('下位領域がまだ無い年・後で戻る年も、理由と年を言う', () => {
    // U の歴史の錨は 800 年から。N は 1000〜1500 年と 1800 年〜。
    const histories: readonly FeatureHistory[] = [
      { featureId: fid('U'), series: { entries: [{ anchor: anchorOf('u-800', [aggregate('U')], []), start: timePointYear(800), end: null, secondary: false }] } },
      {
        featureId: fid('N'),
        series: {
          entries: [
            { anchor: anchorOf('n-1000', [aggregate('N', 'U')], []), start: timePointYear(1000), end: timePointYear(1500), secondary: false },
            { anchor: anchorOf('n-1800', [aggregate('N', 'U')], []), start: timePointYear(1800), end: null, secondary: false },
          ],
        },
      },
      { featureId: fid('A'), series: { entries: [{ anchor: anchorOf('a-1000', [a.feature], a.vertices), start: timePointYear(1000), end: null, secondary: false }] } },
    ];
    const index = indexOf(histories);
    const noChildren = PROPERTY_STRINGS.derivedAbsenceCause('no-children', false);
    const before = existenceStatusAt(index, fid('U'), timePointYear(900));
    expect(before).toEqual({ kind: 'not-yet', startsAt: timePointYear(1000), cause: 'no-children' });
    expect(absentStateText(before)).toBe(PROPERTY_STRINGS.derivedNotYetState(noChildren, '1000年'));
    // 歴史の錨より前の年は、今までどおり「から始まります」。
    expect(absentStateText(existenceStatusAt(index, fid('U'), timePointYear(700)))).toBe(PROPERTY_STRINGS.notYetState('1000年'));
    expect(absentStateText(existenceStatusAt(index, fid('U'), timePointYear(1600)))).toBe(
      PROPERTY_STRINGS.derivedEndedStateReappears(noChildren, '1500年', '1800年'),
    );
    expect(existenceLabelOf(existenceIntervals(index, fid('U')))).toBe('1000年 → 1500年、1800年 → 継続中');
  });

  it('どの年にも下位領域の無い集約地物は、どの年にも存在しないと言う', () => {
    const index = indexOf([
      { featureId: fid('E'), series: { entries: [{ anchor: anchorOf('e-1000', [aggregate('E')], []), start: timePointYear(1000), end: null, secondary: false }] } },
    ]);
    const inside = existenceStatusAt(index, fid('E'), timePointYear(1200));
    expect(inside).toEqual({ kind: 'never', cause: 'no-children' });
    expect(absentStateText(inside)).toBe(
      PROPERTY_STRINGS.derivedNeverState(PROPERTY_STRINGS.derivedAbsenceCause('no-children', false)),
    );
    expect(absentStateText(existenceStatusAt(index, fid('E'), timePointYear(500)))).toBe(PROPERTY_STRINGS.neverState);
    expect(existenceLabelOf(existenceIntervals(index, fid('E')))).toBeUndefined();
  });

  it('州が無い間だけ国の形になる直轄領は、記録の終了として扱わない', () => {
    const tile = leafTile('D', 0, 0, 10, 10, 'B');
    const state = leafTile('A', 20, 0, 10, 10, 'B');
    const index = indexOf([
      { featureId: fid('B'), series: { entries: [{ anchor: anchorOf('b', [aggregate('B')], []), start: timePointYear(1000), end: null, secondary: false }] } },
      { featureId: fid('A'), series: { entries: [
        { anchor: anchorOf('a', [state.feature], state.vertices), start: timePointYear(1000), end: timePointYear(1200), secondary: false },
        { anchor: anchorOf('a2', [state.feature], state.vertices), start: timePointYear(1500), end: null, secondary: false },
      ] } },
      { featureId: fid('D'), series: { entries: [{
        anchor: anchorOf('d', [{ ...tile.feature, directDomain: true }], tile.vertices), start: timePointYear(1000), end: null, secondary: false,
      }] } },
    ]);
    expect(existenceStatusAt(index, fid('D'), timePointYear(1100))).toMatchObject({ endsAt: timePointYear(1200), endCause: 'parent-not-aggregate' });
    expect(existenceStatusAt(index, fid('D'), timePointYear(1300))).toEqual({
      kind: 'ended', endedAt: timePointYear(1200), reappearsAt: timePointYear(1500), cause: 'parent-not-aggregate',
    });
  });

  it.each([
    ['上位領域が 1 枚の面に戻った年には存在しない（理由は上位領域）', true],
    ['上位領域が終わった年からも、最上位の地物として存在し続ける', false],
  ])('直轄領は、%s', (_name, leafAgain) => {
    // B は 1500〜2000 年に集約地物（下位領域は A と直轄領 D）。D の歴史の錨は切っていない。
    const tile = leafTile('D', 0, 0, 10, 10, 'B');
    if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('leaf');
    const d = createLeafFeature(tile.feature.id, tile.feature.attributes, tile.feature.color, tile.feature.shape, {
      parentId: fid('B'),
      directDomain: true,
    });
    const other = leafTile('A', 20, 0, 10, 10, 'B');
    const again = leafTile('B', 0, 0, 10, 10);
    const index = indexOf([
      {
        featureId: fid('B'),
        series: {
          entries: [
            { anchor: anchorOf('b-1500', [aggregate('B')], []), start: timePointYear(1500), end: timePointYear(2000), secondary: false },
            ...(leafAgain ? [{ anchor: anchorOf('b-2000', [again.feature], again.vertices), start: timePointYear(2000), end: null, secondary: false }] : []),
          ],
        },
      },
      { featureId: fid('A'), series: { entries: [{ anchor: anchorOf('a-1500', [other.feature], other.vertices), start: timePointYear(1500), end: null, secondary: false }] } },
      { featureId: fid('D'), series: { entries: [{ anchor: anchorOf('d-1500', [d], tile.vertices), start: timePointYear(1500), end: null, secondary: false }] } },
    ]);
    const status = existenceStatusAt(index, fid('D'), timePointYear(2200));
    if (!leafAgain) {
      expect(status).toEqual({ kind: 'present', endsAt: null, endCause: null });
      expect(existenceLabelOf(existenceIntervals(index, fid('D')))).toBe('1500年 → 継続中');
      return;
    }
    expect(status).toEqual({ kind: 'ended', endedAt: timePointYear(2000), reappearsAt: null, cause: 'parent-not-aggregate' });
    expect(absentStateText(status)).toBe(
      PROPERTY_STRINGS.derivedEndedState(PROPERTY_STRINGS.derivedAbsenceCause('parent-not-aggregate', false), '2000年'),
    );
    expect(existenceLabelOf(existenceIntervals(index, fid('D')))).toBe('1500年 → 2000年');
  });
});

// B3 — 「続く」の行は、途中の存在しない期間（穴）を隠さない（設計 C4）。
describe('「続く」の行 — 穴のある存在期間（B3）', () => {
  const b = leafTile('b', 20, 0, 10, 10);
  const other = (year: number) => ({
    anchor: anchorOf(`b-${String(year)}`, [b.feature], b.vertices),
    start: timePointYear(year),
    end: null,
    secondary: false,
  });
  const labelOf = (series: AnchorSeries): string | undefined =>
    existenceLabelOf(existenceIntervals(indexOf(worldOf(series)), fid('a')));

  it('繋がっている錨は 1 区間にまとめる', () => {
    expect(labelOf({ entries: [entry(0, 1200), entry(1200)] })).toBe('0年 → 継続中');
  });

  it('途中で終わって後から再開する並びは 2 区間になる（穴を隠さない）', () => {
    expect(labelOf({ entries: [entry(0, 2000), entry(3000)] })).toBe('0年 → 2000年、3000年 → 継続中');
  });

  it('その地物が載っていない錨でも区間が切れる', () => {
    expect(labelOf({ entries: [entry(0), other(1000), entry(2000)] })).toBe('0年 → 1000年、2000年 → 継続中');
  });

  it('1 度も載っていなければ行を出さない（値を捏造しない）', () => {
    expect(labelOf({ entries: [other(0)] })).toBeUndefined();
  });
});

// 歴史の錨を消す前の画面で必ず「1 つ前の記録の姿が続く」と表示すると、最初の歴史の錨を消したときに
// 誤った表示になる（次の歴史の錨の年まで存在しなくなる）。削除後の結果（実際の deleteAnchor）から
// 表示を切り替える。
describe('anchorDeleteOutcomeAcross（錨を消した後、消した錨の年にこの地物がどうなるか）', () => {
  const outcome = (entries: ReturnType<typeof entry>[], deleteIndex: number) => {
    const before: AnchorSeries = { entries };
    const target = entries[deleteIndex]!;
    const after = deleteAnchor(before, target.anchor.id, calendar);
    if (!after.ok) throw new Error('deleteAnchor rejected');
    return anchorDeleteOutcomeAcross(worldOf(before), worldOf(after.series), fid('a'), target.start, calendar);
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
    expect(lines).toContain(PROPERTY_STRINGS.anchorDeleteLineFallback('この年'));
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
      secondary: false,
    });
    expect(outcome([empty(0), entry(2000), empty(3000)], 1)).toEqual({ kind: 'gone' });
    const view = anchorDeleteImpactView(timePointYear(2000), [], { kind: 'gone' });
    const lines = view.groups.find((g) => g.testId === 'gone')?.lines ?? [];
    expect(lines).toContain(PROPERTY_STRINGS.anchorDeleteLineGone);
    expect(lines).not.toContain(PROPERTY_STRINGS.anchorDeleteLineFallback('この年'));
  });

  it('板の文: 最初の錨では「1 つ前の姿が続く」と言わず、始まる年を言う', () => {
    const view = anchorDeleteImpactView(timePointYear(0), [], {
      kind: 'starts-later',
      startsAt: timePointYear(2000),
    });
    const lines = view.groups.find((g) => g.testId === 'gone')?.lines ?? [];
    expect(lines).not.toContain(PROPERTY_STRINGS.anchorDeleteLineFallback('この年'));
    expect(lines.join('\n')).toContain('2000年から始まり');
    // 結果が分からないときは、続くとも消えるとも表示しない（既定の文言は使わない。GPT の審査 1）。
    expect(anchorDeleteImpactView(timePointYear(0)).groups[0]!.lines).not.toContain(
      PROPERTY_STRINGS.anchorDeleteLineFallback('この年'),
    );
  });
});

// 削除の前後の存在する年を比べて表示文を使い分ける（問 2 の段 Q2-2）。削除後の状態だけで判定すると、歴史の錨の並びを
// 理由にした文が、事実と異なる内容になる。画面と同じ順（確定の空打ち）で組んだ 4 つの形は
// `src/ui/screen-existence-readers.test.tsx`。
describe('anchorDeleteOutcomeAcross は、削除の前後の存在する年を比べる', () => {
  const year = timePointYear;
  const at = (id: string, start: number, features: Parameters<typeof anchorOf>[1], vertices: Parameters<typeof anchorOf>[2], end: number | null = null) => ({
    anchor: anchorOf(`${id}-${String(start)}`, features, vertices),
    start: year(start),
    end: end === null ? null : year(end),
    secondary: false,
  });
  /** `histories` の地物 `id` の `index` 番目の歴史の錨を、系列から抜いた記録との間で比べる。 */
  const outcomeIn = (histories: readonly FeatureHistory[], id: string, index: number) => {
    const own = histories.find((h) => h.featureId === fid(id))!;
    const target = own.series.entries[index]!;
    const removed = deleteAnchor(own.series, target.anchor.id, calendar);
    if (!removed.ok) throw new Error('deleteAnchor rejected');
    const after = histories.map((h) => (h === own ? { featureId: h.featureId, series: removed.series } : h));
    const result = anchorDeleteOutcomeAcross(histories, after, fid(id), target.start, calendar);
    return { result, lines: anchorDeleteImpactView(target.start, [], result).groups[0]!.lines.slice(1) };
  };
  const directDomain = (parent: string) => {
    const tile = leafTile('D', 0, 0, 10, 10, parent);
    if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('leaf');
    const feature = createLeafFeature(tile.feature.id, tile.feature.attributes, tile.feature.color, tile.feature.shape, {
      parentId: fid(parent),
      directDomain: true,
    });
    return { feature, vertices: tile.vertices };
  };

  it('消した年に存在していて、1 つ前の記録の姿では存在しなくなるなら、歴史の錨の途切れではなく、その理由を言う', () => {
    // 直轄領 D は、0 年の記録では B（0〜300 年だけ集約地物で、300 年からは 1 枚の面）の下にあり、400 年の記録では B2
    // （400 年から集約地物）の下にある。400 年の錨を消すと、0 年の記録（B の下）が 400 年にも適用されるが、B は 1
    // 枚の面なので D は存在しない。
    const viaB = directDomain('B');
    const viaB2 = directDomain('B2');
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const c2 = leafTile('C2', 40, 0, 10, 10, 'B2');
    const plainB = leafTile('B', 60, 0, 10, 10);
    const histories: readonly FeatureHistory[] = [
      { featureId: fid('B'), series: { entries: [at('b', 0, [aggregate('B')], [], 300), at('b', 300, [plainB.feature], plainB.vertices)] } },
      { featureId: fid('C'), series: { entries: [at('c', 0, [c.feature], c.vertices, 300)] } },
      { featureId: fid('B2'), series: { entries: [at('b2', 400, [aggregate('B2')], [])] } },
      { featureId: fid('C2'), series: { entries: [at('c2', 400, [c2.feature], c2.vertices)] } },
      { featureId: fid('D'), series: { entries: [at('d', 0, [viaB.feature], viaB.vertices), at('d', 400, [viaB2.feature], viaB2.vertices)] } },
    ];
    const { result, lines } = outcomeIn(histories, 'D', 1);
    expect(result).toEqual({ kind: 'absent-by-reading', cause: 'parent-not-aggregate', reappearsAt: null });
    expect(lines).toEqual([
      PROPERTY_STRINGS.anchorDeleteLineAbsentByReading('この年', PROPERTY_STRINGS.derivedAbsenceCause('parent-not-aggregate', false), null),
    ]);
    expect(lines).not.toContain(PROPERTY_STRINGS.anchorDeleteLineGap('この年', null));
  });

  it('消した年には前から存在せず、後の年だけが変わるなら、変わる年をそのまま言う', () => {
    // 集約地物 P の歴史の錨は 1000〜1050 年と 1100 年〜。下位領域は C0（1000〜1020 年）と C（1200 年〜）。
    // 1100 年の錨を消すと、P は 1200 年から先に存在しなくなる（1100 年には、前も後も存在しない）。
    const c0 = leafTile('C0', 0, 0, 10, 10, 'P');
    const c = leafTile('C', 20, 0, 10, 10, 'P');
    const histories: readonly FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [at('p', 1000, [aggregate('P')], [], 1050), at('p', 1100, [aggregate('P')], [])] } },
      { featureId: fid('C0'), series: { entries: [at('c0', 1000, [c0.feature], c0.vertices, 1020)] } },
      { featureId: fid('C'), series: { entries: [at('c', 1200, [c.feature], c.vertices)] } },
    ];
    const { result, lines } = outcomeIn(histories, 'P', 1);
    expect(result).toEqual({ kind: 'changed', lost: [{ start: year(1200), end: null }], gained: [] });
    expect(lines).toEqual([PROPERTY_STRINGS.anchorDeleteLineLost(PROPERTY_STRINGS.anchorDeleteRange('1200年', null))]);
  });

  it('前から存在しない年の、形を無くした記録（地物の載っていない歴史の錨）を消しても、存在する年は変わらないと言う', () => {
    // 0〜100 年に存在し、200 年と 300 年は形状を持たない記録。300 年の歴史の錨を消しても、どの年も
    // 変わらない。
    const empty = (start: number) => ({ anchor: anchorOf(`e-${String(start)}`, [], []), start: year(start), end: null, secondary: false });
    const { result, lines } = outcomeIn(worldOf({ entries: [entry(0, 100), empty(200), empty(300)] }), 'a', 2);
    expect(result).toEqual({ kind: 'unchanged', cause: null });
    expect(lines).toEqual([PROPERTY_STRINGS.anchorDeleteLineUnchanged('300年', null)]);
  });

  it('最初に存在する年より前の年の錨でも、その錨より前に記録があれば「最初の記録なので」と言わない', () => {
    // a の歴史の錨は 0〜50 年・100 年〜150 年・300 年〜。直轄領ではないので、3 本とも存在する。100 年の錨を消すと、
    // 100〜150 年に存在しなくなる（1 つ前の記録は 50 年で終わっている）。
    const { result } = outcomeIn(worldOf({ entries: [entry(0, 50), entry(100, 150), entry(300)] }), 'a', 1);
    expect(result).toEqual({ kind: 'absent', reappearsAt: timePointYear(300) });
  });
});
