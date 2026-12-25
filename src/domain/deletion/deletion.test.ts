// U31 deletion — 全部の年からの削除と、その判定の基本（FR-41 / FR-85）。
//
// 材料は「その年の世界」を 1 枚ずつ書き、地物ごとの自分の系列に分けて（`ownSeriesOfSlices`）、記録の入口
// （`deleteFeatureFromHistories`・`judgeDeletion`）に通す。
//
//   npx vitest run src/domain/deletion/deletion.test.ts

import { describe, expect, it } from 'vitest';

import { withParentId, type Feature } from '../feature';
import { existenceIndexOf, existenceIntervals, existingSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { buildForest } from '../hierarchy/forest';
import { checkDanglingParents, validateHierarchy } from '../hierarchy/validate';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { deleteFeatureFromHistories } from './bundle';
import {
  childRefsInAnchor,
  DELETE_REJECT,
  DELETE_VERDICT,
  isDeletable,
  isReferencedInAnyYear,
  judgeDeletion,
  type DeleteVerdict,
} from './eligibility';
import { deleteRejectMessage } from './messages';
import {
  aggregate,
  aggregateOfTwoLeaves,
  aggregateRingWithCenter,
  fid,
  leafTile,
  ownSeriesOfSlices,
} from './fixtures';

const calendar = getCalendar('gregorian');

/** 記録に載っている地物（全部の年。id → その記録の並び）。 */
function recorded(histories: readonly FeatureHistory[]): Map<FeatureId, Feature[]> {
  const out = new Map<FeatureId, Feature[]>();
  for (const h of histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) out.set(f.id, [...(out.get(f.id) ?? []), f]);
    }
  }
  return out;
}

function deleted(histories: readonly FeatureHistory[], id: string) {
  const out = deleteFeatureFromHistories(histories, fid(id), calendar);
  if (out === null) throw new Error(`${id} がどの年にも居ない`);
  return out;
}

/** 確定と同じ削除の後の記録で判定する。 */
function judge(histories: readonly FeatureHistory[], id: FeatureId): DeleteVerdict {
  return judgeDeletion(histories, deleteFeatureFromHistories(histories, id, calendar)?.histories ?? null, id, calendar);
}

// --- 対象の記録と、対象への参照（両方向。教訓 5.21） -----------------------------

describe('全部の年からの削除: 対象の記録を落とし、対象への参照を両方向とも外す（教訓 5.21）', () => {
  it('下位領域 a を削除すると、a の記録が無くなり、上位領域の下位領域の一覧からも外れる', () => {
    // agg -> {a, b}
    const histories = ownSeriesOfSlices(calendar, aggregateOfTwoLeaves());
    const out = deleted(histories, 'a');
    const after = recorded(out.histories);
    expect(after.has(fid('a'))).toBe(false);
    const agg = after.get(fid('agg'))?.[0];
    expect(agg?.kind === 'aggregate' ? agg.childIds : undefined).toEqual([fid('b')]);
    expect(out.deleted).toEqual(new Set([fid('a')]));
    expect(out.survived).toEqual(new Set([fid('agg'), fid('b')]));
  });

  it('上位領域 agg を削除すると、下位領域 a・b は所属が外れて最上位になる', () => {
    const histories = ownSeriesOfSlices(calendar, aggregateOfTwoLeaves());
    const after = recorded(deleted(histories, 'agg').histories);
    expect(after.has(fid('agg'))).toBe(false);
    expect(after.get(fid('a'))?.[0]?.parentId).toBeUndefined();
    expect(after.get(fid('b'))?.[0]?.parentId).toBeUndefined();
  });

  it('対象の存在しない年の記録からも、対象への参照を外す', () => {
    // 1000 年: agg -> {a, b}。1100 年: a は居らず、b は agg を指したまま、agg の一覧にも a が残っている。
    const first = aggregateOfTwoLeaves();
    const b = first.features.find((f) => f.id === fid('b'))!;
    const histories = ownSeriesOfSlices(calendar, first, { features: [aggregate('agg', ['a', 'b']), b], vertices: first.vertices });
    const after = recorded(deleted(histories, 'a').histories);
    for (const agg of after.get(fid('agg')) ?? []) {
      expect(agg.kind === 'aggregate' ? agg.childIds : undefined).toEqual([fid('b')]);
    }
  });

  it('飛び地のように複数ある下位領域を 1 つずつ削除しても、残る下位領域の載りは落ちない（教訓 5.1）', () => {
    // agg -> {a, b, c}。a と c を削除すると b だけが残る。
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 100, 0, 10, 10, 'agg');
    const c = leafTile('c', 200, 0, 10, 10, 'agg');
    const histories = ownSeriesOfSlices(calendar, {
      features: [aggregate('agg', ['a', 'b', 'c']), a.feature, b.feature, c.feature],
      vertices: [...a.vertices, ...b.vertices, ...c.vertices],
    });
    const after = recorded(deleted(deleted(histories, 'a').histories, 'c').histories);
    const agg = after.get(fid('agg'))?.[0];
    expect(agg?.kind === 'aggregate' ? agg.childIds : undefined).toEqual([fid('b')]);
  });

  it('対象がどの年にも居なければ、何もしない（null。教訓 5.24）', () => {
    const histories = ownSeriesOfSlices(calendar, aggregateOfTwoLeaves());
    expect(deleteFeatureFromHistories(histories, fid('ghost'), calendar)).toBeNull();
  });

  it('入力の記録は書き換えない', () => {
    const histories = ownSeriesOfSlices(calendar, aggregateOfTwoLeaves());
    const before = JSON.stringify([...recorded(histories)]);
    deleted(histories, 'a');
    expect(JSON.stringify([...recorded(histories)])).toBe(before);
  });

  it('所属が輪になった壊れた記録でも止まる（教訓 5.28）', () => {
    // a <-> b の所属の輪と、a の下の c。c を削除する。
    let a = leafTile('a', 0, 0, 10, 10).feature;
    let b = leafTile('b', 0, 0, 10, 10).feature;
    a = withParentId(a, fid('b'));
    b = withParentId(b, fid('a'));
    const c = leafTile('c', 0, 0, 10, 10, 'a');
    const histories = ownSeriesOfSlices(calendar, { features: [a, b, c.feature], vertices: c.vertices });
    const after = recorded(deleted(histories, 'c').histories);
    expect([...after.keys()].sort()).toEqual([fid('a'), fid('b')]);
  });
});

// --- 反証: 片方向だけの掃除は、宙に浮いた参照を残す -------------------------------

describe('片方向だけの掃除は、宙に浮いた参照を残す（反証）', () => {
  it('上位領域の記録だけを落とすと、下位領域が居ない上位領域を指したまま残る', () => {
    const { features } = aggregateOfTwoLeaves();
    const broken = features.filter((f) => f.id !== fid('agg'));
    expect(broken.filter((f) => f.parentId === fid('agg'))).toHaveLength(2);
    expect(checkDanglingParents(buildForest(broken)).length).toBeGreaterThan(0);
  });

  it('削除は両方向とも外すので、宙に浮いた参照が残らない', () => {
    const histories = ownSeriesOfSlices(calendar, aggregateOfTwoLeaves());
    const out = deleted(histories, 'agg');
    const slice = existingSliceAt(out.histories, timePointYear(1000), calendar);
    expect(checkDanglingParents(buildForest(slice.features))).toEqual([]);
  });
});

// --- 下位領域を全て失った上位領域 -----------------------------------------------

describe('全部の年からの削除: 下位領域を全て失った上位領域', () => {
  it('どの年にも存在しなくなった上位領域は、その上も、記録ごと無くなる（FR-35）', () => {
    // top -> mid -> {a}。a を削除すると mid も top もどの年にも存在しない。keep は関係が無い。
    const a = leafTile('a', 0, 0, 10, 10, 'mid');
    const keep = leafTile('keep', 500, 0, 10, 10);
    const histories = ownSeriesOfSlices(calendar, {
      features: [aggregate('top', ['mid']), aggregate('mid', ['a'], 'top'), a.feature, keep.feature],
      vertices: [...a.vertices, ...keep.vertices],
    });
    const out = deleted(histories, 'a');
    expect(out.deleted).toEqual(new Set([fid('a'), fid('mid'), fid('top')]));
    expect(out.survived).toEqual(new Set([fid('keep')]));
    expect(out.histories.map((h) => h.featureId)).toEqual([fid('keep')]);
  });

  it('一部の年だけ下位領域を全て失う上位領域は、記録を切らず、その年に存在しないと読む', () => {
    // 1000 年: agg -> {a, b}。1100 年: agg -> {b}（a は居ない）。b を削除すると、agg は a の居る 1000 年代だけ存在する。
    const first = aggregateOfTwoLeaves();
    const b = first.features.find((f) => f.id === fid('b'))!;
    const histories = ownSeriesOfSlices(calendar, first, { features: [aggregate('agg', ['b']), b], vertices: first.vertices });
    const out = deleted(histories, 'b');
    const starts = out.histories.find((h) => h.featureId === fid('agg'))?.series.entries.map((e) => [e.start.year, e.end]);
    expect(starts).toEqual([[1000, null], [1100, null]]);
    expect(existenceIntervals(existenceIndexOf(out.histories, calendar), fid('agg'))).toEqual([
      { start: timePointYear(1000), end: timePointYear(1100) },
    ]);
    expect(out.deleted).toEqual(new Set([fid('b')]));
  });

  it('削除の後の、その年に存在する地物は、階層の検査を通る', () => {
    const histories = ownSeriesOfSlices(calendar, aggregateOfTwoLeaves());
    const slice = existingSliceAt(deleted(histories, 'a').histories, timePointYear(1000), calendar);
    expect(validateHierarchy(slice.features, { vertexStore: sliceVertexStore(slice) }).ok).toBe(true);
  });
});

// --- 判定（全部の年を通して見る。FR-41） -----------------------------------------

describe('judgeDeletion（削除の判定。全部の年を通して見る。FR-41）', () => {
  it('どの年でも、ほかの地物から参照されていない面は、無条件に削除できる', () => {
    const t = leafTile('solo', 0, 0, 10, 10);
    const histories = ownSeriesOfSlices(calendar, { features: [t.feature], vertices: t.vertices });
    expect(isDeletable(judge(histories, fid('solo')))).toBe(true);
  });

  it('参照されている面も、削除の後に階層の不変条件が保たれるなら削除できる（再編許容）', () => {
    const histories = ownSeriesOfSlices(calendar, aggregateOfTwoLeaves());
    expect(isDeletable(judge(histories, fid('a')))).toBe(true);
  });

  it('ただ 1 つの下位領域を削除して上位領域が存在しなくなっても、「下位領域の無い集約地物」の違反にならない', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    // 1000 年: agg -> {a, b}。1100 年: agg -> {b}。b を削除すると、agg の 1100 年の記録は下位領域が無いまま残る。
    const histories = ownSeriesOfSlices(
      calendar,
      { features: [aggregate('agg', ['a', 'b']), a.feature, b.feature], vertices: [...a.vertices, ...b.vertices] },
      { features: [aggregate('agg', ['b']), b.feature], vertices: b.vertices },
    );
    expect(judge(histories, fid('b')).kind).toBe(DELETE_VERDICT.Allowed);
  });

  it('対象がどの年にも居なければ NotFound（教訓 5.24）', () => {
    const t = leafTile('solo', 0, 0, 10, 10);
    const histories = ownSeriesOfSlices(calendar, { features: [t.feature], vertices: t.vertices });
    const verdict = judge(histories, fid('ghost'));
    expect(verdict.kind).toBe(DELETE_VERDICT.Rejected);
    if (verdict.kind === DELETE_VERDICT.Rejected) {
      expect(verdict.reason).toBe(DELETE_REJECT.NotFound);
      expect(deleteRejectMessage(verdict.reason)).toContain('見つかりません');
    }
  });

  it('全部の年を通して見る: 1 つの年にだけ参照があっても、削除の後の検査へ進む（受け入れ基準 1）', () => {
    // 1000 年: solo はどこからも参照されない。1100 年: solo は agg2 の下位領域。
    const solo1 = leafTile('solo', 0, 0, 10, 10);
    const solo2 = leafTile('solo', 0, 0, 10, 10, 'agg2');
    const other2 = leafTile('other', 100, 0, 10, 10, 'agg2');
    const agg2 = aggregate('agg2', ['solo', 'other']);
    const histories = ownSeriesOfSlices(
      calendar,
      { features: [solo1.feature], vertices: solo1.vertices },
      { features: [agg2, solo2.feature, other2.feature], vertices: [...solo2.vertices, ...other2.vertices] },
    );
    expect(isReferencedInAnyYear(histories, fid('solo'), calendar)).toBe(true);
    const alone = ownSeriesOfSlices(calendar, { features: [solo1.feature], vertices: solo1.vertices });
    expect(isReferencedInAnyYear(alone, fid('solo'), calendar)).toBe(false);
    expect(isDeletable(judge(histories, fid('solo')))).toBe(true);
  });

  it('下位領域に囲まれた下位領域を消しても、空いた所は隙間と数えないので消せる（所有者の答え 2026-12-11 の問 6）', () => {
    // agg が 3×3 の升目を持ち、真ん中を消すと 8 枚が空いた所を囲む。空いた所は agg の土地ではないだけで、壊れていない。
    const { features, vertices, centerId } = aggregateRingWithCenter();
    const histories = ownSeriesOfSlices(calendar, { features, vertices });
    // 真ん中は agg の下位領域なので、削除の後の検査（手順 3）を通る。
    expect(isReferencedInAnyYear(histories, centerId, calendar)).toBe(true);
    expect(judge(histories, centerId).kind).toBe(DELETE_VERDICT.Allowed);
  });

  it('削除の後の記録を組めなかったとき（null）は、調べられないので許すと答える', () => {
    const histories = ownSeriesOfSlices(calendar, aggregateOfTwoLeaves());
    expect(judgeDeletion(histories, null, fid('a'), calendar).kind).toBe(DELETE_VERDICT.Allowed);
  });

  it('「再編できない」の断りは日本語の文に対応する（FR-115）', () => {
    const message = deleteRejectMessage(DELETE_REJECT.ReorganizationImpossible);
    expect(message).toContain('削除できません');
    expect(message).toContain('整合性');
  });

  it('参照は両方向を見る（上位領域の側も下位領域の側も、下位領域の所属から読む）', () => {
    const { features, vertices } = aggregateOfTwoLeaves();
    const histories = ownSeriesOfSlices(calendar, { features, vertices });
    expect(isReferencedInAnyYear(histories, fid('a'), calendar)).toBe(true); // a は agg の下位領域。
    expect(isReferencedInAnyYear(histories, fid('agg'), calendar)).toBe(true); // a・b が agg を指す。
    expect(new Set(childRefsInAnchor(features, fid('agg')))).toEqual(new Set([fid('a'), fid('b')]));
  });

  it('上位領域が集約地物として記録に居る年の無い所属は、参照に数えない（B191）', () => {
    const child = leafTile('c', 0, 0, 10, 10, 'p');
    const orphan = ownSeriesOfSlices(calendar, { features: [child.feature], vertices: child.vertices });
    expect(isReferencedInAnyYear(orphan, fid('c'), calendar)).toBe(false);
    expect(isReferencedInAnyYear(orphan, fid('p'), calendar)).toBe(true);
  });
});
