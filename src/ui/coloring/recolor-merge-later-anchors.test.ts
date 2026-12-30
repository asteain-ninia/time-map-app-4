// 合体（結合）の確定に自動の配色の塗り直しが付くとき、合体でできた地物（結果地物と、新しい番号の直轄領）は、合体した年に
// 決まった色を、合体が作った後の年の歴史の錨にも持つ。合体に加わっていない隣の地物の後の年の歴史の錨と、利用者が決めた色は
// 変わらない。画面と同じ束ね（`createLiveMergeBinding`）の命令を、確定の入口と同じ `maybeComposeAutoRecolor` に通す。
//
//   npx vitest run src/ui/coloring/recolor-merge-later-anchors.test.ts

import { describe, expect, it } from 'vitest';

import { parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { createColorInfo, withName, type ColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, fid } from '../../domain/deletion/fixtures';
import { isDirectDomainLeaf, withColor, withParentId, type LeafFeature } from '../../domain/feature';
import type { DomainProject } from '../../domain/persistence/index';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import {
  area,
  box,
  calendar,
  hist,
  problems,
  project,
  reparent,
  timeOf,
  tryMerge,
  type Drawn,
} from '../merge/fixtures-merge-result-series';
import { maybeComposeAutoRecolor } from './recolor-binding';

const GREEN = '#59a14f';
const BLUE = '#4e79a7';
const ORANGE = '#f28e2b';
const RED = '#e15759';
/** 利用者が決めた色（自動配色は無効）。 */
const MANUAL: ColorInfo = createColorInfo(false, '#123456', '#123456', '#0d0d0d');

const tint = (drawn: Drawn, fill: string): Drawn => ({
  ...drawn,
  feature: withColor(drawn.feature, { ...drawn.feature.color, fillColor: fill }),
});
const painted = (drawn: Drawn, color: ColorInfo): Drawn => ({ ...drawn, feature: withColor(drawn.feature, color) });
const renamed = (drawn: Drawn, name: string): Drawn => ({
  ...drawn,
  feature: { ...drawn.feature, attributes: withName(drawn.feature.attributes, name) },
});

/** 地物 `id` の歴史の錨ごとの塗りの色（「年:色」）。 */
const fills = (root: DomainProject, id: string): readonly string[] =>
  (root.histories.find((h) => String(h.featureId) === id)?.series.entries ?? []).map(
    (e) => `${String(e.start.year)}:${e.anchor.snapshot.features.find((f) => String(f.id) === id)?.color.fillColor ?? '-'}`,
  );
const fillAt = (root: DomainProject, id: string, year: number): string | undefined =>
  fills(root, id)
    .find((line) => line.startsWith(`${String(year)}:`))
    ?.split(':')[1];

/** `targets` を `at` 年に合体し（プロパティは `inherit` から。置き場は `parent`）、塗り直しを付けた命令と、確定した後の記録。 */
function mergeWithRecolor(
  root: DomainProject,
  at: number,
  targets: readonly string[],
  inherit: string,
  parent: ParentDecision = parentNone,
) {
  const result = tryMerge(root, at, targets, 'RES', parent, inherit);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${result.status}`);
  const command = maybeComposeAutoRecolor(result.command, root, timeOf(at));
  return { command, after: command.execute(root).state };
}

// A・B・C が西から東へ並び、D は B の北。A は 300 年に北西の角が動く。D は 300 年に名前が変わる。
// 合体の前は、A・C・D が同じ色（隣り合わない）。A と B を合体すると、結果地物は C・D と隣り合う。
const A300 = area('A', [[['p0_0', 0, 0], ['p10_0', 10, 0], ['p10_10', 10, 10], ['q0_13', 0, 13]]]);
const leafWorld = (a: (drawn: Drawn) => Drawn = (drawn) => tint(drawn, ORANGE)): DomainProject =>
  project([
    hist('A', [[0, a(box('A', 0))], [300, a(A300)]]),
    hist('B', [[0, tint(box('B', 10), BLUE)]]),
    hist('C', [[0, tint(box('C', 20), ORANGE)]]),
    hist('D', [[0, tint(box('D', 10, 10, 10), ORANGE)], [300, renamed(tint(box('D', 10, 10, 10), ORANGE), '改名 D')]]),
  ]);

describe('合体（結合）でできた地物の色は、合体が作った後の年の歴史の錨でも同じ', () => {
  it('末端地物どうし: 結果地物は、形の変化を引き継いだ年からも、合体した年に決まった色のまま', () => {
    const root = leafWorld();
    expect(problems(root)).toEqual([]);
    const { after } = mergeWithRecolor(root, 100, ['A', 'B'], 'A');
    expect(fills(after, 'RES1').map((line) => line.split(':')[0])).toEqual(['100', '300']);
    // 合体した年の色は、引き継いだ色（A の色）から塗り直されている。
    expect(fillAt(after, 'RES1', 100)).not.toBe(ORANGE);
    expect(fillAt(after, 'RES1', 300)).toBe(fillAt(after, 'RES1', 100));
    expect(problems(after)).toEqual([]);
  });

  it('合体に加わっていない隣の地物は、合体した年に塗り直されても、後の年の歴史の錨の色は変わらない', () => {
    const { after } = mergeWithRecolor(leafWorld(), 100, ['A', 'B'], 'A');
    expect(fillAt(after, 'D', 100)).not.toBe(ORANGE);
    expect(fillAt(after, 'D', 300)).toBe(ORANGE);
  });

  it('結果地物が後の年に集約地物と直轄領に作り替わるなら、その直轄領も合体した年に決まった色になる', () => {
    // S は A の北の隣。300 年に S を A の下へ移すと、A は 300 年から集約地物（州 S と直轄領）になる。
    const start = project([
      hist('A', [[0, tint(box('A', 0), ORANGE)]]),
      hist('B', [[0, tint(box('B', 10), BLUE)]]),
      hist('C', [[0, tint(box('C', 20), ORANGE)]]),
      hist('S', [[0, tint(box('S', 0, 10, 10), RED)]]),
    ]);
    const root = reparent(start, 300, ['S'], 'A');
    expect(problems(root)).toEqual([]);
    const { after } = mergeWithRecolor(root, 100, ['A', 'B'], 'A');
    expect(fillAt(after, 'RES1', 100)).not.toBe(ORANGE);
    expect(fillAt(after, 'RES1', 300)).toBe(fillAt(after, 'RES1', 100));
    expect(fillAt(after, directDomainIdUnder(after, 300), 300)).toBe(fillAt(after, 'RES1', 100));
    expect(problems(after)).toEqual([]);
  });

  it('末端地物の置き場へ合体すると直轄領は置き場の国と同じ色になる。置き場の後の年の錨は残す', () => {
    // P は A・B・C の北に並ぶ 1 枚の面。300 年に改名する。A と B を合体して P の下に置くと、P は集約地物と直轄領になる。
    const p = tint(box('P', 0, 30, 10), GREEN);
    const root = project([
      hist('P', [[0, p], [300, renamed(p, '改名 P')]]),
      hist('A', [[0, tint(box('A', 0), ORANGE)]]),
      hist('B', [[0, tint(box('B', 10), BLUE)]]),
      hist('C', [[0, tint(box('C', 20), ORANGE)]]),
    ]);
    expect(problems(root)).toEqual([]);
    const { after } = mergeWithRecolor(root, 100, ['A', 'B'], 'A', parentExisting(fid('P')));
    const id = directDomainIdUnder(after, 100, 'P');
    expect(fills(after, id).map((line) => line.split(':')[0])).toEqual(['100', '300']);
    expect(fillAt(after, id, 100)).toBe(fillAt(after, 'P', 100));
    expect(fillAt(after, 'RES1', 100)).not.toBe(fillAt(after, 'P', 100));
    expect(fillAt(after, 'P', 300)).toBe(GREEN);
    expect(fillAt(after, id, 300)).toBe(GREEN);
    expect(problems(after)).toEqual([]);
  });

  it('結果地物が、形の変化を引き継いだ年から別の地物と隣り合うなら、その地物の色も避ける', () => {
    // E は、A が 300 年に動かす角 q0_13 だけを共有する。合体した年の隣ではないが、300 年から結果地物と隣り合う。
    const e = area('E', [[['q0_13', 0, 13], ['e-5_13', -5, 13], ['e-5_20', -5, 20]]]);
    const withE = (fill: string): DomainProject =>
      project([...leafWorld().histories, hist('E', [[0, tint(e, fill)]])]);
    // E が離れた色なら、結果地物は緑になる。
    const plain = mergeWithRecolor(withE(RED), 100, ['A', 'B'], 'A').after;
    expect([fillAt(plain, 'RES1', 100), fillAt(plain, 'RES1', 300)]).toEqual([GREEN, GREEN]);
    // E が緑なら、結果地物は緑を避け、どの年も E と違う色になる。E の色は変わらない。
    const root = withE(GREEN);
    expect(problems(root)).toEqual([]);
    const { after } = mergeWithRecolor(root, 100, ['A', 'B'], 'A');
    expect(fillAt(after, 'RES1', 100)).not.toBe(GREEN);
    expect(fillAt(after, 'RES1', 300)).toBe(fillAt(after, 'RES1', 100));
    expect(fills(after, 'E').every((line) => line.endsWith(GREEN))).toBe(true);
    expect(problems(after)).toEqual([]);
  });

  it('利用者が色を決めた結果地物は、どの年も塗り直さない', () => {
    const { after } = mergeWithRecolor(leafWorld((drawn) => painted(drawn, MANUAL)), 100, ['A', 'B'], 'A');
    expect(fills(after, 'RES1')).toEqual(['100:#123456', '300:#123456']);
  });

  it('取り消しは 1 回で合体の前の記録に戻り、やり直しで同じ記録になる', () => {
    const root = leafWorld();
    const { command, after } = mergeWithRecolor(root, 100, ['A', 'B'], 'A');
    expect(command.undo(after).state).toBe(root);
    expect(command.redo(root).state).toBe(after);
  });
});

// 国 A（州 As・直轄領 Ad）と国 B（州 Bs・直轄領 Bd）。Ad は 300 年に西の辺に角が増える。
const under = (drawn: Drawn, parent: string): Drawn => ({ ...drawn, feature: withParentId(drawn.feature, fid(parent)) });
const direct = (drawn: Drawn, parent: string, extra: Partial<LeafFeature> = {}): Drawn => ({
  ...drawn,
  feature: { ...(under(drawn, parent).feature as LeafFeature), directDomain: true, ...extra },
});
const country = (id: string, fill: string): Drawn => tint({ feature: aggregate(id), vertices: [] }, fill);
const AD300 = area('Ad', [[['p0_0', 0, 0], ['p10_0', 10, 0], ['p10_10', 10, 10], ['p0_10', 0, 10], ['q-3_5', -3, 5]]]);
const countryWorld = (ad300: Drawn): DomainProject =>
  project([
    hist('A', [[0, country('A', GREEN)]]),
    hist('As', [[0, tint(under(box('As', 0, 10, 10), 'A'), RED)]]),
    hist('Ad', [[0, tint(direct(box('Ad', 0), 'A'), GREEN)], [300, ad300]]),
    hist('B', [[0, country('B', BLUE)]]),
    hist('Bs', [[0, tint(under(box('Bs', 10, 10, 10), 'B'), ORANGE)]]),
    hist('Bd', [[0, tint(direct(box('Bd', 10), 'B'), BLUE)]]),
  ]);
/** `year` 年の、`parent`（既定は結果地物）の直轄領の番号。 */
function directDomainIdUnder(root: DomainProject, year: number, parent = 'RES1'): string {
  const found = effectiveStateAt(root, timeOf(year), calendar).features.filter((f) => isDirectDomainLeaf(f) && f.parentId === fid(parent));
  expect(found).toHaveLength(1);
  return String(found[0]!.id);
}

describe('集約地物どうしの合体（結合）でできた直轄領の色', () => {
  it('2 つの直轄領をまとめた新しい直轄領は、形の変化を引き継いだ年からも、合体した年に決まった色のまま', () => {
    const root = countryWorld(tint(direct(AD300, 'A'), GREEN));
    expect(problems(root)).toEqual([]);
    const { after } = mergeWithRecolor(root, 100, ['A', 'B'], 'A');
    const id = directDomainIdUnder(after, 100);
    expect(['Ad', 'Bd']).not.toContain(id);
    expect(fills(after, id).map((line) => line.split(':')[0])).toEqual(['100', '300']);
    // 合体した年の色は、結果地物の色（A の色）から塗り直されている。
    expect(fillAt(after, id, 100)).not.toBe(GREEN);
    expect(fillAt(after, id, 300)).toBe(fillAt(after, id, 100));
    expect(problems(after)).toEqual([]);
  });

  it('手本の直轄領が後の年に利用者の決めた色を持つなら、その年からはその色のまま', () => {
    const root = countryWorld(painted(direct(AD300, 'A', { directDomainColorByUser: true }), MANUAL));
    expect(problems(root)).toEqual([]);
    const { after } = mergeWithRecolor(root, 100, ['A', 'B'], 'A');
    const id = directDomainIdUnder(after, 100);
    expect(fillAt(after, id, 100)).not.toBe(GREEN);
    expect(fillAt(after, id, 300)).toBe(MANUAL.fillColor);
  });
});
