// B432・仮決定 74: 保存前の確認の名前。その年に居て名前が無ければ id、その年に居なければ
// 記録から引く（名前のある記録のうち最も新しいもの）。直しを外すと落ちる形で固定する。
//
//   npx vitest run src/ui/file-ops/pre-save-name.b432.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { nameOfFeatureIn } from './FileOpsController';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

function nameless(feature: Feature): Feature {
  return { ...feature, attributes: { ...feature.attributes, name: '' } };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

// D は 1000 年に名前なし、1500 年に「leaf-D」。E はどの年も名前なし。
const histories: FeatureHistory[] = [
  {
    featureId: fid('D'),
    series: {
      entries: [
        createAnchorEntry(anchorOf('anc-D-0', [nameless(leafTile('D', 0, 0, 10, 10).feature)], []), Y(1000), null),
        createAnchorEntry(anchorOf('anc-D-1', [leafTile('D', 0, 0, 10, 10).feature], []), Y(1500), null),
      ],
    },
  },
  {
    featureId: fid('E'),
    series: {
      entries: [
        createAnchorEntry(anchorOf('anc-E-0', [nameless(leafTile('E', 20, 0, 10, 10).feature)], []), Y(1000), null),
      ],
    },
  },
];

describe('nameOfFeatureIn（保存前の確認の名前）', () => {
  it('その年に居て名前が無ければ、別年の名前ではなく id で呼ぶ', () => {
    expect(nameOfFeatureIn(project(histories), fid('D'), Y(1000), calendar)).toBe('D');
  });

  it('その年に名前があれば、その名前で呼ぶ', () => {
    expect(nameOfFeatureIn(project(histories), fid('D'), Y(1500), calendar)).toBe('leaf-D');
  });

  it('年を指定しなければ、記録の最も新しい名前で呼ぶ', () => {
    expect(nameOfFeatureIn(project(histories), fid('D'), undefined, calendar)).toBe('leaf-D');
  });

  it('どの記録にも名前が無ければ undefined（文言側が id へ落とす）', () => {
    expect(nameOfFeatureIn(project(histories), fid('E'), undefined, calendar)).toBeUndefined();
    expect(nameOfFeatureIn(project(histories), fid('E'), Y(1000), calendar)).toBe('E');
  });
});
