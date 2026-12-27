// 頂点の移動を、画面と同じ手順（押す・動かす・離す）で確かめる。
//
//   npx vitest run src/ui/vertex-drag.test.tsx

import { describe, expect, it } from 'vitest';

import { createEditRig, shapesAt, type EditRig } from './fixtures-edit-rig';
import { face, oneYear, type LonLat } from './fixtures-world-circling';
import { Y, hist, issues, leafOf, reopen, verts } from './fixtures-vanish-shape';
import { buildActiveFeatureHandlePrimitives } from './map/active-feature-handles';
import { asFeatureId } from '../domain/ids';
import { serialize } from '../domain/persistence/serialize';
import { TOOL_ID } from './shell/tools';

/** 東の辺が斜めの面 A と、その東の辺に頂点が 1 つ載っている三角の面 B。共有する頂点は無い。 */
const A: readonly LonLat[] = [[0, 0], [10, 0], [12, 10], [0, 10]];
const B: readonly LonLat[] = [[11, 5], [20, 2], [20, 8]];
const HANDLE_PX = 3;
/** A の外で、A を囲む四角の中にある点。A との重なりを調べる範囲に入る。 */
const AWAY: LonLat = [11.6, 2];

const rigOf = (holes: readonly LonLat[] = []): EditRig => {
  const rig = createEditRig(
    [oneYear(face('A', { at: A }, holes.length === 0 ? [] : [{ at: holes }])), oneYear(face('B', { at: B }))],
    { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 },
  );
  return rig;
};
const px = (n: number): number => n / 20;
const has = (rig: EditRig, id: string, [lon, lat]: LonLat): boolean =>
  shapesAt(rig.root, Y(1000)).get(id)!.flat().some((v) => Math.hypot(v.lon - lon, v.lat - lat) < 1e-6);

describe('隣の境に載った頂点をつかみ直す（B871）', () => {
  // ハンドルは頂点から数 px の範囲で押せるので、押した点は隣の面の側にもなる。
  it.each([['隣の面の側', -HANDLE_PX], ['頂点ちょうど', 0], ['自分の側', HANDLE_PX]])('%sを押しても、隣から離れる向きに動く', (_, dx) => {
    const rig = rigOf();
    rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
    expect(rig.drag([11 + px(dx), 5], AWAY)).toBe('committed');
    expect(has(rig, 'B', AWAY)).toBe(true);
  });

  it('一緒に動かす頂点があっても同じ', () => {
    const rig = rigOf();
    rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
    rig.selectVertices('B', ['v11/5', 'v20/2']);
    expect(rig.drag([11 - px(HANDLE_PX), 5], AWAY)).toBe('committed');
    expect(has(rig, 'B', AWAY)).toBe(true);
    expect(has(rig, 'B', [20.6, -1])).toBe(true);
  });

  it('外周に載った穴の頂点は、外周の外の側を押しても、内側へ動く', () => {
    const rig = rigOf([[0, 5], [4, 7], [4, 3]]);
    rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([-px(HANDLE_PX), 5], [2, 5])).toBe('committed');
    expect(has(rig, 'A', [2, 5])).toBe(true);
  });
});

describe('凹んだ外周の切れ込みへ、穴の頂点を引く（B870）', () => {
  it.each([['幅のある切れ込み', 1], ['目盛り 2 個ぶんの切れ込み', 0.0000002]])('%s: 向こう側へ抜けず、手前の縁に沿って滑る', (_, width) => {
    const outer: readonly LonLat[] = [[0, 0], [20, 0], [20, 20], [10 + width, 20], [10 + width, 4], [10, 4], [10, 20], [0, 20]];
    for (const steps of [1, 8]) {
      const rig = createEditRig([oneYear(face('A', { at: outer }, [{ at: [[2, 8], [6, 8], [6, 12], [2, 12]] }]))], { centerLon: 10, centerLat: 10, zoom: 20, snapDistancePx: 0 });
      rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
      expect(rig.drag([6, 12], [15, 14], steps)).toBe('committed');
      expect(has(rig, 'A', [10, 14])).toBe(true);
    }
  });
});

describe('目盛り 1〜2 個ぶんの細い斜めの面へ、頂点を引く（B870）', () => {
  it.each([
    ['幅が約 1.5 目盛り', [[-1, 4], [1, -4], [1, -3.9999994], [-1, 4.0000006]], [[-0.0018229, 0.0113458], [-0.0068229, 0.0713458], [0.0031771, 0.0313458]], [-0.010566, 0.0338307], 4],
    ['幅が 1 目盛り未満', [[-1, 3], [1, -3], [1, -2.9999998], [-1, 3.0000002]], [[0.0000475, 0.0074454], [-0.0049525, 0.0624454], [0.0050475, 0.0324454]], [-0.0033349, 0.0055859], 3],
  ] as const)('%sでも、反対側へ突き抜けない', (_, strip, moved, to, slope) => {
    for (const steps of [1, 8]) {
      const rig = createEditRig([oneYear(face('A', { at: strip })), oneYear(face('B', { at: moved }))], { zoom: 10000, snapDistancePx: 0 });
      rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
      rig.drag(moved[0], to, steps);
      // A の手前の辺は、傾き -slope で、切片は A の最後の角から決まる。頂点は、いつもその上か手前にある。
      const cells = ([lon, lat]: LonLat): number => Math.round(lat * 1e7) + slope * Math.round(lon * 1e7);
      const wall = cells(strip[3]);
      expect(cells([rig.dragged!.preview.lon, rig.dragged!.preview.lat])).toBeGreaterThanOrEqual(wall);
      for (const v of shapesAt(rig.root, Y(1000)).get('B')![0]!) expect(cells([v.lon, v.lat])).toBeGreaterThanOrEqual(wall);
      expect(rig.dragged!.preview.lon, '止まらずに、境に沿って滑る').toBeLessThan(moved[0][0] - 0.001);
    }
  });
});

describe('共有頂点を、隣の面が持つ別の頂点の所へ引く（B483）', () => {
  it('同じ輪に同じ頂点を 2 度並べず、吸着しないで確定する', () => {
    // s は 2 つの面が共有する。t は東の面だけが持つ。
    const rig = createEditRig([
      hist('W', [{ year: 1000, features: [leafOf('W', ['a', 's', 'b'])], vertices: verts([['a', 0, 0], ['s', 10, 0], ['b', 5, 10]]) }]),
      hist('E', [{ year: 1000, features: [leafOf('E', ['s', 't', 'c'])], vertices: verts([['s', 10, 0], ['t', 14, 1], ['c', 14, 10]]) }]),
    ], { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 15 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'W');
    expect(rig.drag([10, 0], [13.7, 1])).toBe('committed');
    expect(rig.dragged!.snap).toBeNull();
    const idsOf = (id: string): string[] => shapesAt(rig.root, Y(1000)).get(id)![0]!.map((v) => v.id);
    expect(new Set(idsOf('E')).size).toBe(3);
    expect(idsOf('E')).toContain('t');
    expect(idsOf('W')).not.toContain('t');
    expect(idsOf('W').filter((v) => idsOf('E').includes(v))).toHaveLength(1);
  });
});

/** 種から 0 以上 1 未満の数を順に出す。 */
function randomOf(seed: number): () => number {
  let s = (seed * 7919 + 13) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('でたらめに頂点を引く', () => {
  const DISPLAY = { globalDepth: 0, focus: { originId: null, depth: 0, emphasize: false } } as const;
  const text = (rig: EditRig): string => JSON.stringify(serialize(rig.root));
  const cycle = (points: readonly { readonly lon: number; readonly lat: number }[]): string => {
    const keys = points.map((p) => `${String(p.lon)},${String(p.lat)}`);
    return keys.map((_, i) => [...keys.slice(i), ...keys.slice(0, i)].join(' ')).sort()[0]!;
  };

  it('見えていた形で確定し、古い年は変わらず、取り消しで戻り、押した所で固まらない', () => {
    let committed = 0, stuck = 0;
    for (let seed = 0; seed < 60; seed += 1) {
      const random = randomOf(seed);
      const at = (i: number, j: number) =>
        [`g${String(i)}${String(j)}`, i * 4 + random() * 1.6, j * 4 + random() * 1.6] as const;
      const grid = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => at(i, j)));
      const faces = [0, 1, 2].flatMap((i) => [0, 1, 2].filter(() => random() < 0.75).map((j) => {
        const ring = [grid[i]![j]!, grid[i + 1]![j]!, grid[i + 1]![j + 1]!, grid[i]![j + 1]!];
        return hist(`F${String(i)}${String(j)}`, [{ year: 1000, features: [leafOf(`F${String(i)}${String(j)}`, ring.map(([id]) => id))], vertices: verts(ring) }]);
      }));
      const rig = createEditRig(faces, { centerLon: 6, centerLat: 6, zoom: 30, snapDistancePx: seed % 2 === 0 ? 0 : 15 });
      for (let n = 0; n < 5; n += 1) {
        const year = random() < 0.5 ? 1000 : 1100;
        const shapes = [...shapesAt(rig.root, Y(year))];
        const [id, rings] = shapes[Math.floor(random() * shapes.length)]!;
        const v = rings[0]![Math.floor(random() * rings[0]!.length)]!;
        // 頂点の印から数 px ずれた所を押す。
        const from = [v.lon + (random() - 0.5) * 0.2, v.lat + (random() - 0.5) * 0.2] as const;
        const to = [from[0] + (random() - 0.5) * 6, from[1] + (random() - 0.5) * 6] as const;
        if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 0.4) continue;
        const before = rig.root, was = text(rig), old = JSON.stringify([...shapesAt(before, Y(1000))]);
        const active = random() < 0.3 ? null : id;
        rig.use(Y(year), TOOL_ID.EditVertex, active);
        const outcome = rig.drag(from, to);
        const session = rig.dragged!;
        const where = `種 ${String(seed)} の ${String(n + 1)} 手目 ${String(session.target.featureId)}`;
        if (session.preview.lon === session.start.lon && session.preview.lat === session.start.lat) stuck += 1;
        if (outcome !== 'committed') {
          expect(rig.root, where).toBe(before);
          continue;
        }
        committed += 1;
        const seen = buildActiveFeatureHandlePrimitives(before, Y(year), active === null ? null : asFeatureId(active), DISPLAY, session)
          .flatMap((p) => (p.kind === 'line' ? [cycle(p.points.slice(0, -1))] : []));
        expect(seen, where).toEqual([cycle(shapesAt(rig.root, Y(year)).get(String(session.target.featureId))![0]!)]);
        if (year > 1000) expect(JSON.stringify([...shapesAt(rig.root, Y(1000))]), where).toBe(old);
        expect(issues(rig.root), where).toEqual([]);
        expect(JSON.stringify(serialize(reopen(rig.root))), where).toBe(text(rig));
        const command = rig.commands[rig.commands.length - 1]!;
        expect(JSON.stringify(serialize(command.undo(rig.root).state)), where).toBe(was);
      }
    }
    expect(stuck).toBe(0);
    expect(committed).toBeGreaterThan(100);
  });
});
