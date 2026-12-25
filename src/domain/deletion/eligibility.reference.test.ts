// 削除の判定（`judgeDeletion`）と、消す前に見せる影響の一覧の判定を、素直な組み方と比べる。
//
// 素直な組み方: 削除の後の記録を、歴史の錨の始まりの時刻ごとに `resolveAt` で引いて存在する地物に絞り、1 つずつ、
// 階層の検査と、集約地物の形の素直な検査（`hierarchy/naive-shape-check.ts`。下位領域の面を 1 つずつ足して和を作り、
// 前の世界の結果を使い回さない）に掛ける。
// 本体が和の作り方を変え、時刻をまたいで形の判定を使い回しても、判定（可否・理由・地物 id の並び）が
// 同じ文字列になることを見る。影響の一覧のほかの項目（頂点の数、最上位へ移る下位領域）は形の検査を通らない。

import { describe, expect, it } from 'vitest';

import { scrubReferences } from '../affiliation/vanished-references';
import { existingSlice, firstOwnerHistories, recordedSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { buildForest } from '../hierarchy/forest';
import { naiveCheckAggregateShapes } from '../hierarchy/naive-shape-check';
import { validateHierarchy, type HierarchyViolation } from '../hierarchy/validate';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import type { Vertex } from '../vertex';

import { deleteFeatureFromHistories } from './bundle';
import { DELETE_REJECT, DELETE_VERDICT, hasReferencesInAnchor, judgeDeletion, type DeleteVerdict } from './eligibility';
import { aggregate, fid, history, leafTile, randomHistories, type EntrySpec } from './fixtures';
import { describeDeletionImpact } from './impact';

const calendar = getCalendar('gregorian');

/** 素直な組み方の判定。`after` は削除の後の記録。 */
function naiveJudge(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[] | null,
  targetId: FeatureId,
): DeleteVerdict {
  const anchors = before.flatMap((h) => h.series.entries.map((e) => e.anchor.snapshot.features));
  if (!anchors.some((features) => features.some((f) => f.id === targetId))) {
    return { kind: DELETE_VERDICT.Rejected, reason: DELETE_REJECT.NotFound, featureIds: [targetId] };
  }
  if (!anchors.some((features) => hasReferencesInAnchor(features, targetId)) || after === null) {
    return { kind: DELETE_VERDICT.Allowed };
  }
  const violating: FeatureId[] = [];
  // 断面に居ない上位領域は、削除の前にどこかの錨に居れば（削除の対象を除く）壊れた所属と言わない（B191）。
  const presentInSomeYear = new Set<FeatureId>(anchors.flatMap((features) => features.map((f) => f.id)).filter((id) => id !== targetId));
  const first = firstOwnerHistories(after);
  const seen = new Set<string>();
  for (const h of first) {
    for (const { start } of h.series.entries) {
      const key = JSON.stringify(start);
      if (seen.has(key)) continue;
      seen.add(key);
      const recorded = recordedSliceAt(first, start, calendar);
      const slice = existingSlice(recorded);
      const existing = new Set<FeatureId>(slice.features.map((f) => f.id));
      const absent = new Set<FeatureId>(recorded.features.map((f) => f.id).filter((id) => !existing.has(id)));
      const features = scrubReferences(slice.features, absent);
      const violations: HierarchyViolation[] = [
        ...validateHierarchy(features, { presentInSomeYear }).violations,
        ...naiveCheckAggregateShapes(buildForest(features), sliceVertexStore(slice)),
      ];
      for (const v of violations) for (const id of v.featureIds) violating.push(id);
    }
  }
  return violating.length > 0
    ? { kind: DELETE_VERDICT.Rejected, reason: DELETE_REJECT.ReorganizationImpossible, featureIds: [targetId, ...violating] }
    : { kind: DELETE_VERDICT.Allowed };
}

/** どの系列にも居る地物 id（並びは出てきた順）と、どこにも居ない id 1 つ。 */
function targetsOf(histories: readonly FeatureHistory[]): FeatureId[] {
  const ids = new Set<FeatureId>();
  for (const h of histories) {
    for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) ids.add(f.id);
  }
  return [...ids, fid('どこにも居ない')];
}

/** 全部の地物を対象に、本体と素直な組み方の判定を比べる。判定の種類ごとの回数を返す。 */
function expectSameVerdicts(histories: readonly FeatureHistory[], counts: Map<string, number>): void {
  for (const target of targetsOf(histories)) {
    const after = deleteFeatureFromHistories(histories, target, calendar)?.histories ?? null;
    const expected = JSON.stringify(naiveJudge(histories, after, target));
    expect(JSON.stringify(judgeDeletion(histories, after, target, calendar))).toBe(expected);
    expect(JSON.stringify(describeDeletionImpact(histories, after, target, calendar).verdict)).toBe(expected);
    const verdict = JSON.parse(expected) as { kind: string; reason?: string };
    const key = verdict.reason ?? verdict.kind;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
}

/** 種から決まる乱数（mulberry32）。 */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * でたらめな升目の世界。升は自分の系列を持ち、錨を 1〜3 枚（年 0・100・200 のどれか）持つ。
 * 錨ごとに、形が同じ（名前だけ変えたのと同じ）・幅が変わる・所属が変わる、を混ぜる。
 * 集約地物は自分の系列（錨 1 枚）を持ち、入れ子にもなる。升の抜けで、囲まれた空き地もできる。
 */
function randomWorld(seed: number): FeatureHistory[] {
  const next = rng(seed);
  const int = (n: number): number => Math.floor(next() * n);
  const cols = 2 + int(3);
  const rows = 2 + int(2);
  const size = 10;
  const stride = next() < 0.25 ? 15 : 10; // 4 回に 1 回は離れた升
  const aggCount = 1 + int(3);
  const aggNames = Array.from({ length: aggCount }, (_, g) => `agg${String(g)}`);
  const aggParent = aggNames.map((_, g) => (g > 0 && next() < 0.4 ? aggNames[int(g)] : undefined));
  const histories: FeatureHistory[] = [];
  /** 集約地物ごとの、どこかの年で下位領域になる升。 */
  const members = aggNames.map(() => new Set<string>());
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      if (next() < 0.15) continue; // 升の抜け
      const id = `t${String(col)}-${String(row)}`;
      const specs: EntrySpec[] = [];
      let parent = next() < 0.1 ? undefined : int(aggCount);
      let width = size;
      const years = [0, 100, 200].filter((year) => year === 0 || next() < 0.35);
      for (const year of years) {
        if (year > 0) {
          const change = next();
          if (change < 0.25) width = size - 2; // 幅が縮む（隣との間が空く）
          else if (change < 0.45) parent = int(aggCount); // 所属が変わる
        }
        const tile = leafTile(id, col * stride, row * stride, width, size, parent === undefined ? undefined : aggNames[parent]);
        if (parent !== undefined) members[parent]!.add(id);
        specs.push({ year, features: [tile.feature], vertices: tile.vertices });
      }
      histories.push(history(id, specs));
    }
  }
  aggNames.forEach((name, g) => {
    const children = [...members[g]!, ...aggNames.filter((_, other) => aggParent[other] === name)];
    histories.push(history(name, [{ year: 0, features: [aggregate(name, children, aggParent[g])], vertices: [] as Vertex[] }]));
  });
  return histories;
}

describe('削除の判定は、形を 1 つずつ足して調べる素直な組み方と同じ答えを返す', () => {
  it('真ん中の升を消すと空いた所ができる升目（升ごとに錨 3 枚）', () => {
    const histories: FeatureHistory[] = [];
    const childIds: string[] = [];
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        const id = `t${String(col)}${String(row)}`;
        childIds.push(id);
        histories.push(
          history(
            id,
            [0, 100, 200].map((year) => {
              const tile = leafTile(id, col * 10, row * 10, 10, 10, 'agg');
              return { year, features: [tile.feature], vertices: tile.vertices };
            }),
          ),
        );
      }
    }
    histories.push(history('agg', [{ year: 0, features: [aggregate('agg', childIds)], vertices: [] }]));
    const counts = new Map<string, number>();
    expectSameVerdicts(histories, counts);
    // 空いた所は隙間と数えない（問 6）ので、真ん中も、ほかの 8 升と集約地物も消せる。
    expect(counts.get(DELETE_REJECT.ReorganizationImpossible)).toBeUndefined();
    expect(counts.get(DELETE_VERDICT.Allowed)).toBe(10);
  });

  it('でたらめな升目の世界 150 通り（全部の地物を対象にする）', () => {
    const counts = new Map<string, number>();
    for (let seed = 1; seed <= 150; seed += 1) expectSameVerdicts(randomWorld(seed), counts);
    expect(counts.get(DELETE_VERDICT.Allowed) ?? 0).toBeGreaterThan(100);
    expect(counts.get(DELETE_REJECT.ReorganizationImpossible) ?? 0).toBeGreaterThan(100);
  });

  it('壊れた形も混ざるでたらめな系列 200 通り（全部の地物を対象にする）', () => {
    const counts = new Map<string, number>();
    for (let seed = 1; seed <= 200; seed += 1) expectSameVerdicts(randomHistories(seed), counts);
    expect(counts.get(DELETE_VERDICT.Allowed) ?? 0).toBeGreaterThan(50);
    expect(counts.get(DELETE_REJECT.ReorganizationImpossible) ?? 0).toBeGreaterThan(50);
  });
});
