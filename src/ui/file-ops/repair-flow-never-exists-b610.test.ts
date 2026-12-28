// B610: どの年にも存在しない記録の行（年を持たない）にも、先の行の修復で解けていたら直し方を当てない。
// あわせて、「そのまま残した」に数えるのは、修復の後も残っている不整合だけにする。
//
//   npx vitest run src/ui/file-ops/repair-flow-never-exists-b610.test.ts

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { createLeafFeature, type Feature } from '../../domain/feature';
import {
  INCONSISTENCY,
  NEVER_EXISTS_DETAIL,
  REPAIR_OPTION,
  checkConsistency,
  type DomainProject,
  type FeatureHistory,
  type RepairOptionId,
} from '../../domain/persistence/index';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import type { Vertex } from '../../domain/vertex';

import {
  REPAIR_OUTCOME,
  applyChosenRepairs,
  buildRepairRows,
  defaultRepairChoices,
  setRepairChoice,
  type RepairRow,
} from './repair-flow';

const CAL = getCalendar('gregorian');

type Span = readonly [start: number, end: number | null, feature: Feature, vertices?: readonly Vertex[]];

function history(owner: string, spans: readonly Span[]): FeatureHistory {
  return {
    featureId: fid(owner),
    series: {
      entries: spans.map(([start, end, feature, vertices = []], i) => ({
        anchor: anchorOf(`anchor-${owner}-${String(i)}`, [feature], vertices),
        start: timePointYear(start),
        end: end === null ? null : timePointYear(end),
      })),
    },
  };
}

const projectOf = (histories: readonly FeatureHistory[]): DomainProject => ({
  histories,
  settings: DEFAULT_SETTINGS,
  baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});

const c = leafTile('C', 0, 0, 10, 10, 'P');
const p = leafTile('P', 80, 0, 10, 10);
const d = ((): { feature: Feature; vertices: readonly Vertex[] } => {
  const tile = leafTile('D', 10, 0, 10, 10, 'P', [c]);
  if (tile.feature.kind !== 'leaf') throw new Error('leaf');
  const { id, attributes, color, shape } = tile.feature;
  return {
    feature: createLeafFeature(id, attributes, color, shape, { parentId: fid('P'), directDomain: true }),
    vertices: tile.vertices,
  };
})();

const rowsOf = (project: DomainProject): readonly RepairRow[] =>
  buildRepairRows(checkConsistency(project, CAL), { project, calendar: CAL });

const labels = (rows: readonly RepairRow[]): string[] =>
  rows.map(({ inconsistency: i }) =>
    `${i.kind === INCONSISTENCY.TimeConflict ? 'time' : i.detail ?? i.kind}:${i.featureIds.map(String).join(',')}`);

/** 既定の選択から、`pick` が返した行だけ選び直して当てる。 */
function apply(project: DomainProject, pick: (row: RepairRow) => RepairOptionId | undefined) {
  const rows = rowsOf(project);
  let choices = defaultRepairChoices(rows);
  for (const row of rows) {
    const id = pick(row);
    if (id !== undefined) choices = setRepairChoice(choices, row.index, id);
  }
  const result = applyChosenRepairs(project, rows, choices, CAL);
  if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(result.outcome);
  return result;
}

const dropNever = (row: RepairRow): RepairOptionId | undefined =>
  row.inconsistency.detail === NEVER_EXISTS_DETAIL.DirectDomain ? REPAIR_OPTION.DropTopologyFeature : undefined;

/**
 * 国 P の歴史の錨の順が逆になっており、1200 年から始まる直轄領 D がどの年にも存在しないと解釈されるファイル。P の
 * 古いほうの記録は 1 枚の面で、D の開始年より古い 1100 年に終わるため、D は「上位領域が終わった後に最上位で残る
 * 直轄領」とも解釈されない（B674）。
 */
function reversedParent(extra: readonly FeatureHistory[] = []): DomainProject {
  return projectOf([
    history('P', [
      [1200, null, aggregate('P')],
      [1000, 1100, p.feature, p.vertices],
    ]),
    history('C', [[1200, null, c.feature, c.vertices]]),
    history('D', [[1200, null, d.feature, d.vertices]]),
    ...extra,
  ]);
}

describe('B610: 先の行の修復で存在するようになった直轄領', () => {
  it('前提: 時間の矛盾の行の後に、どの年にも存在しない直轄領の行が並ぶ', () => {
    expect(labels(rowsOf(reversedParent()))).toEqual(['time:P', `${NEVER_EXISTS_DETAIL.DirectDomain}:D`]);
  });

  it('「読み込みから除外」を選んでいても、除外しない', () => {
    const project = reversedParent();
    const result = apply(project, dropNever);
    expect(result.project.histories.find((h) => h.featureId === fid('D'))).toBe(project.histories[2]);
    expect(checkConsistency(result.project, CAL).inconsistencies).toEqual([]);
  });

  it('既定の「そのまま残す」なら、残した記録に数えない', () => {
    expect(apply(reversedParent(), () => undefined).kept ?? []).toEqual([]);
  });

  it('修復の後もどの年にも存在しない直轄領は、選んだとおりその記録だけを除外する', () => {
    const e = leafTile('E', 40, 0, 10, 10);
    const q = leafTile('Q', 60, 0, 10, 10);
    if (e.feature.kind !== 'leaf') throw new Error('leaf');
    const orphanDomain = createLeafFeature(e.feature.id, e.feature.attributes, e.feature.color, e.feature.shape, {
      parentId: fid('P'),
      directDomain: true,
    });
    const project = reversedParent([
      history('E', [[500, 600, orphanDomain, e.vertices]]),
      history('Q', [[1000, null, q.feature, q.vertices]]),
    ]);
    expect(labels(rowsOf(project))).toEqual([
      'time:P',
      `${NEVER_EXISTS_DETAIL.DirectDomain}:D`,
      `${NEVER_EXISTS_DETAIL.DirectDomain}:E`,
    ]);
    const result = apply(project, dropNever);
    expect(result.project.histories.map((h) => String(h.featureId))).toEqual(['P', 'C', 'D', 'Q']);
  });
});

describe('B610: 「そのまま残した」に数えるのは、修復の後も残っている不整合だけ', () => {
  it('残すと選んだ重なりが、後の行の除外で解けたら数えない。残った重なりは数える', () => {
    const tile = (id: string, x: number): FeatureHistory => {
      const t = leafTile(id, x, 0, 10, 10);
      return history(id, [[1000, null, t.feature, t.vertices]]);
    };
    // A と B、B と C、X と Y が重なる。
    const project = projectOf([tile('A', 0), tile('B', 6), tile('C', 12), tile('X', 40), tile('Y', 45)]);
    const rows = rowsOf(project);
    expect(rows.map((r) => r.inconsistency.featureIds.map(String).join(','))).toEqual(['A,B', 'B,C', 'X,Y']);
    const result = apply(project, (row) => {
      if (!row.inconsistency.featureIds.includes(fid('C'))) return REPAIR_OPTION.KeepOverlap;
      return REPAIR_OPTION.DropOverlappingFeature;
    });
    const left = checkConsistency(result.project, CAL).inconsistencies.map((i) => i.featureIds.map(String).join(','));
    expect([...new Set(left)]).toEqual(['X,Y']);
    expect(result.kept?.map((k) => k.featureIds.map(String).join(','))).toEqual(['X,Y']);
  });
});
