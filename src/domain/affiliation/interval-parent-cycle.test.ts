// 存続期間の編集が所属の輪を作るときの断り（B346）で、上位領域の名前が空にならないこと。
//
// 輪の判定は記録の指す親をたどるので、上位領域 P がその年に自分の歴史を持たなくても（終わった上位領域を
// 指したままの記録など）、ほかの地物の記録の中で P が編集した地物 F の下に居れば輪として断る。そのとき
// P の名前をその年の P の記録から引くと引けず、文が「「」」と空になっていた（B432 と同じ形）。名前が
// 引けないときは id を出す（名前の無い地物で `featureDisplayName` が id へ落とす決まり、教訓 5.30）。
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

describe('parentCycleByIntervalEdit の上位領域の名前', () => {
  it('上位領域がその年に自分の記録を持たなくても、名前を空にせず id を出す', () => {
    // P の自分の歴史は 1000 年で終わっている。1500 年の F の記録では F が P の下、P が F の下と
    // 互いを指す（P は F の記録の中にだけ居る）。編集の前は F が最上位だったので、1500 年の所属は
    // 編集が作ったもので、輪として断る対象になる。
    const pTile = leafTile('gone-parent', 0, 0, 10, 10);
    const pHistory: FeatureHistory = {
      featureId: fid('gone-parent'),
      series: { entries: [createAnchorEntry(anchorOf('anc-p-0', [pTile.feature], pTile.vertices), Y(0), Y(1000))] },
    };
    const fBefore = leafTile('F', 20, 0, 10, 10);
    const before: FeatureHistory[] = [
      pHistory,
      {
        featureId: fid('F'),
        series: { entries: [createAnchorEntry(anchorOf('anc-f-before', [fBefore.feature], fBefore.vertices), Y(1500), null)] },
      },
    ];
    const fAfter = leafTile('F', 20, 0, 10, 10, 'gone-parent');
    const pUnderF = leafTile('gone-parent', 0, 0, 10, 10, 'F');
    const after: FeatureHistory[] = [
      pHistory,
      {
        featureId: fid('F'),
        series: {
          entries: [
            createAnchorEntry(
              anchorOf('anc-f-after', [fAfter.feature, pUnderF.feature], [...fAfter.vertices, ...pUnderF.vertices]),
              Y(1500),
              null,
            ),
          ],
        },
      },
    ];

    expect(parentCycleByIntervalEdit(before, after, fid('F'), calendar)).toEqual({
      at: Y(1500),
      parentId: fid('gone-parent'),
      parentName: 'gone-parent',
    });
  });
});
