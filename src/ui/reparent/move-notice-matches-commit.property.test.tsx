// 問 2 の段 Q2-8 の性質: 所属変更（既にある行き先・最上位・新しく作成する上位領域）と、形を無くす確定（最後の輪郭の
// 削除）を、でたらめな記録（連合 ＞ 国 ＞ 州。国の空の記録・存在しない年の直轄領の記録を含む）に、画面と同じ束ねで当てる。
// 確定のたびに次が成り立つ。
//   1. 押す前の予告が数える「存在しなくなる集約地物」と区間が、確定の前後の存在の差と同じ（その年の分も、後の年の分も）。
//      新しく作成した上位領域が最後に存在する年も、予告の年と同じ。どの年にも存在しなくなるものと、その記録が残るかも同じ（B576）。
//   2. 操作の年より前の年は、どの地物の姿も変わらない。
//   3. データ整合性チェックと保存の前の確認が、確定の前に無かったことを言わない（土地の重なりも増えない）。
//   4. 移す地物・元の上位領域・行き先のほかの集約地物の記録は変わらない。どの年にも存在しなくなったものだけが無くなる。
//   5. 行き先が 1 枚の面だった年のうち、確定の後に下位領域が存在しない年は、1 枚の面のまま変わらない。
// 続けて、移した・形を無くした年にできた歴史の錨を削除すると、どの年の姿も元に戻る。次の形は除く。
//   - 後の年の記録へ所属を引き継いだ・同じ中身の歴史の錨をまとめた確定（錨の削除は、その逆の操作にならない）。
//   - 行き先が、その年かより新しい年に末端地物（行き先が集約地物と直轄領に変わり、1 枚の面に戻らない。`docs/現状.md` の B259）。
//   - 上位領域がどの年にも存在しなくなって記録ごと無くなった確定（戻しても記録は戻らない。`docs/現状.md` の B378）。
//
//   npx vitest run src/ui/reparent/move-notice-matches-commit.property.test.tsx

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, it } from 'vitest';

import { destinationCandidateFeatures, featuresWithDestination } from '../../domain/affiliation/candidates';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import {
  emptiedPlansAfterVanish,
  NOWHERE_RECORD,
  planEmptiedParents,
  type EmptiedParentPlan,
} from '../../domain/affiliation/emptied-parents';
import { aggregatesGoneBetween } from '../../domain/affiliation/interval-edit';
import {
  CARRY_DESTINATION,
  carryDestinationOfDecision,
  createdAggregateEndsAt,
  planParentCarry,
} from '../../domain/affiliation/parent-carry';
import { aggregatesAbsentAfterMove, gainingParentId } from '../../domain/affiliation/preview';
import { PROCESS_STATUS, REJECTION_KIND, createEditProposal, type ProcessResult } from '../../domain/consistency/index';
import { applyEditProposal } from '../../domain/editing/apply-proposal';
import { FEATURE_KIND, isDirectDomainLeaf, type Feature } from '../../domain/feature';
import {
  absentAggregates,
  existenceDiff,
  existenceIndexOf,
  existenceIntervals,
  existingSliceAt,
  sliceVertexStore,
} from '../../domain/hierarchy/existence';
import { asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { checkConsistency } from '../../domain/persistence/consistency';
import { CAL } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { snapshotForDeletedFeature } from '../../domain/ring-edit/confirm';
import { timePointYear } from '../../domain/time/time-point';
import { getVertex } from '../../domain/vertex';
import { expect } from '../../test-support/fast-expect';
import { createLiveShapeEditBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import { planArb, worldOf } from '../fixtures-nested-world';
import { featuresAt, recordedFeaturesAt } from '../live-lookup';
import { buildDeleteAnchorIntent } from '../property/index';
import { UI_COMMAND_LABEL } from '../shell/command-result';

import { ProposalRefusedError, startMove } from './fixtures-commit-move';

const Y = timePointYear;
/** 姿を比べる年（区切りの年と、その間）。 */
const YEARS = Array.from({ length: 17 }, (_, i) => 825 + i * 50);

const KINDS = ['existing', 'top', 'created', 'createdUnder', 'vanish'] as const;
interface Op {
  readonly kind: (typeof KINDS)[number];
  readonly target: number;
  readonly destination: number;
  readonly year: number;
}
const opArb: fc.Arbitrary<Op> = fc.record({
  kind: fc.constantFrom(...KINDS),
  target: fc.nat(),
  destination: fc.nat(),
  year: fc.integer({ min: 20, max: 29 }).map((n) => n * 50),
});

interface Planned {
  readonly at: ReturnType<typeof Y>;
  readonly target: Feature;
  /** 所属変更の行き先（形を無くすなら null）。 */
  readonly decision: ParentDecision | null;
  /** 行き先（新しく作成する場合は、その置き場）が、その年以降に末端地物の記録を持つかどうか。 */
  readonly intoLeaf: boolean;
}

function plan(root: DomainProject, op: Op): Planned | null {
  const at = Y(op.year);
  const features = featuresAt(root, at);
  if (features.length === 0) return null;
  const target = features[op.target % features.length]!;
  if (op.kind === 'vanish') {
    return target.kind === FEATURE_KIND.Leaf ? { at, target, decision: null, intoLeaf: false } : null;
  }
  if (op.kind === 'top') return { at, target, decision: parentNone, intoLeaf: false };
  if (op.kind === 'created') return { at, target, decision: parentCreate({ name: '新しい上位領域' }, parentNone), intoLeaf: false };
  const candidates = destinationCandidateFeatures(features, absentAggregates(recordedFeaturesAt(root, at))).filter(
    (f) => f.id !== target.id && (f.kind === FEATURE_KIND.Aggregate || f.kind === FEATURE_KIND.Leaf),
  );
  if (candidates.length === 0) return null;
  const destination = candidates[op.destination % candidates.length]!;
  const under = parentExisting(destination.id);
  const leafLater = (root.histories.find((h) => h.featureId === destination.id)?.series.entries ?? []).some(
    (e) => e.start.year >= op.year && e.anchor.snapshot.features.some((f) => f.id === destination.id && f.kind === FEATURE_KIND.Leaf),
  );
  return {
    at,
    target,
    decision: op.kind === 'existing' ? under : parentCreate({ name: '新しい上位領域' }, under),
    intoLeaf: destination.kind === FEATURE_KIND.Leaf || leafLater,
  };
}

function committed(result: ProcessResult<DomainRoot>): DomainProject | null {
  if (result.status === PROCESS_STATUS.Rejected && result.kind === REJECTION_KIND.Internal) {
    throw new Error(`確定の途中で例外: ${result.message}`);
  }
  return result.status === PROCESS_STATUS.Committed ? result.state : null;
}

/**
 * 計画した確定を画面と同じ処理の流れで通す。提案が却下された場合、確定しなかった場合、または重なりの
 * 解決で止まった場合は null を返す。途中で例外が起きたら投げる。
 */
function commit(root: DomainProject, planned: Planned): DomainProject | null {
  let minted = 0;
  const access = {
    getRoot: () => root as DomainRoot,
    nextVertexId: () => asVertexId(`made-v-${String((minted += 1))}`),
    nextRingId: () => asRingId(`made-r-${String((minted += 1))}`),
  };
  if (planned.decision === null) {
    return committed(
      createLiveShapeEditBinding(access, UI_COMMAND_LABEL.RingDelete).startProcess(
        createEditProposal(planned.target.id, planned.at, snapshotForDeletedFeature(planned.target.id)),
      ),
    );
  }
  try {
    return committed(startMove(root, planned.at, [planned.target.id], planned.decision));
  } catch (error) {
    // 提案が断られた（すでにその下に居る・輪になる、など）ときだけ飛ばす。
    if (error instanceof ProposalRefusedError) return null;
    throw error;
  }
}

/** その年に存在する地物の状態（id・種別・取得される上位領域・直轄領かどうか・角の座標）。 */
function standing(root: DomainProject, year: number): string[] {
  const slice = existingSliceAt(root.histories, Y(year), CAL);
  const store = sliceVertexStore(slice);
  const ids = new Set(slice.features.map((f) => f.id));
  return slice.features
    .map((f) => {
      const parent = f.parentId !== undefined && ids.has(f.parentId) ? String(f.parentId) : '-';
      const shape =
        f.kind === FEATURE_KIND.Leaf
          ? f.shape.rings
              .map((r) => r.vertexIds.map((v) => JSON.stringify(getVertex(store, v)?.coordinate ?? null)).join(' '))
              .join('|')
          : '';
      return `${String(f.id)}:${f.kind}:^${parent}:${isDirectDomainLeaf(f) ? '直轄領' : ''}:${shape}`;
    })
    .sort();
}

const intervalsText = (intervals: readonly { start: { year: number }; end: { year: number } | null }[]): string =>
  intervals.map((iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`).join(',');

/** 確定の前からある地物（`skip` を除く）の、存在しなくなる区間（id → 区間）。 */
function lostBetween(before: DomainProject, after: DomainProject, skip?: ReadonlySet<FeatureId>): Map<string, string> {
  const ids = before.histories.map((h) => h.featureId).filter((id) => skip?.has(id) !== true);
  const out = new Map<string, string>();
  for (const change of existenceDiff(existenceIndexOf(before.histories, CAL), existenceIndexOf(after.histories, CAL), ids)) {
    if (change.lost.length > 0) out.set(String(change.featureId), intervalsText(change.lost.map((l) => l.interval)));
  }
  return out;
}

/**
 * 確定前の記録で、`parentId` を上位領域とする直轄領の id（操作の年以降に有効な記録があるもの）を
 * 返す。自身の履歴の記録から判定し、ほかの国の直轄領や通常の下位領域は含めない。
 */
function directDomainIdsOf(root: DomainProject, parentId: FeatureId, year: number): FeatureId[] {
  return root.histories
    .filter((h) =>
      h.series.entries.some((e, i) => {
        const end = e.end?.year ?? h.series.entries[i + 1]?.start.year ?? null;
        return (
          (end === null || end > year) &&
          e.anchor.snapshot.features.some((f) => f.id === h.featureId && isDirectDomainLeaf(f) && f.parentId === parentId)
        );
      }),
    )
    .map((h) => h.featureId);
}

/** 予告が示す、どの年にも存在しなくなる上位領域と、その記録の扱い。 */
const nowhereSaid = (plans: readonly EmptiedParentPlan[]): string[] =>
  plans.flatMap((p) =>
    p.nowhere === undefined ? [] : [`${String(p.featureId)}:${p.nowhere}${domainYearsText(p.droppedDirectDomainYears ?? [])}`]).sort();

/** 記録と一緒に消える直轄領の記録の年（無ければ空文字）。 */
const domainYearsText = (years: Parameters<typeof intervalsText>[0]): string =>
  years.length === 0 ? '' : `＋直轄領 ${intervalsText(years)}`;

/** 確定後の通知が示す、どの年にも存在しなくなる上位領域と、その記録の扱い。 */
const nowhereDone = (before: DomainProject, after: DomainProject): string[] =>
  aggregatesGoneBetween(before.histories, after.histories, null, CAL)
    .map((c) => `${String(c.featureId)}:${c.whole ? NOWHERE_RECORD.Removed : NOWHERE_RECORD.Kept}${domainYearsText(c.droppedDirectDomainYears)}`)
    .sort();

/**
 * 系列の歴史の錨ごとの「開始→終わり 地物^所属」。`without` の地物を指す所属は除外して書く（同じ
 * 内容が途切れずに続く歴史の錨は 1 つにまとめる）。
 */
function recordText(history: DomainProject['histories'][number], without: ReadonlySet<FeatureId>): string {
  const rows: { from: number; to: number | null; text: string }[] = [];
  history.series.entries.forEach((e, i) => {
    const to = e.end !== null ? e.end.year : (history.series.entries[i + 1]?.start.year ?? null);
    const text = e.anchor.snapshot.features
      .map((f) => {
        return `${String(f.id)}^${f.parentId === undefined || without.has(f.parentId) ? '-' : String(f.parentId)}`;
      })
      .join('+');
    const last = rows.at(-1);
    if (last !== undefined && last.to === e.start.year && last.text === text) last.to = to;
    else rows.push({ from: e.start.year, to, text });
  });
  return rows.map((r) => `[${String(r.from)}→${r.to === null ? '' : String(r.to)} ${r.text}]`).join(' ');
}

const complaints = (root: DomainProject): string[] => [
  ...checkConsistency(root, CAL).inconsistencies.map((i) => `検査:${i.kind}:${String(i.detail)}:${i.featureIds.join(',')}`),
  ...checkBeforeSave(root, CAL).map((p) => `保存前:${p.kind}:${String('featureId' in p ? p.featureId : '')}`),
];

describe('所属変更と形を無くす確定: 予告は確定と同じで、触っていない年と地物を変えない（問 2 の段 Q2-8）', () => {
  it('でたらめな記録に 1〜3 手を重ねても成り立つ', () => {
    const seen = { moved: 0, vanished: 0, emptied: 0, undone: 0, created: 0, stayedFace: 0, removed: 0, kept: 0 };
    fc.assert(
      fc.property(planArb, fc.array(opArb, { minLength: 1, maxLength: 3 }), (worldPlan, ops) => {
        let root = worldOf(worldPlan);
        for (const op of ops) {
          const planned = plan(root, op);
          if (planned === null) continue;
          const next = commit(root, planned);
          if (next === null) continue;
          const { at, target, decision } = planned;
          const label = `${String(op.year)}年 ${String(target.id)} ${op.kind}`;

          // 1. 予告と確定が同じ。
          // 形を無くす確定では、削除する面そのものの直轄領も一緒に消える。下位領域がほかに無い国は
          // 画面では 1 枚の面に見え、その面を削除しているので、直轄領は予告で知らせる相手ではない。
          const lost = lostBetween(
            root,
            next,
            decision === null ? new Set([target.id, ...directDomainIdsOf(root, target.id, op.year)]) : undefined,
          );
          if (decision === null) {
            seen.vanished += 1;
            const trial = applyEditProposal(root, createEditProposal(target.id, at, snapshotForDeletedFeature(target.id)), CAL);
            const said = emptiedPlansAfterVanish(root.histories, () => trial.histories, target.id, at, CAL);
            expect(new Map(said.map((p) => [String(p.featureId), intervalsText(p.lost)])), `${label}: 予告`).toEqual(lost);
            expect(nowhereSaid(said), `${label}: どの年にも存在しなくなる予告`).toEqual(nowhereDone(root, next));
          } else {
            seen.moved += 1;
            const destination = carryDestinationOfDecision(decision);
            const carry = planParentCarry(root.histories, [target.id], destination, at, CAL);
            const said = planEmptiedParents(root.histories, carry, destination, at, CAL);
            expect(new Map(said.map((p) => [String(p.featureId), intervalsText(p.lost)])), `${label}: 後の年の予告`).toEqual(lost);
            expect(nowhereSaid(said), `${label}: どの年にも存在しなくなる予告`).toEqual(nowhereDone(root, next));
            // 新しく作成した上位領域が最後に存在する年は、予告の「下位領域がなくなる○年」と同じ（記録は終わらせない）。
            if (destination.kind === CARRY_DESTINATION.Created) {
              const known = new Set(root.histories.map((h) => h.featureId));
              const made = next.histories.filter(
                (h) =>
                  !known.has(h.featureId) &&
                  h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === h.featureId && f.kind === FEATURE_KIND.Aggregate)),
              );
              expect(made.length, `${label}: 新しく作成した上位領域の数`).toBe(1);
              const exists = existenceIntervals(existenceIndexOf(next.histories, CAL), made[0]!.featureId);
              expect(exists.at(-1)?.end ?? null, `${label}: 新しく作成した上位領域が存在しなくなる年`).toEqual(createdAggregateEndsAt(carry, CAL));
              seen.created += 1;
            }
            const gaining = gainingParentId(decision);
            const features = featuresWithDestination(featuresAt(root, at), recordedFeaturesAt(root, at), gaining);
            const after = new Set(featuresAt(next, at).map((f) => f.id));
            expect(
              aggregatesAbsentAfterMove(features, [target.id], gaining).map(String).sort(),
              `${label}: その年の予告`,
            ).toEqual(
              featuresAt(root, at)
                .flatMap((f) => (f.kind === FEATURE_KIND.Aggregate && !after.has(f.id) ? [String(f.id)] : []))
                .sort(),
            );
          }
          if (lost.size > 0) seen.emptied += 1;
          for (const line of nowhereDone(root, next)) seen[line.includes(`:${NOWHERE_RECORD.Removed}`) ? 'removed' : 'kept'] += 1;

          // 2. 操作の年より前の年は変わらない。
          for (const year of YEARS) {
            if (year < op.year) expect(standing(next, year), `${label}: ${String(year)}年の姿`).toEqual(standing(root, year));
          }

          // 3. 検査が新しく言わない。存在しない年の直轄領の記録に指されている上位領域も、記録を残さない。
          const known = new Set(complaints(root));
          const fresh = (project: DomainProject): string => complaints(project).filter((c) => !known.has(c)).join(' / ');
          expect(fresh(next), `${label}: 新しい指摘`).toBe('');

          // 4. 関わらない集約地物の記録は変わらない（どの年にも存在しなくなったものだけが無くなる）。
          const involved = new Set<FeatureId | undefined>([
            target.id,
            target.parentId,
            decision === null ? undefined : gainingParentId(decision),
          ]);
          const now = existenceIndexOf(next.histories, CAL);
          const gone = new Set(root.histories.map((h) => h.featureId).filter((id) => !next.histories.some((h) => h.featureId === id)));
          for (const history of root.histories) {
            const self = history.series.entries.flatMap((e) => e.anchor.snapshot.features).find((f) => f.id === history.featureId);
            if (self?.kind !== FEATURE_KIND.Aggregate || involved.has(history.featureId)) continue;
            const kept = next.histories.find((h) => h.featureId === history.featureId);
            if (kept === undefined) {
              expect(existenceIntervals(now, history.featureId), `${label}: ${String(history.featureId)} が無くなった`).toEqual([]);
            } else if (existenceIntervals(now, history.featureId).length > 0 || !lost.has(String(history.featureId))) {
              // 記録ごと無くなった地物を指す所属と一覧の項目だけは、一緒に取り除かれる。
              if (gone.size === 0) expect(kept, `${label}: ${String(history.featureId)} の記録`).toBe(history);
              else expect(recordText(kept, gone), `${label}: ${String(history.featureId)} の記録`).toBe(recordText(history, gone));
            }
          }

          // 5. 下位領域の存在しない年の行き先は、1 枚の面のまま。
          const under = decision === null ? undefined : gainingParentId(decision);
          for (const year of under === undefined ? [] : YEARS) {
            const face = standing(root, year).find((s) => s.startsWith(`${String(under)}:${FEATURE_KIND.Leaf}:`));
            const has = featuresAt(next, Y(year)).some((f) => f.parentId === under && !isDirectDomainLeaf(f));
            if (face === undefined || has) continue;
            seen.stayedFace += year > op.year ? 1 : 0;
            expect(standing(next, year), `${label}: ${String(year)}年の行き先`).toContain(face);
          }

          // 続けて、できた歴史の錨を削除すると元の姿に戻る。
          const startsOf = (project: DomainProject): number[] =>
            (project.histories.find((h) => h.featureId === target.id)?.series.entries ?? []).map((e) => e.start.year);
          const carried =
            decision !== null &&
            planParentCarry(root.histories, [target.id], carryDestinationOfDecision(decision), at, CAL).some(
              (c) => c.carried.length > 0 || c.splitAt !== null,
            );
          const onlyAdded = JSON.stringify(startsOf(next)) === JSON.stringify([...startsOf(root), op.year].sort((a, b) => a - b));
          const made = next.histories.find((h) => h.featureId === target.id)?.series.entries.find((e) => e.start.year === op.year);
          if (!carried && onlyAdded && made !== undefined && !planned.intoLeaf && gone.size === 0 && !startsOf(root).includes(op.year)) {
            const begun = createLiveIntervalBinding({ getRoot: () => next as DomainRoot }).start(
              buildDeleteAnchorIntent(target.id, made.anchor.id),
            );
            if (begun.ok && begun.result.status === PROCESS_STATUS.Committed) {
              seen.undone += 1;
              const back = begun.result.state;
              for (const year of YEARS) expect(standing(back, year), `${label}: 戻した後の ${String(year)}年の姿`).toEqual(standing(root, year));
              expect(fresh(back), `${label}: 戻した後の新しい指摘`).toBe('');
            }
          }
          root = next;
        }
      }),
      { numRuns: 800, seed: fcSeed(20261225) },
    );
    // 生成器が、確認したいケース（上位領域が存在しなくなる確定と、戻す往復）を実際に
    // 通していることを確認する。
    expect(seen.moved).toBeGreaterThan(200);
    expect(seen.vanished).toBeGreaterThan(40);
    expect(seen.emptied).toBeGreaterThan(40);
    expect(seen.removed).toBeGreaterThan(5);
    expect(seen.undone).toBeGreaterThan(100);
    expect(seen.created).toBeGreaterThan(80);
    expect(seen.stayedFace).toBeGreaterThan(20);
  });

  // 直轄領の記録も消える形は、でたらめな記録ではほとんど出ない。
  it.each([
    ['存在しない年の直轄領の記録に指されている国は、記録も、その直轄領の記録も無くなると言う', 1, '＋直轄領 1000-1100'],
    ['どこからも指されていない国は、記録も無くなると言う', 0, ''],
  ] as const)('%s（B576）', (_title, hidden, domainYears) => {
    const none = { present: false, parent: 0, away: false };
    const under = { present: true, parent: 1, away: false };
    const root = worldOf({
      stays: [[none, under, under, under, under], ...[1, 2, 3].map(() => [none, none, none, none, none])],
      inUnion: [1, 2].map(() => [false, false, false, false, false]),
      shells: [1, 2].map(() => [false, false, false, false, false]),
      merge: true,
      hidden,
    });
    const at = Y(1100);
    const target = featuresAt(root, at).find((f) => String(f.id) === 'a')!;
    const said = [`P:${NOWHERE_RECORD.Removed}${domainYears}`];

    const top = { kind: CARRY_DESTINATION.Top } as const;
    expect(nowhereSaid(planEmptiedParents(root.histories, planParentCarry(root.histories, [target.id], top, at, CAL), top, at, CAL))).toEqual(said);
    expect(nowhereDone(root, commit(root, { at, target, decision: parentNone, intoLeaf: false })!)).toEqual(said);

    const vanished = () => applyEditProposal(root, createEditProposal(target.id, at, snapshotForDeletedFeature(target.id)), CAL).histories;
    expect(nowhereSaid(emptiedPlansAfterVanish(root.histories, vanished, target.id, at, CAL))).toEqual(said);
    expect(nowhereDone(root, commit(root, { at, target, decision: null, intoLeaf: false })!)).toEqual(said);
  });
});
