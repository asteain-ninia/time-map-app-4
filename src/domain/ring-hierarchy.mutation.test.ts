// ring-hierarchy.ts の変異検査で、既存の検査では落ちなかった変異を落とすために
// 足した検査。壊れた親の参照、一周する輪の頂点が引けない場合、削除の付け替えを固定する。
import { describe, expect, it } from 'vitest';

import { createCoordinate } from './coordinate';
import { asRingId, asVertexId, type VertexId } from './ids';
import { createHoleRing, createShape, createTerritoryRing, POLE_SIDE } from './ring';
import {
  deleteRingAndReorganize,
  RING_VIOLATION,
  validateAlternation,
  validateGeometry,
} from './ring-hierarchy';
import { createVertex, createVertexStore, type Vertex } from './vertex';

const rid = (s: string) => asRingId(s);

/** 名前ごとに頂点の並びを渡し、頂点 id の並びと頂点の置き場を作る。 */
function build(spec: Record<string, readonly (readonly [number, number])[]>) {
  const vertices: Vertex[] = [];
  const ids: Record<string, VertexId[]> = {};
  for (const [name, points] of Object.entries(spec)) {
    ids[name] = points.map(([lon, lat], i) => {
      const id = asVertexId(`${name}-${String(i)}`);
      vertices.push(createVertex(id, createCoordinate(lon, lat)));
      return id;
    });
  }
  return { ids, store: createVertexStore(vertices) };
}

const square = (x: number, y: number, s: number) =>
  [
    [x, y],
    [x + s, y],
    [x + s, y + s],
    [x, y + s],
  ] as const;

describe('ring-hierarchy の変異検査で足した検査', () => {
  it('関係する輪が無い違反には relatedRingId を付けない', () => {
    const { ids } = build({ t: square(0, 0, 10), h: square(2, 2, 3) });
    const shape = createShape([
      createTerritoryRing(rid('t'), ids.t!, rid('h')),
      createHoleRing(rid('h'), ids.h!, rid('t')),
    ]);
    const violations = validateAlternation(shape).violations;
    expect(violations.map((v) => v.kind)).toEqual([
      RING_VIOLATION.CyclicParent,
      RING_VIOLATION.CyclicParent,
    ]);
    for (const violation of violations) {
      expect(Object.keys(violation).sort()).toEqual(['kind', 'ringId']);
    }
  });

  it('親の先が欠けているだけの輪は、輪になっているとは言わない', () => {
    const { ids } = build({ t: square(0, 0, 10), h: square(2, 2, 3) });
    const shape = createShape([
      createTerritoryRing(rid('t'), ids.t!, rid('h')),
      createHoleRing(rid('h'), ids.h!, rid('absent')),
    ]);
    expect(validateAlternation(shape).violations).toEqual([
      { kind: RING_VIOLATION.DanglingParent, ringId: rid('h'), relatedRingId: rid('absent') },
    ]);
  });

  it('経度の境をまたぐ領土の中の頂点1つの穴は、同じ周に揃えて収まると判定する', () => {
    const { ids, store } = build({
      t: [
        [170, 0],
        [-170, 0],
        [-170, 10],
        [170, 10],
      ],
      h: [[-179, 5]],
    });
    const shape = createShape([
      createTerritoryRing(rid('t'), ids.t!),
      createHoleRing(rid('h'), ids.h!, rid('t')),
    ]);
    expect(validateGeometry(shape, store).violations).toEqual([]);
  });

  it('一周する親の頂点が引けないときは、子の収まりを比べずに飛ばす', () => {
    const { ids, store } = build({ h: square(0, -80, 5) });
    const shape = createShape([
      createTerritoryRing(
        rid('t'),
        [asVertexId('gone-0'), asVertexId('gone-1'), asVertexId('gone-2')],
        undefined,
        POLE_SIDE.South,
      ),
      createHoleRing(rid('h'), ids.h!, rid('t')),
    ]);
    expect(validateGeometry(shape, store).violations).toEqual([]);
  });

  it('読めない一周の輪や頂点の引けない一周の輪が並んでいても、重なり比べを飛ばす', () => {
    const { ids, store } = build({
      c: [
        [-120, -70],
        [0, -70],
        [120, -70],
      ],
      u: square(0, -80, 5),
    });
    const coast = createTerritoryRing(rid('c'), ids.c!, undefined, POLE_SIDE.South);
    const unreadable = createShape([
      coast,
      createTerritoryRing(rid('u'), ids.u!, undefined, POLE_SIDE.South),
    ]);
    expect(validateGeometry(unreadable, store).violations).toEqual([]);
    const missing = createShape([
      coast,
      createTerritoryRing(
        rid('m'),
        [asVertexId('gone-0'), asVertexId('gone-1'), asVertexId('gone-2')],
        undefined,
        POLE_SIDE.South,
      ),
    ]);
    expect(validateGeometry(missing, store).violations).toEqual([]);
  });

  it('壊れた参照を直すとき、関係の無い入れ子はそのまま残す', () => {
    const { ids } = build({
      t: square(0, 0, 40),
      h: square(2, 2, 10),
      d: square(50, 50, 5),
      x: square(60, 60, 5),
    });
    const shape = createShape([
      createTerritoryRing(rid('t'), ids.t!),
      createHoleRing(rid('h'), ids.h!, rid('t')),
      createHoleRing(rid('d'), ids.d!, rid('absent')),
      createTerritoryRing(rid('x'), ids.x!),
    ]);
    expect(deleteRingAndReorganize(shape, rid('x')).rings).toEqual([
      createTerritoryRing(rid('t'), ids.t!),
      createHoleRing(rid('h'), ids.h!, rid('t')),
      createTerritoryRing(rid('d'), ids.d!),
    ]);
  });

  it('親のいない穴を消すと、吸収された飛び地の穴は最上位の領土になる', () => {
    const { ids } = build({ h: square(0, 0, 30), e: square(2, 2, 20), g: square(4, 4, 10) });
    const shape = createShape([
      createHoleRing(rid('h'), ids.h!, rid('absent')),
      createTerritoryRing(rid('e'), ids.e!, rid('h')),
      createHoleRing(rid('g'), ids.g!, rid('e')),
    ]);
    expect(deleteRingAndReorganize(shape, rid('h')).rings).toEqual([
      createTerritoryRing(rid('g'), ids.g!),
    ]);
  });

  it('穴の中の領土を消すと、孫の飛び地と直接の領土の子はその穴へ付け替える', () => {
    const { ids } = build({
      t: square(0, 0, 40),
      h: square(2, 2, 36),
      t2: square(4, 4, 30),
      h2: square(6, 6, 20),
      t3: square(8, 8, 10),
      t4: square(30, 30, 3),
    });
    const shape = createShape([
      createTerritoryRing(rid('t'), ids.t!),
      createHoleRing(rid('h'), ids.h!, rid('t')),
      createTerritoryRing(rid('t2'), ids.t2!, rid('h')),
      createHoleRing(rid('h2'), ids.h2!, rid('t2')),
      createTerritoryRing(rid('t3'), ids.t3!, rid('h2')),
      // 領土の直接の子である領土（壊れた入力）も同じ穴へ付け替える。
      createTerritoryRing(rid('t4'), ids.t4!, rid('t2')),
    ]);
    expect(deleteRingAndReorganize(shape, rid('t2')).rings).toEqual([
      createTerritoryRing(rid('t'), ids.t!),
      createHoleRing(rid('h'), ids.h!, rid('t')),
      createTerritoryRing(rid('t3'), ids.t3!, rid('h')),
      createTerritoryRing(rid('t4'), ids.t4!, rid('h')),
    ]);
  });
});
