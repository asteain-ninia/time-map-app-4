// 読み込みの修復の板: 線情報と面情報の頂点の共有の行（2026-12-10 の所有者の決定で足した検査）。
//
// 行の文は文言の表から引く。検査は報せるだけで直し方を持たないので、この行には選択肢が無く、
// ［修復して読み込む］は押せない（いまの動きの固定。そのまま残して開ける道を作るかは所有者に聞く）。
//
//   npx vitest run src/ui/file-ops/repair-flow-line-area.test.ts

import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../../domain/ids';
import {
  INCONSISTENCY,
  LINE_AREA_SHARED_VERTEX_DETAIL,
  type ConsistencyReport,
} from '../../domain/persistence/index';

import {
  allChoicesMade,
  buildRepairRows,
  defaultRepairChoices,
  describeInconsistency,
  describeInconsistencyDetail,
} from './repair-flow';
import { INCONSISTENCY_LABEL_TEXT, REPAIR_DETAIL_TEXT, REPAIR_FLOW_TEXT } from './strings';

const report: ConsistencyReport = {
  ok: false,
  inconsistencies: [
    {
      kind: INCONSISTENCY.LineAreaSharedVertex,
      featureIds: [asFeatureId('R'), asFeatureId('A')],
      featureNames: ['街道', '甲国'],
      detail: LINE_AREA_SHARED_VERTEX_DETAIL,
    },
  ],
};

describe('修復の板: 線情報と面情報の頂点の共有の行', () => {
  it('種類の名前と対象（線と面の名前）、細かい理由を表の文で出す', () => {
    const inc = report.inconsistencies[0]!;
    expect(describeInconsistency(inc)).toBe(
      REPAIR_FLOW_TEXT.describe(INCONSISTENCY_LABEL_TEXT.lineAreaSharedVertex, '街道、甲国'),
    );
    expect(describeInconsistencyDetail(inc)).toBe(REPAIR_DETAIL_TEXT.lineAreaSharedVertex);
  });

  it('選択肢は無く、この行があると［修復して読み込む］は押せない', () => {
    const rows = buildRepairRows(report);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.options).toEqual([]);
    expect(allChoicesMade(rows, defaultRepairChoices(rows))).toBe(false);
  });
});
