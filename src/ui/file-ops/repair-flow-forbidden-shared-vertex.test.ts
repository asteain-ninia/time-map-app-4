// 読み込みの修復の板: 頂点を共有できない組（線情報と面情報、点情報とほかの地物）の行
// （2026-12-10 の所有者の決定で足した検査）。
//
// 行の文は文言の表から引く。検査は報せるだけで直し方を持たないので、この行には選択肢が無く、
// ［修復して読み込む］は押せない（そのファイルは開けない。進め役の決定）。
//
//   npx vitest run src/ui/file-ops/repair-flow-forbidden-shared-vertex.test.ts

import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../../domain/ids';
import {
  FORBIDDEN_SHARED_VERTEX_DETAIL,
  INCONSISTENCY,
  type ConsistencyReport,
  type Inconsistency,
} from '../../domain/persistence/index';

import {
  allChoicesMade,
  buildRepairRows,
  defaultRepairChoices,
  describeInconsistency,
  describeInconsistencyDetail,
} from './repair-flow';
import { INCONSISTENCY_LABEL_TEXT, REPAIR_DETAIL_TEXT, REPAIR_FLOW_TEXT } from './strings';

const row = (detail: string, names: readonly [string, string]): Inconsistency => ({
  kind: INCONSISTENCY.ForbiddenSharedVertex,
  featureIds: [asFeatureId('X'), asFeatureId('Y')],
  featureNames: names,
  detail,
});

const report: ConsistencyReport = {
  ok: false,
  inconsistencies: [row(FORBIDDEN_SHARED_VERTEX_DETAIL.LineArea, ['街道', '甲国'])],
};

describe('修復の板: 頂点を共有できない組の行', () => {
  it('種類の名前と対象（2 つの地物の名前）を表の文で出す', () => {
    expect(describeInconsistency(report.inconsistencies[0]!)).toBe(
      REPAIR_FLOW_TEXT.describe(INCONSISTENCY_LABEL_TEXT.forbiddenSharedVertex, '街道、甲国'),
    );
  });

  it('細かい理由は、どの種類どうしかで文を引く', () => {
    const D = FORBIDDEN_SHARED_VERTEX_DETAIL;
    expect(describeInconsistencyDetail(row(D.LineArea, ['街道', '甲国']))).toBe(REPAIR_DETAIL_TEXT.lineAreaSharedVertex);
    expect(describeInconsistencyDetail(row(D.PointArea, ['都', '甲国']))).toBe(REPAIR_DETAIL_TEXT.pointAreaSharedVertex);
    expect(describeInconsistencyDetail(row(D.PointLine, ['港', '街道']))).toBe(REPAIR_DETAIL_TEXT.pointLineSharedVertex);
    expect(describeInconsistencyDetail(row(D.PointPoint, ['都', '砦']))).toBe(REPAIR_DETAIL_TEXT.pointPointSharedVertex);
  });

  it('選択肢は無く、この行があると［修復して読み込む］は押せない', () => {
    const rows = buildRepairRows(report);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.options).toEqual([]);
    expect(allChoicesMade(rows, defaultRepairChoices(rows))).toBe(false);
  });
});
