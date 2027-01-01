// B374 の性質: 存続期間の編集（「この年で終了する」・開始年を動かす・終わりを打つ／外す・歴史の錨の削除）を、
// 重なりの解決まで含めた確定の手続きでどう重ねても、確定のたびに次が成り立つ。
//   1. この確定でどの年にも存在しなくなった集約地物の記録は残らない。直轄領の記録に指されていても残らない。
//      前からどの年にも存在しない集約地物の記録は、それ自身を編集しないかぎり落とさない。
//   2. 編集に関わらない地物は、存在する区間も、どの年の記録も変わらない。
//   3. 保存前の整合の検査が、新しい不整合を言わない。
//   4. 確認の文の材料（`cascaded`）の地物・終わる年・再び現れる年・「記録も落ちる」・「どの年にも存在しなくなる」が、確定の
//      前後の存在の差と一致する。
// 続けて、最後の記録に終了年を書いて消す・最初の記録の開始年を動かして戻すと、どの地物の存在する区間も元に戻り、編集した
// 地物のほかの系列は、編集の前と同じになる（問 2 の段 Q2-7）。
// 最初の計算は、毎回の区切りで画面へ譲って進めても、譲らずに進めたときと同じ結果になる（B490）。

import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, it, vi } from 'vitest';

import { resolveAt } from '../domain/anchor-series';
import { PROCESS_STATUS, type ProcessResult, type ProcessSteps } from '../domain/consistency/index';
import { fid } from '../domain/deletion/fixtures';
import { FEATURE_KIND } from '../domain/feature';
import { existenceDiff, existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import { asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { checkConsistency, neverExistingRecords } from '../domain/persistence/consistency';
import { CAL } from '../domain/persistence/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { timePointYear } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';
import { expect } from '../test-support/fast-expect';

import { createLiveIntervalBinding } from './consistency-interval-binding';
import { COUNTRIES, EPOCHS, LEAVES, OUTSIDERS, UNION, planArb, worldOf } from './fixtures-nested-world';
import { featureByIdAt, verticesAt } from './live-lookup';
import {
  buildChangeStartIntent,
  buildDeleteAnchorIntent,
  buildEndHereIntent,
  buildSetEndIntent,
  type AnchorIntervalEditIntent,
} from './property/index';
import type { ProgressRequest, StepRunnerOptions } from './shell/process-progress';
import { recordsLeftWithoutExistence } from '../domain/hierarchy/fixtures-existence';

/** 区切りのたびに譲った続き。検査が順に回す。 */
const queued = vi.hoisted(() => [] as (() => void)[]);
vi.mock('./shell/process-progress', async (importActual) => {
  const actual = await importActual<typeof import('./shell/process-progress')>();
  return { ...actual, runProcessSteps: <T,>(steps: ProcessSteps<T>, options: StepRunnerOptions<T>) => {
    let time = 0;
    actual.runProcessSteps(steps, { ...options, now: () => (time += 130), schedule: (run) => { queued.push(run); } });
  } };
});

/** `id` の、区切りごとの角の座標。 */
const outlinesOf = (root: DomainProject, id: FeatureId) => EPOCHS.map((year) => {
  const found = featureByIdAt(root, timePointYear(year), id);
  if (found?.kind !== FEATURE_KIND.Leaf) return null;
  const store = verticesAt(root, timePointYear(year));
  return found.shape.rings.map((r) => r.vertexIds.map((v) => getVertex(store, v)?.coordinate));
});

const OPS = ['endHere', 'changeStart', 'setEnd', 'clearEnd', 'deleteAnchor'] as const;
interface Edit {
  readonly op: (typeof OPS)[number];
  readonly target: number;
  readonly anchor: number;
  readonly year: number;
  readonly keepFirst: boolean;
}
const editArb: fc.Arbitrary<Edit> = fc.record({
  op: fc.constantFrom(...OPS),
  target: fc.nat(),
  anchor: fc.nat(),
  year: fc.integer({ min: 18, max: 30 }).map((n) => n * 50),
  keepFirst: fc.boolean(),
});

function intentOf(root: DomainProject, edit: Edit): AnchorIntervalEditIntent | null {
  const editable = root.histories.filter((h) => !OUTSIDERS.some((id) => h.featureId === fid(id)));
  const target = editable[edit.target % Math.max(editable.length, 1)];
  const entry = target?.series.entries[edit.anchor % target.series.entries.length];
  if (target === undefined || entry === undefined) return null;
  const at = timePointYear(edit.year);
  switch (edit.op) {
    case 'endHere': {
      // 画面と同じく、その年に効いている歴史の錨で終わらせる。
      const current = resolveAt(target.series, at, CAL);
      return current.kind === 'present' ? buildEndHereIntent(target.featureId, current.entry.anchor.id, at) : null;
    }
    case 'changeStart': return buildChangeStartIntent(target.featureId, entry.anchor.id, at);
    case 'setEnd': return buildSetEndIntent(target.featureId, entry.anchor.id, at);
    case 'clearEnd': return buildSetEndIntent(target.featureId, entry.anchor.id, null);
    case 'deleteAnchor': return buildDeleteAnchorIntent(target.featureId, entry.anchor.id);
  }
}

/** 記録のどこかの年で、上位領域・下位領域としてつながる地物を全部たどる。 */
function related(ids: Iterable<FeatureId>, ...roots: readonly DomainProject[]): ReadonlySet<FeatureId> {
  const links = new Map<FeatureId, Set<FeatureId>>();
  const link = (a: FeatureId, b: FeatureId): void => {
    links.set(a, (links.get(a) ?? new Set()).add(b));
    links.set(b, (links.get(b) ?? new Set()).add(a));
  };
  for (const root of roots) {
    for (const h of root.histories) {
      for (const e of h.series.entries) {
        for (const f of e.anchor.snapshot.features) if (f.parentId !== undefined) link(f.id, f.parentId);
      }
    }
  }
  const out = new Set(ids);
  for (const id of out) for (const next of links.get(id) ?? []) out.add(next);
  return out;
}

const emptyAggregates = (root: DomainProject): ReadonlySet<FeatureId> => {
  const kinds = new Map(root.histories.map((h) => [
    h.featureId, h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.kind === FEATURE_KIND.Aggregate)),
  ]));
  return new Set(neverExistingRecords(root.histories, CAL).map((r) => r.featureId).filter((id) => kinds.get(id) === true));
};
/** 直轄領 d の上位領域（国の番号 `hidden`）の記録に、下位領域の居ない年があるか。 */
const hasShell = (root: DomainProject, hidden: number): boolean =>
  hidden > 0 && recordsLeftWithoutExistence(root.histories, CAL).some((r) =>
    r.detail === 'aggregate-no-children' && r.featureId === COUNTRIES[hidden - 1]);
const problemKeys = (root: DomainProject): ReadonlySet<string> =>
  new Set(checkBeforeSave(root, CAL).map((p) => `${p.kind}:${String('featureId' in p ? p.featureId : '')}`));
const issueKeys = (root: DomainProject): ReadonlySet<string> =>
  new Set(checkConsistency(root, CAL).inconsistencies.map((i) => `${i.kind}:${String(i.detail)}:${i.featureIds.join(',')}`));

type LiveInterval = ReturnType<typeof createLiveIntervalBinding>;
/** 計算（最初の計算・［適用］）を、区切りのたびに譲って進めた結果と、譲った回数。 */
function sliced(begin: (request: ProgressRequest<DomainProject>) => void): {
  readonly result: ProcessResult<DomainProject> | undefined;
  readonly yields: number;
} {
  let result: ProcessResult<DomainProject> | undefined;
  begin({ isCurrent: () => true, onProgress: () => {}, onFinished: (r) => { result = r; } });
  let yields = 0;
  for (; queued.length > 0; yields += 1) queued.shift()!();
  return { result, yields };
}
/** 結果のうち、画面と記録に出るもの。 */
const shown = (result: ProcessResult<DomainProject> | undefined): unknown =>
  result?.status === PROCESS_STATUS.Committed ? { status: result.status, state: result.state, label: result.command.label }
    : result?.status === PROCESS_STATUS.ConflictsPending ? { status: result.status, conflicts: result.conflicts }
    : { status: result?.status, message: result?.message };

/** 問わずに確定できた編集の後の記録（断られた・重なりを聞かれたなら null）。 */
function commit(root: DomainProject, intent: AnchorIntervalEditIntent, mint: () => number): DomainProject | null {
  const begun = createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String(mint())}`),
    nextRingId: () => asRingId(`new-r-${String(mint())}`),
  }).start(intent);
  return begun.ok && begun.result.status === PROCESS_STATUS.Committed ? begun.result.state : null;
}

/** 系列を書き出す。途切れずに続く同じ中身の歴史の錨は、前の歴史の錨へまとめる。 */
function mergedRecords(h: FeatureHistory): readonly string[] {
  const out: { start: number; end: number | null; text: string }[] = [];
  h.series.entries.forEach((e, i, all) => {
    const text = JSON.stringify([
      e.anchor.snapshot.features,
      [...e.anchor.snapshot.vertices.byId.values()],
    ]);
    const end = e.end?.year ?? all[i + 1]?.start.year ?? null;
    const last = out.at(-1);
    if (last !== undefined && last.end === e.start.year && last.text === text) last.end = end;
    else out.push({ start: e.start.year, end, text });
  });
  return out.map((r) => `${String(r.start)}-${String(r.end)} ${r.text}`);
}

describe('B374: 存続期間の編集を重ねても、どの年にも存在しない集約地物の記録を新しく作らない（性質）', () => {
  it('確定のたびに、空の記録・関わらない地物・保存前の検査・確認の材料が合っている', { timeout: 120_000 }, () => {
    const counts = { committed: 0, resolved: 0, dropped: 0, droppedByResolution: 0, droppedWithDomain: 0, neighbours: 0, yields: 0, slicedConflicts: 0, told: 0 };
    /** 集約地物の記録が落ちた確定の回数（操作ごと）。 */
    const byOp = new Map<string, number>();
    fc.assert(
      fc.property(planArb, fc.array(editArb, { minLength: 1, maxLength: 6 }), (plan, edits) => {
        let root = worldOf(plan);
        let n = 0;
        for (const edit of edits) {
          const intent = intentOf(root, edit);
          if (intent === null) continue;
          const before = root;
          const bind = (mint: () => number): LiveInterval => createLiveIntervalBinding({
            getRoot: () => before,
            nextVertexId: () => asVertexId(`new-v-${String(mint())}`),
            nextRingId: () => asRingId(`new-r-${String(mint())}`),
          });
          let slicedN = n;
          const slicedBinding = bind(() => (slicedN += 1));
          const prepared = slicedBinding.prepare([intent]);
          const stepped = prepared.ok
            ? sliced((request) => { slicedBinding.startProcessWithProgress(prepared.proposal, request); })
            : undefined;
          const binding = bind(() => (n += 1));
          const begun = binding.start(intent);
          expect(prepared.ok).toBe(begun.ok);
          if (!begun.ok) continue;
          expect(shown(stepped?.result)).toEqual(shown(begun.result));
          counts.yields += stepped?.yields ?? 0;
          if (begun.result.status === PROCESS_STATUS.ConflictsPending) counts.slicedConflicts += 1;
          let result: ProcessResult<DomainProject> = begun.result;
          const touched = new Set([intent.featureId]);
          const resolved = result.status === PROCESS_STATUS.ConflictsPending;
          for (let round = 0; result.status === PROCESS_STATUS.ConflictsPending && round < 4; round += 1) {
            const choices = result.conflicts.map((c) => {
              const [kept, cut] = edit.keepFirst ? [c.a, c.b] : [c.b, c.a];
              touched.add(kept.featureId).add(cut.featureId);
              return { conflictId: c.id, priorityFeatureId: kept.featureId, adjustFeatureId: cut.featureId };
            });
            const applied = sliced((request) => { binding.applyResolutionsWithProgressFor(begun.proposal)(choices, request); }).result;
            if (applied === undefined) throw new Error('［適用］の結果が返らない');
            result = applied;
          }
          if (result.status !== PROCESS_STATUS.Committed) continue;
          const after = result.state;
          counts.committed += 1;
          if (resolved) counts.resolved += 1;

          const was = emptyAggregates(before);
          expect([...emptyAggregates(after)].filter((id) => !was.has(id))).toEqual([]);
          for (const id of was) {
            if (id === intent.featureId) continue;
            expect(after.histories.some((h) => h.featureId === id)).toBe(true);
          }

          const beforeIndex = existenceIndexOf(before.histories, CAL);
          const afterIndex = existenceIndexOf(after.histories, CAL);
          const family = related(touched, before, after);
          for (const h of before.histories) {
            if (family.has(h.featureId)) continue;
            expect(after.histories.find((x) => x.featureId === h.featureId)).toEqual(h);
            expect(existenceIntervals(afterIndex, h.featureId)).toEqual(existenceIntervals(beforeIndex, h.featureId));
          }

          // d は上位領域の記録の無い年にだけ書いた直轄領なので、数えない。
          const excused = [fid('d')];
          // 末端地物の編集なら、同じ国に属するほかの末端地物も、存在する区間と形が変わらない（所属は
          // 変わりうる）。
          if (LEAVES.some((id) => intent.featureId === fid(id))) {
            for (const id of LEAVES.map(fid)) {
              if (touched.has(id) || !before.histories.some((h) => h.featureId === id)) continue;
              expect(existenceIntervals(afterIndex, id)).toEqual(existenceIntervals(beforeIndex, id));
              expect(outlinesOf(after, id)).toEqual(outlinesOf(before, id));
              counts.neighbours += 1;
            }
          }

          const known = problemKeys(before);
          expect([...problemKeys(after)].filter((k) => !known.has(k) && !excused.some((id) => k.endsWith(`:${id}`)))).toEqual([]);
          const issues = issueKeys(before);
          expect([...issueKeys(after)].filter((k) => !issues.has(k) && !excused.some((id) => k.endsWith(`:${id}`)))).toEqual([]);

          const left = new Set(after.histories.map((h) => h.featureId));
          if (!resolved) {
            for (const c of begun.cascaded) {
              expect(c.whole).toBe(!left.has(c.featureId));
              expect(c.existsNowhere).toBe(existenceIntervals(afterIndex, c.featureId).length === 0);
            }
            const told = begun.cascaded.map((c) => `${String(c.featureId)}:${String(c.at.year)}-${String(c.returnsAt?.year)}`);
            // 再び現れる年が同じ続きは、最初の年だけを言う。
            const aggregates = [...COUNTRIES, UNION].map(fid).filter((id) => id !== intent.featureId);
            const lost = existenceDiff(beforeIndex, afterIndex, aggregates).flatMap((change) =>
              change.lost
                .filter((l, i, all) => all.findIndex((x) => x.returnsAt?.year === l.returnsAt?.year) === i)
                .map((l) => `${String(change.featureId)}:${String(l.interval.start.year)}-${String(l.returnsAt?.year)}`));
            expect(told.sort()).toEqual(lost.sort());
            counts.told += told.length;
          }
          const dropped = before.histories.filter((h) =>
            !left.has(h.featureId) && [...COUNTRIES, UNION].some((id) => h.featureId === fid(id))).length;
          // 空の記録が残る上位領域を片付けたことで、存在しなかった直轄領が現れることはない。空の記録の無い
          // 上位領域は、最後の下位領域と一緒に記録が切れ、指していた直轄領が通常の面になる（B381 の残りに書いた形）
          // ので数えない。
          if (hasShell(before, plan.hidden) && !touched.has(fid(COUNTRIES[plan.hidden - 1]!)) && !touched.has(fid('d')) && existenceIntervals(beforeIndex, fid('d')).length === 0) {
            expect(existenceIntervals(afterIndex, fid('d'))).toEqual([]);
          }
          // 直轄領の記録に指されていた国の記録を消したら、その国を指す記録は残らない。
          const domainParent = plan.hidden > 0 ? fid(COUNTRIES[plan.hidden - 1]!) : undefined;
          if (domainParent !== undefined && !left.has(domainParent) && before.histories.some((h) => h.featureId === domainParent)) {
            const pointing = after.histories.flatMap((h) => h.series.entries.flatMap((e) =>
              e.anchor.snapshot.features.filter((f) => f.parentId === domainParent)));
            expect(pointing).toEqual([]);
            if (before.histories.some((h) => h.featureId === fid('d'))) counts.droppedWithDomain += 1;
            // 片付けは地図を変えない。国の記録が消えても、直轄領が面として存在していた年はそのまま残る。
            if (!touched.has(domainParent) && !touched.has(fid('d'))) {
              expect(existenceIntervals(afterIndex, fid('d'))).toEqual(existenceIntervals(beforeIndex, fid('d')));
            }
          }
          counts.dropped += dropped;
          if (resolved) counts.droppedByResolution += dropped;
          if (dropped > 0) byOp.set(edit.op, (byOp.get(edit.op) ?? 0) + 1);
          root = after;
        }
      }),
      { numRuns: 4000, seed: fcSeed(374) },
    );
    // 空回りしていないこと。
    for (const [name, count] of Object.entries(counts)) expect(count, name).toBeGreaterThan(0);
    for (const op of OPS) expect(byOp.get(op) ?? 0, op).toBeGreaterThan(0);
  });
});

describe('存続期間の編集の往復は、編集した地物のほかの記録を変えない（問 2 の段 Q2-7。性質）', () => {
  it.each(['終了年を書いて消す', '開始年を動かして戻す'] as const)('%s', { timeout: 120_000 }, (trip) => {
    const counts = { done: 0, vanished: 0, dropped: 0 };
    fc.assert(
      fc.property(planArb, fc.array(editArb, { maxLength: 3 }), editArb, (plan, edits, last) => {
        let n = 0;
        const mint = (): number => (n += 1);
        let before = worldOf(plan);
        for (const edit of edits) {
          const intent = intentOf(before, edit);
          if (intent !== null) before = commit(before, intent, mint) ?? before;
        }
        const editable = before.histories.filter((h) => !OUTSIDERS.some((id) => h.featureId === fid(id)));
        const own = editable[last.target % Math.max(editable.length, 1)];
        const entry = trip === '終了年を書いて消す' ? own?.series.entries.at(-1) : own?.series.entries[0];
        if (own === undefined || entry === undefined) return;
        const at = timePointYear(last.year);
        const [there, back] = trip === '終了年を書いて消す'
          ? [buildSetEndIntent(own.featureId, entry.anchor.id, at), buildSetEndIntent(own.featureId, entry.anchor.id, null)]
          : [buildChangeStartIntent(own.featureId, entry.anchor.id, at), buildChangeStartIntent(own.featureId, entry.anchor.id, entry.start)];
        if (trip === '終了年を書いて消す' ? entry.end !== null || at.year <= entry.start.year : at.year <= entry.start.year) return;
        const indexOf = (root: DomainProject) => existenceIndexOf(root.histories, CAL);
        // 編集する歴史の錨が、下位領域の存在しない年も覆う国は、終了年・開始年の編集でその年が 1 枚の面になる（B74）
        // ので数えない。
        const stay = existenceIntervals(indexOf(before), own.featureId);
        const until = entry.end?.year ?? own.series.entries[own.series.entries.indexOf(entry) + 1]?.start.year ?? Infinity;
        if (!stay.some((s) => s.start.year <= entry.start.year && (s.end?.year ?? Infinity) >= until)) return;
        const middle = commit(before, there, mint);
        if (middle === null) return;
        if (existenceDiff(indexOf(before), indexOf(middle), before.histories.map((h) => h.featureId)).some((c) => c.featureId !== own.featureId)) counts.vanished += 1;
        // どの年にも存在しなくなった集約地物は記録ごと落ちる（B374）ので、戻らない。
        if (before.histories.some((h) => !middle.histories.some((x) => x.featureId === h.featureId))) {
          counts.dropped += 1;
          return;
        }
        const after = commit(middle, back, mint);
        if (after === null) return;
        for (const h of before.histories) {
          expect(existenceIntervals(indexOf(after), h.featureId)).toEqual(existenceIntervals(indexOf(before), h.featureId));
          if (h.featureId === own.featureId) continue;
          const found = after.histories.find((x) => x.featureId === h.featureId);
          expect(found === undefined ? undefined : mergedRecords(found)).toEqual(mergedRecords(h));
        }
        counts.done += 1;
      }),
      { numRuns: 3000, seed: fcSeed(27) },
    );
    expect(counts.done).toBeGreaterThan(200);
    expect(counts.vanished).toBeGreaterThan(30);
    if (trip === '開始年を動かして戻す') expect(counts.dropped).toBeGreaterThan(0);
  });
});
