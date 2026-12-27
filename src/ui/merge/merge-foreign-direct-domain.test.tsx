// 国 A と、別の国 B の「B 直轄領」を結合したとき、できた国の直轄領を 1 つにまとめる（所有者の答え 2026-12-24、要件定義書
// §4.7 原則 7。B254）。
//
//   npx vitest run src/ui/merge/merge-foreign-direct-domain.test.tsx

import { describe, expect, it } from 'vitest';

import { parentExisting } from '../../domain/affiliation/decision';
import { createBasicAttributes } from '../../domain/attributes';
import { fid } from '../../domain/deletion/fixtures';
import { isDirectDomainLeaf, type LeafFeature } from '../../domain/feature';
import { planMergeAbsenceCrossings } from '../../domain/merge/later-events';
import { mergeLaterNotice } from './merge-later-anchors-notice';
import type { DomainProject } from '../../domain/persistence/index';
import { featuresAt, verticesAt } from '../live-lookup';
import { agg, calendar, commitMerge, direct, expectClean, project, rec, standing, tile, Y, type Histories } from './fixtures-commit-merge';

/** 国 `id` の、州 1 つ（列 `column`）と直轄領（列 `column + 1`）。どちらも 10 度四方。 */
const nation = (id: string, column: number): Histories => [
  rec(id, [500, undefined, agg(id)]),
  rec(id.toLowerCase(), [500, undefined, tile(id.toLowerCase(), column, id)]),
  rec(`${id}直`, [500, undefined, direct(`${id}直`, column + 1, id)]),
];
/** その年の、結果地物 R の直轄領の番号と、東西の範囲（輪ごと）。 */
function landOf(root: DomainProject, year: number): { readonly ids: string[]; readonly columns: number[][] } {
  const vertices = verticesAt(root, Y(year)).byId;
  const leaves = featuresAt(root, Y(year)).filter((f): f is LeafFeature => isDirectDomainLeaf(f) && f.parentId === fid('R'));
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
      '1200年: 「leaf-B直」の形を、結合後の地物の直轄領が引き継ぎます。',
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

  it('「B 直轄領」が形を失って再び存在するときは、その年から元の B の直轄領に戻る（上位領域のある面と同じで、選択は出ない）', () => {
    const root = project([
      ...nation('A', 0),
      ...nation('B', 5).slice(0, 2),
      rec('B直', [500, undefined, direct('B直', 6, 'B')], [1200, undefined, null], [1500, undefined, direct('B直', 6, 'B')]),
    ]);
    expect(planMergeAbsenceCrossings(root.histories, [fid('A'), fid('B直')], [fid('A')], Y(1000), calendar)).toEqual([]);
    const after = commitMerge(root, ['A', 'B直']);
    expect(landOf(after, 1100).columns).toEqual([[1, 2], [6, 7]]);
    expect(landOf(after, 1300).columns).toEqual([[1, 2]]);
    expect(landOf(after, 1500).columns).toEqual([[1, 2]]);
    expect(standing(after, 1500)).toEqual(['B^-', 'R^-', 'a^R', 'b^B', '直^B', '直^R']);
    expectClean(after);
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
