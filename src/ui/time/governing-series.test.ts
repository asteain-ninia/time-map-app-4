// 「その地物の歴史はどの系列に書かれているか」（`governing-series.ts`）。
//
// B26（2026-11-03 の所有者の裁定）: 年を動かしても選択を保つので、**選んだまま存在しない年**を
// 見ることがある。自分の系列を持たない集約地物の下位領域でも、その年に載っていない系列を
// 引けないと、素性欄が「選択された地物が見つかりません。」と言ってしまう。

import { describe, expect, it } from 'vitest';

import { createGeoParams } from '../../domain/geo/geo-params';
import { asFeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import {
  buildSyntheticNestedProject,
  SYNTHETIC_NEST_OUTSIDER_ID,
  SYNTHETIC_NEST_PARENT_ID,
  SYNTHETIC_NEST_PARENT_NAME,
} from '../e2e/synthetic-project';
import { existenceStatusAt } from '../property/existence-status';

import { resolveGoverningSeries } from './governing-series';

const calendar = getCalendar('gregorian');
const UNKNOWN = '（不明）';

function base(): DomainProject {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

const child = asFeatureId('syn-nest-child-0');

describe('resolveGoverningSeries', () => {
  it('その年に載っている下位領域は、その年に自分を載せている親の系列', () => {
    const root = buildSyntheticNestedProject(base(), 2, [1000, 1200]);
    const g = resolveGoverningSeries(root, child, timePointYear(1100), calendar, UNKNOWN);
    expect(g?.ownerFeatureId).toBe(asFeatureId(SYNTHETIC_NEST_PARENT_ID));
    expect(g?.ownerName).toBe(SYNTHETIC_NEST_PARENT_NAME);
    expect(g?.effectiveSize).not.toBeNull();
  });

  it('B26: どの系列にも載っていない年でも、自分を載せている錨の系列を返す（始まる前）', () => {
    const root = buildSyntheticNestedProject(base(), 2, [1000, 1200]);
    const g = resolveGoverningSeries(root, child, timePointYear(500), calendar, UNKNOWN);
    expect(g).not.toBeNull();
    expect(g?.ownerFeatureId).toBe(asFeatureId(SYNTHETIC_NEST_PARENT_ID));
    // 持ち主の名前は、その年に居なくても選んだ錨から引く。
    expect(g?.ownerName).toBe(SYNTHETIC_NEST_PARENT_NAME);
    expect(g?.effectiveSize).toBeNull();
    // 素性欄はこの系列から「1000年から始まります」と言える（旧版は「見つかりません」）。
    const status = existenceStatusAt(g?.series ?? null, child, timePointYear(500), calendar);
    expect(status).toEqual({ kind: 'not-yet', startsAt: timePointYear(1000) });
  });

  it('どの錨にも載っていない地物は null', () => {
    const root = buildSyntheticNestedProject(base(), 2, [1000, 1200]);
    expect(
      resolveGoverningSeries(root, asFeatureId('nowhere'), timePointYear(500), calendar, UNKNOWN),
    ).toBeNull();
  });

  it('自分の系列を持つ地物は、存在しない年でも自分の系列（借り物ではない）', () => {
    const root = buildSyntheticNestedProject(base(), 2, [1000, 1200]);
    const g = resolveGoverningSeries(
      root,
      asFeatureId(SYNTHETIC_NEST_OUTSIDER_ID),
      timePointYear(500),
      calendar,
      UNKNOWN,
    );
    expect(g?.ownerName).toBeNull();
  });
});
