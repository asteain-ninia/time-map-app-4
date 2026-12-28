import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { createAggregateFeature, createPointFeature, type Feature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asVertexId } from '../../domain/ids';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import {
  INCONSISTENCY,
  NEVER_EXISTS_DETAIL,
  REPAIR_OPTION,
  checkConsistency,
  type ConsistencyReport,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import {
  DEFAULT_BASEMAP,
  DEFAULT_SETTINGS,
  DEFAULT_UI_SETTINGS,
  singleAnchorHistory,
  squareLeaf,
} from '../../domain/persistence/fixtures';

import {
  EMPTY_REPAIR_CHOICES,
  REPAIR_OUTCOME,
  allChoicesMade,
  applyChosenRepairs,
  buildRepairRows,
  describeInconsistency,
  setRepairChoice,
} from './repair-flow';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

/** A project whose single point references a vertex absent from its store. */
function projectWithMissingVertex(): DomainProject {
  // The point references `pt-v`, but the store contains a DIFFERENT vertex id, so
  // U14 detects MissingVertexReference (FR-106 a).
  const point = createPointFeature(
    asFeatureId('pt-1'),
    createBasicAttributes('首都', 0, 50),
    COLOR,
    asVertexId('pt-v'),
    { kindLabel: '都市' },
  );
  const otherVertex = createVertex(asVertexId('other-v'), createCoordinate(0, 0));
  const store = createVertexStore([otherVertex]);
  const anchor = createAnchor(asAnchorId('pt-1-anc'), createAnchorSnapshot([point], store));
  const history: FeatureHistory = {
    featureId: asFeatureId('pt-1'),
    series: normalizeSeries([createAnchorEntry(anchor, timePointYear(0), null)], CAL),
  };
  return {
    histories: [history],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: {
      source: '@preset/equirectangular-world',
      meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
    },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('buildRepairRows + describeInconsistency (FR-106 一覧, 動的選択肢)', () => {
  it('builds one row per inconsistency with per-kind options from U14', () => {
    const project = projectWithMissingVertex();
    const report = checkConsistency(project, CAL);
    expect(report.ok).toBe(false);
    expect(report.inconsistencies.length).toBeGreaterThan(0);

    const rows = buildRepairRows(report);
    expect(rows.length).toBe(report.inconsistencies.length);
    const missingRow = rows.find(
      (r) => r.inconsistency.kind === 'missing-vertex-reference',
    );
    expect(missingRow).toBeDefined();
    // The option list is the U14-supplied list for THIS kind (動的, 過剰共有しない).
    expect(missingRow?.options.map((o) => o.id)).toContain(
      REPAIR_OPTION.DropFeatureWithMissingVertex,
    );
  });

  it('describeInconsistency yields a Japanese summary naming the feature', () => {
    const report = checkConsistency(projectWithMissingVertex(), CAL);
    const text = describeInconsistency(report.inconsistencies[0]!);
    expect(text).toContain('存在しない頂点参照');
    expect(text).toContain('首都');
  });
});

describe('allChoicesMade (受け入れ基準 3 / 教訓 5.18 空は正当値)', () => {
  it('an EMPTY report is trivially complete (no choices needed)', () => {
    expect(allChoicesMade([], EMPTY_REPAIR_CHOICES)).toBe(true);
  });

  it('incomplete until every row has a choice', () => {
    const report = checkConsistency(projectWithMissingVertex(), CAL);
    const rows = buildRepairRows(report);
    expect(allChoicesMade(rows, EMPTY_REPAIR_CHOICES)).toBe(false);
    let choices = EMPTY_REPAIR_CHOICES;
    for (const row of rows) {
      choices = setRepairChoice(choices, row.index, row.options[0]!.id);
    }
    expect(allChoicesMade(rows, choices)).toBe(true);
  });
});

describe('applyChosenRepairs (教訓 5.22 / 受け入れ基準 3)', () => {
  it('returns Incomplete when a row has no chosen option', () => {
    const report = checkConsistency(projectWithMissingVertex(), CAL);
    const rows = buildRepairRows(report);
    const result = applyChosenRepairs(projectWithMissingVertex(), rows, EMPTY_REPAIR_CHOICES, CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Incomplete);
  });

  it('applies the chosen repair, re-validates, and yields a clean project', () => {
    const project = projectWithMissingVertex();
    const report = checkConsistency(project, CAL);
    const rows = buildRepairRows(report);
    let choices = EMPTY_REPAIR_CHOICES;
    for (const row of rows) {
      choices = setRepairChoice(choices, row.index, row.options[0]!.id);
    }
    const result = applyChosenRepairs(project, rows, choices, CAL);
    expect(result.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (result.outcome === REPAIR_OUTCOME.Applied) {
      // The repaired project is a NEW instance and is fully consistent.
      const recheck: ConsistencyReport = checkConsistency(result.project, CAL);
      expect(recheck.ok).toBe(true);
      // The input project was never mutated (教訓 5.22).
      expect(checkConsistency(project, CAL).ok).toBe(false);
    }
  });
});

// 対象の行を修復して消しても、新たな食い違いが生じた場合は「直った」とみなさない（受け入れ基準
// 5）。集約地物のただ 1 つの下位領域が頂点を欠いており、その下位領域を除外すると、集約地物はどの
// 年にも存在しなくなる（修復前には無かった行）。
describe('applyChosenRepairs — a repair that manufactures a NEW inconsistency is not Applied', () => {
  function aggregateWithMissingVertexChild(): DomainProject {
    const child = squareLeaf('bh-child', '子', 0, 0);
    const childFeature: Feature = { ...child.feature, parentId: asFeatureId('bh-agg') };
    const agg = createAggregateFeature(
      asFeatureId('bh-agg'),
      createBasicAttributes('連邦', 0, 100),
      COLOR,
    );
    // 下位領域は自分の歴史の錨に置く（置き場は 1 通り）。4 つの頂点のうち 3 つだけを持つ → 「頂点が見つからない」行。
    return {
      histories: [
        singleAnchorHistory('bh-agg', [agg], createVertexStore([])),
        singleAnchorHistory('bh-child', [childFeature], createVertexStore(child.vertices.slice(0, 3))),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
  }

  it('dropping the sole child leaves the aggregate never existing → Unresolved, with the new row', () => {
    const project = aggregateWithMissingVertexChild();
    const report = checkConsistency(project, CAL);
    // 前提: 修復の前は頂点の欠けだけで、集約地物の行は無い。
    expect(report.inconsistencies.map((i) => i.kind)).toEqual([INCONSISTENCY.MissingVertexReference]);
    const rows = buildRepairRows(report);
    const choices = setRepairChoice(EMPTY_REPAIR_CHOICES, rows[0]!.index, REPAIR_OPTION.DropFeatureWithMissingVertex);

    const result = applyChosenRepairs(project, rows, choices, CAL);

    expect(result.outcome).toBe(REPAIR_OUTCOME.Unresolved);
    if (result.outcome !== REPAIR_OUTCOME.Unresolved) return;
    const remaining = result.remaining.inconsistencies;
    expect(remaining.some((i) => i.kind === INCONSISTENCY.MissingVertexReference)).toBe(false);
    expect(
      remaining.some(
        (i) => i.kind === INCONSISTENCY.ShapePreservation && i.detail === NEVER_EXISTS_DETAIL.Aggregate,
      ),
    ).toBe(true);
  });
});
