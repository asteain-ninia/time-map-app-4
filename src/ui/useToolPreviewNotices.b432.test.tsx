// B432・仮決定 74: 上位領域が後の年に居なくなる予告で行き先を呼ぶ名前。
// その年に居て名前が無ければ id、その年に居なければ記録から引く。
//
//   npx vitest run src/ui/useToolPreviewNotices.b432.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';

import { absenceParentName } from './useToolPreviewNotices';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

function history(owner: string, entries: readonly (readonly [number, Feature])[]): FeatureHistory {
  return {
    featureId: fid(owner),
    series: {
      entries: entries.map(([year, feature], i) =>
        createAnchorEntry(anchorOf(`anc-${owner}-${String(i)}`, [feature], []), Y(year), null),
      ),
    },
  };
}

describe('absenceParentName（居なくなる予告の行き先の名前）', () => {
  it('その年に居て名前が無ければ、別年の名前ではなく id', () => {
    const named = aggregate('P', []);
    const nameless: Feature = { ...named, attributes: { ...named.attributes, name: '' } };
    const histories = [history('P', [[1000, named], [1500, nameless]])];
    expect(absenceParentName(histories, fid('P'), Y(1600), calendar)).toBe('P');
  });

  it('その年に居なければ、記録の名前で呼ぶ', () => {
    const tile = leafTile('P', 0, 0, 10, 10);
    const histories: FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: { entries: [createAnchorEntry(anchorOf('anc-P-0', [tile.feature], tile.vertices), Y(1000), Y(1200))] },
      },
    ];
    expect(absenceParentName(histories, fid('P'), Y(1600), calendar)).toBe('leaf-P');
  });
});
