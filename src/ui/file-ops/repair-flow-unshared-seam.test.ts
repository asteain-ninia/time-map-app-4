// 読み込みの修復の板: 共有頂点でつながっていない境（座標が同じで id が違う頂点・T 字の継ぎ目）の行。
//
// 行の文は文言の表から引く。検査は知らせるだけで、選択肢は「そのまま残す」1 つ（既定）。押せば記録を
// 変えずに開き、残した行として数える。検出はまだ `checkConsistency` に入れていないので、最後の確かめでは
// 残した行が出てこない（入れた後も「残した行」として除かれる）。
//
//   npx vitest run src/ui/file-ops/repair-flow-unshared-seam.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createLeafFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import {
  INCONSISTENCY,
  REPAIR_OPTION,
  UNSHARED_SEAM_DETAIL,
  detectUnsharedSeamInconsistencies,
  type DomainProject,
  type FeatureHistory,
  type Inconsistency,
} from '../../domain/persistence/index';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

import {
  REPAIR_OUTCOME,
  allChoicesMade,
  applyChosenRepairs,
  buildRepairRows,
  defaultRepairChoices,
  describeInconsistency,
  describeInconsistencyDetail,
} from './repair-flow';
import { INCONSISTENCY_LABEL_TEXT, REPAIR_DETAIL_TEXT, REPAIR_FLOW_TEXT } from './strings';

const row = (detail: string): Inconsistency => ({
  kind: INCONSISTENCY.UnsharedSeam,
  featureIds: [asFeatureId('A'), asFeatureId('B')],
  featureNames: ['甲国', '乙国'],
  atTime: timePointYear(0),
  detail,
});

type Corner = readonly [string, number, number];
const square = (id: string, name: string, corners: readonly Corner[]): FeatureHistory => ({
  featureId: asFeatureId(id),
  series: normalizeSeries(
    [
      createAnchorEntry(
        createAnchor(
          asAnchorId(`${id}-0`),
          createAnchorSnapshot(
            [
              createLeafFeature(
                asFeatureId(id),
                createBasicAttributes(name, 0, 9999),
                createColorInfo(true, '#102030', '#405060', '#708090'),
                createShape([createTerritoryRing(asRingId(`${id}-r`), corners.map(([v]) => asVertexId(v)))]),
              ),
            ],
            createVertexStore(corners.map(([v, lon, lat]) => createVertex(asVertexId(v), { lon, lat }))),
          ),
        ),
        timePointYear(0),
        null,
      ),
    ],
    CAL,
  ),
});

describe('修復の板: 共有頂点でつながっていない境の行', () => {
  it('種類の名前と対象（2 つの地物の名前）を表の文で出す', () => {
    expect(describeInconsistency(row(UNSHARED_SEAM_DETAIL.TJunction))).toBe(
      REPAIR_FLOW_TEXT.describe(INCONSISTENCY_LABEL_TEXT.unsharedSeam, '甲国、乙国'),
    );
  });

  it('細かい理由は、どの形かで文を引く', () => {
    expect(describeInconsistencyDetail(row(UNSHARED_SEAM_DETAIL.SameCoordinate))).toBe(
      REPAIR_DETAIL_TEXT.sameCoordinateDifferentVertex,
    );
    expect(describeInconsistencyDetail(row(UNSHARED_SEAM_DETAIL.TJunction))).toBe(REPAIR_DETAIL_TEXT.tJunction);
  });

  it('選択肢は「そのまま残す」1 つで、既定で選ばれ、押すと記録を変えずに開いて残した行に数える', () => {
    const root: DomainProject = {
      histories: [
        square('A', '甲国', [['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]]),
        square('B', '乙国', [['b0', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['b3', 10, 10]]),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const inconsistencies = detectUnsharedSeamInconsistencies(root.histories, CAL);
    const report = { ok: inconsistencies.length === 0, inconsistencies };
    const rows = buildRepairRows(report, { project: root, calendar: CAL });
    expect(rows.map((r) => r.options.map((o) => o.id))).toEqual([[REPAIR_OPTION.KeepUnsharedSeam]]);
    const choices = defaultRepairChoices(rows);
    expect(allChoicesMade(rows, choices)).toBe(true);
    const result = applyChosenRepairs(root, rows, choices, CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (result.outcome !== REPAIR_OUTCOME.Applied) return;
    expect(result.project).toBe(root);
    expect(result.kept).toEqual(report.inconsistencies);
  });
});
