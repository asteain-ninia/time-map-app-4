// 途中で存在しない期間のある地物を結合したとき、再び存在する年から先を選べる（B389・B558。所有者の答え 2026-12-27）。
//
// 「元の地物に戻る」を選ぶと、結合で消える主体も、下位領域として続く末端地物も、再び存在する年から元の地物として現れる。
// 終了年を書いて途切れを作った記録を結合したときと、どの年も同じ姿になる。もう 1 つの選択では、その年からも結合後の
// 地物に含まれる。
//
//   npx vitest run src/ui/merge/merge-absence-choice.test.tsx

import { describe, expect, it } from 'vitest';

import { parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { CARRY_ACROSS_ABSENCE } from '../../domain/affiliation/parent-carry';
import { createBasicAttributes } from '../../domain/attributes';
import { fid } from '../../domain/deletion/fixtures';
import { projectsEqual, type DomainProject } from '../../domain/persistence/index';
import { featuresAt } from '../live-lookup';
import { mergeParentAbsenceNotice, parentAbsenceNotice } from '../shell/parent-absence-notice';
import { agg, calendar, commitMerge, direct, expectClean, project, rec, standing, tile, Y, type Histories } from './fixtures-commit-merge';
import { mergeAbsenceCrossingLines } from './merge-absence-crossing-notice';

const { Stop, Carry } = CARRY_ACROSS_ABSENCE;

/**
 * 国の記録。存在しない期間 `gaps` を、`written` なら終了年で書き、そうでなければ書かない（下位領域がないので
 * 存在しない）。
 */
function nation(id: string, written: boolean, gaps: readonly (readonly [number, number])[], parent?: string): Histories[number] {
  if (!written) return rec(id, [500, undefined, agg(id, parent)]);
  const starts = [500, ...gaps.map(([, back]) => back)];
  return rec(id, ...starts.map((start, i) => [start, gaps[i]?.[0], agg(id, parent)] as const));
}

/** 王国 K（州 k）。 */
const kingdom = (parent?: string): Histories => [
  rec('K', [500, undefined, agg('K', parent)]),
  rec('k', [500, undefined, tile('k', 0, 'K')]),
];
/** 連合 U。1200 年に終わる東州 e と、1500 年に始まる新州 n。 */
const union = (written: boolean, parent?: string): Histories => [
  nation('U', written, [[1200, 1500]], parent),
  rec('e', [500, 1200, tile('e', 1, 'U')]),
  rec('n', [1500, undefined, tile('n', 2, 'U')]),
];

const YEARS = [500, 999, 1000, 1100, 1199, 1200, 1300, 1499, 1500, 1600, 1799, 1800, 1999, 2000, 2500];

/** 終了年を書いた記録と、書かない記録で「元の地物に戻る」を選んだものが、どの年も同じ状態になる。 */
function expectSameAsWritten(
  make: (written: boolean) => Histories,
  targets: readonly string[],
  decision?: ParentDecision,
): DomainProject {
  const implicit = project(make(false));
  const written = project(make(true));
  for (const year of YEARS) expect(standing(implicit, year), `結合の前の ${String(year)} 年`).toEqual(standing(written, year));
  const stopped = commitMerge(implicit, targets, Stop, decision);
  const reference = commitMerge(written, targets, undefined, decision);
  for (const year of YEARS) expect(standing(stopped, year), `${String(year)} 年`).toEqual(standing(reference, year));
  expectClean(stopped);
  return stopped;
}

describe('存在しない期間のある国を結合する（B389）', () => {
  const make = (written: boolean): Histories => [...kingdom(), ...union(written)];

  it('「元の地物に戻る」では、東州は結合した国の州になり、1500 年に連合が新州を持って再び現れる', () => {
    const after = expectSameAsWritten(make, ['K', 'U']);
    expect(standing(after, 999)).toEqual(['K^-', 'U^-', 'e^U', 'k^K']);
    expect(standing(after, 1000)).toEqual(['R^-', 'e^R', 'k^R']);
    expect(standing(after, 1200)).toEqual(['R^-', 'k^R']);
    expect(standing(after, 1500)).toEqual(['R^-', 'U^-', 'k^R', 'n^U']);
  });

  it.each([Carry, undefined])('「結合後の地物に含める」と、選択を渡さない確定では、新州は結合した国の州になり、連合は現れない（%s）', (carry) => {
    const after = commitMerge(project(make(false)), ['K', 'U'], carry);
    expect(standing(after, 1500)).toEqual(['R^-', 'k^R', 'n^R']);
    expectClean(after);
  });

  it('存在しない期間に改名した連合も、再び現れる年からその名前で現れる', () => {
    const renamed = agg('U');
    const root = project([
      ...kingdom(),
      rec('U', [500, undefined, agg('U')], [1300, undefined, { ...renamed, feature: { ...renamed.feature, attributes: createBasicAttributes('新連合', 0, 1) } }]),
      ...union(false).slice(1),
    ]);
    const after = commitMerge(root, ['K', 'U'], Stop);
    expect(featuresAt(after, Y(1500)).find((f) => f.id === fid('U'))?.attributes.name).toBe('新連合');
    expectClean(after);
  });

  it('後の不在にも同じ選択が効く: 最初に再び現れる年から先は、2 回目の不在の後も元の地物のまま', () => {
    const after = expectSameAsWritten(
      (written) => [
        ...kingdom(),
        nation('U', written, [[1200, 1500], [1800, 2000]]),
        rec('e', [500, 1200, tile('e', 1, 'U')]),
        rec('n', [1500, 1800, tile('n', 2, 'U')]),
        rec('m', [2000, undefined, tile('m', 3, 'U')]),
      ],
      ['K', 'U'],
    );
    expect(standing(after, 2000)).toEqual(['R^-', 'U^-', 'k^R', 'm^U']);
  });

  it('結合した年より古い不在だけなら、どちらを渡しても同じ', () => {
    const root = project([...kingdom(), ...union(false)]);
    const [stopped, carried] = [Stop, Carry].map((c) => commitMerge(root, ['K', 'U'], c, parentNone, Y(1600)));
    expect(projectsEqual(stopped!, carried!)).toBe(true);
  });

  it('直轄領も、結合した国の直轄領に入るのは不在の前まで。再び現れた連合は自分の直轄領を持つ', () => {
    const after = expectSameAsWritten(
      (written) => [
        ...kingdom(),
        rec('kd', [500, undefined, direct('kd', 4, 'K')]),
        nation('U', written, [[1200, 1500]]),
        rec('ud', [500, 1200, direct('ud', 1, 'U')], [1500, undefined, direct('ud', 1, 'U')]),
        rec('e', [500, 1200, tile('e', 5, 'U')]),
        rec('n', [1500, undefined, tile('n', 2, 'U')]),
      ],
      ['K', 'U'],
    );
    expect(standing(after, 1100)).toEqual(['R^-', 'e^R', 'k^R', '直^R']);
    expect(standing(after, 1500)).toEqual(['R^-', 'U^-', 'k^R', 'n^U', '直^R', '直^U']);
  });

  it('3 つの国の結合: 不在の年が違う 2 つの国が、それぞれの年に再び現れる', () => {
    const after = expectSameAsWritten(
      (written) => [
        ...kingdom(),
        ...union(written),
        nation('V', written, [[1100, 1800]]),
        rec('v', [500, 1100, tile('v', 6, 'V')]),
        rec('w', [1800, undefined, tile('w', 7, 'V')]),
      ],
      ['K', 'U', 'V'],
    );
    expect(standing(after, 1500)).toEqual(['R^-', 'U^-', 'k^R', 'n^U']);
    expect(standing(after, 1800)).toEqual(['R^-', 'U^-', 'V^-', 'k^R', 'n^U', 'w^V']);
  });

  it('結合した国を上位領域の下に置いても同じ。連合は、記録のとおりの上位領域の下に再び現れる', () => {
    const after = expectSameAsWritten(
      (written) => [rec('E', [500, undefined, agg('E')]), rec('x', [500, undefined, tile('x', 8, 'E')]), ...kingdom(), ...union(written, 'E')],
      ['K', 'U'],
      parentExisting(fid('E')),
    );
    expect(standing(after, 1100)).toEqual(['E^-', 'R^E', 'e^R', 'k^R', 'x^E']);
    expect(standing(after, 1500)).toEqual(['E^-', 'R^E', 'U^E', 'k^R', 'n^U', 'x^E']);
  });

  it('1 枚の面どうしの結合: 後の年に国になってから存在しなくなる主体も、再び現れる年から元の地物に戻る', () => {
    const face = tile('U', 1);
    const after = expectSameAsWritten(
      (written) => [
        rec('F', [500, undefined, tile('F', 0)]),
        written
          ? rec('U', [500, undefined, face], [1100, 1200, agg('U')], [1500, undefined, agg('U')])
          : rec('U', [500, undefined, face], [1100, undefined, agg('U')]),
        rec('e', [1100, 1200, tile('e', 1, 'U')]),
        rec('n', [1500, undefined, tile('n', 2, 'U')]),
      ],
      ['F', 'U'],
    );
    expect(standing(after, 1500)).toEqual(expect.arrayContaining(['U^-', 'n^U']));
  });
});

describe('国と 1 枚の面の結合で、面が形を失って再び現れる（B558）', () => {
  const make = (written: boolean, parent?: string, returnsUnder = parent): Histories => [
    ...kingdom(),
    ...(parent === undefined ? [] : [rec(parent, [500, undefined, agg(parent)]), rec('x', [500, undefined, tile('x', 8, parent)])]),
    written
      ? rec('L', [500, 1200, tile('L', 1, parent)], [1500, undefined, tile('L', 1, returnsUnder)])
      : rec('L', [500, undefined, tile('L', 1, parent)], [1200, undefined, null], [1500, undefined, tile('L', 1, returnsUnder)]),
  ];

  it('「元の地物に戻る」では、1500 年の面は最上位になる', () => {
    const after = expectSameAsWritten((written) => make(written), ['K', 'L']);
    expect(standing(after, 1100)).toEqual(['L^R', 'R^-', 'k^R']);
    expect(standing(after, 1500)).toEqual(['L^-', 'R^-', 'k^R']);
  });

  it('上位領域のある面は、その上位領域の下に戻る', () => {
    const after = expectSameAsWritten((written) => make(written, 'P'), ['K', 'L']);
    expect(standing(after, 1500)).toEqual(['L^P', 'P^-', 'R^-', 'k^R', 'x^P']);
  });

  it('同じ国の州として再び現れる面も、結合した国の州にするか選べる（B1101）', () => {
    const root = project(make(false, 'P'));
    const targets = ['K', 'L'];
    const lines = mergeAbsenceCrossingLines(root.histories, featuresAt(root, Y(1000)), targets.map(fid), Y(1000), calendar);
    expect.soft(lines).toEqual([expect.stringContaining('1500年')]);
    const after = commitMerge(root, targets, Carry);
    expectClean(after);
    expect(standing(after, 1200)).toEqual(['P^-', 'R^-', 'k^R', 'x^P']);
    expect(standing(after, 1500)).toEqual(['L^R', 'P^-', 'R^-', 'k^R', 'x^P']);
  });

  it('州に終了年がある場合や、別の国の州として戻る場合は引き継がない（B1101）', () => {
    for (const written of [true, false]) {
      const root = project([
        ...make(written, 'P', written ? 'P' : 'N'),
        rec('N', [500, undefined, agg('N')]),
        rec('n', [500, undefined, tile('n', 7, 'N')]),
      ]);
      const targets = ['K', 'L'];
      expect(mergeAbsenceCrossingLines(root.histories, featuresAt(root, Y(1000)), targets.map(fid), Y(1000), calendar)).toEqual([]);
      const after = commitMerge(root, targets, Carry);
      expectClean(after);
      expect(standing(after, 1500)).toContain(written ? 'L^P' : 'L^N');
    }
  });

  it('「結合後の地物に含める」では、1500 年の面も結合した国の州になる', () => {
    const after = commitMerge(project(make(false)), ['K', 'L'], Carry);
    expect(standing(after, 1500)).toEqual(['L^R', 'R^-', 'k^R']);
    expectClean(after);
  });

  it.each([Stop, Carry])('置き場が不在中に終わると、再び現れる結果が最上位になる場合だけ知らせる（B1100、%s）', (carry) => {
    const root = project([
      rec('K', [500, 1100, agg('K')]),
      rec('k', [500, 1100, tile('k', 0, 'K')]),
      rec('kd', [500, 1100, direct('kd', 2, 'K')]),
      rec('L', [500, undefined, tile('L', 1)], [1200, undefined, null], [1500, undefined, tile('L', 1)]),
      rec('P', [500, 1300, tile('P', 4)]),
    ]);
    const targets = ['K', 'L'];
    const notice = mergeParentAbsenceNotice(root.histories, fid('P'), 'P', Y(1000), targets.map(fid), calendar, undefined, carry);
    const moveNotice = parentAbsenceNotice(root.histories, fid('P'), 'P', Y(1000), [fid('L')], calendar, undefined, carry);
    if (carry === Stop) expect.soft(moveNotice).toBeNull();
    else expect.soft(moveNotice).toContain('1500年には存在しないため');
    const after = commitMerge(root, targets, carry, parentExisting(fid('P')));
    expectClean(after);
    expect(standing(after, 1300)).toEqual([]);
    if (carry === Stop) {
      expect(standing(after, 1500)).toEqual(['L^-']);
      expect(notice).toBeNull();
    } else {
      expect(standing(after, 1500)).toEqual(['L^R', 'R^-']);
      // P が終わるのは 1300 年。結果が戻る年を終了年と言わない。
      expect(notice).toContain('1500年には存在しないため');
      expect(notice).toContain('最上位になります');
    }
  });

  it('面がほかの国に移り、結合の結果が消えた年に置き場が終わっても予告しない（B1100）', () => {
    const root = project([
      rec('K', [500, 1100, agg('K')]),
      rec('k', [500, 1100, tile('k', 0, 'K')]),
      rec('L', [500, undefined, tile('L', 1)], [1200, undefined, tile('L', 1, 'N')]),
      rec('N', [1200, undefined, agg('N')]),
      rec('P', [500, 1300, tile('P', 4)]),
    ]);
    const targets = ['K', 'L'];
    const after = commitMerge(root, targets, Carry, parentExisting(fid('P')));
    expectClean(after);
    expect(standing(after, 1300)).toEqual(['L^N', 'N^-']);
    expect(mergeParentAbsenceNotice(root.histories, fid('P'), 'P', Y(1000), targets.map(fid), calendar, undefined, Carry)).toBeNull();
  });
});
