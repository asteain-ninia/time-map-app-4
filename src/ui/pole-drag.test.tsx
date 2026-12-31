// 極に触れる面情報の頂点を、画面と同じ手順（押す・動かす・離す）で動かす（技術方針 §6.27）。
//
//   npx vitest run src/ui/pole-drag.test.tsx

import { describe, expect, it } from 'vitest';

import { withLeafShape } from '../domain/feature';
import { storedCoordinate } from '../domain/geo/seam';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import type { DomainRoot } from './consistency-context';
import { createEditRig, shapesAt, type EditRig } from './fixtures-edit-rig';
import { Y, hist, leafOf, verts } from './fixtures-vanish-shape';
import { buildActiveFeatureHandlePrimitives } from './map/active-feature-handles';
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
  it('外周が極まで届く面の穴は、そろえた後の外周の中なら止まらずに動く', () => {
    const outer: Points = [['w', 0, 60], ['m', 60, 60], ['p', 60, 90], ['q', 0, 90]];
    const hole: Points = [['m', 60, 60], ['h', 40, 80], ['i', 30, 70]];
    const face = withLeafShape(leafOf('W', outer.map(([v]) => v)), createShape([
      createTerritoryRing(asRingId('o'), outer.map(([v]) => asVertexId(v))),
      createHoleRing(asRingId('h'), hole.map(([v]) => asVertexId(v)), asRingId('o')),
    ]));
    const rig = createEditRig([hist('W', [{ year: 1000, features: [face], vertices: verts([...outer, ...hole.slice(1)]) }])], { centerLat: 40 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'W');
    rig.selectVertices('W', ['m', 'h']);
    expect(rig.drag([60, 60], [100, 60])).toBe('committed');
    expect(ringOf(rig, 'W')).toEqual(expect.arrayContaining([[100, 60], [100, 90]]));
    expect(shapesAt(rig.root, Y(1000)).get('W')![1]!.map(({ lon, lat }) => [lon, lat])).toContainEqual([80, 80]);
  });

  it('動かす前の極の頂点から経度 180 度以上離れても、国境の辺が 180 度未満なら確定する', () => {
    const rig = createEditRig([one('W', [['w', -90, 60], ['m', 0, 60], ['p', 0, 90], ['q', -90, 90]])], { centerLat: 40 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'W');
    // w を東へ 185 度動かす。動かした後の w は、国境の隣の m から 95 度離れる。
    expect(rig.drag([-90, 60], [95, 60])).toBe('committed');
    expect(new Set(ringOf(rig, 'W').map(([lon, lat]) => `${String(lon)},${String(lat)}`))).toEqual(new Set(['95,60', '0,60', '0,90', '95,90']));
  });
});

describe('選択中の極の頂点', () => {
  it.each([
    ['隣の頂点と一緒に動かして番号が替わったら、新しい番号を選ぶ', ['m', 'p'], [30, 60], [45, 60], 2],
    ['極の頂点を極から離れた所へ動かしたら、動かした後の頂点を選ぶ', ['p'], [30, 90], [20, 80], 1],
  ] as const)('%s', (_, ids, from, to, count) => {
    const rig = rigOf({ W: WEST, E: EAST }, 'W');
    rig.selectVertices('W', ids);
    expect(rig.drag(from, to)).toBe('committed');
    const cited = shapesAt(rig.root, Y(1000)).get('W')![0]!.map(({ id }) => id);
    expect(rig.selected.size).toBe(count);
    expect([...rig.selected].every((id) => cited.includes(String(id)))).toBe(true);
  });
});

/** 頂点の列を、始まりの点によらない形にする。経度は [-180, 180) に畳む。 */
const cycleOf = (points: readonly { readonly lon: number; readonly lat: number }[]): string => {
  const keys = points.map((p) => {
    const { lon, lat } = storedCoordinate(p);
    return `${String(lon)},${String(lat)}`;
  });
  return keys.map((_, i) => [...keys.slice(i), ...keys.slice(0, i)].join(' ')).sort()[0]!;
};

/** 離す直前に描いている、動かしている面の輪郭。 */
const outlinesOf = (before: DomainRoot, rig: EditRig, id: string, at: number): string[] =>
  buildActiveFeatureHandlePrimitives(before, Y(at), asFeatureId(id), { globalDepth: 0, focus: { originId: null, depth: 0, emphasize: false } }, rig.dragged)
    .flatMap((p) => (p.kind === 'line' ? [cycleOf(p.points.slice(0, -1).map((q) => ({ lon: q.lon, lat: q.lat })))] : []))
    .sort();

describe('動かしている途中の形', () => {
  it('極の頂点の隣・極の頂点・複数の頂点のどれを動かしても、確定した形と一致する', () => {
    let seed = 7;
    const pick = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return Math.floor((seed / 0x80000000) * n);
    };
    const faces: readonly Points[] = [
      WEST,
      // 両方の極に触れる面。
      [['a', -40, 90], ['b', -40, 0], ['c', -40, -90], ['d', 40, -90], ['e', 40, 0], ['f', 40, 90]],
      // 同じ極に 2 度触れる面。
      [['a', -60, 50], ['b', 60, 50], ['c', 60, 90], ['d', 30, 90], ['e', 30, 70], ['f', -30, 70], ['g', -30, 90], ['h', -60, 90]],
      // 極の線を 200 度進む面。
      [['a', -100, 60], ['b', 0, 40], ['c', 100, 60], ['d', 100, 90], ['e', 0, 90], ['f', -100, 90]],
    ];
    const seen = { committed: 0, unchanged: 0 };
    for (let i = 0; i < 160; i += 1) {
      const face = faces[pick(faces.length)]!;
      const rig = createEditRig([one('A', face)], { zoom: 3 });
      const at = pick(3) === 0 ? 1200 : 1000;
      rig.use(Y(at), TOOL_ID.EditVertex, 'A');
      const [grabbed, lon, lat] = face[pick(face.length)]!;
      const also = face[pick(face.length)]![0];
      if (pick(3) === 0) rig.selectVertices('A', [grabbed, also]);
      const before = rig.root;
      const outcome = rig.drag([lon, lat], [lon + pick(9) * 10 - 40, Math.abs(lat) === 90 && pick(2) === 0 ? lat : Math.max(-80, Math.min(80, lat + pick(5) * 10 - 20))]);
      const drawn = outlinesOf(before, rig, 'A', at);
      const name = `${String(i)} ${outcome} ${JSON.stringify(rig.dragged?.preview)}`;
      if (outcome === 'committed') {
        seen.committed += 1;
        expect(drawn, name).toEqual(shapesAt(rig.root, Y(at)).get('A')!.map(cycleOf).sort());
      } else if (outcome.includes(POLE_UNCHANGED)) {
        seen.unchanged += 1;
        expect(drawn, name).toEqual(shapesAt(before, Y(at)).get('A')!.map(cycleOf).sort());
      }
    }
    expect(seen.committed).toBeGreaterThan(60);
    expect(seen.unchanged).toBeGreaterThan(3);
  });
});
