// 世界を一周する海岸線の外側の海の削除（FR-24、技術方針 §6.27）を、乱数で作った形で確かめる。海岸線・湖・飛び地・
// 反対の極の側の海を混ぜ、確定した土地の広さを、残るはずの湖と海の広さから算出した値と比べる。
import { describe, expect, it } from 'vitest';

import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { withLeafShape } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createHoleRing, createShape, createTerritoryRing, RING_KIND, type Ring } from '../domain/ring';
import { deleteOuterSea, RING_DELETE_OUTCOME, snapshotForLeaf } from '../domain/ring-edit/index';
import { worldAreaDeg2 } from '../domain/world-ring/world-ring';
import { createLiveShapeEditBinding } from './consistency-binding';
import { issues, leafOf, preSave, project, reopen, verts, Y } from './fixtures-vanish-shape';
import { landAt, N, oneYear, S, type LonLat, type RingSpec } from './fixtures-world-circling';
import { verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

const WORLD = 360 * 180;
import { quantizeScalar } from '../domain/geometry/quantize';

function randomOf(seed: number): (count: number) => number {
  let state = seed;
  return (count) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * count);
  };
}

/** `lat` から上下に 4 度まで揺れる、世界を一周する線。`below` は、線から南極までの広さ。 */
function coast(pick: (count: number) => number, lat: number): { readonly at: LonLat[]; readonly below: number } {
  const step = 360 / (3 + pick(9));
  const shift = pick(300) / 10 - 180;
  const at = Array.from({ length: Math.round(360 / step) }, (_, i): LonLat => [shift + i * step, lat + pick(9) - 4]);
  const below = at.reduce((sum, p, i) => sum + ((p[1] + at[(i + 1) % at.length]![1]) / 2 + 90) * step, 0);
  return { at: at.map(([lon, y]) => [quantizeScalar(((lon + 540) % 360) - 180), y]), below };
}
/** 経度 `west` から 20 度の幅の四角。`inset` だけ内側へ縮める。 */
const tile = (west: number, south: number, inset = 0): RingSpec =>
  ({ at: [[west + inset, south + inset], [west + 20 - inset, south + inset], [west + 20 - inset, south + 10 - inset], [west + inset, south + 10 - inset]] });
const tileArea = (inset: number): number => (20 - inset * 2) * (10 - inset * 2);

interface Made {
  readonly rings: readonly Ring[];
  readonly at: ReadonlyMap<string, LonLat>;
  /** 外側の海を削除した後も残る、湖と海の広さ。 */
  readonly water: number;
}
function randomNation(pick: (count: number) => number): Made {
  const at = new Map<string, LonLat>();
  const rings: Ring[] = [];
  const add = (kind: Ring['kind'], spec: RingSpec, parent?: Ring): Ring => {
    const ids = spec.at.map((p) => {
      const id = `v${String(at.size)}`;
      at.set(id, p);
      return asVertexId(id);
    });
    const id = asRingId(`r${String(rings.length)}`);
    const ring = kind === RING_KIND.Hole ? createHoleRing(id, ids, parent!.id, spec.side) : createTerritoryRing(id, ids, parent?.id, spec.side);
    rings.push(ring);
    return ring;
  };
  let water = 0;
  /** 南緯 90 度から数えた段 `south` に、湖か、湖のある飛び地を置く。 */
  const tiles = (south: number, parent: Ring | null): void => {
    for (let west = -170; west < 160; west += 30 + pick(60)) {
      if (parent !== null) {
        const lake = add(RING_KIND.Hole, tile(west, south), parent);
        water += tileArea(0);
        if (pick(2) === 0) {
          add(RING_KIND.Territory, tile(west, south, 2), lake);
          water -= tileArea(2);
        }
      } else {
        const island = add(RING_KIND.Territory, tile(west, south));
        if (pick(2) === 0) {
          add(RING_KIND.Hole, tile(west, south, 3), island);
          water += tileArea(3);
        }
      }
    }
  };
  // 北から: 北の海（穴）・北の土地・間の海・南の土地・南の海（穴）。北か南の土地が無ければ、間の海は極まで続く。
  const which = pick(3);
  if (which !== 1) {
    const outer = add(RING_KIND.Territory, { at: coast(pick, 25).at, side: N });
    tiles(35, outer);
    if (pick(2) === 0) {
      const sea = coast(pick, 75);
      add(RING_KIND.Hole, { at: sea.at, side: N }, outer);
      water += WORLD - sea.below;
    }
  }
  if (which !== 0) {
    const outer = add(RING_KIND.Territory, { at: coast(pick, -25).at, side: S });
    tiles(-45, outer);
    if (pick(2) === 0) {
      const sea = coast(pick, -75);
      add(RING_KIND.Hole, { at: sea.at, side: S }, outer);
      water += sea.below;
    }
  }
  if (pick(2) === 0) tiles(-5, null);
  return { rings, at, water };
}

describe('外側の海の削除', () => {
  it('削除した海の広さだけ土地が広がり、湖とほかの海は残る', () => {
    const pick = randomOf(7);
    for (let i = 0; i < 300; i += 1) {
      const { rings, at, water } = randomNation(pick);
      const note = `${String(i)} ${JSON.stringify([rings, [...at]])}`;
      const feature = withLeafShape(leafOf('A', []), createShape(rings));
      const before = project([oneYear({ feature, vertices: verts([...at].map(([id, [lon, lat]]) => [id, lon, lat] as const)) })]);
      expect(issues(before), note).toEqual([]);

      const outcome = deleteOuterSea(feature, verticesAt(before, Y(1000)), () => asRingId('new'));
      if (outcome.kind !== RING_DELETE_OUTCOME.FeatureSurvives) throw new Error(`${note}: ${outcome.kind}`);
      const result = createLiveShapeEditBinding({ getRoot: () => before }, UI_COMMAND_LABEL.RingDelete)
        .startProcess(createEditProposal(asFeatureId('A'), Y(1000), snapshotForLeaf(outcome.feature, [])));
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(`${note}: ${result.status}`);
      const after = result.state;
      expect(worldAreaDeg2(landAt(after, 'A')!), note).toBeCloseTo(WORLD - water, 3);
      expect(issues(after), note).toEqual([]);
      expect(preSave(reopen(after)), note).toEqual([]);
      expect(landAt(reopen(after), 'A'), note).toEqual(landAt(after, 'A'));
    }
  });
});
