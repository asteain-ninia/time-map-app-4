// B739: 後置の角の付け替えを、同じ行で採番・共有・区間の証拠がある場合だけに絞る。
import { describe, expect, it, vi } from 'vitest';
import { finishProcessSteps } from '../domain/consistency';
import { fid } from '../domain/deletion/fixtures';
import { referencedVertexIds } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import { serialize } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as y } from '../domain/time/time-point';
import type { DomainRoot } from './consistency-context';
import { recoverDeferredTrimCorners, type MissedTrimCorner } from '../domain/editing/deferred-trim-corners';
import { buildEmptyProject } from './file-ops/save-context';
import { hist, leafOf, verts } from './fixtures-vanish-shape';
const CAL = getCalendar('gregorian');
const F = asVertexId('from');
const T = asVertexId('to');
const from: readonly [string, number, number] = ['from', 0, 5];
const to: readonly [string, number, number] = ['to', 0, 5];
const b: readonly [string, number, number] = ['b', 0, 0];
const c: readonly [string, number, number] = ['c', 10, 0];
const d: readonly [string, number, number] = ['d', 0, 10];
const e: readonly [string, number, number] = ['e', -10, 10];
const f: readonly [string, number, number] = ['f', -10, 0];
type Corner = readonly [string, number, number];
function entry(id: string, points: readonly Corner[], year: number, end?: number) {
  return { year, ...(end === undefined ? {} : { end }), features: [leafOf(id, points.map(p => p[0]))], vertices: verts(points) };
}
const adjust = hist('A', [entry('A', [from, b, c], 1200), entry('A', [to, b, c], 1300)]);
const priority = hist('P', [entry('P', [b, f, e, d, to], 1100)]);
const given = (...histories: DomainRoot['histories']): DomainRoot => ({ ...buildEmptyProject(), histories });
const made = new Map([[F, y(1200)], [T, y(1300)]]);
const missed = [{ id: F, at: y(1200) }];
const recover = (root: DomainRoot, options: {
  made?: ReadonlyMap<typeof F, ReturnType<typeof y>>;
  missed?: readonly MissedTrimCorner[];
  breaks?: (a: DomainRoot, b: DomainRoot) => boolean;
} = {}) => finishProcessSteps(recoverDeferredTrimCorners(root, fid('A'), fid('P'),
  options.missed ?? missed, options.made ?? made, CAL, options.breaks ?? (() => false)));
const source = (root: DomainRoot, owner = 'A') =>
  root.histories.find(h => h.featureId === fid(owner))!.series.entries[0]!;
const names = (root: DomainRoot, id = 'A') => referencedVertexIds(source(root, id).anchor.snapshot.features[0]!);
const periods = (root: DomainRoot) =>
  root.histories.map(h => [h.featureId, h.series.entries.map(e => [e.start, e.end, e.anchor.id])]);
const coordinates = (root: DomainRoot) => root.histories.map(h => h.series.entries.map(e =>
  e.anchor.snapshot.features.map(feature =>
    referencedVertexIds(feature).map(id => e.anchor.snapshot.vertices.byId.get(id)!.coordinate))));

describe('B739 局所的な付け替えの証拠', () => {
  it('新しく作った同じ境の二つの番号は、後の番号へ揃う。座標と錨の番号・期間は変わらない', () => {
    const root = given(adjust, priority);
    const guard = vi.fn(() => false);
    const result = recover(root, { breaks: guard });
    expect(names(result)).toEqual([T, asVertexId('b'), asVertexId('c')]);
    expect(coordinates(result)).toEqual(coordinates(root));
    expect(periods(result)).toEqual(periods(root));
    expect(result.histories[1]).toBe(priority);
    expect(result.histories[0]!.series.entries[1]).toBe(adjust.series.entries[1]);
    expect(guard).toHaveBeenCalledOnce();
  });

  it('輪の守りが断るなら、後置の付け替えも全部を捨てる', () => {
    const root = given(adjust, priority);
    expect(recover(root, { breaks: () => true })).toBe(root);
  });

  it('見送った記録が無い・その削りで生まれた角ではない・付け替え先が以前の番号なら何もしない', () => {
    const root = given(adjust, priority);
    expect(recover(root, { missed: [] })).toBe(root);
    expect(recover(root, { made: new Map([[T, y(1300)]]) })).toBe(root);
    expect(recover(root, { made: new Map([[F, y(1200)], [T, y(1200)]]) })).toBe(root);
  });

  it('点で触れるだけの面、座標が同じでも別番号の隣の点を引く面には溶接しない', () => {
    const p = hist('P', [entry('P', [to, e, f], 1100)]);
    const q = hist('P', [entry('P', [['separate', 0, 0], f, e, d, to], 1100)]);
    for (const other of [p, q]) {
      const root = given(adjust, other);
      expect(recover(root)).toBe(root);
    }
  });

  it('継ぎ目の表記だけ違う端は、長さのある共通辺の証拠にならない', () => {
    const seamFrom: Corner = ['from', -180, 5], seamTo: Corner = ['to', -180, 5];
    const seamB: Corner = ['b', 180, 5];
    const a = hist('A', [entry('A', [seamFrom, seamB, ['c', -170, 0]], 1200),
      entry('A', [seamTo, seamB, ['c', -170, 0]], 1300)]);
    const p = hist('P', [entry('P', [seamB, ['f', 170, 0], ['d', 170, 10], seamTo], 1100)]);
    const root = given(a, p);
    expect(recover(root)).toBe(root);
  });

  it('後の錨で同じ番号が別座標にある組・付け替え先が不在になる組には手を付けない', () => {
    const changed = hist('P', [entry('P', [b, f, e, d, to], 1100), entry('P', [b, f, e, d, ['to', 0, 6]], 1250)]);
    const absent = hist('P', [entry('P', [b, f, e, d, to], 1100, 1250), entry('P', [b, f, e, d, to], 1300)]);
    for (const other of [changed, absent]) {
      const root = given(adjust, other);
      expect(recover(root)).toBe(root);
    }
  });

  it('同じ座標に二つの候補がある・先の角が別座標に移った年があるなら、その組を採らない', () => {
    const two = hist('P', [entry('P', [b, f, e, d, to, ['other-to', 0, 5]], 1100)]);
    const moved = hist('A', [entry('A', [from, b, c], 1200), entry('A', [['from', 0, 6], b, c], 1300)]);
    // 古い記録が目盛りの中だけずれていた場合も、丸めで同じだとはみなさない。
    const subCell = hist('A', [entry('A', [from, b, c], 1200),
      entry('A', [['from', 0, 5 + 1e-9], b, c], 1250), entry('A', [to, b, c], 1300)]);
    for (const root of [given(adjust, two), given(moved, priority), given(subCell, priority)]) expect(recover(root)).toBe(root);
  });

  it('同じ輪に両方の番号があるなら、その輪の番号を重複させない', () => {
    const withBoth = hist('A', [entry('A', [from, b, c, to], 1200), entry('A', [to, b, c], 1300)]);
    const root = given(withBoth, priority);
    expect(recover(root)).toBe(root);
  });

  it('同じ角を既に共有する別の面も一緒に揃える。根拠の期間を越える錨は割らずに全部見送る', () => {
    const newOwner = (start: number) => hist('N', [entry('N', [from, c, ['n', 10, 10]], start, 1300)]);
    const root = given(adjust, priority, newOwner(1200));
    const result = recover(root);
    expect(names(result)).toContain(T); expect(names(result, 'N')).toContain(T);
    expect(names(result, 'N')).not.toContain(F);
    expect(periods(result)).toEqual(periods(root)); expect(coordinates(result)).toEqual(coordinates(root));
    const blocked = given(adjust, priority, newOwner(1150));
    expect(recover(blocked)).toBe(blocked);
  });

  it('吸着先の書き置きを揃えるが、別の年の古い呼び名・選択用の対応・吸着元を勝手に捨てない', () => {
    const root = given(adjust, priority);
    const old = asVertexId('prior');
    const marked = { ...root, snapMarks: [{ at: y(1220), from: old, to: F }] };
    const result = recover(marked);
    expect(result.snapMarks).toEqual([{ at: y(1220), from: old, to: T }]);
    expect(serialize(result).histories).not.toEqual(serialize(marked).histories);
    const outside = { ...root, snapMarks: [{ at: y(1350), from: old, to: F }] };
    expect(recover(outside)).toBe(outside);
    const fromMarked = { ...root, snapMarks: [{ at: y(1250), from: F, to: old }] };
    expect(recover(fromMarked)).toBe(fromMarked);
    const selection = { ...root, selectionRenames: [{ at: y(1250), from: old, to: F, ownerFeatureId: fid('A') }] };
    expect(recover(selection)).toBe(selection);
  });
});
