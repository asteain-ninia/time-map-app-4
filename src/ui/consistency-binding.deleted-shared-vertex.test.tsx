// B204（横断レビュー 2026-11-21 の疑い 9）: 2 つの面が共有する頂点を、片方の面から削除した年より新しい年に、
// もう片方がその頂点を動かすケース。削除した面の頂点表には、参照されなくなった実体が残る（頂点の削除は参照を
// 外すだけ）。移動の確定がその年に実体を反映するのは、その頂点を参照している記録だけだったため、残った実体が
// 古い座標のままになった。その結果、開き直すと「同じ頂点の座標の食い違い」と表示され、画面ではその年の頂点表を
// 1 つにまとめるときに古い実体が優先されると、動かした頂点が元の位置に見えていた。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import type { FeatureSnapshot } from '../domain/editing/edit-flow';
import { createLeafFeature, referencedVertexIds, type Feature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import { manifestToProject, parseManifest, PARSE_OUTCOME, serialize, type FeatureHistory } from '../domain/persistence/index';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createLiveShapeEditBinding, createVertexDeleteBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { featuresAt, verticesAt } from './live-lookup';
import { buildVertexDeletePlan } from './vertex-delete';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

type Corner = readonly [id: string, lon: number, lat: number];
interface Piece {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}
const face = (name: string, list: readonly Corner[]): Piece => ({
  feature: createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), list.map(([id]) => asVertexId(id)))]),
  ),
  vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
});
const history = (piece: Piece): FeatureHistory => ({
  featureId: piece.feature.id,
  series: {
    entries: [
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${String(piece.feature.id)}-0`), {
          features: [piece.feature],
          vertices: createVertexStore(piece.vertices),
        }),
        timePointYear(0),
      ),
    ],
  },
});
const project = (histories: readonly FeatureHistory[]): DomainRoot => ({
  histories,
  settings: {
    calendarId: 'gregorian',
    gridSpacingDeg: 10,
    snapDistancePx: 50,
    autoColorDefault: true,
  },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
});
const access = (root: DomainRoot) => {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  };
};

function committed(result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

/** 頂点の削除（画面の［頂点を削除］と同じ組み立てと確定の束ね）。 */
function deleteVertexAt(root: DomainRoot, owner: string, vertex: string, year: number): ProcessResult<DomainRoot> {
  const plan = buildVertexDeletePlan(
    { getRoot: () => root, getTime: () => timePointYear(year) },
    { ownerFeatureId: asFeatureId(owner), vertexIds: new Set([asVertexId(vertex)]) },
  );
  if (plan === null || plan.kind === 'refused') throw new Error('消せない');
  return createVertexDeleteBinding(access(root)).startProcess(
    createEditProposal(plan.featureId, timePointYear(year), plan.snapshot),
  );
}

/** 「頂点」の道具で頂点を動かす確定（画面と同じ、形を変える編集の束ね）。 */
function moveAt(root: DomainRoot, piece: Piece, year: number, bodies: readonly Vertex[]): ProcessResult<DomainRoot> {
  const snapshot: FeatureSnapshot = { feature: piece.feature, vertices: bodies };
  return createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.VertexMove).startProcess(
    createEditProposal(piece.feature.id, timePointYear(year), snapshot),
  );
}

function issuesAfterReload(root: DomainRoot): readonly string[] {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return checkConsistency(manifestToProject(parsed.manifest), calendar).inconsistencies.map(
    (i) => `${i.kind}:${i.detail ?? ''}`,
  );
}

const cites = (root: DomainRoot, owner: string, year: number, vertex: string): boolean =>
  referencedVertexIds(featuresAt(root, timePointYear(year)).find((f) => f.id === asFeatureId(owner))!).includes(
    asVertexId(vertex),
  );

// 甲（H, 左）と乙（D, 右）は 0 年から辺 p–d–q を共有する。d は p と q を結ぶ線から外れた角（一直線上の途中の頂点を
// 削除すると両方から消える。問 22。下の別の describe）。
const H = face('H', [['h0', 0, 0], ['q', 10, 0], ['d', 11, 5], ['p', 10, 10], ['h3', 0, 10]]);
const D = face('D', [['q', 10, 0], ['d1', 20, 0], ['d2', 20, 10], ['p', 10, 10], ['d', 11, 5]]);
const D_MOVED = createVertex(asVertexId('d'), { lon: 12, lat: 5 });

describe('片方の面から共有頂点を削除した後で、もう片方がその頂点を動かしても、座標は食い違わない（B204）', () => {
  for (const [label, deleteYear, moveYear] of [
    ['削除の後の年に動かす', 1500, 2500],
    ['削除と同じ年に動かす', 1500, 1500],
  ] as const) {
    it(`${label}: 確定し、開き直しても何も言わず、その年の頂点は動かした座標で描く`, () => {
      // 履歴の並びは H を後ろに置く（その年の頂点表を 1 つにまとめるとき、後ろの体が勝つ）。
      const base = project([history(D), history(H)]);
      const deleted = committed(deleteVertexAt(base, 'H', 'd', deleteYear));
      expect(cites(deleted, 'H', deleteYear, 'd')).toBe(false);
      expect(cites(deleted, 'D', deleteYear, 'd')).toBe(true);

      const moved = committed(moveAt(deleted, D, moveYear, [D_MOVED]));
      expect(getVertex(verticesAt(moved, timePointYear(moveYear)), asVertexId('d'))?.coordinate).toEqual({ lon: 12, lat: 5 });
      expect(issuesAfterReload(moved)).toEqual([]);
    });
  }
});
