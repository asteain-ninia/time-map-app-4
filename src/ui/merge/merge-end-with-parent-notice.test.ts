// 下位領域ごと終わる上位領域の下に結果地物を置く結合で、確認の予告が確定した記録と同じこと（B730）。土地の続く主体が
// あれば、結果地物は上位領域が終わる年から最上位で続き、上位領域が戻る年にその下へ戻る。

import { describe, expect, it } from 'vitest';

import { parentExisting } from '../../domain/affiliation/decision';
import { setEndWithChildren } from '../../domain/anchor-series';
import { fid } from '../../domain/deletion/fixtures';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { featuresAt } from '../live-lookup';
import { mergeParentAbsenceNotice } from '../shell/parent-absence-notice';
import { PARENT_ABSENCE_STRINGS } from '../strings';
import { agg, calendar, commitMerge, project, rec, tile, Y, type Histories } from './fixtures-commit-merge';

const ending = (h: Histories[number]): Histories[number] => ({ ...h, series: setEndWithChildren(h.series, Y(1200), true, calendar) });
const face = (id: string, at: number, parent?: string) => rec(id, [1000, undefined, tile(id, at, parent)]);
const U = ending(rec('U', [1000, 1200, agg('U')]));
const RETURNING = ending(rec('U', [1000, 1200, agg('U')], [1500, undefined, agg('U')]));
const said = (year: number) => ({ label: `${String(year)}年`, that: 'その年' });

describe('下位領域ごと終わる上位領域の下に結果地物を置く結合の予告', () => {
  it.each([
    ['上位領域が戻らない', [U, face('C', 3, 'U'), face('A', 0), face('B', 1)], ['A', 'B'], [1200, null]],
    ['上位領域が戻る', [RETURNING, face('C', 3, 'U'), face('A', 0), face('B', 1)], ['A', 'B'], [1200, 1500]],
    ['主体の 1 つは元からこの上位領域の下にある', [RETURNING, face('C', 1, 'U'), face('A', 0)], ['A', 'C'], [1200, 1500]],
    ['主体が全部この上位領域の下にあり、一緒に終わる', [RETURNING, face('A', 0, 'U'), face('B', 1, 'U')], ['A', 'B'], null],
  ] as [string, Histories, string[], [number, number | null] | null][])('%s', (_title, histories, targets, top) => {
    const root = project(histories);
    const notice = mergeParentAbsenceNotice(root.histories, fid('U'), '北州', Y(1100), targets.map(fid), calendar);
    expect(notice).toBe(top === null ? null
      : PARENT_ABSENCE_STRINGS.parentEnds('北州', said(top[0]), top[1] === null ? null : said(top[1])));
    const after = commitMerge(root, targets, undefined, parentExisting(fid('U')), Y(1100));
    const placeAt = (year: number): string => {
      const features = new Map(featuresAt(after, Y(year)).map((f) => [f.id, f]));
      const result = features.get(fid('R'));
      return result === undefined ? '居ない' : String(effectiveParentId(result, features) ?? '最上位');
    };
    expect([1199, 1200, 1499, 1500].map(placeAt))
      .toEqual(['U', ...(top === null ? ['居ない', '居ない', 'U'] : ['最上位', '最上位', top[1] === null ? '最上位' : 'U'])]);
  });
});
