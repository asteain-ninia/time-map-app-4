// B434 / FR-55: より古い年の形状を検査する。共有境界を保つために後の分割などで追加された点だけは、
// データの完全一致を求める代わりに、格子の丸め誤差の範囲で同じ辺を細分化したものだと確認する。錨・
// 属性・既存の頂点や輪の削除・移動、および共有しない追加は認めない。録画後の検査専用。
import { endTime, resolveAt } from '../../src/domain/anchor-series';
import type { WorldCoordinate } from '../../src/domain/coordinate';
import { FEATURE_KIND, isDirectDomainLeaf, type Feature } from '../../src/domain/feature';
import { unwrapRing } from '../../src/domain/geo/seam';
import { isOnQuantizeGrid, toCell } from '../../src/domain/geometry/quantize';
import { resolveLeafShape } from '../../src/domain/hierarchy/resolve-shape';
import type { FeatureId, VertexId } from '../../src/domain/ids';
import { featuresEqual, type DomainProject } from '../../src/domain/persistence/serialize';
import { sameLandAcrossSeam } from '../../src/domain/promotion/subtract-across-seam';
import type { Ring } from '../../src/domain/ring';
import { getCalendar } from '../../src/domain/time/calendar';
import { compare } from '../../src/domain/time/normalized';
import { timePointYear, type TimePoint } from '../../src/domain/time/time-point';
import type { VertexStore } from '../../src/domain/vertex';
import { featuresAt, verticesAt } from '../../src/ui/live-lookup';

interface SharedAddition {
  readonly edge: string;
  readonly owners: Set<FeatureId>;
}
const sameList = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const edgeKey = (a: VertexId, b: VertexId): string => JSON.stringify([a, b].sort());

/** 点が元の辺の内側にあり、順序どおりか。格子上での垂直距離は半対角線以下に限る。 */
function additionsOnEdge(
  a: WorldCoordinate,
  b: WorldCoordinate,
  middle: readonly WorldCoordinate[],
): boolean {
  const cell = (p: WorldCoordinate) => [BigInt(toCell(p.lon)), BigInt(toCell(p.lat))] as const;
  const [ax, ay] = cell(a);
  const [bx, by] = cell(b);
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0n || Math.abs(b.lon - a.lon) >= 180) return false;
  let previous = 0n;
  return middle.every((point) => {
    const [px, py] = cell(point);
    const x = px - ax;
    const y = py - ay;
    const along = x * dx + y * dy;
    const cross = x * dy - y * dx;
    // (距離/格子幅)^2 = cross^2/len2。丸めの半対角線 (√2 / 2) を越えない。
    if (along <= previous || along >= len2 || 2n * cross * cross > len2) return false;
    previous = along;
    return true;
  });
}

function compareRing(
  owner: FeatureId,
  old: Ring,
  next: Ring,
  original: VertexStore,
  saved: VertexStore,
  additions: Map<VertexId, SharedAddition>,
): string | null {
  if (old.id !== next.id || old.kind !== next.kind || old.parentRingId !== next.parentRingId) {
    return `${owner}: 輪の識別・入れ子が変わった`;
  }
  if (sameList(old.vertexIds, next.vertexIds)) return null;
  const oldIds = new Set(old.vertexIds);
  if (
    oldIds.size !== old.vertexIds.length ||
    next.vertexIds[0] !== old.vertexIds[0] ||
    !sameList(next.vertexIds.filter((id) => oldIds.has(id)), old.vertexIds) ||
    new Set(next.vertexIds).size !== next.vertexIds.length
  ) return `${owner}: 既存頂点の順序・個数が変わった`;

  const oldCoords = old.vertexIds.map((id) => original.byId.get(id)?.coordinate);
  const newCoords = next.vertexIds.map((id) => saved.byId.get(id)?.coordinate);
  const onGrid = (p: WorldCoordinate | undefined): p is WorldCoordinate =>
    p !== undefined && isOnQuantizeGrid(p);
  if (!oldCoords.every(onGrid) || !newCoords.every(onGrid)) {
    return `${owner}: 細分の格子座標を確認できない`;
  }
  const a = unwrapRing(oldCoords);
  const b = unwrapRing(newCoords);
  let cursor = 0;
  for (let j = 0; j < old.vertexIds.length; j++) {
    if (next.vertexIds[cursor] !== old.vertexIds[j]) return `${owner}: 元の辺が見つからない`;
    const current = cursor++;
    while (cursor < next.vertexIds.length && !oldIds.has(next.vertexIds[cursor]!)) cursor++;
    if (cursor === current + 1) continue;
    const end = (j + 1) % old.vertexIds.length;
    const p = a[j]!;
    const q = a[end]!;
    // 同じ始点・同じ終点で、同じ連続経度の枝にあることも確認する。
    if (
      toCell(b[current]!.lon) !== toCell(p.lon) ||
      (cursor < b.length && toCell(b[cursor]!.lon) !== toCell(q.lon)) ||
      !additionsOnEdge(p, q, b.slice(current + 1, cursor))
    ) return `${owner}: 新しい頂点が元の辺の丸め幅内に順に並ばない`;

    const key = edgeKey(old.vertexIds[j]!, old.vertexIds[end]!);
    for (let k = current + 1; k < cursor; k++) {
      const id = next.vertexIds[k]!;
      if (original.byId.has(id)) return `${owner}: 昔からある別の頂点を付け足した`;
      const seen = additions.get(id);
      if (seen !== undefined && seen.edge !== key) return `${owner}: 共有点 ${id} が別の元の辺に入った`;
      if (seen === undefined) additions.set(id, { edge: key, owners: new Set([owner]) });
      else seen.owners.add(owner);
    }
  }
  return cursor === next.vertexIds.length ? null : `${owner}: 余分な頂点が残った`;
}

/** 旧年以前の錨は増減させない。次の年の錨のために後の終わりを打つのは許す。 */
function historicalAnchors(root: DomainProject, at: TimePoint): string {
  const cal = getCalendar(root.settings.calendarId);
  const rows = root.histories.flatMap((h) => {
    const entries = h.series.entries.filter((e) => compare(e.start, at, cal) <= 0).map((e) => ({
      id: e.anchor.id,
      start: e.start,
      end: e.end !== null && compare(e.end, at, cal) <= 0 ? endTime(e.end) : null,
    }));
    return entries.length === 0 ? [] : [{ owner: h.featureId, entries }];
  }).sort((a, b) => String(a.owner).localeCompare(String(b.owner)));
  return JSON.stringify(rows);
}

/** 録画前後でより古い年の一致が崩れた理由。空なら、その年の全差分が共有境界の自動細分化で説明できる。 */
export function historicalShapeProblems(before: DomainProject, after: DomainProject, when: number | TimePoint): string[] {
  const t = typeof when === 'number' ? timePointYear(when) : when;
  const old = featuresAt(before, t);
  const now = featuresAt(after, t);
  const original = verticesAt(before, t);
  const saved = verticesAt(after, t);
  if (historicalAnchors(before, t) !== historicalAnchors(after, t)) return ['古い年の錨が変わった'];
  const oldIds = old.map((f) => f.id).sort();
  const newIds = now.map((f) => f.id).sort();
  if (!sameList(oldIds, newIds) || new Set(oldIds).size !== oldIds.length) return ['古い年の地物の集合が変わった'];
  for (const [id, v] of original.byId) {
    const next = saved.byId.get(id);
    if (next === undefined || next.coordinate.lon !== v.coordinate.lon || next.coordinate.lat !== v.coordinate.lat) {
      return [`古い頂点 ${id} が移動・消滅した`];
    }
  }
  // verticesAt は系列の後勝ちなので、古い共有点の片側だけが変わる食い違いも拾う。
  const afterHistories = new Map(after.histories.map((h) => [h.featureId, h]));
  const calendar = getCalendar(before.settings.calendarId);
  const localBodies = new Map<FeatureId, {
    before: VertexStore; after: VertexStore; beforeFeature: Feature | undefined; afterFeature: Feature | undefined;
  }>();
  for (const h of before.histories) {
    const entry = resolveAt(h.series, t, calendar);
    if (entry.kind !== 'present') continue;
    const nextHistory = afterHistories.get(h.featureId);
    if (nextHistory === undefined) return [`${h.featureId}: 昔の系列が消えた`];
    const next = resolveAt(nextHistory.series, t, calendar);
    if (next.kind !== 'present') return [`${h.featureId}: 昔の記録が消えた`];
    localBodies.set(h.featureId, {
      before: entry.entry.anchor.snapshot.vertices, after: next.entry.anchor.snapshot.vertices,
      beforeFeature: entry.entry.anchor.snapshot.features.find(f=>f.id===h.featureId),
      afterFeature: next.entry.anchor.snapshot.features.find(f=>f.id===h.featureId),
    });
    for (const [id, oldVertex] of entry.entry.anchor.snapshot.vertices.byId) {
      const v = next.entry.anchor.snapshot.vertices.byId.get(id);
      if (v === undefined || v.coordinate.lon !== oldVertex.coordinate.lon || v.coordinate.lat !== oldVertex.coordinate.lat) {
        return [`${h.featureId}: 古い頂点 ${id} の体が変わった`];
      }
    }
  }
  const map = new Map(now.map((f) => [f.id, f]));
  const added = new Map<VertexId, SharedAddition>();
  for (const f of old) {
    const g = map.get(f.id)!;
    if (featuresEqual(f, g)) continue;
    if (f.kind !== FEATURE_KIND.Leaf || g.kind !== FEATURE_KIND.Leaf || !featuresEqual(f, { ...g, shape: f.shape })) {
      return [`${f.id}: 属性や所属が変わった`];
    }
    if (f.shape.rings.length !== g.shape.rings.length) return [`${f.id}: 輪の数が変わった`];
    for (let i = 0; i < f.shape.rings.length; i++) {
      const problem = compareRing(f.id, f.shape.rings[i]!, g.shape.rings[i]!, original, saved, added);
      if (problem !== null) return [problem];
    }
    const beforeShape = resolveLeafShape(f.shape, original);
    const afterShape = resolveLeafShape(g.shape, saved);
    if (beforeShape === undefined || afterShape === undefined || !sameLandAcrossSeam(beforeShape, afterShape)) {
      return [`${f.id}: 丸め幅を越える土地の差がある`];
    }
  }
  for (const id of saved.byId.keys()) {
    if (!original.byId.has(id) && !added.has(id)) return [`新しい頂点 ${id} が共有辺の細分でない`];
  }
  for (const [id, entry] of added) {
    if (entry.owners.size < 2) return [`新しい頂点 ${id} が元の共有辺の相手と共有されていない`];
    const expected = saved.byId.get(id)?.coordinate;
    for (const owner of entry.owners) {
      const actual = localBodies.get(owner)?.after.byId.get(id)?.coordinate;
      if (actual === undefined || expected === undefined || actual.lon !== expected.lon || actual.lat !== expected.lat) {
        return [`${owner}: 新しい共有頂点 ${id} の体が無いか、食い違っている`];
      }
    }
  }
  // 表示時点に存在しない直轄領の記録にも、同じ共有境界の細分が入ることがある。存在する相手の数を
  // 水増しせず、各記録の輪と頂点の実体ごとに独立して証明する。
  const existingOwners = new Set(oldIds);
  for (const [owner, bodies] of localBodies) {
    const inactive = new Map<VertexId, SharedAddition>();
    const f = bodies.beforeFeature, g = bodies.afterFeature;
    if (!existingOwners.has(owner) && f !== undefined && g !== undefined &&
        f.kind === FEATURE_KIND.Leaf && g.kind === FEATURE_KIND.Leaf && isDirectDomainLeaf(f) &&
        !featuresEqual(f, g)) {
      if (!featuresEqual(f, {...g, shape:f.shape}) || f.shape.rings.length !== g.shape.rings.length) {
        return [`${owner}: 存在しない直轄領の属性や輪が変わった`];
      }
      for (let i=0;i<f.shape.rings.length;i++) {
        const problem=compareRing(owner,f.shape.rings[i]!,g.shape.rings[i]!,bodies.before,bodies.after,inactive);
        if (problem !== null) return [problem];
      }
      const beforeShape = resolveLeafShape(f.shape, bodies.before);
      const afterShape = resolveLeafShape(g.shape, bodies.after);
      if (beforeShape === undefined || afterShape === undefined || !sameLandAcrossSeam(beforeShape, afterShape)) {
        return [`${owner}: 存在しない直轄領の土地が変わった`];
      }
      for (const [id, addition] of inactive) {
        const expected = saved.byId.get(id)?.coordinate;
        const actual = bodies.after.byId.get(id)?.coordinate;
        if (added.get(id)?.edge !== addition.edge || expected === undefined || actual === undefined ||
            expected.lon !== actual.lon || expected.lat !== actual.lat) {
          return [`${owner}: 存在しない直轄領の細分が実際の共有境と違う`];
        }
      }
    }
    // 表示断面の後勝ちだけで判断すると、関係のない錨の体の追加が見えない。
    for (const id of bodies.after.byId.keys()) {
      if (!bodies.before.byId.has(id) && !added.get(id)?.owners.has(owner) && !inactive.has(id)) {
        return [`${owner}: 新しい頂点 ${id} がその錨の共有辺の細分でない`];
      }
    }
  }
  return [];
}
