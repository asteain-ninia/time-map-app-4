// B349（所有者の答え 2026-12-11）: 集約地物を全部の年から削除したとき、その直轄領は直轄領の印を外し、ふつうの最上位の
// 地物として残す（下位領域と同じ扱い）。印を持ったまま上位領域の無い最上位の地物として残っていた。
// 削除の前の影響の一覧（直轄領も「最上位へ移る」下位領域に数える）、取り消し・やり直しも合わせて確かめる。

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../domain/anchor-series';
import { describeDeletionImpact, deletionStateFromHistories } from '../domain/deletion/index';
import { FEATURE_KIND, type Feature } from '../domain/feature';
import { createDeleteFeatureCommandForRoot } from './delete-feature-command';
import { forecastDeleteForRoot } from './delete-forecast';
import type { DomainRoot } from './consistency-context';
import { F, Y, aggOf, calendar, hist, issues, leafOf, project, reopen, verts } from './fixtures-vanish-shape';

// C は 0 年は形を持つ末端、2000 年から集約地物（下位領域 D と直轄領 E）。E は 3000 年から別の上位領域 Q の下へ
// 印を持ったまま移る（B254 の形。Q の記録はそのまま残す）。
const V = verts([
  ['c0', 0, 0], ['c1', 20, 0], ['c2', 20, 10], ['c3', 0, 10],
  ['m0', 10, 0], ['m1', 10, 10],
  ['q0', 30, 0], ['q1', 40, 0], ['q2', 40, 10], ['q3', 30, 10],
]);
const ROOT: DomainRoot = project([
  hist('C', [
    { year: 0, features: [leafOf('C', ['c0', 'c1', 'c2', 'c3'])], vertices: V },
    { year: 2000, features: [aggOf('C', ['D', 'E'])], vertices: [] },
    { year: 3000, features: [aggOf('C', ['D'])], vertices: [] },
  ]),
  hist('D', [{ year: 2000, features: [leafOf('D', ['m0', 'c1', 'c2', 'm1'], { parent: 'C' })], vertices: V }]),
  hist('E', [
    { year: 2000, features: [leafOf('E', ['c0', 'm0', 'm1', 'c3'], { parent: 'C', directDomain: true })], vertices: V },
    { year: 3000, features: [leafOf('E', ['c0', 'm0', 'm1', 'c3'], { parent: 'Q', directDomain: true })], vertices: V },
  ]),
  hist('Q', [
    { year: 0, features: [leafOf('Q', ['q0', 'q1', 'q2', 'q3'])], vertices: V },
    { year: 3000, features: [aggOf('Q', ['E'])], vertices: [] },
  ]),
]);

/** その年の地物 `id` の記録。 */
function featureAt(root: DomainRoot, id: string, year: number): Feature | undefined {
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === F(id));
    if (f !== undefined) return f;
  }
  return undefined;
}

const markAndParent = (root: DomainRoot, id: string, year: number): string => {
  const f = featureAt(root, id, year);
  if (f === undefined) return '居ない';
  return `${f.kind === FEATURE_KIND.Leaf && f.directDomain === true ? '印あり' : '印なし'}/${f.parentId === undefined ? '最上位' : String(f.parentId)}`;
};

describe('集約地物を全部の年から削除すると、その直轄領は印を外して最上位の地物として残る（B349）', () => {
  it('削除の後、直轄領は印の無い最上位の地物になり、別の上位領域の下に居る年の記録は印を持ったまま残る', () => {
    expect(issues(ROOT)).toEqual([]);
    const command = createDeleteFeatureCommandForRoot(ROOT, F('C'));
    if (command === null) throw new Error('削除できない');
    const after = command.execute(ROOT).state;

    expect(after.histories.some((h) => h.featureId === F('C'))).toBe(false);
    expect(markAndParent(after, 'D', 2500)).toBe('印なし/最上位');
    expect(markAndParent(after, 'E', 2500)).toBe('印なし/最上位');
    // 別の上位領域の下に居る年の記録は触らない。
    expect(markAndParent(after, 'E', 3500)).toBe('印あり/Q');
    expect(issues(after)).toEqual([]);
    expect(issues(reopen(after))).toEqual([]);

    // 取り消すと印と所属が戻り、やり直すとまた外れる。
    const undone = command.undo(after).state;
    expect(markAndParent(undone, 'E', 2500)).toBe('印あり/C');
    expect(undone).toBe(ROOT);
    const redone = command.redo(undone).state;
    expect(markAndParent(redone, 'E', 2500)).toBe('印なし/最上位');
    expect(markAndParent(redone, 'E', 3500)).toBe('印あり/Q');
  });

  it('削除の前の影響の一覧は、直轄領も最上位へ移る下位領域に数える', () => {
    const { state } = deletionStateFromHistories(ROOT.histories, calendar);
    const impact = describeDeletionImpact(state, F('C'));
    expect([...impact.promotedChildIds].map(String).sort()).toEqual(['D', 'E']);
    expect(forecastDeleteForRoot(ROOT, F('C')).cascade).toEqual({ autoRemovedIds: [], partlyRemoved: [] });
  });
});
