// B255: 集約地物自身の歴史の錨を削除する・開始年を動かすと、新しく効くようになった歴史の錨の下位領域が、実際の所属と
// 食い違っていた（記録に下位領域の一覧の写しを持っていたため）。下位領域は下位領域の側の所属だけで決まるので、所属変更で
// 上位領域の歴史の錨は増えず、集約地物自身の歴史の錨をどう編集しても、下位領域は年ごとの所属のまま変わらない。
//
// 見本は画面と同じ道で作る: 所属変更は提案 `buildAffiliationProposalForTargets` → 本物の束ね
// `createLiveAffiliationBinding`、存続期間の編集は本物の束ね `createLiveIntervalBinding`（押す前の空打ちは
// `previewAnchorIntervalForRoot`）。
//
//   npx vitest run src/ui/consistency-binding.b255-aggregate-anchor-edit.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { createBasicAttributes } from '../domain/attributes';
import { FEATURE_KIND, createAggregateFeature } from '../domain/feature';
import { projectsEqual, type FeatureHistory } from '../domain/persistence/serialize';
import { timePointYear } from '../domain/time/time-point';
import { previewAnchorIntervalForRoot } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { commitInterval, actualAt, reparent } from './fixtures-interval-edit';
import { project } from './fixtures-project';
import { histAt, reopen, anchorIdOf, issuesOf, preSaveOf } from './fixtures-records';
import { featuresAt } from './live-lookup';
import {
  buildChangeStartIntent,
  buildDeleteAnchorIntent,
  type AnchorIntervalEditIntent,
} from './property/index';

const Y = timePointYear;

/** 集約地物 `id` の歴史に、`year` 年の歴史の錨を足す（`name` を渡せばその年から改名。渡さなければ 1 つ前と同じ中身）。 */
function withSecondAnchor(history: FeatureHistory, year: number, name?: string): FeatureHistory {
  const id = String(history.featureId);
  const first = history.series.entries[0]!.anchor.snapshot.features.find((f) => f.id === history.featureId)!;
  if (first.kind !== FEATURE_KIND.Aggregate) throw new Error(`${id} は集約地物でない`);
  const feature =
    name === undefined ? first : createAggregateFeature(first.id, createBasicAttributes(name, 0, 1), first.color);
  return {
    featureId: history.featureId,
    series: {
      entries: [...history.series.entries, createAnchorEntry(anchorOf(`anc-${id}-${String(year)}`, [feature], []), Y(year), null)],
    },
  };
}

/**
 * 1000 年: 国 P（州 A・B・E）と国 Q（州 C・D）。どれも自分の歴史を持つ。Q は 1500 年より前から集約地物
 * （末端地物からの作り替えを混ぜない）。P は州を 2 つ移しても州が残る（下位領域を全て失う形を混ぜない）。
 */
function base(): DomainRoot {
  const a = leafTile('A', 0, 0, 10, 10, 'P');
  const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
  const e = leafTile('E', 20, 0, 10, 10, 'P', [b]);
  const c = leafTile('C', 40, 0, 10, 10, 'Q');
  const d = leafTile('D', 50, 0, 10, 10, 'Q', [c]);
  return project([
    histAt('P', 1000, [aggregate('P')], []),
    histAt('Q', 1000, [aggregate('Q')], []),
    histAt('A', 1000, [a.feature], a.vertices),
    histAt('B', 1000, [b.feature], b.vertices),
    histAt('E', 1000, [e.feature], e.vertices),
    histAt('C', 1000, [c.feature], c.vertices),
    histAt('D', 1000, [d.feature], d.vertices),
  ]);
}

/** 1500 年に州 A を P から Q へ移した記録。 */
function moved(): DomainRoot {
  return reparent(base(), 'A', 'Q', 1500);
}

/**
 * P と Q が 1500 年に改名し、同年に州 A を P から Q へ移した記録。1500 年の歴史の錨を消すと名前が
 * 1000 年のものに戻るので、記録が変わる。
 */
function movedWithRename(): DomainRoot {
  const root = base();
  const renamed: DomainRoot = {
    ...root,
    histories: root.histories.map((h) =>
      h.featureId === fid('P') ? withSecondAnchor(h, 1500, '新 P') : h.featureId === fid('Q') ? withSecondAnchor(h, 1500, '新 Q') : h,
    ),
  };
  return reparent(renamed, 'A', 'Q', 1500);
}

/** `year` 年の `id` の名前。 */
function nameAt(root: DomainRoot, id: string, year: number): string | undefined {
  return featuresAt(root, Y(year)).find((x) => x.id === fid(id))?.attributes.name;
}


/**
 * 下位領域は押す前と同じ所属のままで、保存前の確認でも、開き直した後の読み込み検査でも問題が出ないことを確認する。
 */
function expectSettled(before: DomainRoot, intent: AnchorIntervalEditIntent, years: readonly number[]): DomainRoot {
  const after = commitInterval(before, intent);
  for (const id of ['P', 'Q']) {
    for (const year of years) expect([id, year, actualAt(after, id, year)]).toEqual([id, year, actualAt(before, id, year)]);
  }
  expect(after.histories.filter((h) => !before.histories.includes(h)).map((h) => h.featureId)).toEqual([intent.featureId]);
  expect(preSaveOf(after)).toEqual([]);
  expect(issuesOf(after)).toEqual([]);
  const again = reopen(after);
  expect(projectsEqual(again, after)).toBe(true);
  expect(issuesOf(again)).toEqual([]);
  // 押す前の空打ちは、確定と同じ記録を返す。
  const preview = previewAnchorIntervalForRoot(before, intent);
  expect(preview.ok && projectsEqual(preview.finalState, after)).toBe(true);
  return after;
}

/** `id` の歴史の錨の始まりの年。 */
const startsOf = (root: DomainRoot, id: string): number[] =>
  root.histories.find((h) => h.featureId === fid(id))!.series.entries.map((e) => e.start.year);

const YEARS = [900, 950, 1000, 1200, 1499, 1500, 1549, 1550, 1599, 1600, 1700, 3000];

describe('B255: 集約地物自身の歴史の錨を編集しても、下位領域は年ごとの所属のまま', () => {
  it('1500 年に州 A を P から Q へ移しても、P と Q の記録は変わらない', () => {
    const before = base();
    const root = reparent(before, 'A', 'Q', 1500);
    expect(root.histories.filter((h) => !before.histories.includes(h)).map((h) => String(h.featureId))).toEqual(['A']);
    expect(issuesOf(root)).toEqual([]);
    expect(preSaveOf(root)).toEqual([]);
    expect([actualAt(root, 'P', 1499), actualAt(root, 'P', 1500)]).toEqual([['A', 'B', 'E'], ['B', 'E']]);
    expect([actualAt(root, 'Q', 1499), actualAt(root, 'Q', 1500)]).toEqual([['C', 'D'], ['A', 'C', 'D']]);
  });

  it.each(['P', 'Q'])('改名した %s の 1500 年の歴史の錨を削除すると、名前だけが戻る', (id) => {
    const root = movedWithRename();
    expect([nameAt(root, id, 1499), nameAt(root, id, 1500)]).toEqual([`agg-${id}`, `新 ${id}`]);
    const after = expectSettled(root, buildDeleteAnchorIntent(fid(id), anchorIdOf(root, id, 1500)), YEARS);
    expect([nameAt(after, id, 1499), nameAt(after, id, 1500)]).toEqual([`agg-${id}`, `agg-${id}`]);
    expect(startsOf(after, id)).toEqual([1000]);
  });

  it.each([['P', 1200], ['Q', 1200], ['P', 1700], ['Q', 1700]] as const)('改名した %s の 1500 年の歴史の錨の開始年を %i 年へ動かすと、名前の変わる年だけが動く', (id, to) => {
    const root = movedWithRename();
    const after = expectSettled(root, buildChangeStartIntent(fid(id), anchorIdOf(root, id, 1500), Y(to)), [...YEARS, 1199, 1699]);
    expect([nameAt(after, id, to - 1), nameAt(after, id, to)]).toEqual([`agg-${id}`, `新 ${id}`]);
    expect(startsOf(after, id)).toEqual([1000, to]);
  });

  it('州がもう 1 つ移っていても（1500 年に A、1600 年に B が Q へ）、改名の歴史の錨だけが動く', () => {
    const root = reparent(movedWithRename(), 'B', 'Q', 1600);
    expect(startsOf(root, 'P')).toEqual([1000, 1500]);
    expect([actualAt(root, 'P', 1500), actualAt(root, 'P', 1600)]).toEqual([['B', 'E'], ['E']]);
    const deleted = expectSettled(root, buildDeleteAnchorIntent(fid('P'), anchorIdOf(root, 'P', 1500)), YEARS);
    expect(startsOf(deleted, 'P')).toEqual([1000]);
    const later = expectSettled(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1500), Y(1550)), YEARS);
    expect(startsOf(later, 'P')).toEqual([1000, 1550]);
  });

  it('所属変更の年に歴史の錨ができないので、P の開始年は 1500 年を越えて動かせる', () => {
    const root = moved();
    const after = commitInterval(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1000), Y(1550)));
    expect(startsOf(after, 'P')).toEqual([1550]);
    expect(featuresAt(after, Y(1549)).some((f) => f.id === fid('P'))).toBe(false);
    expect(actualAt(after, 'P', 1550)).toEqual(['B', 'E']);
    expect(preSaveOf(after)).toEqual([]);
    expect(issuesOf(reopen(after))).toEqual([]);
  });

  it('開始年を前へ動かして増えた年（B74 の形）は末端地物になり、1000 年からの下位領域は変わらない', () => {
    const root = moved();
    const after = commitInterval(root, buildChangeStartIntent(fid('P'), anchorIdOf(root, 'P', 1000), Y(900)));
    expect(featuresAt(after, Y(950)).find((f) => f.id === fid('P'))?.kind).toBe(FEATURE_KIND.Leaf);
    expect(actualAt(after, 'P', 950)).toEqual([]);
    expect([actualAt(after, 'P', 1200), actualAt(after, 'P', 1500)]).toEqual([['A', 'B', 'E'], ['B', 'E']]);
    expect(preSaveOf(after)).toEqual([]);
    expect(issuesOf(reopen(after))).toEqual([]);
  });
});
