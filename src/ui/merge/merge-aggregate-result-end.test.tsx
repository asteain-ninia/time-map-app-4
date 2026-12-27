// 国どうしの結合の結果地物に、結合対象のうち最も遅い終了年を写す（所有者の答え 2026-12-11 の B77、要件定義書 §4.7 原則 15）。
//
//   npx vitest run src/ui/merge/merge-aggregate-result-end.test.tsx

import { describe, expect, it } from 'vitest';

import { editFeatureInterval } from '../../domain/affiliation/interval-edit';
import { CARRY_ACROSS_ABSENCE, type CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import { deleteAnchor } from '../../domain/anchor-series';
import { CREATE_TERMINAL, parentCreateWithTerminal, parentNone } from '../../domain/merge/index';
import { fid } from '../../domain/deletion/fixtures';
import { agg, calendar, commitMerge, expectClean, project, rec, standing, tile, type Histories } from './fixtures-commit-merge';
import type { DomainProject } from '../../domain/persistence/index';

/** 国 `id`（終了年 `end`。無ければ続く）と、終わらない州 1 つ。 */
const nation = (id: string, column: number, end?: number): Histories => [
  rec(id, [500, end, agg(id)]),
  rec(id.toLowerCase(), [500, undefined, tile(id.toLowerCase(), column, id)]),
];
const endOf = (root: DomainProject, id: string): number | null | undefined => {
  const last = root.histories.find((h) => h.featureId === fid(id))?.series.entries.at(-1);
  return last === undefined ? undefined : (last.end?.year ?? null);
};
const { Stop, Carry } = CARRY_ACROSS_ABSENCE;

describe('国どうしの結合の結果地物の終了年', () => {
  it.each([
    ['どちらも 1500 年に終わるなら 1500 年', 1500, 1500, 1500],
    ['終了年が違うなら、遅いほう', 1400, 1600, 1600],
    ['1 つでも終わらないなら、終了年は無い', 1500, undefined, null],
  ])('%s', (_title, p, q, expected) => {
    const after = commitMerge(project([...nation('P', 0, p), ...nation('Q', 1, q)]), ['P', 'Q']);
    expect(endOf(after, 'R')).toBe(expected);
    expect(standing(after, 1300)).toEqual(['R^-', 'p^R', 'q^R']);
    expectClean(after);
  });

  it('終わった後の州の歴史の錨を削除しても、州は結果地物の下に入らず、結果地物は終わったまま', () => {
    const after = commitMerge(project([...nation('P', 0, 1500), ...nation('Q', 1, 1500)]), ['P', 'Q']);
    expect(standing(after, 1500)).toEqual(['p^-', 'q^-']);
    const at1500 = after.histories.find((h) => h.featureId === fid('p'))!.series.entries.find((e) => e.start.year === 1500)!.anchor.id;
    const edited = editFeatureInterval(after.histories, fid('p'), (series) => deleteAnchor(series, at1500, calendar), calendar);
    if (!edited.ok) throw new Error(JSON.stringify(edited));
    expect(standing(project([...edited.histories]), 1600)).toEqual(['p^-', 'q^-']);
  });

  it('終わって再び存在する国は、その年から元の国として存在する', () => {
    const after = commitMerge(
      project([rec('P', [500, 1500, agg('P')], [1800, undefined, agg('P')]), rec('p', [500, undefined, tile('p', 0, 'P')]), ...nation('Q', 1, 1500)]),
      ['P', 'Q'],
    );
    expect(endOf(after, 'R')).toBe(1500);
    expect(standing(after, 1800)).toEqual(['P^-', 'p^P', 'q^-']);
    expectClean(after);
  });

  it('新しく作る上位領域には、終了年を書かない（下位領域が居ない年は存在しない）', () => {
    const after = commitMerge(
      project([...nation('P', 0, 1500), ...nation('Q', 1, 1500)]), ['P', 'Q'], undefined, parentCreateWithTerminal({ name: '連合' }, { kind: CREATE_TERMINAL.NewTop }),
    );
    expect(endOf(after, 'F')).toBeNull();
    expect(endOf(after, 'R')).toBe(1500);
    expect(standing(after, 1500)).toEqual(['p^-', 'q^-']);
    expectClean(after);
  });
});

describe('国と 1 枚の面の結合の結果地物の終了年', () => {
  it.each([
    ['面が終わらないなら、終了年は無い', undefined, null],
    ['面のほうが遅く終わるなら、面の終了年', 1600, 1600],
    ['国のほうが遅く終わるなら、国の終了年', 1400, 1500],
  ])('%s', (_title, end, expected) => {
    const after = commitMerge(project([...nation('P', 0, 1500), rec('L', [500, end, tile('L', 1)])]), ['P', 'L']);
    expect(endOf(after, 'R')).toBe(expected);
    expectClean(after);
  });

  it.each<[string, CarryAcrossAbsence, number | null]>([
    ['結合後の地物に含めるなら、再び存在した面が続くので、終了年は無い', Carry, null],
    ['元の地物に戻すなら、残る国の終了年', Stop, 1500],
  ])('面が形を失って 1700 年に再び存在するとき、%s', (_title, carry, expected) => {
    const lost = rec('L', [500, undefined, tile('L', 1)], [1200, undefined, null], [1700, undefined, tile('L', 1)]);
    const after = commitMerge(project([...nation('P', 0, 1500), lost]), ['P', 'L'], carry, parentNone);
    expect(endOf(after, 'R')).toBe(expected);
    expect(standing(after, 1700)).toEqual(carry === Carry ? ['L^R', 'R^-', 'p^-'] : ['L^-', 'p^-']);
    expectClean(after);
  });
});
