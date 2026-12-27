// 生成器が自分で掛ける形の検査。アプリの読み込みの検査（データ整合性チェック）が見ない形を断る。
//
// 見るもの（歴史の錨の開始年ごとに、その年に居る地物で）:
// - 座標が同じで id が違う頂点（面どうし・線どうし）。アプリの共有頂点は id で決まるので、座標が同じだけの
//   2 点は境を動かすと裂ける。
// - T 字の継ぎ目: ある面の頂点が、別の面の辺のちょうど途中に乗っている（境の片側にしか無い頂点）。
// - 1 本の輪の自己交差・長さ 0 の辺（B323。アプリの読み込みの検査は見ない）と、同じ頂点を 2 回引く輪。
//
// 「ちょうど途中に乗る」は量子化の格子の整数の外積が 0 のときだけ（許容値を持たない。geo/long-edge.ts の
// restoreDroppedPoints と同じ考え方）。純粋。

import { FEATURE_KIND, type Feature } from '../../src/domain/feature';
import { normalizeCoordinate, unwrapRing } from '../../src/domain/geo/seam';
import { existingSliceAt } from '../../src/domain/hierarchy/existence';
import { QUANTIZE_SCALE, ringHasZeroLengthEdge, ringSelfIntersects } from '../../src/domain/geometry/index';
import type { VertexId } from '../../src/domain/ids';
import type { DomainProject } from '../../src/domain/persistence/index';
import { getCalendar } from '../../src/domain/time/calendar';
import { timePointYear, type TimePoint } from '../../src/domain/time/time-point';
import type { Vertex, VertexStore } from '../../src/domain/vertex';
import { vertexCoordKey } from '../../src/domain/vertex-weld';
import { circlingCourse, circlingRing, developedRing } from '../../src/domain/world-ring/world-ring';
import type { PoleSide } from '../../src/domain/ring';

export const TOPOLOGY_PROBLEM = {
  SameCoordinateDifferentId: 'same-coordinate-different-id',
  TJunction: 't-junction',
  SelfIntersection: 'self-intersection',
  ZeroLengthEdge: 'zero-length-edge',
  RepeatedVertex: 'repeated-vertex',
  MissingVertex: 'missing-vertex',
} as const;

export type TopologyProblemKind = (typeof TOPOLOGY_PROBLEM)[keyof typeof TOPOLOGY_PROBLEM];

export interface TopologyProblem {
  readonly kind: TopologyProblemKind;
  readonly year: number;
  readonly featureIds: readonly string[];
  readonly detail: string;
}

interface Present {
  readonly feature: Feature;
  readonly store: VertexStore;
}

const CELL = 5_000_000; // 空間の升目（格子 0.5 度）
const TURN = 360 * QUANTIZE_SCALE;
const toInt = (v: number): number => Math.round(v * QUANTIZE_SCALE);

/** 歴史の錨の開始年（年ちょうどの錨だけ。見本の生成器は年ちょうどの錨しか作らない）。 */
function anchorYears(project: DomainProject): number[] {
  const years = new Set<number>();
  for (const h of project.histories) for (const e of h.series.entries) years.add(e.start.year);
  return [...years].sort((a, b) => a - b);
}

/** その年に存在する地物（アプリの年の断面と同じ読み取り。`src/domain/hierarchy/existence.ts`）。 */
function presentAt(project: DomainProject, at: TimePoint): Present[] {
  const calendar = getCalendar(project.settings.calendarId);
  const out: Present[] = [];
  for (const e of existingSliceAt(project.histories, at, calendar).entries) {
    for (const f of e.features) if (f.id === e.ownerId) out.push({ feature: f, store: e.vertices });
  }
  return out;
}

/** プロジェクトの形を検査し、見つけた問題を全部返す（空なら通る）。 */
export function checkSampleTopology(project: DomainProject): TopologyProblem[] {
  const problems: TopologyProblem[] = [];
  for (const year of anchorYears(project)) {
    const present = presentAt(project, timePointYear(year));
    problems.push(...checkSlice(present, year));
  }
  return problems;
}

function checkSlice(present: readonly Present[], year: number): TopologyProblem[] {
  const problems: TopologyProblem[] = [];
  const push = (kind: TopologyProblemKind, featureIds: readonly string[], detail: string) =>
    problems.push({ kind, year, featureIds, detail });

  // 面どうし・線どうしで、座標の鍵 → 頂点 id
  const idsByKey = { area: new Map<string, Map<VertexId, string>>(), line: new Map<string, Map<VertexId, string>>() };
  // 面の輪（連続の枠、格子の整数）
  interface Edge {
    readonly fid: string;
    readonly ax: number;
    readonly ay: number;
    readonly bx: number;
    readonly by: number;
  }
  const edges: Edge[] = [];
  const areaPoints: { fid: string; id: VertexId; x: number; y: number }[] = [];

  for (const { feature, store } of present) {
    const fid = feature.id as string;
    const lists: { ids: readonly VertexId[]; closed: boolean; circlingSide?: PoleSide | undefined }[] =
      feature.kind === FEATURE_KIND.Leaf
        ? feature.shape.rings.map((r) => ({ ids: r.vertexIds, closed: true, circlingSide: r.circlingSide }))
        : feature.kind === FEATURE_KIND.Line
          ? [{ ids: feature.vertexIds, closed: false }]
          : [];
    const group = feature.kind === FEATURE_KIND.Leaf ? idsByKey.area : idsByKey.line;
    for (const { ids, closed, circlingSide } of lists) {
      if (new Set(ids).size !== ids.length) push(TOPOLOGY_PROBLEM.RepeatedVertex, [fid], '同じ頂点を 2 回引く');
      const verts: Vertex[] = [];
      for (const id of ids) {
        const v = store.byId.get(id);
        if (v === undefined) {
          push(TOPOLOGY_PROBLEM.MissingVertex, [fid], `頂点 ${id} の体が無い`);
          continue;
        }
        verts.push(v);
        const key = vertexCoordKey(v.coordinate);
        let m = group.get(key);
        if (m === undefined) group.set(key, (m = new Map()));
        m.set(v.id, fid);
      }
      if (!closed || verts.length !== ids.length) continue;
      const points = verts.map((v) => v.coordinate);
      // 世界を一周する輪は、極までふさいだ四角形で交差を判定し、辺は海岸線の道のみを対象にする（極と地図の端には
      // 辺が無い）。
      const circling = circlingSide === undefined ? undefined : circlingRing(points, circlingSide);
      const ring = circling === undefined ? unwrapRing(points) : developedRing(circling);
      if (ringHasZeroLengthEdge(ring)) push(TOPOLOGY_PROBLEM.ZeroLengthEdge, [fid], '長さ 0 の辺');
      if (ringSelfIntersects(ring)) push(TOPOLOGY_PROBLEM.SelfIntersection, [fid], '自分と交わる輪');
      const path = circling === undefined ? [...ring, ring[0]!] : (circlingCourse(circling) ?? []);
      path.slice(1).forEach((b, i) => {
        const a = path[i]!;
        edges.push({ fid, ax: toInt(a.lon), ay: toInt(a.lat), bx: toInt(b.lon), by: toInt(b.lat) });
      });
      for (const v of verts) {
        const n = normalizeCoordinate(v.coordinate);
        areaPoints.push({ fid, id: v.id, x: toInt(n.lon), y: toInt(n.lat) });
      }
    }
  }

  for (const [label, group] of [['面', idsByKey.area], ['線', idsByKey.line]] as const) {
    for (const [key, m] of group) {
      if (m.size > 1) {
        push(TOPOLOGY_PROBLEM.SameCoordinateDifferentId, [...new Set(m.values())], `${label}: 座標 ${key} に頂点 ${[...m.keys()].join('・')}`);
      }
    }
  }

  // T 字の継ぎ目。辺を升目に入れ、頂点を経度 ±360 も含めて引く。
  const grid = new Map<string, number[]>();
  edges.forEach((e, i) => {
    const shift = Math.floor((Math.min(e.ax, e.bx) + TURN / 2) / TURN) * TURN;
    const x0 = Math.floor((Math.min(e.ax, e.bx) - shift) / CELL);
    const x1 = Math.floor((Math.max(e.ax, e.bx) - shift) / CELL);
    const y0 = Math.floor(Math.min(e.ay, e.by) / CELL);
    const y1 = Math.floor(Math.max(e.ay, e.by) / CELL);
    for (let cx = x0; cx <= x1; cx += 1)
      for (let cy = y0; cy <= y1; cy += 1) {
        const k = `${cx},${cy}`;
        const l = grid.get(k);
        if (l === undefined) grid.set(k, [i]);
        else l.push(i);
      }
  });
  const reported = new Set<string>();
  for (const p of areaPoints) {
    for (const turn of [0, TURN, -TURN]) {
      const k = `${Math.floor((p.x + turn) / CELL)},${Math.floor(p.y / CELL)}`;
      for (const i of grid.get(k) ?? []) {
        const e = edges[i]!;
        if (e.fid === p.fid) continue;
        const shift = Math.floor((Math.min(e.ax, e.bx) + TURN / 2) / TURN) * TURN;
        const px = p.x + turn + shift;
        if (!onSegmentInterior(px, p.y, e)) continue;
        const tag = `${p.id}|${e.fid}`;
        if (reported.has(tag)) continue;
        reported.add(tag);
        push(TOPOLOGY_PROBLEM.TJunction, [p.fid, e.fid], `面 ${p.fid} の頂点 ${p.id} が面 ${e.fid} の辺の途中に乗る`);
      }
    }
  }
  return problems;
}

/** 点 (px, py) が辺の端を除く途中にちょうど乗るか（格子の整数の外積で判定）。 */
function onSegmentInterior(px: number, py: number, e: { ax: number; ay: number; bx: number; by: number }): boolean {
  if (px < Math.min(e.ax, e.bx) || px > Math.max(e.ax, e.bx) || py < Math.min(e.ay, e.by) || py > Math.max(e.ay, e.by)) return false;
  if ((px === e.ax && py === e.ay) || (px === e.bx && py === e.by)) return false;
  const cross = BigInt(e.bx - e.ax) * BigInt(py - e.ay) - BigInt(e.by - e.ay) * BigInt(px - e.ax);
  return cross === 0n;
}
