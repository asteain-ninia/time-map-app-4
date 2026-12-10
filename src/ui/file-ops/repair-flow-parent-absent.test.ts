// 読み込みの修復の板: 上位領域にかかわる行の理由と選択肢の文（B191 の段階 2）。
//
// その年に存在しない上位領域を指す記録は、その年は最上位と読むので行に出ない。行に出るのは、どの年にも存在しない
// 上位領域を指す記録（dangling-parent）と、上位領域が存在しない年に残る直轄領（direct-domain-parent-absent）。
// 理由の文は `repair-flow.ts` の DETAIL_TEXT（文字列の鍵の表なので、足し忘れても型では落ちない）から引く。
//
//   npx vitest run src/ui/file-ops/repair-flow-parent-absent.test.ts

import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../../domain/ids';
import {
  HIERARCHY_DETAIL_DIRECT_DOMAIN_PARENT_ABSENT,
  INCONSISTENCY,
  REPAIR_OPTION,
  repairOptionsFor,
  type Inconsistency,
} from '../../domain/persistence/index';

import { describeInconsistencyDetail, repairOptionText } from './repair-flow';
import { REPAIR_DETAIL_TEXT } from './strings';

const row = (detail: string): Inconsistency => ({
  kind: INCONSISTENCY.TreeTopology,
  featureIds: [asFeatureId('D')],
  featureNames: ['王国 直轄領'],
  detail,
});

describe('修復の板: 上位領域にかかわる行', () => {
  it('上位領域が存在しない年に残る直轄領の行: 理由の文と、既定の「その年の間だけ直轄領を無くす」', () => {
    const inc = row(HIERARCHY_DETAIL_DIRECT_DOMAIN_PARENT_ABSENT);
    expect(describeInconsistencyDetail(inc)).toBe(REPAIR_DETAIL_TEXT.directDomainParentAbsent);
    expect(REPAIR_DETAIL_TEXT.directDomainParentAbsent).toBe('直轄領ですが、この年には上位領域が存在しません。');
    const options = repairOptionsFor(inc);
    expect(options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.RemoveDirectDomainWhereParentAbsent,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    expect(repairOptionText(options[0]!, inc)).toBe(
      '上位領域が存在しない年の間だけ、この直轄領を無くします（上位領域が存在する年の記録はそのまま残ります）。',
    );
  });

  it('どの年にも存在しない上位領域を指す行: 理由の文がそう言う', () => {
    expect(describeInconsistencyDetail(row('dangling-parent'))).toBe(REPAIR_DETAIL_TEXT.danglingParent);
    expect(REPAIR_DETAIL_TEXT.danglingParent).toBe('上位領域として指している地物が、どの年にも存在しません。');
  });
});
