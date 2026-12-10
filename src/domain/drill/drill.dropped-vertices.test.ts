// 穴あけの差し引きが消した一直線上の頂点を、穴をあけた元の地物の外周へ戻す（B280）。
//
// 元の地物 T の北の辺の途中に、北の 2 つの面と共有する角 m=(20,20) がある。穴あけの差し引きは外周に
// 触れないのに、集合演算が一直線上の m を消す。消えたままだと北の 2 つの面だけが m を引く T 字になり、
// 後で m を動かすと T が付いて来ず隙間ができる。長い辺の有無によらず元の頂点を戻すので、T の外周は
// 穴あけの前と同じ頂点を同じ id で引く。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { RING_KIND, createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';
import { DRILL_STATUS, drillRegion } from './drill';
import { COLOR, freshIdPorts } from './fixtures';

const T_IDS = ['t0', 't1', 't2', 'm', 't3'];
const T_VERTICES = [
  createVertex(asVertexId('t0'), createCoordinate(0, 0)),
  createVertex(asVertexId('t1'), createCoordinate(40, 0)),
  createVertex(asVertexId('t2'), createCoordinate(40, 20)),
  createVertex(asVertexId('m'), createCoordinate(20, 20)),
  createVertex(asVertexId('t3'), createCoordinate(0, 20)),
];
const T = createLeafFeature(
  asFeatureId('T'),
  createBasicAttributes('T', 0, 3000),
  COLOR,
  createShape([createTerritoryRing(asRingId('T-r'), T_IDS.map((x) => asVertexId(x)))]),
);

describe('穴あけ — 差し引きが消した一直線上の頂点を元の地物へ戻す（B280）', () => {
  it('外周の一直線上の共有頂点を、穴をあけた後も元の id のまま同じ順で引く（長い辺が無くても戻す）', () => {
    const res = drillRegion({
      target: T,
      store: createVertexStore(T_VERTICES),
      region: [createCoordinate(10, 5), createCoordinate(30, 5), createCoordinate(30, 10), createCoordinate(10, 10)],
      editBaseTime: timePointYear(2000),
      newProperties: { attributes: createBasicAttributes('新', 2000, 3000), color: createColorInfo(true, '#abc', '#0f0', '#000') },
      ids: freshIdPorts(),
    });
    expect(res.status).toBe(DRILL_STATUS.Drilled);
    if (res.status !== DRILL_STATUS.Drilled) return;
    const outer = res.proposal.holedShape.rings.find((r) => r.kind === RING_KIND.Territory)!;
    // 輪の始点は集合演算が決めるので、回して比べる。
    const ids = outer.vertexIds.map(String);
    const start = ids.indexOf('t0');
    expect([...ids.slice(start), ...ids.slice(0, start)]).toEqual(T_IDS);
  });
});
