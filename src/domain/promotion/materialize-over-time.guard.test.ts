// 集約地物 ＋ 直轄領への作り替えが、土地の増減を断ること（B641）。
//
// 作り替えの前と後の土地は、座標の目盛りへの丸めの分だけ違ってよい。許すのは丸めでできる細片だけで、面積の割合では
// ない。直轄領の組み立て（`promote.ts` の `buildDirectDomainForLeaf`）をわざと壊し、小さな土地が消える・増えるだけでも
// 断ることを確かめる。

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import type { DirectDomainForLeafResult } from './promote';

type Domain = Extract<DirectDomainForLeafResult, { kind: 'domain' }>;
const damage = vi.hoisted(() => ({ apply: undefined as ((built: never) => unknown) | undefined }));

vi.mock('./promote', async (importOriginal) => {
  const original = await importOriginal<typeof import('./promote')>();
  return {
    ...original,
    buildDirectDomainForLeaf: (...args: Parameters<typeof original.buildDirectDomainForLeaf>) => {
      const built = original.buildDirectDomainForLeaf(...args);
      return damage.apply === undefined || built.kind !== 'domain' ? built : damage.apply(built as never);
    },
  };
});

const { tryMaterializeDirectDomainOverTime } = await import('./materialize-over-time');

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const A = asFeatureId('A');
const CELL = 1e-7;

type Points = readonly (readonly [lon: number, lat: number])[];

/** 領土リングが 1 つ以上の面の歴史。 */
function area(id: string, rings: readonly Points[], parentId?: FeatureId): FeatureHistory {
  const vertices: Vertex[] = [];
  const territory = rings.map((points, r) => {
    const own = points.map(([lon, lat], i) => createVertex(asVertexId(`${id}${String(r)}-${String(i)}`), { lon, lat }));
    vertices.push(...own);
    return createTerritoryRing(asRingId(`r-${id}${String(r)}`), own.map((v) => v.id));
  });
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    COLOR,
    createShape(territory),
    parentId === undefined ? {} : { parentId },
  );
  const anchor = createAnchor(asAnchorId(`a-${id}`), { features: [feature], vertices: createVertexStore(vertices) });
  return { featureId: asFeatureId(id), series: { entries: [createAnchorEntry(anchor, Y(1700), null)] } };
}
const small = (lon: number, lat: number, size: number): Points =>
  [[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size]];

/** 国 A（10〜20・6〜8 と、離れた 20 目盛り四方の島）と、境をまたぐ州 Z を作り替える。 */
function outcome(apply?: (built: Domain) => Domain): string {
  damage.apply = apply as typeof damage.apply;
  const histories = [
    area('A', [[[10, 6], [20, 6], [20, 8], [10, 8]], small(30, 6, 20 * CELL)]),
    area('Z', [[[13, 5], [17, 5], [20, 8]]], A),
  ];
  const result = tryMaterializeDirectDomainOverTime({ histories }, A, CAL);
  return result.kind === 'failed' ? result.failure.stage : result.kind;
}

/** 直轄領の、国の南西の角 (10, 6) を (dLon, dLat) だけ動かす。 */
const moveCorner = (dLon: number, dLat: number) => (built: Domain): Domain => ({
  ...built,
  newVertices: built.newVertices.map((v) =>
    v.coordinate.lon === 10 && v.coordinate.lat === 6 ? createVertex(v.id, { lon: 10 + dLon, lat: 6 + dLat }) : v,
  ),
});
const withRings = (built: Domain, rings: Domain['directDomain']['shape']['rings'], added: readonly Vertex[] = []): Domain => ({
  ...built,
  directDomain: { ...built.directDomain, shape: { ...built.directDomain.shape, rings } },
  newVertices: [...built.newVertices, ...added],
});

describe('土地が変わる作り替えを断る', () => {
  afterEach(() => {
    damage.apply = undefined;
  });

  it('壊さなければ作り替える', () => {
    expect(outcome()).toBe('materialized');
  });

  it('20 目盛り四方（約 4e-12 平方度）の島が消えるだけでも断る', () => {
    expect(
      outcome((built) => {
        const at = new Map(built.newVertices.map((v) => [v.id, v.coordinate.lon]));
        const rings = built.directDomain.shape.rings.filter((r) => at.get(r.vertexIds[0]!)! < 25);
        expect(rings.length).toBe(built.directDomain.shape.rings.length - 1);
        return withRings(built, rings);
      }),
    ).toBe('area-mismatch');
  });

  it('20 目盛り四方の島が増えるだけでも断る', () => {
    expect(
      outcome((built) => {
        const added = small(40, 6, 20 * CELL).map(([lon, lat], i) => createVertex(asVertexId(`extra${String(i)}`), { lon, lat }));
        return withRings(built, [...built.directDomain.shape.rings, createTerritoryRing(asRingId('r-extra'), added.map((v) => v.id))], added);
      }),
    ).toBe('area-mismatch');
  });

  it.each([[1], [-1]])('角の 1 目盛りのずれは丸めの違いとして通す（%d）', (sign) => {
    expect(outcome(moveCorner(sign * CELL, sign * CELL))).toBe('materialized');
  });

  it.each([10, -10, 100, -100, 10_000])('角が %d 目盛りずれたら断る', (cells) => {
    expect(outcome(moveCorner(cells * CELL, cells * CELL))).toBe('area-mismatch');
  });
});
