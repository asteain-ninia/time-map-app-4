// B432 の同型: 存続期間の編集で所属の輪を断る文で、上位領域がその年に自分の記録を
// 持たなくても、名前を空にしない。輪の判定は記録をたどる（輪を作ると集約地物が
// 存在しなくなる形も断る）ので断ること自体は変えず、名前は所有者が付けた名前を
// ほかの年の記録から引く。
//
//   npx vitest run src/domain/affiliation/interval-parent-cycle.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../anchor-series';
import { anchorOf, fid, leafTile } from '../deletion/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { parentCycleByIntervalEdit } from './interval-parent-cycle';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

/**
 * 編集の前: F は最上位（0 年から）、B は 0〜1000 年だけ自分の記録を持つ。編集の後: F の記録は 1500
 * 年から B の下で、同じ歴史の錨に B の写し（F の下）が載っている。1500 年に B の自分の
 * 記録はないが、記録をたどると B は F の下にあるため循環する。
 */
function histories(withOwnB: boolean): { before: FeatureHistory[]; after: FeatureHistory[] } {
  const fTop = leafTile('F', 0, 0, 10, 10);
  const fUnderB = leafTile('F', 0, 0, 10, 10, 'B');
  const bUnderF = leafTile('B', 10, 0, 10, 10, 'F');
  const bTop = leafTile('B', 10, 0, 10, 10);
  const before: FeatureHistory[] = [
    {
      featureId: fid('F'),
      series: { entries: [createAnchorEntry(anchorOf('anc-F-0', [fTop.feature], fTop.vertices), Y(0), null)] },
    },
  ];
  const after: FeatureHistory[] = [
    {
      featureId: fid('F'),
      series: {
        entries: [
          createAnchorEntry(
            anchorOf('anc-F-1500', [fUnderB.feature, bUnderF.feature], [...fUnderB.vertices, ...bUnderF.vertices]),
            Y(1500),
            null,
          ),
        ],
      },
    },
  ];
  if (withOwnB) {
    const bHistory: FeatureHistory = {
      featureId: fid('B'),
      series: { entries: [createAnchorEntry(anchorOf('anc-B-0', [bTop.feature], bTop.vertices), Y(0), Y(1000))] },
    };
    before.push(bHistory);
    after.push(bHistory);
  }
  return { before, after };
}

describe('B432: 存続期間の編集で輪を断るとき、上位領域の名前を空にしない', () => {
  it('上位領域の自分の記録がその年に無くても、ほかの年の記録の名前を出す', () => {
    const { before, after } = histories(true);
    expect(parentCycleByIntervalEdit(before, after, fid('F'), calendar)).toEqual({
      at: Y(1500),
      parentId: fid('B'),
      parentName: 'leaf-B',
    });
  });

  it('上位領域の自分の系列が無くても、錨に載った写しの名前を出す', () => {
    const { before, after } = histories(false);
    expect(parentCycleByIntervalEdit(before, after, fid('F'), calendar)?.parentName).toBe('leaf-B');
  });
});

describe('仮決定 74: 輪になる年に居て名前の無い上位領域は id で呼ぶ', () => {
  it('別年の記録に名前があっても、その年の記録が名前なしなら id', () => {
    const fUnderB = leafTile('F', 0, 0, 10, 10, 'B');
    const bUnderF = leafTile('B', 10, 0, 10, 10, 'F');
    const bNamed = leafTile('B', 10, 0, 10, 10);
    const bNameless = { ...bUnderF.feature, attributes: { ...bUnderF.feature.attributes, name: '' } };
    const before: FeatureHistory[] = [
      {
        featureId: fid('B'),
        series: { entries: [createAnchorEntry(anchorOf('anc-B-0', [bNamed.feature], bNamed.vertices), Y(0), Y(1000))] },
      },
    ];
    const after: FeatureHistory[] = [
      {
        featureId: fid('F'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-F-1500', [fUnderB.feature], fUnderB.vertices), Y(1500), null),
          ],
        },
      },
      {
        featureId: fid('B'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-B-0', [bNamed.feature], bNamed.vertices), Y(0), Y(1000)),
            createAnchorEntry(anchorOf('anc-B-1500', [bNameless], bUnderF.vertices), Y(1500), null),
          ],
        },
      },
    ];
    expect(parentCycleByIntervalEdit(before, after, fid('F'), calendar)).toEqual({
      at: Y(1500),
      parentId: fid('B'),
      parentName: 'B',
    });
  });
});
