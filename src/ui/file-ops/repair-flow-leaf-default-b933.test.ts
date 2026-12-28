// 修復画面の「下位領域を持つ末端」行における既定の動作（B933）。先頭の修復方法をそのまま適用すればその行の問題は
// 解決し、解決できない場合だけ「そのまま残す」が先頭になる。以前は、ほかの行の修復（記録の置き場の移動・系列の並べ
// 直し・所属の輪の解除）が先に適用されて解決できるケースを、開いた時点の記録だけで「解決できない」と判定していた。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { aggregate, history, leafTile, randomHistories } from '../../domain/deletion/fixtures';
import { createLeafFeature, type Feature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import {
  KEEP_LEAF_WITH_CHILDREN_NOTE,
  REPAIR_OPTION,
  checkRepairConsistency,
  isLeafWithChildren,
  type DomainProject,
  type FeatureHistory,
  type Inconsistency,
} from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { createVertex, type Vertex } from '../../domain/vertex';
import { alignOpenedProject } from './align-opened-project';
import {
  REPAIR_OUTCOME,
  applyChosenRepairs,
  buildRepairRows,
  defaultRepairChoices,
  type RepairChoices,
  type RepairRow,
} from './repair-flow';

const CAL = getCalendar('gregorian');

interface Tile {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}

/** 面 1 つだけが載る歴史の錨の中身。 */
const oneOf = (tile: Tile): { readonly features: readonly Feature[]; readonly vertices: readonly Vertex[] } => ({
  features: [tile.feature],
  vertices: tile.vertices,
});

/** 座標の並びをそのまま外周にした面。 */
function polygon(id: string, corners: readonly (readonly [number, number])[], parentId?: string): Tile {
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`v-${id}-${String(i)}`), createCoordinate(lon, lat)));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 1),
    createColorInfo(true, '#102030', '#405060', '#708090'),
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
  return { feature, vertices };
}

/** ファイルを開くときと同じようにそろえた記録と、修復の画面の行。 */
function open(histories: readonly FeatureHistory[]): { readonly project: DomainProject; readonly rows: readonly RepairRow[] } {
  const loaded: DomainProject = { histories: [...histories], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
  const { project } = alignOpenedProject(loaded, CAL);
  return { project, rows: buildRepairRows(checkRepairConsistency(project, CAL), { project, calendar: CAL }) };
}

/** 選んだ方法を当てた後も「下位領域を持つ末端」のままの地物。 */
function leavesLeft(project: DomainProject, rows: readonly RepairRow[], choices: RepairChoices): readonly string[] {
  const result = applyChosenRepairs(project, rows, choices, CAL);
  if (!('project' in result)) throw new Error(result.outcome);
  return namesOf(checkRepairConsistency(result.project, CAL).inconsistencies);
}

const namesOf = (incs: readonly Inconsistency[]): readonly string[] => [
  ...new Set(incs.filter(isLeafWithChildren).map((i) => String(i.featureIds[0]))),
];

const defaultsOf = (rows: readonly RepairRow[], id: string): readonly (string | undefined)[] => [
  ...new Set(rows.filter((r) => isLeafWithChildren(r.inconsistency) && String(r.inconsistency.featureIds[0]) === id).map((r) => r.options[0]?.id)),
];

function expectSolvedByDefault(histories: readonly FeatureHistory[], id: string): void {
  const { project, rows } = open(histories);
  expect(defaultsOf(rows, id)).toEqual([REPAIR_OPTION.MaterializeDirectDomain]);
  expect(leavesLeft(project, rows, defaultRepairChoices(rows))).toEqual([]);
}

describe('「下位領域を持つ末端」の行の既定は、当てれば解ける方法（B933）', () => {
  it('下位領域の中身の違う記録が別の国の錨の中にもある: 置き場の行で片方になるので、直轄領を作る', () => {
    const town = leafTile('town', 0, 0, 11, 10, 'land');
    const copy = leafTile('town', 0, 0, 11, 10, 'union');
    const land = leafTile('land', 20, 0, 11, 10);
    expectSolvedByDefault(
      [
        history('town', [{ year: 1100, ...oneOf(town) }]),
        history('land', [{ year: 1000, ...oneOf(land) }]),
        history('union', [{ year: 1100, end: 1150, features: [aggregate('union'), copy.feature], vertices: copy.vertices }]),
      ],
      'land',
    );
  });

  it('末端の自分の記録と、下位領域の錨の中の記録とで上位領域が違う: 置き場の行で片方になるので、直轄領を作る', () => {
    const own = leafTile('land', 40, 0, 12, 10);
    const copy = leafTile('land', 40, 0, 12, 10, 'union');
    expectSolvedByDefault(
      [
        history('union', [
          { year: 1100, features: [aggregate('union')], vertices: [] },
          { year: 1300, features: [aggregate('union', 'land'), copy.feature], vertices: copy.vertices },
        ]),
        history('land', [{ year: 1100, ...oneOf(own) }]),
      ],
      'land',
    );
  });

  it('末端の歴史の錨が年の順に並んでいない: 並べ直した後に、直轄領を作る', () => {
    const land = leafTile('land', 0, 0, 20, 20);
    const town = leafTile('town', 0, 0, 10, 10, 'land');
    expectSolvedByDefault(
      [
        history('land', [{ year: 1200, ...oneOf(land) }, { year: 1100, ...oneOf(land) }]),
        history('town', [{ year: 1100, ...oneOf(town) }]),
      ],
      'land',
    );
  });

  it('直轄領を作れない形: 「そのまま残す」が先頭で、理由の 1 行が付く', () => {
    // town は land の斜めの辺のすぐ外にあり、辺から目盛り 2〜3 つぶん離れている。直轄領を組み立てられない。
    const land = polygon('land', [[0, 0], [7, 0], [0, 3]]);
    const town = polygon('town', [[6.8372093, 0.0697676], [9.8372093, 3.0697676], [8.6472094, 3.5797677], [5.6472094, 0.5797677]], 'land');
    const { rows } = open([
      history('land', [{ year: 1100, ...oneOf(land) }]),
      history('town', [{ year: 1100, ...oneOf(town) }]),
    ]);
    expect(defaultsOf(rows, 'land')).toEqual([REPAIR_OPTION.KeepLeafWithChildren]);
    expect(rows.find((r) => isLeafWithChildren(r.inconsistency))?.note).toBe(KEEP_LEAF_WITH_CHILDREN_NOTE);
  });

  it('所属の輪を解けば下位領域を持たなくなる末端: 直轄領を作らずに解ける。要らない地物を増やさない', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'b');
    const b = leafTile('b', 20, 0, 10, 10, 'a');
    const { project, rows } = open([history('a', [{ year: 1000, ...oneOf(a) }]), history('b', [{ year: 1000, ...oneOf(b) }])]);
    expect(defaultsOf(rows, 'a')).toEqual([REPAIR_OPTION.KeepLeafWithChildren]);
    expect(rows.every((r) => r.note === undefined)).toBe(true);
    const result = applyChosenRepairs(project, rows, defaultRepairChoices(rows), CAL);
    if (result.outcome !== REPAIR_OUTCOME.Applied) throw new Error(result.outcome);
    expect(result.kept).toEqual([]);
    expect(result.project.histories.map((h) => String(h.featureId))).toEqual(['a', 'b']);
  });

  it('でたらめに壊れた記録でも、先頭の方法で解ける。残るのは、直轄領を作る方法でも解けない地物だけ', () => {
    let solved = 0;
    let unsolvable = 0;
    for (let seed = 0; seed < 150; seed += 1) {
      const { project, rows } = open(randomHistories(seed));
      const leaves = namesOf(rows.map((r) => r.inconsistency));
      if (leaves.length === 0) continue;
      const left = leavesLeft(project, rows, defaultRepairChoices(rows));
      for (const id of leaves) {
        const at = `seed ${String(seed)} ${id}`;
        if (!left.includes(id)) {
          solved += 1;
          continue;
        }
        unsolvable += 1;
        expect(defaultsOf(rows, id), at).toEqual([REPAIR_OPTION.KeepLeafWithChildren]);
        const choices = new Map(defaultRepairChoices(rows));
        for (const r of rows) {
          if (isLeafWithChildren(r.inconsistency) && String(r.inconsistency.featureIds[0]) === id) {
            choices.set(r.index, REPAIR_OPTION.MaterializeDirectDomain);
          }
        }
        expect(leavesLeft(project, rows, choices), at).toContain(id);
      }
    }
    expect(solved).toBeGreaterThan(0);
    expect(unsolvable).toBeGreaterThan(0);
  });
});
