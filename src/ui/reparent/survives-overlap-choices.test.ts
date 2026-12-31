import { describe, expect, it, vi } from 'vitest';

import { CONFLICT_KIND, type Conflict } from '../../domain/consistency';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear as year } from '../../domain/time/time-point';
import { buildEmptyProject } from '../file-ops/save-context';
import { surelyKeepsLand } from '../consistency-resolution';

import { survivesOverlapChoices } from './survives-overlap-choices';

vi.mock('../consistency-resolution', () => ({ surelyKeepsLand: vi.fn() }));

const calendar = getCalendar('gregorian');
const x = leafTile('x', 0, 0, 10, 10, 'k');
const other = leafTile('z', 40, 0, 10, 10);
const root = {
  ...buildEmptyProject(),
  histories: [
    history('k', [{ year: 1000, features: [aggregate('k')], vertices: [] }]),
    history('x', [{ year: 1000, features: [x.feature], vertices: x.vertices }]),
    history('z', [1000, 1200, 1550, 1680, 1700, 1800, 2000, 2200, 2400, 2500].map(at => ({
      year: at, features: [other.feature], vertices: other.vertices,
    }))),
  ],
};

// 時点の列を固定する検査なので、土地の残存判定そのものは mock で記録する。
// 実際の土地を重ねて確定する検査は app-reparent-overlap-end.test.tsx にある。
const conflict = (id: string, from: number, until: number | null): Conflict => ({
  id,
  kind: CONFLICT_KIND.TerminalOverlap,
  a: { featureId: fid('x'), displayName: '甲州' },
  b: { featureId: fid(id), displayName: id },
  time: { kind: 'range', from: year(from), spans: [{ from: year(from), until: until === null ? null : year(until) }] },
  overlap: [],
});
const conflicts = [conflict('o', 1600, 1700), conflict('z2', 1650, 1700), conflict('u', 2100, 2400)];
const keeps = vi.mocked(surelyKeepsLand);
const visited = (): number[] => keeps.mock.calls.map(([, , , time]) => time.year);

describe('無期限に獲得された区間の残存判定', () => {
  it('重なりのない世界年を飛ばし、重なりの始まり・途中の変化時点だけを調べる', () => {
    keeps.mockReset();
    keeps.mockReturnValue(true);
    expect(survivesOverlapChoices(root, conflicts, calendar).gainedTail(fid('k'), year(1500))).toBe(true);
    expect(visited()).toEqual([1500, 1600, 1650, 1680, 2100, 2200]);
  });

  it('先に始まった重なりが続く間に別の行が加わる時点を落とさない', () => {
    keeps.mockReset();
    keeps.mockImplementation((_root, _id, _conflicts, time) => time.year !== 1650);
    expect(survivesOverlapChoices(root, conflicts, calendar).gainedTail(fid('k'), year(1500))).toBe(false);
    expect(visited()).toEqual([1500, 1600, 1650]);
  });
});

describe('第322: 移した末端地物とその下位領域の残存判定', () => {
  it('対象の集約の下にある重なりの当事者だけを、実際に重なる時点で調べる', () => {
    keeps.mockReset();
    keeps.mockImplementation((_root, _id, _conflicts, time) => time.year !== 1650);
    expect(survivesOverlapChoices(root, conflicts, calendar).movedLeavesMayEnd([fid('k')], year(1500))).toBe(true);
    expect(keeps.mock.calls.map(([, id, , at]) => [id, at.year])).toEqual([[fid('x'), 1600], [fid('x'), 1650]]);
  });

  it('対象が末端地物そのものでも同じ時点を調べる', () => {
    keeps.mockReset();
    keeps.mockReturnValue(true);
    expect(survivesOverlapChoices(root, conflicts, calendar).movedLeavesMayEnd([fid('x')], year(1500))).toBe(false);
    expect(visited()).toEqual([1600, 1650, 1680, 2100, 2200]);
  });

  it('移した地物の外の重なりだけなら、知らせのための残存判定をしない', () => {
    keeps.mockReset();
    keeps.mockReturnValue(false);
    expect(survivesOverlapChoices(root, conflicts, calendar).movedLeavesMayEnd([fid('z')], year(1500))).toBe(false);
    expect(visited()).toEqual([]);
  });

  it('同じ面でも、対象の集約に属していない年は調べず、属するようになった年だけを調べる', () => {
    const movedLater = {
      ...root,
      histories: root.histories.map(h => h.featureId === fid('x') ? history('x', [
        { year: 1000, features: [leafTile('x', 0, 0, 10, 10).feature], vertices: x.vertices },
        { year: 1700, features: [x.feature], vertices: x.vertices },
      ]) : h),
    };
    keeps.mockReset();
    keeps.mockReturnValue(false);
    expect(survivesOverlapChoices(movedLater, [conflict('o', 1600, 1800)], calendar)
      .movedLeavesMayEnd([fid('k')], year(1500))).toBe(true);
    expect(visited()).toEqual([1700]);
  });

});
