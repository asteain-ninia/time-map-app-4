// B355: 集約地物の開始年を往復させる、または形を無くした記録の開始年を後ろへ動かしてからその歴史の錨を削除すると、
// 2 手目の後に直轄領が戻らなかった。上位領域が居なくなる年にも直轄領の記録は切らないので、上位領域が再び載る
// 年には直轄領もそのまま居る（`interval-edit.ts` の `coreEdit`）。
//
// ここでは画面と同じ道（存続期間の編集の束ね `createLiveIntervalBinding`）で、2 手目の後に保存の前の確認も、開き直した
// 後の読み込みの検査も何も言わないことと、戻った直轄領がほかの面情報と重なるときは確定せずに競合解決を聞くことを固定する。
// 見本も画面と同じ道で作る: 所属変更は本物の束ね `createLiveAffiliationBinding`、形を無くすのは確定の関数
// `applyEditProposal`（削除の写し）。
//
//   npx vitest run src/ui/consistency-binding.b355-reloaded-direct-domain.test.tsx

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { fid, leafTile } from '../domain/deletion/fixtures';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { isDirectDomainLeaf } from '../domain/feature';
import type { FeatureId } from '../domain/ids';
import { projectsEqual } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import type { DomainRoot } from './consistency-context';
import { reparent, startInterval, commitInterval, actualAt, directDomainOf } from './fixtures-interval-edit';
import { project } from './fixtures-project';
import { histAt, reopen, anchorIdOf, issuesOf, preSaveOf } from './fixtures-records';
import { featuresAt } from './live-lookup';
import { buildChangeStartIntent, buildDeleteAnchorIntent } from './property/index';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

/**
 * 末端地物 B と、その隣の面情報 A（どちらも 0 年から最上位）。2500 年に A を B の下へ移し（B は 2500 年から集約地物で、
 * 下位領域は A と直轄領）、1500 年に B の形を無くした記録。
 */
function material(): DomainRoot {
  const b = leafTile('B', 0, 0, 20, 10);
  const a = leafTile('A', 20, 0, 10, 10, undefined, [b]);
  const root: DomainRoot = project([histAt('B', 0, [b.feature], b.vertices), histAt('A', 0, [a.feature], a.vertices)]);
  return vanishedAt(reparent(root, 'A', 'B', 2500), 1500);
}

/** B の形を `year` 年に無くした記録。 */
function vanishedAt(root: DomainRoot, year: number): DomainRoot {
  return applyEditProposal(root, createEditProposal(fid('B'), Y(year), { vertices: [], deletedFeatureId: fid('B') }), calendar);
}


/** 保存の前の確認も、開き直した後の読み込みの検査も何も言わない。 */
function expectQuiet(root: DomainRoot): void {
  expect(preSaveOf(root)).toEqual([]);
  expect(issuesOf(root)).toEqual([]);
  const again = reopen(root);
  expect(projectsEqual(again, root)).toBe(true);
  expect(issuesOf(again)).toEqual([]);
}

/** 地物の系列。 */
const seriesOf = (root: DomainRoot, id: FeatureId) => root.histories.find((h) => h.featureId === id)?.series;

describe('B355: 集約地物が再び載る年に、直轄領も戻る（画面と同じ道）', () => {
  it('見本は食い違いを持たず、B は 2500 年から集約地物で、下位領域は A と直轄領', () => {
    const root = material();
    expectQuiet(root);
    const dd = String(directDomainOf(root, 'B', 2500));
    expect(actualAt(root, 'B', 2500)).toEqual(['A', dd].sort());
    expect(featuresAt(root, Y(2000)).some((f) => f.id === fid('B'))).toBe(false);
    expect(actualAt(root, 'B', 1000)).toEqual([]);
  });

  it('例 1: 集約地物の開始年を 3000 年へ動かしてから 2500 年へ戻すと、直轄領も 2500 年から居て、元の記録に戻る', () => {
    const root = material();
    const dd = directDomainOf(root, 'B', 2500);
    const moved = commitInterval(root, buildChangeStartIntent(fid('B'), anchorIdOf(root, 'B', 2500), Y(3000)));
    expectQuiet(moved);
    // 直轄領の記録は切らず、2600 年に存在しないだけ。
    expect(seriesOf(moved, dd)).toEqual(seriesOf(root, dd));
    expect(featuresAt(moved, Y(2600)).some((f) => f.id === dd)).toBe(false);
    const back = commitInterval(moved, buildChangeStartIntent(fid('B'), anchorIdOf(moved, 'B', 3000), Y(2500)));
    expectQuiet(back);
    for (const year of [2500, 2600, 2999, 3000, 3500]) {
      expect([year, actualAt(back, 'B', year)]).toEqual([year, ['A', String(dd)].sort()]);
    }
    expect(projectsEqual(back, root)).toBe(true);
  });

  it('例 2: 形を無くした記録（3000 年）の開始年を 2700 年へ動かしてからその歴史の錨を削除すると、直轄領は 2700 年からも 3000 年からも居る', () => {
    const root = vanishedAt(material(), 3000);
    const dd = directDomainOf(root, 'B', 2500);
    expectQuiet(root);
    const moved = commitInterval(root, buildChangeStartIntent(fid('B'), anchorIdOf(root, 'B', 3000), Y(2700)));
    expectQuiet(moved);
    expect(seriesOf(moved, dd)).toEqual(seriesOf(root, dd));
    expect(featuresAt(moved, Y(2700)).some((f) => f.id === fid('B'))).toBe(false);
    // B がなくなる年からは、記録はそのままで、通常の最上位の地物として存在する。
    expect(featuresAt(moved, Y(2700)).filter((f) => f.id === dd).map((f) => [isDirectDomainLeaf(f), f.parentId])).toEqual([[false, undefined]]);
    const deleted = commitInterval(moved, buildDeleteAnchorIntent(fid('B'), anchorIdOf(moved, 'B', 2700)));
    expectQuiet(deleted);
    for (const year of [2500, 2699, 2700, 3000, 3500]) {
      expect([year, actualAt(deleted, 'B', year)]).toEqual([year, ['A', String(dd)].sort()]);
    }
  });

  it('戻った直轄領が、その年に居るほかの面情報と重なるなら、確定せずに競合解決を聞く', () => {
    const root = material();
    const moved = commitInterval(root, buildChangeStartIntent(fid('B'), anchorIdOf(root, 'B', 2500), Y(3000)));
    // B と直轄領の居ない 2600〜2900 年に、直轄領の土地の中に居る面情報 X。
    const x = leafTile('X', 5, 2, 5, 5);
    const withX: DomainRoot = { ...moved, histories: [...moved.histories, histAt('X', 2600, [x.feature], x.vertices, 2900)] };
    expectQuiet(withX);
    const started = startInterval(withX, buildChangeStartIntent(fid('B'), anchorIdOf(withX, 'B', 3000), Y(2500)));
    if (!started.ok) throw new Error(`組み立てが断った: ${started.reason.code}`);
    expect(started.result.status).toBe(PROCESS_STATUS.ConflictsPending);
  });
});
