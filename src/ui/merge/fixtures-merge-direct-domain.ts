// 単体の部品: 集約地物を含む合体（結合）の性質テスト（`merge-result-direct-domain.property.test.tsx`）が使う、乱数の種から決まる世界。
//
// 10 度角のますを 7 列 × 3 行に並べ、国 A（左の 3 列）・国 B（次の 3 列）・隣の末端地物 N（右端の列）に分ける。A と B は、100 年ごとの
// 区切りのどこかで姿を変える: 州（ます 1 つずつ）と直轄領（残り。無いこともある）を持つ集約地物・1 枚の面（末端地物）・居ない。
// 手放したますで飛び地・穴ができ、直轄領は途中で番号や中身（利用者の付けた名前・作業メモ）が替わることがある。左端の経度が 150 度の
// 世界は、日付変更線をまたぐ。`split` の世界では、B が A・N と同じ点に別々の番号の角を持つ。

import { withName } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { aggregate, fid, leafTile } from '../../domain/deletion/fixtures';
import { withLeafShape, withParentId, type Feature, type LeafFeature } from '../../domain/feature';
import { asRingId, asVertexId, type VertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../../domain/ring';
import { createVertex, type Vertex } from '../../domain/vertex';
import { hist, project, type Drawn, type Record1 } from './fixtures-merge-result-series';

const ROWS = 3;
export const TILE_AREA = 100;
const BREAKS = [0, 100, 200, 300, 400, 500, 600] as const;

/** 国の、ある区間の姿。 */
interface Phase {
  readonly from: number;
  readonly kind: 'aggregate' | 'leaf' | 'absent';
  /** 自分の土地（末端地物ならその面、集約地物なら直轄領）のます。 */
  readonly own: readonly number[];
  readonly states: readonly number[];
  readonly directDomainId: string;
}

export interface DirectDomainWorld {
  readonly root: DomainProject;
  readonly at: number;
  readonly targets: readonly string[];
  /** その年の、国 A・B の姿（合体の前の記録）。 */
  readonly phaseAt: (country: 'A' | 'B', year: number) => Phase;
  /** 国の、`at` から途切れずに続く間の終わり（無ければ Infinity）。 */
  readonly runEnd: (country: 'A' | 'B') => number;
  readonly years: readonly number[];
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Point = readonly [number, number];

/** ますの集まりの輪郭（外周は反時計回り、穴は時計回り。ますの角は全部残す）。角 1 点だけで接する集まりは undefined。 */
function outlineOf(tiles: readonly number[]): readonly (readonly Point[])[] | undefined {
  const next = new Map<string, Point>();
  const edges = new Map<string, readonly [Point, Point]>();
  const key = ([x, y]: Point): string => `${String(x)},${String(y)}`;
  for (const tile of tiles) {
    const x = Math.floor(tile / ROWS);
    const y = tile % ROWS;
    const corners: Point[] = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
    corners.forEach((from, i) => {
      const to = corners[(i + 1) % 4]!;
      if (!edges.delete(`${key(to)}>${key(from)}`)) edges.set(`${key(from)}>${key(to)}`, [from, to]);
    });
  }
  for (const [from, to] of edges.values()) {
    if (next.has(key(from))) return undefined;
    next.set(key(from), to);
  }
  const rings: Point[][] = [];
  while (next.size > 0) {
    const ring: Point[] = [];
    let at = [...next.values()][0]!;
    for (let to = next.get(key(at)); to !== undefined; to = next.get(key(at))) {
      next.delete(key(at));
      ring.push(at);
      at = to;
    }
    rings.push(ring);
  }
  return rings;
}

const signedArea = (ring: readonly Point[]): number =>
  ring.reduce((sum, [x, y], i) => {
    const [nx, ny] = ring[(i + 1) % ring.length]!;
    return sum + (x * ny - nx * y) / 2;
  }, 0);

function contains(ring: readonly Point[], [px, py]: Point): boolean {
  let inside = false;
  ring.forEach(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length]!;
    if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
  });
  return inside;
}

/** 種から世界を 1 つ作る（合体する年に A が集約地物でなければ undefined）。 */
export function directDomainWorld(seed: number): DirectDomainWorld | undefined {
  const r = rng(seed);
  const chance = (p: number): boolean => r() < p;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(r() * items.length)]!;
  const west = pick([0, 150]);
  const split = chance(0.25);
  const drawn = (id: string, tiles: readonly number[], prefix: string): Drawn => {
    const outline = outlineOf(tiles)!;
    const bodies = new Map<VertexId, Vertex>();
    const idsOf = (ring: readonly Point[]): VertexId[] =>
      ring.map(([x, y]) => {
        const lon = west + x * 10;
        const vertex = createVertex(asVertexId(`${prefix}p${String(x)}_${String(y)}`), createCoordinate(lon > 180 ? lon - 360 : lon, y * 10));
        bodies.set(vertex.id, vertex);
        return vertex.id;
      });
    const territories = outline.filter((ring) => signedArea(ring) > 0);
    const rings: Ring[] = territories.map((ring, i) => createTerritoryRing(asRingId(`r-${id}-${String(i)}`), idsOf(ring)));
    outline
      .filter((ring) => signedArea(ring) < 0)
      .forEach((ring, i) => {
        // 穴の中のます 1 つの真ん中を含む外周が、親の輪。
        const [x, y] = ring.reduce((low, p) => (p[0] < low[0] || (p[0] === low[0] && p[1] < low[1]) ? p : low));
        const parent = territories.findIndex((outer) => contains(outer, [x + 0.5, y + 0.5]));
        rings.push(createHoleRing(asRingId(`h-${id}-${String(i)}`), idsOf(ring), asRingId(`r-${id}-${String(parent)}`)));
      });
    const base = leafTile(id, 0, 0, 1, 1).feature as LeafFeature;
    return { feature: withLeafShape(base, createShape(rings)), vertices: [...bodies.values()] };
  };

  const simple = (tiles: readonly number[]): boolean => outlineOf(tiles) !== undefined;
  const phasesOf = (country: 'A' | 'B'): readonly Phase[] => {
    const all = Array.from({ length: 3 * ROWS }, (_, i) => i + (country === 'A' ? 0 : 3 * ROWS));
    const phases: Phase[] = [];
    for (const from of BREAKS) {
      if (from > 0 && chance(0.55)) continue;
      const roll = r();
      const kind = from === 0 ? 'aggregate' : roll < 0.55 ? 'aggregate' : roll < 0.85 ? 'leaf' : 'absent';
      for (;;) {
        const land = all.filter(() => !chance(0.12));
        const states = kind === 'aggregate' ? (chance(0.12) ? land : land.filter(() => chance(0.3))) : [];
        const own = kind === 'absent' ? [] : land.filter((t) => !states.includes(t));
        if (kind === 'aggregate' && states.length === 0) continue;
        if (kind === 'leaf' && own.length === 0) continue;
        if (!simple(own)) continue;
        phases.push({ from, kind, own, states, directDomainId: `${country}${chance(0.15) ? 'e' : 'd'}` });
        break;
      }
    }
    return phases;
  };
  const phases = { A: phasesOf('A'), B: phasesOf('B') };

  const records = new Map<string, Record1[]>();
  const write = (id: string, from: number, end: number | undefined, value: Drawn): void => {
    const list = records.get(id) ?? [];
    list.push(end === undefined ? [from, value] : [from, value, end]);
    records.set(id, list);
  };
  for (const country of ['A', 'B'] as const) {
    const prefix = split && country === 'B' ? 'b' : '';
    phases[country].forEach((phase, i) => {
      const end = phases[country][i + 1]?.from;
      const { from, kind, own, states, directDomainId } = phase;
      if (kind === 'absent') return;
      const name = `${country}${String(from)}`;
      const named = <F extends Feature>(feature: F, to: string): F => ({ ...feature, attributes: withName(feature.attributes, to) });
      if (kind === 'leaf') {
        const land = drawn(country, own, prefix);
        write(country, from, end, { ...land, feature: named(land.feature, name) });
        return;
      }
      const under = (feature: Feature): Feature => withParentId(feature, fid(country));
      for (const tile of states) {
        const state = drawn(`${country}s${String(tile)}`, [tile], prefix);
        write(`${country}s${String(tile)}`, from, end, { ...state, feature: under(state.feature) });
      }
      if (own.length > 0) {
        const land = drawn(directDomainId, own, prefix);
        const byUser = chance(0.3);
        const feature = {
          ...(named(under(land.feature), byUser ? `${name} の王領` : `${name} 直轄領`) as LeafFeature),
          directDomain: true as const,
          ...(byUser ? { directDomainNamedByUser: true as const } : {}),
          ...(chance(0.2) ? { detailDocument: `${name} のメモ` } : {}),
        };
        write(directDomainId, from, end, { ...land, feature });
      }
      const children = [...states.map((t) => `${country}s${String(t)}`), ...(own.length > 0 ? [directDomainId] : [])];
      write(country, from, end, { feature: named(aggregate(country, children), name), vertices: [] });
    });
  }
  write('N', 0, undefined, drawn('N', [18, 19, 20], ''));

  const at = pick([0, 50, 100, 150, 200]);
  const phaseAt = (country: 'A' | 'B', year: number): Phase => phases[country].filter((p) => p.from <= year).at(-1)!;
  if (phaseAt('A', at).kind !== 'aggregate' || phaseAt('B', at).kind === 'absent') return undefined;
  return {
    root: project([...records].map(([id, list]) => hist(id, list))),
    at,
    targets: ['A', 'B', ...(chance(0.15) ? ['N'] : [])],
    phaseAt,
    runEnd: (country) => phases[country].find((p) => p.from > at && p.kind === 'absent')?.from ?? Number.POSITIVE_INFINITY,
    years: [...BREAKS, at, 50, 1000],
  };
}
