// B344（経度 180 ちょうどの頂点を共有する面）の検査 2 本が使う材料と、結合の手順、結果の読み方。

import { normalizeSeries, resolveAt } from '../anchor-series';
import { parentNone } from '../affiliation/decision';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { history as historyOf } from '../deletion/fixtures';
import { createLeafFeature, referencedVertexIds, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { freshIdPorts } from '../knife/fixtures';
import { propertyInherit } from '../merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../merge/proposal';
import { CAL, projectOf } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/index';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../vertex';
import { mergeOnScreen } from '../../test-support/screen-proposals';
import { applyMergeProposal } from './apply-merge-proposal';
import { featuresAtYear, verticesAtYear } from './fixtures';

export const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 1, 1);
export const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));

const leaf = (id: string, vs: readonly Vertex[]): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vs.map((x) => x.id))]),
  );

/** `[開始の年, 頂点]` を古い順に並べた、1 つの末端の履歴（終わりは次の錨の開始）。 */
export function history(id: string, anchors: readonly (readonly [number, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      historyOf(
        id,
        anchors.map(([year, vertices], i) => ({ year, end: anchors[i + 1]?.[0] ?? null, features: [leaf(id, vertices)], vertices })),
      ).series.entries,
      CAL,
    ),
  };
}

/**
 * W（経度 170〜180、緯度 0〜10）と E（-180〜-170）が経度 180 の頂点 a・b を共有し、N（170〜180、10〜20）が
 * W の北に接して b を W・E と共有する。1200 年に W・E が共有する角 a を動かした錨がある（「頂点」の道具で
 * 動かしたのと同じ形。N は a を引かないので 1200 年の錨を持たない）。
 * - `seamLon`: 境の頂点の保存された経度。
 * - `later`: 偽なら 1200 年の錨を置かない（年の順に操作したのと同じ形）。
 * - `northEast`: 真なら、E の北に接する NE（-180〜-170、10〜20）を置く。N と b・n2 を、E と e2 を共有する。
 */
export function project(seamLon: 180 | -180, later = true, northEast = false): DomainProject {
  const a = v('a', seamLon, 0);
  const aMoved = v('a', 179.5, 1);
  const b = v('b', seamLon, 10);
  const c = v('c', 170, 10);
  const n2 = v('n2', seamLon, 20);
  const w0 = v('w0', 170, 0);
  const e1 = v('e1', -170, 0);
  const e2 = v('e2', -170, 10);
  return projectOf([
    history('W', [[0, [w0, a, b, c]], ...(later ? ([[1200, [w0, aMoved, b, c]]] as const) : [])]),
    history('E', [[0, [a, e1, e2, b]], ...(later ? ([[1200, [aMoved, e1, e2, b]]] as const) : [])]),
    history('N', [[0, [c, b, n2, v('n3', 170, 20)]]]),
    ...(northEast ? [history('NE', [[0, [b, e2, v('ne2', -170, 20), n2]]])] : []),
  ]);
}

/** 画面と同じく、後ろの錨に出てくる頂点を使い回さずに、`targets` を `year` 年に合体（結合）する（先頭の地物の属性を継ぐ）。 */
export function merge(root: DomainProject, targets: readonly string[], year: number): DomainProject {
  const t = timePointYear(year);
  const r = mergeOnScreen(root, t, {
    features: featuresAtYear(root, year),
    vertices: createVertexStore(verticesAtYear(root, year)),
    targetIds: targets.map((x) => asFeatureId(x)),
    parentDecision: parentNone,
    propertyDecision: propertyInherit(asFeatureId(targets[0]!)),
    ids: freshIdPorts(),
  });
  if (r.status !== MERGE_STATUS.Proposal) throw new Error(`結合できない: ${JSON.stringify(r).slice(0, 300)}`);
  return applyMergeProposal(root, toMergeEditProposal(r.proposal, t), CAL);
}

/** `year` 年に、緯度 `lat` で経度 ±180 にある頂点を、地物ごとに「地物:id=経度」で挙げる。 */
export function seamBodies(root: DomainProject, year: number, lat: number): string[] {
  const out: string[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    for (const f of r.entry.anchor.snapshot.features) {
      for (const id of referencedVertexIds(f)) {
        const body = getVertex(r.entry.anchor.snapshot.vertices, id);
        if (body === undefined || body.coordinate.lat !== lat || Math.abs(body.coordinate.lon) !== 180) continue;
        out.push(`${String(f.id)}:${String(id)}=${String(body.coordinate.lon)}`);
      }
    }
  }
  return [...new Set(out)].sort();
}
