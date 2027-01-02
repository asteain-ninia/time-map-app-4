// B58 の段階 4a の性質:
// **記録を自分の歴史の錨へ揃えた形から、存続期間の編集と削除をどう重ねても、置き場は 1 通りのまま。**
//
// 決まり「歴史の錨には、その系列の持ち主の地物だけが載る」の違反を、読み込みの検出
// （`detectRecordsOutsideOwnSeries`）と、錨ごとの直接の確かめ（持ち主の居ない歴史でも見る。検出は孤立した歴史を
// 数えない）の 2 つで見る。
//
// 材料は `own-series.arbitraries.ts` の居候の形を、開くときと同じ揃える関数（`liftRecordsToOwnSeries`）で揃えたもの。
// 操作は、存続期間の編集の 4 つ（「この年で終了する」・開始年を動かす・終わりを打つ／外す・錨を消す。
// `editFeatureInterval`）と、全部の年から削除（`deleteFeatureFromHistories`）。断られた操作は飛ばす。

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { changeStart, deleteAnchor, resolveAt, setEnd, type AnchorSeries, type SeriesResult } from '../anchor-series';
import { deleteFeatureFromHistories } from '../deletion/bundle';
import { unexplainedIntervalDifferences, unexplainedSliceDifferences } from '../hierarchy/fixtures-existence';
import type { FeatureId } from '../ids';
import { detectRecordsOutsideOwnSeries } from '../persistence/consistency';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { editFeatureInterval } from './interval-edit';
import { buildGuestShapeHistories, guestShapePlanArb } from './own-series.arbitraries';
import { liftRecordsToOwnSeries } from './own-series';

const CAL = getCalendar('gregorian');

type EditKind = 'endHere' | 'changeStart' | 'setEnd' | 'clearEnd' | 'deleteAnchor' | 'deleteFeature';

interface Edit {
  readonly kind: EditKind;
  readonly target: number;
  readonly anchor: number;
  readonly year: number;
}

const editArb: fc.Arbitrary<Edit> = fc.record({
  kind: fc.constantFrom<EditKind>('endHere', 'changeStart', 'setEnd', 'clearEnd', 'deleteAnchor', 'deleteFeature'),
  target: fc.nat(),
  anchor: fc.nat(),
  year: fc.integer({ min: 0, max: 320 }),
});

/** 1 つの編集を当てる。断られた（または対象が無い）ときは null。 */
function applyEdit(histories: readonly FeatureHistory[], edit: Edit): readonly FeatureHistory[] | null {
  if (histories.length === 0) return null;
  const history = histories[edit.target % histories.length]!;
  const id: FeatureId = history.featureId;
  if (edit.kind === 'deleteFeature') return deleteFeatureFromHistories(histories, id, CAL)?.histories ?? null;
  const entries = history.series.entries;
  if (entries.length === 0) return null;
  const at = timePointYear(edit.year);
  let op: (series: AnchorSeries) => SeriesResult;
  if (edit.kind === 'endHere') {
    const r = resolveAt(history.series, at, CAL);
    if (r.kind !== 'present') return null;
    const anchorId = r.entry.anchor.id;
    op = (series) => setEnd(series, anchorId, at, CAL);
  } else {
    const anchorId = entries[edit.anchor % entries.length]!.anchor.id;
    op =
      edit.kind === 'changeStart'
        ? (series) => changeStart(series, anchorId, at, CAL)
        : edit.kind === 'setEnd'
          ? (series) => setEnd(series, anchorId, at, CAL)
          : edit.kind === 'clearEnd'
            ? (series) => setEnd(series, anchorId, null, CAL)
            : (series) => deleteAnchor(series, anchorId, CAL);
  }
  const result = editFeatureInterval(histories, id, op, CAL);
  return result.ok ? result.histories : null;
}

/** どの歴史の錨にも、その歴史の持ち主以外の地物が含まれていない。含まれていれば、最初の 1 件を返す。 */
function firstGuest(histories: readonly FeatureHistory[]): string | null {
  for (const h of histories) {
    for (const e of h.series.entries) {
      const guest = e.anchor.snapshot.features.find((f) => f.id !== h.featureId);
      if (guest !== undefined) return `${String(guest.id)} in ${String(h.featureId)}@${String(e.anchor.id)}`;
    }
  }
  return null;
}

/** 同じ地物を持ち主とする歴史が 2 本以上あれば、その地物の id。無ければ null。 */
function firstDuplicateHistory(histories: readonly FeatureHistory[]): string | null {
  const seen = new Set<string>();
  for (const h of histories) {
    const id = String(h.featureId);
    if (seen.has(id)) return id;
    seen.add(id);
  }
  return null;
}

describe('揃えた形から存続期間の編集と削除を重ねても、置き場は 1 通りのまま（性質）', () => {
  it('どの操作の後も、置き場の違反の検出が 0 件で、どの錨にも持ち主だけが載り、同じ地物の歴史は 1 本', () => {
    // 検証が空回りしていないことを確認するため、操作の種類ごとに確定まで進んだ回数を数える。
    const applied = new Map<EditKind, number>();
    fc.assert(
      fc.property(guestShapePlanArb, fc.array(editArb, { minLength: 1, maxLength: 5 }), (plan, edits) => {
        let histories: readonly FeatureHistory[] = liftRecordsToOwnSeries(buildGuestShapeHistories(plan), CAL).histories;
        expect(detectRecordsOutsideOwnSeries(histories)).toEqual([]);
        expect(firstGuest(histories)).toBeNull();
        expect(firstDuplicateHistory(histories)).toBeNull();
        for (const edit of edits) {
          const next = applyEdit(histories, edit);
          if (next === null) continue;
          applied.set(edit.kind, (applied.get(edit.kind) ?? 0) + 1);
          histories = next;
          expect(detectRecordsOutsideOwnSeries(histories)).toEqual([]);
          expect(firstGuest(histories)).toBeNull();
          expect(firstDuplicateHistory(histories)).toBeNull();
          // 問 2 の段 Q2-1: 存在する地物の各時点の状態は、データ整合性チェックで報告されるものを除き、
          // 記録上の各時点の状態と同じ。
          expect(unexplainedSliceDifferences(histories, CAL), edit.kind).toEqual([]);
          // 問 2 の段 Q2-2: 各時点の状態から外れる地物を除き、存在する区間が記録の区間と同じ。
          expect(unexplainedIntervalDifferences(histories, CAL), edit.kind).toEqual([]);
        }
      }),
      { numRuns: 200, seed: fcSeed(58041) },
    );
    for (const kind of ['endHere', 'changeStart', 'setEnd', 'clearEnd', 'deleteAnchor', 'deleteFeature'] as const) {
      expect(applied.get(kind) ?? 0, kind).toBeGreaterThan(0);
    }
  });
});
