// U13 の順序依存を実際の差分・面積検算で反証する小さなテストデータ。地図ファイルの実装経路を
// 再現したとは扱わない（頂点の溶接・履歴の確定はこのデータの対象外）。
import { immediateSteps } from '../../test-support/immediate-steps';
import { expect, it } from 'vitest';
import { asFeatureId, type FeatureId } from '../../domain/ids';
import {
  applyResolutionSteps, createEditProposal, finishProcessSteps, PROCESS_STATUS, startProcess, untrimmableConflictOf,
  type Conflict, type ConsistencyPorts,
} from '../../domain/consistency/index';
import { checkMultiPolygonInvariants, intersection, isOk, type GeoMultiPolygon } from '../../domain/geometry/index';
import { subtractAcrossSeam } from '../../domain/promotion/subtract-across-seam';
import { createCompositeCommand } from '../../domain/command/index';
import { timePointYear } from '../../domain/time/time-point';
import { toResolutions } from './model';
import { choicesKey, draftsOfChoices, nearestUntried, rowChoices, type RowChoice } from './retry-choices';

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
    applyResolutionSteps: immediateSteps((state, _, resolution) => {
      const subject = state.get(resolution.adjustFeatureId)!;
      const clip = state.get(resolution.priorityFeatureId)!;
      const cut = subtractAcrossSeam(subject, clip, subject.flat(2));
      if (cut.kind === 'rejected') return undefined;
      return new Map([...state, [resolution.adjustFeatureId, cut.kind === 'empty' ? [] : cut.shape]]);
    }),
    makeCommand: () => createCompositeCommand<State>('retry', []),
  };
  expect(detect(root)).toEqual([]);
  const initial = startProcess(root, proposal, ports);
  expect(initial.status).toBe(PROCESS_STATUS.ConflictsPending);
  if (initial.status !== PROCESS_STATUS.ConflictsPending) throw new Error('conflicts absent');
  const { conflicts } = initial;
  expect(conflicts.map((r) => r.id)).toEqual(['A__B', 'A__C']);
  // 画面と同じ進み方: 拒否された組を記録し、自分で選んだ残し方（A/A）から変える行が最少の、まだ試していない組へ
  // 進む。
  const own: readonly RowChoice[] = [0, 0];
  const rejected = new Set<string>();
  const tried: { readonly choices: readonly RowChoice[]; readonly refusedAt: string | null }[] = [];
  let choices: readonly RowChoice[] | null = own;
  let committed: State | undefined;
  while (choices !== null && committed === undefined) {
    const drafts = draftsOfChoices(conflicts, choices);
    expect(rowChoices(conflicts, drafts)).toEqual(choices);
    const result = finishProcessSteps(applyResolutionSteps(root, proposal, toResolutions(conflicts, drafts), ports));
    if (result.status === PROCESS_STATUS.Committed) {
      committed = result.state;
      break;
    }
    if (result.status !== PROCESS_STATUS.Rejected) throw new Error('unexpected pending');
    tried.push({ choices, refusedAt: untrimmableConflictOf(result)?.conflict.id ?? null });
    rejected.add(choicesKey(choices));
    choices = nearestUntried(own, rejected);
  }
  // A/A と A/C は 2 行目（A__C）で削れない。拒否された行をもう一度反転しても戻るだけなので、提案では 1 行目を
  // 変更する。B/A が実際の差分・面積・非重複を通る。
  expect(tried).toEqual([
    { choices: [0, 0], refusedAt: 'A__C' },
    { choices: [0, 1], refusedAt: 'A__C' },
  ]);
  expect(choices).toEqual([1, 0]);
  if (committed === undefined) throw new Error('no good combination');
  expect(detect(committed)).toEqual([]);
  for (const polygon of committed.values()) expect(checkMultiPolygonInvariants(polygon)).toEqual([]);
  expect(root.get(A)).toEqual(shape(a, 100));
});
