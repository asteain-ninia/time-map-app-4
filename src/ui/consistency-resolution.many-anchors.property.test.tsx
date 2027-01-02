// 歴史の錨の多い面との重なりの解決で、［適用］が確定する記録・断り・元に戻した後の記録が、速くする書き方（B490）を使わない
// 計算と同じであること。使わない側は、`applyPastEdit` を系列の全部を並べ直す書き方に、後の年の動きの索引を「使えない」に
// 差し替えて計算する。
//
//   npx vitest run src/ui/consistency-resolution.many-anchors.property.test.tsx

import { expect, it, vi } from 'vitest';

const plain = vi.hoisted(() => ({ on: false, fastWrites: 0 }));

vi.mock('../domain/anchor-series', async (original) => {
  const real = await original<typeof import('../domain/anchor-series')>();
  const time = await vi.importActual<typeof import('../domain/time/normalized')>('../domain/time/normalized');
  const applyPastEdit: typeof real.applyPastEdit = (series, at, make, calendar, reason) => {
    if (!plain.on) {
      if (real.positionAfter(series, at, calendar) !== undefined) plain.fastWrites += 1;
      return real.applyPastEdit(series, at, make, calendar, reason);
    }
    const existing = series.entries.map((e) => time.compare(e.start, at, calendar) === 0).lastIndexOf(true);
    const target = series.entries[existing];
    if (target !== undefined) {
      const updated = real.withWriteMark(real.withEntrySnapshot(target, make({ kind: 'present', entry: target }).snapshot), reason);
      return real.normalizeSeries([...series.entries.filter((e) => e !== target), updated], calendar);
    }
    const effective = real.resolveAt(series, at, calendar);
    const anchor = real.withUniqueAnchorId(series.entries, make(effective));
    const end = effective.kind === 'present' ? effective.entry.end : null;
    return real.normalizeSeries([...series.entries, real.createEntryFor(reason, anchor, at, end)], calendar);
  };
  const positionAfter: typeof real.positionAfter = (...args) => (plain.on ? undefined : real.positionAfter(...args));
  return { ...real, applyPastEdit, positionAfter };
});

import { createEditProposal, PROCESS_STATUS, type ProcessResult, type Resolution } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { fid, history, leafTile, rng, type EntrySpec } from '../domain/deletion/fixtures';
import { buildSnapshot } from '../domain/editing/index';
import { asRingId, asVertexId } from '../domain/ids';
import { serialize } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { buildEmptyProject } from './file-ops/save-context';
import { clearLiveLookupCache } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { applyToEnd } from '../test-support/apply-to-end';

/** シードごとの記録。a を動かすと、歴史の錨の多い b と、b に接する（まれに歴史の錨も多い）c に重なる。 */
function worldOf(seed: number): DomainRoot {
  const next = rng(seed);
  const int = (n: number): number => Math.floor(next() * n);
  const spec = (year: number, tile: ReturnType<typeof leafTile>, span: number, ending = 0.08): EntrySpec => ({
    year,
    ...(next() < ending ? { end: year + 1 + int(span) } : {}),
    features: [tile.feature],
    vertices: tile.vertices,
  });
  const many = 128 + int(12);
  // 間の空いた錨は、途中で終わると途切れができ、終わる前の年に挿入すると終わりを引き継ぐ。
  const step = 1 + int(3);
  const ending = next() < 0.5 ? 0.9 : 0.08;
  // b は重ならない側の辺を動かし、まれに重なる側の辺も動かす。c は b の上の辺の角を共有する（b の左の辺が動く形では共有しない）。
  const slides = next() < 0.4;
  const [far, near] = [Array.from({ length: many }, () => int(20) * 0.5), Array.from({ length: many }, () => (slides && next() < 0.05 ? 1 : 0))];
  let left = -40;
  const b = Array.from({ length: many }, (_, i) => {
    left += near[i]!;
    return spec(1000 + i * step, leafTile('b', left, -20, 30 + far[i]!, 40), step, ending);
  });
  if (next() < 0.1) b[many - 5] = { ...b[many - 5]!, year: 1000 + (many - 6) * step };
  if (next() < 0.1) b.reverse();
  const c = Array.from({ length: next() < 0.3 ? 130 : 1 + int(3) }, (_, i) =>
    spec(990 + i * (1 + int(2)), leafTile('c', -40, 20, 25, 20, undefined, slides ? [] : [{ vertices: leafTile('b', -40, -20, 30, 40).vertices.slice(3) }]), 1));
  if (c.length < 10) c.sort((p, q) => p.year - q.year);
  // a も後の年に動く・途中で終わることがある。
  const a = [spec(900, leafTile('a', -100, 0, 40, 30), 150)];
  if (a[0]!.end === undefined) {
    for (let k = int(4); k > 0; k -= 1) a.push(spec(1300 - k * 80, leafTile('a', -100, 0, 40, 30 + int(3)), 40));
  }
  const histories = [history('b', b), history('c', c), history('a', a)];
  if (next() < 0.1) histories.push(history('b', b.slice(0, 1)));
  return { ...buildEmptyProject(), histories };
}

/** a の角（または全部）を b と c の中へ動かし、選び方を乱数の種から決めて、残った重なりにも回答しながら解決する。 */
function run(seed: number, withoutSpeedups: boolean): { readonly status: string; readonly record: string } {
  plain.on = withoutSpeedups;
  clearLiveLookupCache();
  const root = worldOf(seed);
  const before = JSON.stringify(serialize(root));
  const next = rng(seed + 7919);
  const moved = leafTile('a', -100, 0, 40, 30);
  const whole = next() < 0.4;
  const [dx, dy] = [22 + Math.floor(next() * 20), Math.floor(next() * 12) - 6];
  let n = 0;
  const binding = createLiveShapeEditBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  }, UI_COMMAND_LABEL.VertexMove);
  const proposal = createEditProposal(fid('a'), timePointYear(1000 + Math.floor(next() * 40)), buildSnapshot({
    feature: moved.feature,
    vertices: (whole ? moved.vertices : [moved.vertices[2]!]).map((v) =>
      createVertex(v.id, createCoordinate(v.coordinate.lon + dx, v.coordinate.lat + dy))),
  }));
  let result: ProcessResult<DomainRoot> = binding.startProcess(proposal);
  const apply = applyToEnd(binding, proposal);
  for (let round = 0; round < 3 && result.status === PROCESS_STATUS.ConflictsPending; round += 1) {
    result = apply(result.conflicts.map(({ id, a, b }): Resolution => {
      const [first, second] = next() < 0.6 === (a.featureId === fid('a')) ? [a, b] : [b, a];
      return { conflictId: id, priorityFeatureId: first.featureId, adjustFeatureId: second.featureId };
    }));
  }
  expect(JSON.stringify(serialize(root))).toBe(before);
  if (result.status === PROCESS_STATUS.Committed) {
    const undone = result.command.undo(result.state);
    return { status: result.status, record: JSON.stringify([serialize(result.state), serialize(undone.state), [...undone.result.touched]]) };
  }
  const shown = result.status === PROCESS_STATUS.Rejected ? result : [result.conflicts, serialize(result.trialState)];
  return { status: result.status, record: JSON.stringify(shown) };
}

it('速くする書き方を使っても使わなくても、確定する記録・断り・元に戻した後の記録は同じ', () => {
  const statuses = new Map<string, number>();
  // 終わりのある錨の途中に挿入する形はまれなので、それ（シード 95）を含む範囲を既定にする。
  const [from, count] = [Number(process.env.MANY_ANCHORS_SEED ?? 80), Number(process.env.MANY_ANCHORS_RUNS ?? 24)];
  for (let seed = from; seed < from + count; seed += 1) {
    const fast = run(seed, false);
    const reference = run(seed, true);
    expect(fast.record === reference.record, `種 ${String(seed)}`).toBe(true);
    expect(fast.status).toBe(reference.status);
    statuses.set(fast.status, (statuses.get(fast.status) ?? 0) + 1);
  }
  // 確定する形・断られる形・速い書き方を通る形のどれも試していること。
  expect(statuses.get(PROCESS_STATUS.Committed) ?? 0).toBeGreaterThan(10);
  expect(statuses.get(PROCESS_STATUS.Rejected) ?? 0).toBeGreaterThan(0);
  expect(plain.fastWrites).toBeGreaterThan(500);
}, 120_000);
