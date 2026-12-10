// B191 の形（上位領域 P の記録が途切れて再び現れ、下位領域 C は所属を外していない 1 本の錨で P を指す）を、
// 読み込みの検査に掛ける。材料は `hierarchy/fixtures-b191.ts`。

import { describe, expect, it } from 'vitest';

import { b191Root } from '../hierarchy/fixtures-b191';
import { getCalendar } from '../time/calendar';

import { checkConsistency } from './consistency';

const calendar = getCalendar('gregorian');

/** 報告を「種類:細目@年:地物」の文字列にする（並びは報告の順のまま）。 */
function issues(report: ReturnType<typeof checkConsistency>): string[] {
  return report.inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}@${i.atTime === undefined ? '' : String(i.atTime.year)}:${i.featureIds.map(String).join(',')}`,
  );
}

describe('B191 の形の材料を読み込みの検査に掛ける', () => {
  it('上位領域が存在しない 1500 年の C の dangling-parent だけを言う（ほかの食い違いを持たない材料）', () => {
    expect(issues(checkConsistency(b191Root(), calendar))).toEqual(['tree-topology:dangling-parent@1500:C']);
  });
});
