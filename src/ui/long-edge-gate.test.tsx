// 確定の関門: この操作で新しく経度の差が 180 度以上になる辺を作らない（B625。技術方針 §6.8）。
// 保存形式は隣り合う頂点を短いほうで結ぶので、180 度以上の辺は保存や表示で反対回りの辺になる。

import { describe, expect, it } from 'vitest';
import { createEditRig, lineOf, shapesAt, type EditRig } from './fixtures-edit-rig';
import { Y, hist, leafOf, verts } from './fixtures-vanish-shape';
import type { FeatureHistory } from '../domain/persistence/serialize';

const LONG = '経度の差が 180 度以上の辺ができる';

/** 年 `year` の地物 `id` の輪（線は列）を「番号(経度,緯度)」で。 */
function ringText(rig: EditRig, year: number, id: string): string {
  return (shapesAt(rig.root, Y(year)).get(id) ?? [])
    .map((r) => r.map((v) => `${v.id}(${String(v.lon)},${String(v.lat)})`).join(' '))
    .join(' | ');
}

describe('頂点の削除で、残った辺が 180 度以上になる形は確定しない（B625）', () => {
  it('面情報: 両隣の経度の差が 210 度の頂点は削除できない', () => {
    const v = [['a0', -100, 0], ['a1', 0, -20], ['a2', 110, 0], ['a3', 40, 50], ['a4', -40, 50]] as const;
    const rig = createEditRig([hist('A', [{ year: 0, features: [leafOf('A', v.map((x) => x[0]))], vertices: verts(v) }])]);
    const before = rig.root;
    const outcome = rig.deleteVertices('A', Y(100), ['a1']);
    expect(outcome).toContain('rejected:');
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Aの名」の100年の形');
    expect(outcome).toContain('頂点は削除されていません');
    expect(rig.root).toBe(before);
  });

  it('線情報: 両隣の経度の差が 210 度の頂点は削除できない', () => {
    const v = [['l0', -100, 10], ['l1', 0, -20], ['l2', 110, 10]] as const;
    const rig = createEditRig([hist('L', [{ year: 0, features: [lineOf('L', v.map((x) => x[0]))], vertices: verts(v) }])]);
    const before = rig.root;
    const outcome = rig.deleteVertices('L', Y(100), ['l1']);
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Lの名」');
    expect(rig.root).toBe(before);
  });

  /** A と B が境 s0-s1-s2 を共有する。s1 は境の途中の一直線上の頂点。境の幅は `east + 80` 度。 */
  const pair = (east: number): FeatureHistory[] => {
    const s = [['s0', -80, 0], ['s1', 0, 0], ['s2', east, 0]] as const;
    return [
      hist('A', [{ year: 0, features: [leafOf('A', ['s0', 's1', 's2', 'a1', 'a0'])], vertices: verts([...s, ['a1', 60, -50], ['a0', -50, -50]]) }]),
      hist('B', [{ year: 0, features: [leafOf('B', ['s0', 'b0', 'b1', 's2', 's1'])], vertices: verts([...s, ['b0', -50, 50], ['b1', 60, 50]]) }]),
    ];
  };

  it.each([90, 99])('隣と共有する一直線上の頂点: 残る辺が 180 度未満（東の端 %i 度）なら、両方の面情報から削除する', (east) => {
    const rig = createEditRig(pair(east));
    expect(rig.deleteVertices('A', Y(100), ['s1'])).toBe('committed');
    expect(ringText(rig, 100, 'A')).not.toContain('s1');
    expect(ringText(rig, 100, 'B')).not.toContain('s1');
  });

  it.each([105, 130])('隣と共有する一直線上の頂点: 残る辺が 180 度を超える（東の端 %i 度）なら削除できず、共有はそのまま', (east) => {
    const rig = createEditRig(pair(east));
    const before = rig.root;
    const outcome = rig.deleteVertices('A', Y(100), ['s1']);
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('この頂点を削除すると');
    expect(rig.root).toBe(before);
    expect(ringText(rig, 100, 'A')).toContain('s1');
    expect(ringText(rig, 100, 'B')).toContain('s1');
  });

  it('隣と共有する一直線上の頂点: 残る辺がちょうど 180 度でも削除できない', () => {
    const rig = createEditRig(pair(100));
    const before = rig.root;
    expect(rig.deleteVertices('A', Y(100), ['s1'])).toContain('rejected:');
    expect(rig.root).toBe(before);
  });

  it('日付変更線をまたぐ面情報の頂点は、今までどおり削除できる', () => {
    const v = [['a0', 170, 0], ['a1', -175, -5], ['a2', -170, 0], ['a3', -170, 20], ['a4', 170, 20]] as const;
    const rig = createEditRig([hist('A', [{ year: 0, features: [leafOf('A', v.map((x) => x[0]))], vertices: verts(v) }])]);
    expect(rig.deleteVertices('A', Y(100), ['a1'])).toBe('committed');
    expect(ringText(rig, 100, 'A')).toBe('a0(170,0) a2(-170,0) a3(-170,20) a4(170,20)');
  });
});
