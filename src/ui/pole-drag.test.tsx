// 極に触れる面情報の頂点を、画面と同じ手順（押す・動かす・離す）で動かす（技術方針 §6.27）。
//
//   npx vitest run src/ui/pole-drag.test.tsx

import { describe, expect, it } from 'vitest';

import { createEditRig, shapesAt, type EditRig } from './fixtures-edit-rig';
import { Y, hist, leafOf, verts } from './fixtures-vanish-shape';
import { TOOL_ID } from './shell/tools';

type Points = readonly (readonly [string, number, number])[];
const one = (id: string, points: Points) =>
  hist(id, [{ year: 1000, features: [leafOf(id, points.map(([v]) => v))], vertices: verts(points) }]);

/** 経度 0〜30 度と 30〜70 度の、北極まで届く 2 つの面。境は m と p を共有する。 */
const WEST: Points = [['w', 0, 60], ['m', 30, 60], ['p', 30, 90], ['q', 0, 90]];
const EAST: Points = [['m', 30, 60], ['e', 70, 60], ['r', 70, 90], ['p', 30, 90]];

const rigOf = (faces: Readonly<Record<string, Points>>, selected: string, at = 1000): EditRig => {
  const rig = createEditRig(Object.entries(faces).map(([id, points]) => one(id, points)), { centerLat: 40 });
  rig.use(Y(at), TOOL_ID.EditVertex, selected);
  return rig;
};
const ringOf = (rig: EditRig, id: string, at = 1000): (readonly [number, number])[] =>
  shapesAt(rig.root, Y(at)).get(id)![0]!.map(({ lon, lat }) => [lon, lat]);
const POLE_UNCHANGED = '北極・南極の頂点の位置は隣の頂点の経度で決まるため、変更を確定しませんでした';

describe('極の頂点だけを横へ動かす', () => {
  it.each([['歴史の錨がある年', 1000], ['歴史の錨が無い年', 1200]])('%sでも、国境が変わらないので記録しない', (_, at) => {
    const rig = rigOf({ W: WEST, E: EAST }, 'W', at);
    const before = rig.root;
    expect(rig.drag([30, 90], [45, 90])).toContain(POLE_UNCHANGED);
    expect(rig.root).toBe(before);
  });

  it('隣の頂点と一緒に動かすと、確定する', () => {
    const rig = rigOf({ W: WEST, E: EAST }, 'W', 1200);
    rig.selectVertices('W', ['m', 'p']);
    expect(rig.drag([30, 60], [45, 60])).toBe('committed');
    expect(ringOf(rig, 'E', 1200)).toEqual([[45, 60], [70, 60], [70, 90], [45, 90]]);
    expect(ringOf(rig, 'E', 1000)).toEqual(EAST.map(([, lon, lat]) => [lon, lat]));
  });
});

describe('極の頂点の隣を動かす', () => {
  it('動かす前の極の頂点から経度 180 度以上離れても、国境の辺が 180 度未満なら確定する', () => {
    const rig = createEditRig([one('W', [['w', -90, 60], ['m', 0, 60], ['p', 0, 90], ['q', -90, 90]])], { centerLat: 40 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'W');
    // w を東へ 185 度動かす。動かした後の w は、国境の隣の m から 95 度離れる。
    expect(rig.drag([-90, 60], [95, 60])).toBe('committed');
    expect(new Set(ringOf(rig, 'W').map(([lon, lat]) => `${String(lon)},${String(lat)}`))).toEqual(new Set(['95,60', '0,60', '0,90', '95,90']));
  });
});
