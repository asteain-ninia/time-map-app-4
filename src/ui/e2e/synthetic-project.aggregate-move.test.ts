// 集約地物を［動かす］で引く E2E（`e2e/aggregate-move.spec.ts`）の合成データ。E2E は合成データを
// 読み込みの検査を通さずに載せる（`reflectLoadedProject`）ので、検査を通ることと、spec が数える
// 「動かした下位領域の数・動かさない頂点」をここで確かめる（E2E を回せないときの代わり。教訓 §5.41）。
//
// 共有頂点を作れるのは面情報どうしと線情報どうしだけなので、外との共有はどれも面情報で作る。

import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../../domain/ids';
import { checkConsistency, type DomainProject } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { AGGREGATE_MOVE_BLOCK, aggregateMoveAt, aggregateMoveBlock } from '../map/aggregate-move';
import { buildSyntheticAggregateMoveProject, SYNTHETIC_MOVE_IDS as IDS } from './synthetic-project';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');

function base(): DomainProject {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function planAt(year: number, aggregate: string) {
  const live = aggregateMoveAt(buildSyntheticAggregateMoveProject(base()), timePointYear(year), asFeatureId(aggregate));
  if (live === undefined) throw new Error(`${aggregate} が ${String(year)} 年に居ない`);
  return live.plan;
}

describe('集約地物を動かす E2E の合成データ', () => {
  it('読み込みの検査を通る', () => {
    expect(checkConsistency(buildSyntheticAggregateMoveProject(base()), calendar).inconsistencies).toEqual([]);
  });

  it('連邦を 1000 年に引く: 州 3 件が動き、隣の国と共有する 2 個・西の国と共有する 1 個は動かない', () => {
    const plan = planAt(1000, IDS.federation);
    expect(plan.movedLeafCount).toBe(3);
    expect([...plan.fixedVertexIds].map(String).sort()).toEqual(['mv-b0', 'mv-b3', 'mv-t3']);
    expect(aggregateMoveBlock(plan)).toBeNull();
  });

  it('連邦を 1500 年に引く: 州 D も入って 4 件。動かない頂点は同じ 3 個', () => {
    const plan = planAt(1500, IDS.federation);
    expect(plan.movedLeafCount).toBe(4);
    expect(plan.fixedVertexIds).toHaveLength(3);
  });

  it('地方を引く: 州 A・州 B の 2 件。州 C と共有する東の辺 2 個と、西の国と共有する 1 個は動かない', () => {
    const plan = planAt(1000, IDS.region);
    expect(plan.movedLeafCount).toBe(2);
    expect([...plan.fixedVertexIds].map(String).sort()).toEqual(['mv-b0', 'mv-b2', 'mv-t2']);
  });

  it('封じられた連合: 州の頂点が全部、西の囲み・東の囲みと共有なので何も動かせない', () => {
    const plan = planAt(1000, IDS.sealed);
    expect(plan.movingVertexIds).toEqual([]);
    expect(plan.fixedVertexIds).toHaveLength(4);
    expect(aggregateMoveBlock(plan)).toBe(AGGREGATE_MOVE_BLOCK.AllFixed);
  });
});
