// B432: 所属変更の板の予告で、その年の地物に居ない地物の名前を空にしない。
// 名前は記録から引く決まりの 1 本（featureDisplayNameIn）で引く。
//
//   npx vitest run src/ui/reparent/carry-notice.b432.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { CARRY_DESTINATION } from '../../domain/affiliation/parent-carry';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import { emptiedNoticeLines, emptiedParentLines, reparentCycleNotice } from './carry-notice';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

function history(
  owner: string,
  entries: readonly (readonly [number, ReturnType<typeof leafTile>])[],
): FeatureHistory {
  return {
    featureId: fid(owner),
    series: {
      entries: entries.map(([year, tile], i) =>
        createAnchorEntry(anchorOf(`anc-${owner}-${String(i)}`, [tile.feature], tile.vertices), Y(year), null),
      ),
    },
  };
}

function nameless(feature: Feature): Feature {
  return { ...feature, attributes: { ...feature.attributes, name: '' } };
}

function aggHistory(owner: string, feature: Feature): FeatureHistory {
  return {
    featureId: fid(owner),
    series: { entries: [createAnchorEntry(anchorOf(`anc-${owner}-0`, [feature], []), Y(1000), null)] },
  };
}

describe('reparentCycleNotice（所属の輪の予告）', () => {
  it('行き先がその年の地物に居なくても、記録の名前で言う（空の名前・id を出さない）', () => {
    // T を D の下へ移すと、1500 年から D が T の下に入る記録と輪になる。
    const histories = [
      aggHistory('T', aggregate('T')),
      history('C', [[1000, leafTile('C', 0, 0, 10, 10, 'T')]]),
      history('D', [
        [1000, leafTile('D', 20, 0, 10, 10)],
        [1500, leafTile('D', 20, 0, 10, 10, 'T')],
      ]),
    ];
    // その年の地物には T と C しか渡さない（行き先 D が居ない形）。
    const features = [aggregate('T'), leafTile('C', 0, 0, 10, 10, 'T').feature];
    const line = reparentCycleNotice(
      histories,
      features,
      [fid('T')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('D') },
      Y(1000),
      calendar,
    );
    expect(line).toContain('leaf-D');
    expect(line).toContain('agg-T');
    expect(line).not.toContain('「」');
  });
});

describe('emptiedParentLines（再び現れる年の予告）', () => {
  it('同じ年に初めて消えるものと再び消えるものが混ざっても、どちらも 1 度だけ言う', () => {
    const histories = [
      history('A', [[1000, leafTile('A', 0, 0, 10, 10)]]),
      history('B', [[1000, leafTile('B', 20, 0, 10, 10)]]),
      history('C', [[1000, leafTile('C', 40, 0, 10, 10)]]),
    ];
    const lines = emptiedParentLines(
      histories,
      [
        { featureId: fid('A'), emptiedAtStart: false, lost: [{ start: Y(1400), end: null }], returns: [] },
        {
          featureId: fid('B'),
          emptiedAtStart: true,
          lost: [
            { start: Y(1000), end: Y(1200) },
            { start: Y(1400), end: null },
          ],
          returns: [Y(1200)],
        },
        { featureId: fid('C'), emptiedAtStart: false, lost: [{ start: Y(1400), end: null }], returns: [] },
      ],
      [],
      Y(1000),
      calendar,
    );
    expect(lines).toEqual([
      '存在しなくなる「leaf-B」は、1200年から再び存在します。',
      '「leaf-A・leaf-C」は下位領域をすべて失うため、1400年から存在しなくなります。',
      '「leaf-B」は再び下位領域をすべて失うため、1400年から存在しなくなります。',
    ]);
  });

  it('後の年から始まる集約地物は、始まる年を 1 つの文で言い、その後にまた消える年は今までどおり言う（B763）', () => {
    const lines = emptiedNoticeLines(
      [aggHistory('P', aggregate('P'))],
      [{
        featureId: fid('P'),
        emptiedAtStart: true,
        lost: [{ start: Y(1000), end: Y(1200) }, { start: Y(1400), end: Y(1500) }],
        returns: [Y(1200), Y(1500)],
        startsLater: { at: Y(1200), asLeaf: true },
      }],
      [aggregate('P')],
      Y(1000),
      calendar,
    );
    expect(lines).toEqual([
      '集約地物「agg-P」は下位領域がなくなるため、1000年からは存在しなくなり、1200年から末端地物として始まります。',
      '「agg-P」は再び下位領域をすべて失うため、1400年から存在しなくなります。',
      '存在しなくなる「agg-P」は、1500年から再び存在します。',
    ]);
  });

  it('確定の年の地物に居ない集約地物でも、記録の名前で言う', () => {
    const histories = [history('D', [[1000, leafTile('D', 20, 0, 10, 10)]])];
    const lines = emptiedParentLines(
      histories,
      [{ featureId: fid('D'), emptiedAtStart: true, lost: [], returns: [Y(2000)] }],
      [],
      Y(1000),
      calendar,
    );
    expect(lines).toEqual(['存在しなくなる「leaf-D」は、2000年から再び存在します。']);
  });
});

describe('名前の無い地物の予告（仮決定 74）', () => {
  it('輪になる年に居て名前の無い行き先は、別年の名前ではなく id で言う', () => {
    const histories = [
      aggHistory('T', aggregate('T')),
      history('C', [[1000, leafTile('C', 0, 0, 10, 10, 'T')]]),
      {
        featureId: fid('D'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-D-0', [leafTile('D', 20, 0, 10, 10).feature], []), Y(1000), null),
            createAnchorEntry(
              anchorOf('anc-D-1', [nameless(leafTile('D', 20, 0, 10, 10, 'T').feature)], []),
              Y(1500),
              null,
            ),
          ],
        },
      },
    ];
    const features = [
      aggregate('T'),
      leafTile('C', 0, 0, 10, 10, 'T').feature,
      nameless(leafTile('D', 20, 0, 10, 10).feature),
    ];
    const line = reparentCycleNotice(
      histories,
      features,
      [fid('T')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('D') },
      Y(1000),
      calendar,
    );
    expect(line).toContain('「D」');
    expect(line).not.toContain('leaf-D');
    expect(line).not.toContain('「」');
  });

  it('再び現れる年に名前の無い集約地物は、別年の名前ではなく id で言う', () => {
    const histories: FeatureHistory[] = [
      {
        featureId: fid('D'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-D-0', [leafTile('D', 20, 0, 10, 10).feature], []), Y(1000), null),
            createAnchorEntry(anchorOf('anc-D-1', [nameless(leafTile('D', 20, 0, 10, 10).feature)], []), Y(2000), null),
          ],
        },
      },
    ];
    const lines = emptiedParentLines(
      histories,
      [{ featureId: fid('D'), emptiedAtStart: true, lost: [], returns: [Y(2000)] }],
      [],
      Y(1000),
      calendar,
    );
    expect(lines).toEqual(['存在しなくなる「D」は、2000年から再び存在します。']);
  });

  it('見ている年に名前が無く、輪になる年に名前がある行き先も id で言う（後の年の名前へ進まない）', () => {
    const histories = [
      aggHistory('T', aggregate('T')),
      history('C', [[1000, leafTile('C', 0, 0, 10, 10, 'T')]]),
      {
        featureId: fid('D'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-D-0', [nameless(leafTile('D', 20, 0, 10, 10).feature)], []), Y(1000), null),
            createAnchorEntry(anchorOf('anc-D-1', [leafTile('D', 20, 0, 10, 10, 'T').feature], []), Y(1500), null),
          ],
        },
      },
    ];
    const features = [
      aggregate('T'),
      leafTile('C', 0, 0, 10, 10, 'T').feature,
      nameless(leafTile('D', 20, 0, 10, 10).feature),
    ];
    const line = reparentCycleNotice(
      histories,
      features,
      [fid('T')],
      { kind: CARRY_DESTINATION.Existing, parentId: fid('D') },
      Y(1000),
      calendar,
    );
    expect(line).toContain('「D」');
    expect(line).not.toContain('leaf-D');
  });

  it('見ている年に名前が無く、再び現れる年に名前がある集約地物も id で言う', () => {
    const histories: FeatureHistory[] = [
      {
        featureId: fid('D'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-D-0', [nameless(leafTile('D', 20, 0, 10, 10).feature)], []), Y(1000), null),
            createAnchorEntry(anchorOf('anc-D-1', [leafTile('D', 20, 0, 10, 10).feature], []), Y(2000), null),
          ],
        },
      },
    ];
    const lines = emptiedParentLines(
      histories,
      [{ featureId: fid('D'), emptiedAtStart: true, lost: [], returns: [Y(2000)] }],
      [nameless(leafTile('D', 20, 0, 10, 10).feature)],
      Y(1000),
      calendar,
    );
    expect(lines).toEqual(['存在しなくなる「D」は、2000年から再び存在します。']);
  });
});
