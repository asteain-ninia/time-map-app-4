// B432・仮決定 74: 一緒に終わった集約地物の知らせの名前。その年に居て名前が無ければ id、
// その年に居なくてどの記録にも名前が無ければ空の名前ではなく id で呼ぶ。
//
//   npx vitest run src/ui/property/cascaded-impacts.b432.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { cascadedImpactsOf } from './end-here-impact';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const Y = timePointYear;

function nameless(feature: Feature): Feature {
  return { ...feature, attributes: { ...feature.attributes, name: '' } };
}

// D は 1000 年から名前なしで存在する。E は記録に存在しない（どの年にも名前が無いケース）。F は 2000
// 年から名前つきで存在する（1000 年には存在しないが記録に名前があるケース）。
const histories: FeatureHistory[] = [
  {
    featureId: fid('D'),
    series: {
      entries: [
        createAnchorEntry(anchorOf('anc-D-0', [nameless(leafTile('D', 0, 0, 10, 10).feature)], []), Y(1000), null),
      ],
    },
  },
  {
    featureId: fid('F'),
    series: {
      entries: [
        createAnchorEntry(anchorOf('anc-F-0', [leafTile('F', 20, 0, 10, 10).feature], []), Y(2000), null),
      ],
    },
  },
];
const CAL = getCalendar('gregorian');
const root: DomainProject = {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };

describe('cascadedImpactsOf（一緒に終わった知らせの名前）', () => {
  it('その年に居て名前が無ければ、ほかの年の名前ではなく id で呼ぶ', () => {
    const impacts = cascadedImpactsOf(
      root,
      [{ featureId: fid('D'), at: Y(1000), whole: false, existsNowhere: false, returnsAt: null, returnsAsLeaf: false, startsLater: false }],
      CAL,
    );
    expect(impacts.map((i) => i.name)).toEqual(['D']);
  });

  it('その年に居なくて名前が引けなければ、空の名前ではなく id で呼ぶ', () => {
    const impacts = cascadedImpactsOf(
      root,
      [{ featureId: fid('E'), at: Y(1000), whole: true, existsNowhere: true, returnsAt: null, returnsAsLeaf: false, startsLater: false }],
      CAL,
    );
    expect(impacts.map((i) => i.name)).toEqual(['E']);
  });

  it('その年に居なくても記録に名前があれば、その名前で呼ぶ（今の年の名前ではない）', () => {
    const impacts = cascadedImpactsOf(
      root,
      [{ featureId: fid('F'), at: Y(1000), whole: true, existsNowhere: true, returnsAt: null, returnsAsLeaf: false, startsLater: false }],
      CAL,
    );
    expect(impacts.map((i) => i.name)).toEqual(['leaf-F']);
  });
});
