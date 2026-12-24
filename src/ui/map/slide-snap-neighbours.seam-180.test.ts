// B543 — 日付変更線（経度 180）をまたぐ、または 180 と記録された頂点を持つ隣の面が、遠くの頂点の引きを止めない。
//
// 保存された経度のままの輪は、180 と -150 のように並ぶと、地図を逆向きに 330 度横切る帯に読める。隣の面の辺と
// 多角形は、連続の経度へ直し、引いている点と同じ周で渡す。同じ形を経度 0 と 180 / -180 に置いて、結果が同じことを見る。

import { describe, expect, it } from 'vitest';

import { beginDrag, EDIT_TOOL } from '../../domain/editing/drag-session';
import { constrainSetSlide, constrainSlide } from '../../domain/editing/slide';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { Y, hist, leafOf, project, verts } from '../fixtures-vanish-shape';

import { createNeighboursQuery } from './slide-snap-neighbours';

type XY = readonly [number, number];

/** 経度 x を [-180, 180] に収める（180 と -180 は `at180` の側で書く）。 */
function stored(x: number, at180: number): number {
  const lon = ((((x + 180) % 360) + 360) % 360) - 180;
  return Math.abs(lon) === 180 ? at180 : lon;
}

/**
 * 境（経度 `border`）の縦の線で W（西 30 度）と E（東 30 度）が 2 頂点を共有する。`grab` を `from` から `to` へ引き、
 * 境からの相対の経度で結果を返す。引く点の経度は、[0度中心] でも [180度中心] でも連続の値（`border` + 相対）。
 */
function dragged(border: number, id: string, from: XY, to: XY, companions: readonly string[] = [], grabbed = 'W') {
  const at = (x: number): number => stored(border + x, border === -180 ? -180 : 180);
  const v = verts([
    ['a', at(0), 0], ['b', at(0), 40],
    ['w0', at(-30), 0], ['w1', at(-30), 40],
    ['e0', at(30), 0], ['e1', at(30), 40],
  ]);
  const of = (...ids: string[]) => v.filter((x) => ids.includes(x.id));
  const root = project([
    hist('W', [{ year: 0, features: [leafOf('W', ['w0', 'a', 'b', 'w1'])], vertices: of('w0', 'a', 'b', 'w1') }]),
    hist('E', [{ year: 0, features: [leafOf('E', ['a', 'e0', 'e1', 'b'])], vertices: of('a', 'e0', 'e1', 'b') }]),
  ]);
  const query = createNeighboursQuery({ getRoot: () => root, getTime: () => Y(0), snapWorldMargin: () => 1 });
  const view = border === 0 ? 0 : 180;
  const start = { lon: view + from[0], lat: from[1] };
  const target = { lon: view + to[0], lat: to[1] };
  const session = beginDrag(
    {
      tool: EDIT_TOOL.VertexMove,
      featureId: asFeatureId(grabbed),
      vertexId: asVertexId(id),
      ringId: asRingId(`r-${grabbed}`),
      ...(companions.length > 0 ? { companionVertexIds: new Set(companions.map(asVertexId)) } : {}),
    },
    start,
  );
  const near = query(target, session);
  const input = { start, target, edges: near.edges, candidates: near.candidates };
  const slid = near.movingSet === undefined ? constrainSlide(input) : constrainSetSlide({ ...input, ...near.movingSet });
  const rel = (lon: number): number => Number((lon - view).toFixed(6)) + 0;
  return { near, at: [rel(slid.position.lon), Number(slid.position.lat.toFixed(6))], collided: slid.collided };
}

describe('B543 — 日付変更線に接する隣の面と、頂点の引き', () => {
  describe.each([0, 180, -180])('境が経度 %d', (border) => {
    it('隣から遠い角は、上へも下へも引いたとおりに動く', () => {
      expect(dragged(border, 'w0', [-30, 0], [-30, 8])).toMatchObject({ at: [-30, 8], collided: false });
      expect(dragged(border, 'w0', [-30, 0], [-30, -8])).toMatchObject({ at: [-30, -8], collided: false });
      expect(dragged(border, 'w1', [-30, 40], [-25, 30])).toMatchObject({ at: [-25, 30], collided: false });
    });

    it('遠い角の引きでは、隣の面は辺も多角形も渡らない', () => {
      const { near } = dragged(border, 'w0', [-30, 0], [-30, 8]);
      expect([near.edges.length, near.candidates.length]).toEqual([0, 0]);
    });

    it('隣の中へは入れず、境で止まって縁を滑る', () => {
      expect(dragged(border, 'w0', [-30, 0], [10, 10])).toMatchObject({ at: [0, 10], collided: true });
    });

    it('境の東の面の角も、西の面の中へは入れない', () => {
      expect(dragged(border, 'e0', [30, 0], [-10, 10], [], 'E')).toMatchObject({ at: [0, 10], collided: true });
      expect(dragged(border, 'e0', [30, 0], [30, 8], [], 'E')).toMatchObject({ at: [30, 8], collided: false });
    });

    it('頂点をまとめて引いても同じ', () => {
      expect(dragged(border, 'w0', [-30, 0], [-30, 8], ['w1'])).toMatchObject({ at: [-30, 8], collided: false });
      expect(dragged(border, 'w1', [-30, 40], [-30, 45], ['w0'])).toMatchObject({ at: [-30, 45], collided: false });
      // 一緒に動く w0 が境に当たるので、全体がそこで止まる。
      expect(dragged(border, 'w1', [-30, 40], [10, 50], ['w0']).at).toEqual(dragged(0, 'w1', [-30, 40], [10, 50], ['w0']).at);
    });
  });
});
