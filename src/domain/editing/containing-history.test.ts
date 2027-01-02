// B432: 記録から名前を引く順は 1 つ（featureDisplayNameIn / latestRecordedNames）。
// 断りの文・予告・修復ダイアログ・読み込み検査の報告行が、同じ地物を同じ名前で呼ぶための固定。
//
//   npx vitest run src/domain/editing/containing-history.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes } from '../attributes';
import { anchorOf, fid, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';

import { featureDisplayNameIn, latestRecordedNames } from './containing-history';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

/** 名前だけ替えた地物 F の記録（写しとしてほかの系列にも載せられる）。 */
function named(name: string): Feature {
  const tile = leafTile('F', 0, 0, 10, 10);
  return { ...tile.feature, attributes: createBasicAttributes(name, 0, 9999) };
}

function history(
  owner: string,
  entries: readonly (readonly [number, number | null, readonly Feature[]])[],
): FeatureHistory {
  return {
    featureId: fid(owner),
    series: {
      entries: entries.map(([start, end, features], i) =>
        createAnchorEntry(
          anchorOf(`anc-${owner}-${String(i)}`, [...features], leafTile('F', 0, 0, 10, 10).vertices),
          Y(start),
          end === null ? null : Y(end),
        ),
      ),
    },
  };
}

const nameAt = (histories: readonly FeatureHistory[], at: TimePoint | undefined): string | undefined =>
  featureDisplayNameIn(histories, fid('F'), at, calendar);

describe('featureDisplayNameIn（記録から名前を引く順）', () => {
  it('その年の自分の記録の名前を先に返す（後の年の改名より、その年の名前）', () => {
    const histories = [history('F', [[1000, null, [named('旧名')]], [1500, null, [named('新名')]]])];
    expect(nameAt(histories, Y(1200))).toBe('旧名');
    expect(nameAt(histories, Y(1600))).toBe('新名');
    expect(nameAt(histories, undefined)).toBe('新名');
  });

  it('その年に居て名前が空・内部 ID と同じなら、別年の名前を返さない（仮決定 74。呼び手が id で呼ぶ）', () => {
    const histories = [
      history('F', [[1000, null, [named('旧名')]], [1500, null, [named('')]], [1600, null, [named('F')]]]),
    ];
    // 1700 年にある記録の名前は内部 ID と同じ。一覧・地図と同じく id で参照する年なので、旧名は
    // 返さない。
    expect(nameAt(histories, Y(1700))).toBeUndefined();
    expect(nameAt(histories, Y(1550))).toBeUndefined();
    // 年を指定しない参照（修復ダイアログ・読み込み検査）は、名前のある最も新しい記録へ戻る。
    expect(nameAt(histories, undefined)).toBe('旧名');
  });

  it('その年に自分の記録が無くても、その年に効く写しの名前を、自分の古い名前より先に返す', () => {
    const histories = [
      history('F', [[1000, 1200, [named('旧名')]]]),
      history('G', [[1300, null, [named('写しの名')]]]),
    ];
    expect(nameAt(histories, Y(1400))).toBe('写しの名');
  });

  it('記録の途切れの中の年では、名前のある最も新しい記録の名前を返す（改名後の名前）', () => {
    const histories = [
      history('F', [[1000, 1200, [named('旧名')]], [1500, null, [named('新名')]]]),
    ];
    expect(nameAt(histories, Y(1300))).toBe('新名');
  });

  it('名前のある記録がどこにも無ければ undefined（呼び手が id へ落とす）', () => {
    expect(nameAt([history('F', [[1000, null, [named('')]]])], Y(1100))).toBeUndefined();
    expect(nameAt([], Y(1100))).toBeUndefined();
  });
});

describe('latestRecordedNames（修復ダイアログと共通の表）', () => {
  it('名前のある記録のうち最も新しいもの。同じ始まりなら自分の系列を優先する', () => {
    const histories = [
      history('G', [[1500, null, [named('写しの名')]]]),
      history('F', [[1000, null, [named('旧名')]], [1500, null, [named('自分の名')]]]),
    ];
    expect(latestRecordedNames(histories, calendar).get(fid('F'))).toBe('自分の名');
    // 写しの方が新しければ写し（自分の系列・写しを区別しない）。
    const copyNewer = [
      history('F', [[1000, null, [named('旧名')]]]),
      history('G', [[1500, null, [named('写しの名')]]]),
    ];
    expect(latestRecordedNames(copyNewer, calendar).get(fid('F'))).toBe('写しの名');
  });
});
