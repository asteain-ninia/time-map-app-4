// 合体の確定が記録をどう動かすか（`moved-records.ts`）と、結合のダイアログの予告
// （下位領域を全て失って存在しなくなる上位領域）の直接検査。
//
//   npx vitest run src/domain/merge/moved-records.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { createLeafFeature, type Feature } from '../feature';
import { asRingId, asVertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, type Vertex } from '../vertex';

import { moveMergeRecords, planMergeParentChanges } from './moved-records';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

/** 自分の系列にだけ錨を持つ記録。`[始まり, 地物, 頂点, 終わり?]`。 */
function own(
  id: string,
  records: ReadonlyArray<readonly [number, Feature, readonly Vertex[], number?]>,
): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, feature, vertices, end]) =>
        createAnchorEntry(
          anchorOf(`anc-${id}-${String(start)}`, [feature], vertices),
          Y(start),
          end === undefined ? null : Y(end),
        ),
      ),
    },
  };
}

/** `parent` の直轄領の末端地物（左下 `(x, 0)` の 10 度角）。 */
function directDomainLeaf(id: string, parent: string, x: number) {
  const vertices = [
    [x, 0],
    [x + 10, 0],
    [x + 10, 10],
    [x, 10],
  ].map(([lon, lat], i) => createVertex(asVertexId(`v-${id}-${String(i)}`), createCoordinate(lon!, lat!)));
  const feature = createLeafFeature(
    fid(id),
    createBasicAttributes(id, 0, 1),
    createColorInfo(true, '#000000', '#000000', '#000000'),
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    { parentId: fid(parent), directDomain: true },
  );
  return { feature, vertices };
}

const yearsOf = (histories: readonly FeatureHistory[], id: string) =>
  histories
    .find((h) => h.featureId === fid(id))
    ?.series.entries.map((e) => [e.start, e.end] as const);

describe('moveMergeRecords: 消える主体の記録を切る', () => {
  it('末端地物どうしの合体では、消える主体の記録が合体の年で終わり、ほかの記録は残る', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    const histories = [
      own('A', [[0, a.feature, a.vertices]]),
      own('B', [[0, b.feature, b.vertices]]),
      own('P', [[0, aggregate('P'), []]]),
    ];
    const moved = moveMergeRecords(
      histories,
      { targetIds: [fid('A'), fid('B')], endingIds: [fid('A'), fid('B')], gainingId: undefined, resultId: fid('R') },
      Y(50),
      calendar,
    );
    expect(yearsOf(moved.after, 'A')).toEqual([[Y(0), Y(50)]]);
    expect(yearsOf(moved.after, 'B')).toEqual([[Y(0), Y(50)]]);
    expect(yearsOf(moved.after, 'P')).toEqual([[Y(0), null]]);
    expect(moved.gainingReturnsAt).toBeNull();
  });

  it('合体の年から記録が始まる主体は、系列ごと落ちる', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    const histories = [
      own('A', [[50, a.feature, a.vertices]]),
      own('B', [[0, b.feature, b.vertices]]),
      own('P', [[0, aggregate('P'), []]]),
    ];
    const moved = moveMergeRecords(
      histories,
      { targetIds: [fid('A'), fid('B')], endingIds: [fid('A'), fid('B')], gainingId: undefined, resultId: fid('R') },
      Y(50),
      calendar,
    );
    expect(moved.after.map((h) => h.featureId)).toEqual([fid('B'), fid('P')]);
    expect(yearsOf(moved.after, 'B')).toEqual([[Y(0), Y(50)]]);
  });
});

describe('moveMergeRecords: 解散の年の直轄領', () => {
  // 置き場 G は、40 年に終了した上位領域 O の直轄領で、80 年に O2 の直轄領として戻る。合体を行う 50
  // 年には、上位領域が解散した後なので、通常の地物として存在する。
  function dissolvedGaining() {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    const gOld = directDomainLeaf('G', 'O', 30);
    const gNew = directDomainLeaf('G', 'O2', 30);
    return [
      own('A', [[0, a.feature, a.vertices]]),
      own('B', [[0, b.feature, b.vertices]]),
      own('P', [[0, aggregate('P'), []]]),
      own('G', [
        [0, gOld.feature, gOld.vertices],
        [80, gNew.feature, gNew.vertices],
      ]),
      own('O', [[0, aggregate('O'), [], 40]]),
      own('O2', [[80, aggregate('O2'), []]]),
    ];
  }

  it('置き場が解散の年の直轄領なら、ふつうの地物に直し、戻る年を返す', () => {
    const moved = moveMergeRecords(
      dissolvedGaining(),
      { targetIds: [fid('A'), fid('B')], endingIds: [fid('A'), fid('B')], gainingId: fid('G'), resultId: fid('R') },
      Y(50),
      calendar,
    );
    expect(moved.gainingReturnsAt).toEqual(Y(80));
    const g = moved.before.find((h) => h.featureId === fid('G'));
    const at50 = g?.series.entries.find((e) => e.start.year === 50);
    expect(at50).toBeDefined();
    expect(at50?.anchor.snapshot.features[0]?.parentId).toBeUndefined();
    expect(at50?.anchor.snapshot.features[0]?.directDomain).toBeUndefined();
    // 戻る年の記録は直轄領のまま。
    const at80 = g?.series.entries.find((e) => e.start.year === 80);
    expect(at80?.anchor.snapshot.features[0]?.parentId).toBe(fid('O2'));
    expect(at80?.anchor.snapshot.features[0]?.directDomain).toBe(true);
  });

  it('混在の合体で続く主体が解散の年の直轄領なら、その記録もふつうの地物に直す', () => {
    const a1 = leafTile('A1', 0, 0, 10, 10, 'A');
    const bOld = directDomainLeaf('B', 'O', 20);
    const bNew = directDomainLeaf('B', 'O2', 20);
    const histories = [
      own('A1', [[0, a1.feature, a1.vertices]]),
      own('A', [[0, aggregate('A', 'P'), []]]),
      own('P', [[0, aggregate('P'), []]]),
      own('B', [
        [0, bOld.feature, bOld.vertices],
        [80, bNew.feature, bNew.vertices],
      ]),
      own('O', [[0, aggregate('O'), [], 40]]),
      own('O2', [[80, aggregate('O2'), []]]),
    ];
    const moved = moveMergeRecords(
      histories,
      { targetIds: [fid('A'), fid('B')], endingIds: [fid('A')], gainingId: undefined, resultId: fid('R') },
      Y(50),
      calendar,
    );
    const b = moved.before.find((h) => h.featureId === fid('B'));
    const at50 = b?.series.entries.find((e) => e.start.year === 50);
    expect(at50).toBeDefined();
    expect(at50?.anchor.snapshot.features[0]?.parentId).toBeUndefined();
    expect(at50?.anchor.snapshot.features[0]?.directDomain).toBeUndefined();
  });
});

describe('planMergeParentChanges: 予告', () => {
  it('末端地物どうしを結んで結果を最上位に置くと、元の上位領域が合体の年から存在しなくなる', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    const histories = [
      own('A', [[0, a.feature, a.vertices]]),
      own('B', [[0, b.feature, b.vertices]]),
      own('P', [[0, aggregate('P'), []]]),
    ];
    const plan = planMergeParentChanges(
      histories,
      { targetIds: [fid('A'), fid('B')], endingIds: [fid('A'), fid('B')], gainingId: undefined },
      Y(50),
      calendar,
    ).emptied;
    expect(plan).toEqual([
      { featureId: fid('P'), emptiedAtStart: true, lost: [{ start: Y(50), end: null }], returns: [] },
    ]);
  });

  it('結果を元の上位領域の下に置くなら、その上位領域は存在しなくならない', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    const histories = [
      own('A', [[0, a.feature, a.vertices, 60]]),
      own('B', [[0, b.feature, b.vertices, 60]]),
      own('P', [[0, aggregate('P'), []]]),
    ];
    const plan = planMergeParentChanges(
      histories,
      { targetIds: [fid('A'), fid('B')], endingIds: [fid('A'), fid('B')], gainingId: fid('P') },
      Y(50),
      calendar,
    ).emptied;
    expect(plan).toEqual([]);
  });

  it('集約地物どうしを結んで結果を別の上位領域の下に置くと、元の上位領域が存在しなくなる', () => {
    const a1 = leafTile('A1', 0, 0, 10, 10, 'A');
    const b1 = leafTile('B1', 10, 0, 10, 10, 'B', [a1]);
    const g1 = leafTile('G1', 20, 0, 10, 10, 'G', [b1]);
    const histories = [
      own('A1', [[0, a1.feature, a1.vertices]]),
      own('B1', [[0, b1.feature, b1.vertices]]),
      own('G1', [[0, g1.feature, g1.vertices]]),
      own('A', [[0, aggregate('A', 'P'), []]]),
      own('B', [[0, aggregate('B', 'P'), []]]),
      own('P', [[0, aggregate('P'), []]]),
      own('G', [[0, aggregate('G'), []]]),
    ];
    const plan = planMergeParentChanges(
      histories,
      { targetIds: [fid('A'), fid('B')], endingIds: [fid('A'), fid('B')], gainingId: fid('G') },
      Y(50),
      calendar,
    ).emptied;
    expect(plan).toEqual([
      { featureId: fid('P'), emptiedAtStart: true, lost: [{ start: Y(50), end: null }], returns: [] },
    ]);
  });

  it('混在の合体（直轄領を持つ集約地物と末端地物）でも、元の上位領域が存在しなくなる', () => {
    const a1 = leafTile('A1', 0, 0, 10, 10, 'A');
    const d = directDomainLeaf('D', 'A', 10);
    const b = leafTile('B', 20, 0, 10, 10, 'P');
    const histories = [
      own('A1', [[0, a1.feature, a1.vertices]]),
      own('D', [[0, d.feature, d.vertices]]),
      own('B', [[0, b.feature, b.vertices]]),
      own('A', [[0, aggregate('A', 'P'), []]]),
      own('P', [[0, aggregate('P'), []]]),
    ];
    const plan = planMergeParentChanges(
      histories,
      { targetIds: [fid('A'), fid('B')], endingIds: [fid('A')], gainingId: undefined },
      Y(50),
      calendar,
    ).emptied;
    expect(plan).toEqual([
      { featureId: fid('P'), emptiedAtStart: true, lost: [{ start: Y(50), end: null }], returns: [] },
    ]);
  });
});

describe('planMergeParentChanges: 結果地物の代わりの記録', () => {
  it('集約地物の記録が終わっても下位領域が続く合体では、置き場の上位領域は存在しなくならない', () => {
    const a1 = leafTile('A1', 0, 0, 10, 10, 'A');
    const b1 = leafTile('B1', 10, 0, 10, 10, 'B', [a1]);
    const histories = [
      own('A1', [[0, a1.feature, a1.vertices]]),
      own('B1', [[0, b1.feature, b1.vertices]]),
      own('A', [[0, aggregate('A', 'P'), [], 60]]),
      own('B', [[0, aggregate('B', 'P'), [], 60]]),
      own('P', [[0, aggregate('P'), []]]),
    ];
    const plan = planMergeParentChanges(
      histories,
      { targetIds: [fid('A'), fid('B')], endingIds: [fid('A'), fid('B')], gainingId: fid('P') },
      Y(50),
      calendar,
    ).emptied;
    expect(plan).toEqual([]);
  });

  // 合体した集約地物 A の下位領域が 60 年に無くなり、A がその年から 1 枚の面情報か直轄領だけになる
  // ケース。結果地物の下位領域も 60 年で無くなるため、60 年以降の存在は代わりの直轄領だけが支える。
  // これが無いと、置き場 P が 60 年に存在しなくなると誤って予告される。
  for (const bAgg of [false, true])
    for (const wholeLeaf of [true, false])
      it(`下位領域が後の年に居なくなる集約地物との合体では置き場が存在しなくならない（相手は${bAgg ? '集約地物' : '末端地物'}、後の年は${wholeLeaf ? '1 枚の面' : '直轄領だけ'}）`, () => {
        const a1 = leafTile('A1', 0, 0, 10, 10, 'A');
        const aLeaf = leafTile('A', 0, 0, 10, 10, 'P');
        const d = directDomainLeaf('D', 'A', 0);
        const b1 = leafTile('B1', 10, 0, 10, 10, 'B', [a1]);
        const b = leafTile('B', 10, 0, 10, 10, 'P');
        const histories = [
          own('A1', [[0, a1.feature, a1.vertices, 60]]),
          wholeLeaf
            ? own('A', [
                [0, aggregate('A', 'P'), []],
                [60, aLeaf.feature, aLeaf.vertices],
              ])
            : own('A', [[0, aggregate('A', 'P'), []]]),
          ...(wholeLeaf ? [] : [own('D', [[60, d.feature, d.vertices]])]),
          ...(bAgg
            ? [own('B1', [[0, b1.feature, b1.vertices, 60]]), own('B', [[0, aggregate('B', 'P'), [], 60]])]
            : [own('B', [[0, b.feature, b.vertices, 60]])]),
          own('P', [[0, aggregate('P'), []]]),
        ];
        const plan = planMergeParentChanges(
          histories,
          {
            targetIds: [fid('A'), fid('B')],
            endingIds: bAgg ? [fid('A'), fid('B')] : [fid('A')],
            gainingId: fid('P'),
          },
          Y(50),
          calendar,
        ).emptied;
        expect(plan).toEqual([]);
      });
});
