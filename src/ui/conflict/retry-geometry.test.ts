// U13 の順序依存を実際の差分・面積検算で反証する小さな材料。
// 地図ファイルの実装経路を再現したとは扱わない（頂点の溶接・履歴の確定はこの材料の外）。
import { expect, it } from 'vitest';
import { asFeatureId, type FeatureId } from '../../domain/ids';
import {
  applyResolutions, createEditProposal, PROCESS_STATUS, startProcess, untrimmableConflictOf,
  type Conflict, type ConsistencyPorts,
} from '../../domain/consistency/index';
import { checkMultiPolygonInvariants, intersection, isOk, type GeoMultiPolygon } from '../../domain/geometry/index';
import { subtractAcrossSeam } from '../../domain/promotion/subtract-across-seam';
import { createCompositeCommand } from '../../domain/command/index';
import { timePointYear } from '../../domain/time/time-point';
import { toResolutions } from './model';
import { retryMask, untriedChoices } from './retry-choices';

type Point = readonly [number, number];
const shape = (points: readonly Point[], dx = 0): GeoMultiPolygon =>
  [[points.map(([x, y]) => ({ lon: (x + dx) / 1e7, lat: y / 1e7 }))]];
const A = asFeatureId('A'), B = asFeatureId('B'), C = asFeatureId('C');
const a: Point[] = [[5, 13], [23, 16], [21, 22]];
const b: Point[] = [[8, 0], [8, 23], [5, 7]];
const c: Point[] = [[15, 11], [18, 16], [18, 18]];
const at = timePointYear(1500);
type State = ReadonlyMap<FeatureId, GeoMultiPolygon>;

function detect(state: State): Conflict[] {
  const ids = [A, B, C];
  const conflicts: Conflict[] = [];
  for (const [i, left] of ids.entries()) {
    for (const right of ids.slice(i + 1)) {
      const overlap = intersection(state.get(left)!, state.get(right)!);
      // 集合演算が断ったことと、重ならないことは違う。
      if (!isOk(overlap)) throw new Error('intersection rejected');
      if (overlap.result.length > 0) conflicts.push({
        id: left + '__' + right, kind: 'terminal-overlap', time: { kind: 'point', at },
        a: { featureId: left, displayName: left }, b: { featureId: right, displayName: right },
        overlap: overlap.result,
      });
    }
  }
  return conflicts;
}

it('両方向の差分が断られる行でも、先の行の選択を変えると U13 の差分・面積・重なり再検査が通る', () => {
  const root: State = new Map([[A, shape(a, 100)], [B, shape(b)], [C, shape(c)]]);
  const proposal = createEditProposal(A, at, shape(a));
  const ports: ConsistencyPorts<State, GeoMultiPolygon> = {
    applyProposal: (before, p) => new Map([...before, [A, p.snapshot]]),
    checkTime: () => ({ ok: true }),
    checkConstraints: (state) => {
      const shapes = [...state.values()];
      const violations: unknown[] = shapes.flatMap((p) => checkMultiPolygonInvariants(p));
      for (const [i, left] of shapes.entries()) {
        for (const right of shapes.slice(i + 1)) {
          const overlap = intersection(left, right);
          if (!isOk(overlap)) violations.push(overlap);
        }
      }
      return violations;
    },
    detectSpatial: detect,
    applyResolution: (state, _, resolution) => {
      const subject = state.get(resolution.adjustFeatureId)!;
      const clip = state.get(resolution.priorityFeatureId)!;
      const cut = subtractAcrossSeam(subject, clip, subject.flat(2));
      if (cut.kind === 'rejected') return undefined;
      return new Map([...state, [resolution.adjustFeatureId, cut.kind === 'empty' ? [] : cut.shape]]);
    },
    makeCommand: () => createCompositeCommand<State>('retry', []),
  };
  expect(detect(root)).toEqual([]);
  const initial = startProcess(root, proposal, ports);
  expect(initial.status).toBe(PROCESS_STATUS.ConflictsPending);
  if (initial.status !== PROCESS_STATUS.ConflictsPending) throw new Error('conflicts absent');
  const { conflicts } = initial;
  expect(conflicts.map((r) => r.id)).toEqual(['A__B', 'A__C']);
  const failed = new Set<number>();
  let last = 0;
  for (const drafts of [new Map([['A__B', A], ['A__C', A]]), new Map([['A__B', A], ['A__C', C]])]) {
    last = retryMask(conflicts, drafts)!;
    const result = applyResolutions(root, proposal, toResolutions(conflicts, drafts), ports);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) throw new Error('unexpected success');
    expect(untrimmableConflictOf(result)?.conflict.id).toBe('A__C');
    failed.add(last);
  }
  // 失敗した行をもう一度反転しても戻るだけ。未試行案を選ぶ仕組みは先の行を変更する。
  const next = untriedChoices(conflicts, last, failed)!;
  const nextResult = applyResolutions(root, proposal, toResolutions(conflicts, next), ports);
  // 最小変更で同距離の案は行番号順: mask3 (B/C) が先に提示される。
  // さらに次の未試行案（B/A）は実際の差分・面積・非重複を通る。
  const nextMask = retryMask(conflicts, next)!;
  expect(nextMask).toBe(3);
  expect(nextResult.status).toBe(PROCESS_STATUS.Rejected);
  failed.add(nextMask);
  const nextAgain = untriedChoices(conflicts, nextMask, failed)!;
  expect(retryMask(conflicts, nextAgain)).toBe(1);
  const tested = applyResolutions(root, proposal, toResolutions(conflicts, nextAgain), ports);
  expect(tested.status).toBe(PROCESS_STATUS.Committed);
  if (tested.status !== PROCESS_STATUS.Committed) throw new Error('no good combination');
  expect(detect(tested.state)).toEqual([]);
  for (const polygon of tested.state.values()) expect(checkMultiPolygonInvariants(polygon)).toEqual([]);
  expect(root.get(A)).toEqual(shape(a, 100));
});
