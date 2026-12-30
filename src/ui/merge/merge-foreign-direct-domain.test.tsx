// 国 A と、別の国 B の「B 直轄領」を結合したとき、できた国の直轄領を 1 つにまとめる（所有者の答え 2026-12-24、要件定義書
// §4.7 原則 7。B254）。
//
//   npx vitest run src/ui/merge/merge-foreign-direct-domain.test.tsx

import { describe, expect, it } from 'vitest';

import { parentExisting } from '../../domain/affiliation/decision';
import { CARRY_ACROSS_ABSENCE } from '../../domain/affiliation/parent-carry';
import { createBasicAttributes } from '../../domain/attributes';
import { fid } from '../../domain/deletion/fixtures';
import { isDirectDomainLeaf, type LeafFeature } from '../../domain/feature';
import { planMergeAbsenceCrossings } from '../../domain/merge/later-events';
import { mergeLaterNotice } from './merge-later-anchors-notice';
import type { DomainProject } from '../../domain/persistence/index';
import { leafOf, verts } from '../fixtures-vanish-shape';
import { featuresAt, recordedFeaturesAt, verticesAt } from '../live-lookup';
import { agg, calendar, commitMerge, direct, expectClean, project, rec, standing, tile, Y, type Drawn, type Histories } from './fixtures-commit-merge';

/** 国 `id` の、州 1 つ（列 `column`）と直轄領（列 `column + 1`）。どちらも 10 度四方。 */
const nation = (id: string, column: number): Histories => [
  rec(id, [500, undefined, agg(id)]),
  rec(id.toLowerCase(), [500, undefined, tile(id.toLowerCase(), column, id)]),
  rec(`${id}直`, [500, undefined, direct(`${id}直`, column + 1, id)]),
];
/** 国 `parent` の直轄領 `id` を、角 `points` の形で作る。 */
const directOf = (id: string, parent: string, points: readonly (readonly [number, number])[]): Drawn => ({
  feature: { ...leafOf(id, points.map((_, i) => `${id}${String(i)}`), { parent, directDomain: true }) },
  vertices: verts(points.map(([lon, lat], i) => [`${id}${String(i)}`, lon, lat])),
});
/** その年の、結果地物 R の直轄領の番号と、東西の範囲（輪ごと）。 */
function landOf(root: DomainProject, year: number): { readonly ids: string[]; readonly columns: number[][] } {
  const vertices = verticesAt(root, Y(year)).byId;
  const leaves = recordedFeaturesAt(root, Y(year)).filter((f): f is LeafFeature => isDirectDomainLeaf(f) && f.parentId === fid('R'));
  const columns = leaves.flatMap((f) =>
    f.shape.rings.map((ring) => {
      const lons = ring.vertexIds.map((id) => vertices.get(id)!.coordinate.lon);
      return [Math.min(...lons) / 10, Math.max(...lons) / 10];
    }),
  );
  return { ids: leaves.map((f) => String(f.id)), columns: columns.sort((a, b) => a[0]! - b[0]!) };
}

describe('国 A と「B 直轄領」の結合（B254）', () => {
  it('A の直轄領と 1 つにまとまる。結合した年より古い年は変わらない', () => {
    const root = project([...nation('A', 0), ...nation('B', 5)]);
    const after = commitMerge(root, ['A', 'B直']);
    expect(standing(after, 999)).toEqual(standing(root, 999));
    expect(standing(after, 1000)).toEqual(['B^-', 'R^-', 'a^R', 'b^B', '直^R']);
    expect(landOf(after, 1000).columns).toEqual([[1, 2], [6, 7]]);
    expectClean(after);
  });

  it('A の直轄領が後の年だけにあっても、その年から 1 つにまとまる', () => {
    const root = project([
      ...nation('A', 0).slice(0, 2),
      rec('A直', [1200, 1400, direct('A直', 1, 'A')]),
      ...nation('B', 5),
    ]);
    const after = commitMerge(root, ['A', 'B直']);
    for (const [year, columns] of [[1000, [[6, 7]]], [1200, [[1, 2], [6, 7]]], [1400, [[6, 7]]]] as const) {
      expect(landOf(after, year).ids, `${String(year)} 年`).toHaveLength(1);
      expect(landOf(after, year).columns, `${String(year)} 年`).toEqual(columns);
    }
    expectClean(after);
  });

  it('A に直轄領がどの年にも無ければ、「B 直轄領」が番号も記録もそのまま、できた国の直轄領になる', () => {
    const after = commitMerge(project([...nation('A', 0).slice(0, 2), ...nation('B', 5)]), ['A', 'B直']);
    expect(landOf(after, 1000)).toEqual({ ids: ['B直'], columns: [[6, 7]] });
    expectClean(after);
  });

  it('A と、2 つの国の直轄領を結合しても 1 つ', () => {
    const after = commitMerge(project([...nation('A', 0), ...nation('B', 5), ...nation('C', 10)]), ['A', 'B直', 'C直']);
    expect(landOf(after, 1000).ids).toHaveLength(1);
    expect(landOf(after, 1000).columns).toEqual([[1, 2], [6, 7], [11, 12]]);
    expect(standing(after, 1000)).toEqual(['B^-', 'C^-', 'R^-', 'a^R', 'b^B', 'c^C', '直^R']);
    expectClean(after);
  });

  it('針のように細い「B 直轄領」が A の直轄領にほぼ接していても、確定が作れる直轄領なら、提案の段で断らない（B935）', () => {
    const face = [[-47.1291474, 36.5405169], [-42.2896748, 36.8573346], [-42.5229148, 43.7062084], [-47.6425401, 43.5181772]] as const;
    const needle = [[-42.5229149, 43.7062083], [-48.5997446, 43.5902342], [-48.5997445, 43.5902342]] as const;
    const root = project([
      ...nation('A', 0).slice(0, 2),
      rec('A直', [500, undefined, directOf('A直', 'A', face)]),
      ...nation('B', 5).slice(0, 2),
      rec('B直', [500, undefined, directOf('B直', 'B', needle)]),
    ]);
    const after = commitMerge(root, ['A', 'B直']);
    expect(standing(after, 1000)).toEqual(['B^-', 'R^-', 'a^R', 'b^B', '直^R']);
    // 細い面は、先端だけが A の直轄領の角のすぐ近くに来て、ほかでは離れている。そのため、2 枚の
    // 輪になる。
    expect(landOf(after, 1000).ids).toHaveLength(1);
    expect(landOf(after, 1000).columns).toHaveLength(2);
    expectClean(after);
  });

  it('同じ国 N の下の、直轄領を持つ地方 S と「N 直轄領」を結合しても、できた地方の直轄領は 1 つ', () => {
    const root = project([
      rec('N', [500, undefined, agg('N')]),
      rec('N直', [500, undefined, direct('N直', 6, 'N')]),
      rec('S', [500, undefined, agg('S', 'N')]),
      rec('s', [500, undefined, tile('s', 0, 'S')]),
      rec('S直', [500, undefined, direct('S直', 1, 'S')]),
    ]);
    const after = commitMerge(root, ['S', 'N直'], undefined, parentExisting(fid('N')));
    expect(standing(after, 1000)).toEqual(['N^-', 'R^N', 's^R', '直^R']);
    expect(landOf(after, 1000).columns).toEqual([[1, 2], [6, 7]]);
    expectClean(after);
  });

  it('後の年に「B 直轄領」の形が変わり、無くなると、できた国の直轄領も変わる。ダイアログもそう言う', () => {
    const root = project([
      ...nation('A', 0),
      ...nation('B', 5).slice(0, 2),
      rec('B直', [500, undefined, direct('B直', 6, 'B')], [1200, 1500, direct('B直', 7, 'B')]),
    ]);
    const lines = mergeLaterNotice(root.histories, featuresAt(root, Y(1000)), [fid('A'), fid('B直')], Y(1000), calendar).inheritedLines;
    expect(lines).toEqual([
      '1200年: 結合後の地物の直轄領が「leaf-B直」の形を引き継ぎます。',
      '1500年: 「leaf-B直」が終了し、結合後の地物から「leaf-B直」の部分が外れます。',
    ]);
    const after = commitMerge(root, ['A', 'B直']);
    expect(landOf(after, 1100).columns).toEqual([[1, 2], [6, 7]]);
    expect(landOf(after, 1200).columns).toEqual([[1, 2], [7, 8]]);
    expect(landOf(after, 1500).columns).toEqual([[1, 2]]);
    expectClean(after);
  });

  it('後の年に別の国 C へ移した「B 直轄領」の記録は、書き換えない', () => {
    const root = project([
      ...nation('A', 0),
      ...nation('B', 5).slice(0, 2),
      ...nation('C', 10),
      rec('B直', [500, undefined, direct('B直', 6, 'B')], [1300, undefined, tile('B直', 6, 'C')]),
    ]);
    const after = commitMerge(root, ['A', 'B直']);
    expect(landOf(after, 1200).columns).toEqual([[1, 2], [6, 7]]);
    expect(landOf(after, 1300).columns).toEqual([[1, 2]]);
    expect(standing(after, 1300)).toContain('B直^C');
    expectClean(after);
  });

  it('「B 直轄領」が形を失って再び存在するときは、選択を出し、初めの選択ではその年から元の B の直轄領に戻る（B1101）', () => {
    const root = project([
      ...nation('A', 0),
      ...nation('B', 5).slice(0, 2),
      rec('B直', [500, undefined, direct('B直', 6, 'B')], [1200, undefined, null], [1500, undefined, direct('B直', 6, 'B')]),
    ]);
    expect(planMergeAbsenceCrossings(root.histories, [fid('A'), fid('B直')], [fid('A')], Y(1000), calendar)).toHaveLength(1);
    const after = commitMerge(root, ['A', 'B直'], CARRY_ACROSS_ABSENCE.Stop);
    expect(landOf(after, 1100).columns).toEqual([[1, 2], [6, 7]]);
    expect(landOf(after, 1300).columns).toEqual([[1, 2]]);
    expect(landOf(after, 1500).columns).toEqual([[1, 2]]);
    expect(standing(after, 1500)).toEqual(['B^-', 'R^-', 'a^R', 'b^B', '直^B', '直^R']);
    expectClean(after);

    const carried = commitMerge(root, ['A', 'B直'], CARRY_ACROSS_ABSENCE.Carry);
    expect(landOf(carried, 1300).columns).toEqual([[1, 2]]);
    expect(landOf(carried, 1500).ids).toHaveLength(1);
    expect(landOf(carried, 1500).columns).toEqual([[1, 2], [6, 7]]);
    expect(standing(carried, 1500)).toEqual(['B^-', 'R^-', 'a^R', 'b^B', '直^R']);
    expectClean(carried);
  });

  // B977。U は、結合した年にはふつうの州で、1100〜1250 年だけ B の直轄領である。
  const turning = (...later: readonly [number, number | undefined, Drawn | null][]): Histories[number] => rec('U', [500, undefined, tile('U', 6, 'B')], ...later);
  const oneLand = (root: DomainProject, years: readonly number[]): void => {
    for (const year of years) expect(landOf(root, year).ids.length, `${String(year)} 年の直轄領の数`).toBeLessThanOrEqual(1);
  };

  it('結合した年にふつうの州だった面が、後の年に B の直轄領に変わる期間も、直轄領は 1 つ（B977）', () => {
    const root = project([
      ...nation('A', 0),
      ...nation('B', 5).slice(0, 2),
      turning([1100, undefined, direct('U', 6, 'B')], [1250, undefined, tile('U', 6, 'B')]),
    ]);
    const after = commitMerge(root, ['A', 'U']);
    expect(standing(after, 1099)).toEqual(['B^-', 'R^-', 'U^R', 'a^R', 'b^B', '直^R']);
    expect(standing(after, 1100)).toEqual(['B^-', 'R^-', 'a^R', 'b^B', '直^R']);
    expect(landOf(after, 1100).columns).toEqual([[1, 2], [6, 7]]);
    expect(standing(after, 1250)).toEqual(['B^-', 'R^-', 'U^R', 'a^R', 'b^B', '直^R']);
    expect(landOf(after, 1250).columns).toEqual([[1, 2]]);
    expectClean(after);
  });

  it('A に直轄領が無ければ、直轄領に変わる面が、番号も記録もそのまま、その期間だけ、できた国の直轄領になる（B977）', () => {
    const root = project([
      ...nation('A', 0).slice(0, 2),
      ...nation('B', 5).slice(0, 2),
      turning([1100, undefined, direct('U', 6, 'B')], [1250, undefined, tile('U', 6, 'B')]),
    ]);
    const after = commitMerge(root, ['A', 'U']);
    expect(landOf(after, 1000).ids).toEqual([]);
    expect(landOf(after, 1100)).toEqual({ ids: ['U'], columns: [[6, 7]] });
    expect(landOf(after, 1250).ids).toEqual([]);
    expect(standing(after, 1250)).toContain('U^R');
    expectClean(after);
  });

  it('A が 1 枚の面に戻る年に、直轄領に変わる面があっても、同じ番号の地物が 2 つにならない（B977）', () => {
    // A は 1100 年から 1 枚の面。U は 1100〜1250 年だけ直轄領で、その後はふつうの州。
    const root = project([
      rec('A', [500, undefined, agg('A')], [1100, undefined, tile('A', 0)]),
      rec('a', [500, 1100, tile('a', 0, 'A')]),
      ...nation('B', 5).slice(0, 2),
      turning([1100, undefined, direct('U', 6, 'B')], [1250, undefined, tile('U', 6, 'B')]),
    ]);
    const after = commitMerge(root, ['A', 'U']);
    expect(landOf(after, 1100).columns).toEqual([[0, 1], [6, 7]]);
    expect(landOf(after, 1250).columns).toEqual([[0, 1]]);
    expect(standing(after, 1250)).toEqual(['B^-', 'R^-', 'U^R', 'b^B', '直^R']);
    expect(new Set(after.histories.map((h) => h.featureId)).size).toBe(after.histories.length);
    oneLand(after, [1000, 1100, 1250, 1500]);
    expectClean(after);
  });

  it('逆に、「B 直轄領」が後の年にふつうの州へ変わり、また直轄領に戻っても、直轄領は 1 つで土地も残る', () => {
    const root = project([
      ...nation('A', 0),
      ...nation('B', 5).slice(0, 2),
      rec('B直', [500, undefined, direct('B直', 6, 'B')], [1100, undefined, tile('B直', 6, 'B')], [1250, undefined, direct('B直', 6, 'B')]),
    ]);
    const after = commitMerge(root, ['A', 'B直']);
    for (const [year, columns] of [[1000, [[1, 2], [6, 7]]], [1100, [[1, 2]]], [1250, [[1, 2], [6, 7]]]] as const) {
      expect(landOf(after, year).ids, `${String(year)} 年`).toHaveLength(1);
      expect(landOf(after, year).columns, `${String(year)} 年`).toEqual(columns);
    }
    expect(standing(after, 1100)).toContain('B直^R');
    expectClean(after);
  });

  it('直轄領に変わる年を、ダイアログが言う（B977）', () => {
    const root = project([
      ...nation('A', 0),
      ...nation('B', 5).slice(0, 2),
      turning([1100, undefined, direct('U', 6, 'B')], [1250, undefined, tile('U', 6, 'B')]),
    ]);
    expect(mergeLaterNotice(root.histories, featuresAt(root, Y(1000)), [fid('A'), fid('U')], Y(1000), calendar).inheritedLines).toEqual([
      '1100年: 結合後の地物の直轄領が「leaf-U」の形を引き継ぎます。',
    ]);
  });

  it('ふつうの州が形を失って再び存在するときは、元の国 B の州に戻るか、結合した国の州にするかを選べる。土地は失われない（B1101）', () => {
    const root = project([
      ...nation('A', 0),
      ...nation('B', 5).slice(0, 2),
      turning([1100, undefined, null], [1250, undefined, tile('U', 6, 'B')]),
    ]);
    expect(planMergeAbsenceCrossings(root.histories, [fid('A'), fid('U')], [fid('A')], Y(1000), calendar)).toHaveLength(1);
    const after = commitMerge(root, ['A', 'U'], CARRY_ACROSS_ABSENCE.Stop);
    expect(standing(after, 1000)).toContain('U^R');
    expect(standing(after, 1100)).toEqual(['B^-', 'R^-', 'a^R', 'b^B', '直^R']);
    expect(standing(after, 1250)).toEqual(['B^-', 'R^-', 'U^B', 'a^R', 'b^B', '直^R']);
    const landsIn = (r: DomainProject): unknown => {
      const u = featuresAt(r, Y(1250)).find((f): f is LeafFeature => f.id === fid('U') && f.kind === 'leaf')!;
      return u.shape.rings.map((ring) => ring.vertexIds.map((id) => verticesAt(r, Y(1250)).byId.get(id)!.coordinate));
    };
    expect(landsIn(after)).toEqual(landsIn(root));
    expectClean(after);

    const carried = commitMerge(root, ['A', 'U'], CARRY_ACROSS_ABSENCE.Carry);
    expect(standing(carried, 1100)).toEqual(['B^-', 'R^-', 'a^R', 'b^B', '直^R']);
    expect(standing(carried, 1250)).toEqual(['B^-', 'R^-', 'U^R', 'a^R', 'b^B', '直^R']);
    expect(landsIn(carried)).toEqual(landsIn(root));
    expectClean(carried);
  });

  it('国 B が後の年に終わっても、B 直轄領だった土地は、できた国の直轄領に残る', () => {
    const root = project([
      ...nation('A', 0),
      rec('B', [500, 1500, agg('B')]),
      ...nation('B', 5).slice(1),
    ]);
    const after = commitMerge(root, ['A', 'B直']);
    expect(landOf(after, 1600).ids).toHaveLength(1);
    expect(landOf(after, 1600).columns).toEqual([[1, 2], [6, 7]]);
    expectClean(after);
  });

  it('国 B が終わった後の年に、最上位の面になっている「B 直轄領」だった土地を結合しても、できた国の直轄領は 1 つ', () => {
    const root = project([
      ...nation('A', 0),
      rec('B', [500, 1500, agg('B')]),
      ...nation('B', 5).slice(1),
    ]);
    const after = commitMerge(root, ['A', 'B直'], undefined, undefined, Y(1600));
    expect(standing(after, 1599)).toEqual(standing(root, 1599));
    expect(standing(after, 1600)).toEqual(['B直^R', 'R^-', 'a^R', 'b^-', '直^R']);
    expect(landOf(after, 1600).columns).toEqual([[1, 2]]);
    expectClean(after);
  });

  it('名前などは、プロパティの引き継ぎ元に選んだほうの直轄領から取る。別の国の直轄領を選んだら、その直轄領から', () => {
    const named = direct('B直', 6, 'B');
    const feature = named.feature as LeafFeature;
    const root = project([
      ...nation('A', 0),
      ...nation('B', 5).slice(0, 2),
      rec('B直', [500, undefined, {
        ...named,
        feature: { ...feature, directDomainNamedByUser: true, attributes: createBasicAttributes('王領', 0, 1) },
      }]),
    ]);
    const nameOf = (source: string): string | undefined => {
      const after = commitMerge(root, ['A', 'B直'], undefined, undefined, undefined, source);
      return featuresAt(after, Y(1000)).find((f) => isDirectDomainLeaf(f) && f.parentId === fid('R'))?.attributes.name;
    };
    expect(nameOf('B直')).toBe('王領');
    expect(nameOf('A')).not.toBe('王領');
  });
});
