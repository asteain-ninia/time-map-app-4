// B344 の続き: 後の年に面の移動で地物を動かして元の位置へ戻すと、その年の錨では経度 180 の頂点の体が同じ点の -180 に
// なる（動かした頂点の体は `storedCoordinate` で畳む）。その前の年に分割・合体すると、作り直した頂点は元の表記
// （180）を保つので、後の錨への引き継ぎが 180 と -180 を「動いた」と読むと、隣との共有が黙って切れた
// （審査の探針 p6）。後の錨で「動いていないか」を問う比べは、経度の継ぎ目をまたいで同じ点と読む
// （`geo/seam.ts` の `samePointAcrossSeam`）。
//
// 操作の列（どれも画面と同じ束ね。座標を手で書き換えない）:
//   0. 読み込んだままの形: W・E・N・NE が 0 年の錨だけを持ち、経度 180 の頂点 a・b・n2 を共有する。
//   1. 1200 年に、面の移動で N を動かして確定する。
//   2. 1200 年に、面の移動で N を元の位置へ戻して確定する。
//   3. 1000 年に N を縦の線で分ける（新しくできた地物が b を引く分け方）／ N と NE を結ぶ。
// 期待: 分けた・結んだ年から先、点 (±180, 10) を引く全部の地物が 1 つの id で引く。
import { describe, expect, it } from 'vitest';

import { resolveAt } from '../../domain/anchor-series';
import { parentNone } from '../../domain/affiliation/decision';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency';
import { createCoordinate } from '../../domain/coordinate';
import { RELEASE_OUTCOME } from '../../domain/editing';
import { applyMergeProposal } from '../../domain/editing/apply-merge-proposal';
import { FEATURE_KIND, createLeafFeature, referencedVertexIds, type LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { executeSplit } from '../../domain/knife/split-geometry';
import { propertyInherit } from '../../domain/merge/decision';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../../domain/merge/proposal';
import { checkConsistency } from '../../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { EMPTY_SELECTION, featureBodyHit } from '../../domain/selection';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../../domain/vertex';
import { createMergeVertexReuseCheck, createVertexReuseCheck } from '../../domain/vertex-reuse';
import type { ScreenPoint } from '../../render';
import { createLiveKnifeBinding, createLiveShapeEditBinding } from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';
import { createEditSessionPort, type SlideSnapNeighbours } from './edit-session-adapter';
import { buildEditSnapshot } from './edit-session-snapshot';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { NO_MODIFIERS } from './ports';
import { applyToEnd } from '../../test-support/apply-to-end';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const NO_NEIGHBOURS: SlideSnapNeighbours = { edges: [], candidates: [], snapCandidates: [] };
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));
const leaf = (id: string, vs: readonly Vertex[]): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`${id}国`, 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vs.map((x) => x.id))]),
  );

/** 読み込んだままの形（全部 0 年の錨だけ。継ぎ目の頂点は経度 180）。 */
function loaded(): DomainProject {
  const a = v('a', 180, 0);
  const b = v('b', 180, 10);
  const c = v('c', 170, 10);
  const n2 = v('n2', 180, 20);
  const n3 = v('n3', 170, 20);
  const w0 = v('w0', 170, 0);
  const e1 = v('e1', -170, 0);
  const e2 = v('e2', -170, 10);
  const ne2 = v('ne2', -170, 20);
  const one = (id: string, vs: readonly Vertex[]) => singleAnchorHistory(id, [leaf(id, vs)], createVertexStore(vs), 0);
  return {
    histories: [one('W', [w0, a, b, c]), one('E', [a, e1, e2, b]), one('N', [c, b, n2, n3]), one('NE', [b, e2, ne2, n2])],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

// 画面 → 世界（切りのよくない倍率。1 画素 ≒ 0.0269 度）。
const ZOOM = 37.123;
const toWorld = (p: ScreenPoint) => createCoordinate(160.0123 + p.x / ZOOM, 30.0456 - p.y / ZOOM);

/** `year` 年に、面の移動で N を画素 `from` → `to` へドラッグして確定する（App と同じ配線）。 */
function dragFace(initial: DomainProject, year: number, from: ScreenPoint, to: ScreenPoint): DomainProject {
  let root = initial;
  const time = timePointYear(year);
  const binding = createLiveShapeEditBinding({ getRoot: () => root }, UI_COMMAND_LABEL.FeatureMove);
  const ctx = { getRoot: () => root, getTime: () => time };
  const outcomes: string[] = [];
  const port = createEditSessionPort<DomainProject>({
    screenToWorld: toWorld,
    ringIdForVertex: () => asRingId('N-r'),
    vertexSelection: () => EMPTY_SELECTION,
    // 画面では「地物移動」の道具で、選んでいる地物の面を掴んだときに真になる（`map/mount/hit-test.ts` の featureMoveAllowed）。
    featureMoveAllowed: () => true,
    anchorTime: () => time,
    currentState: () => root,
    ports: binding.ports,
    buildSnapshot: (session) => buildEditSnapshot(ctx, session),
    onReleased: (outcome) => {
      outcomes.push(outcome.kind === RELEASE_OUTCOME.Processed ? outcome.result.status : outcome.kind);
      if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
      if (outcome.result.status !== PROCESS_STATUS.Committed) return;
      root = outcome.result.state;
    },
    onPreview: () => undefined,
    worldToScreen: (world) => ({ x: (world.lon - 160.0123) * ZOOM, y: (30.0456 - world.lat) * ZOOM }),
    snapDistancePx: () => 5,
    neighboursAt: () => NO_NEIGHBOURS,
  });
  port.begin(featureBodyHit(asFeatureId('N')), from, NO_MODIFIERS);
  port.update(to);
  port.release(to, true);
  if (root === initial) throw new Error(`面の移動が確定しない: ${outcomes.join(',')}`);
  return root;
}

/** 履歴ごと・錨ごとに、点 (±180, lat) の頂点を「地物@年:id=経度」で。 */
function anchorsAt(root: DomainProject, lat: number): string[] {
  const out: string[] = [];
  for (const h of root.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        for (const id of referencedVertexIds(f)) {
          const body = getVertex(e.anchor.snapshot.vertices, id);
          if (body === undefined || body.coordinate.lat !== lat || Math.abs(body.coordinate.lon) !== 180) continue;
          out.push(`${String(f.id)}@${String(e.start.year)}:${String(id)}=${String(body.coordinate.lon)}`);
        }
      }
    }
  }
  return out.sort();
}

/** `year` 年に点 (±180, lat) を引く地物を「地物:id=経度」で。 */
function heldAt(root: DomainProject, year: number, lat: number): string[] {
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
/** 年ごとに、点 (±180, 10) を引く全部の地物が 1 つの id と 1 通りの経度で引き、データ整合性チェックが空。 */
function expectOneId(root: DomainProject, years: readonly number[]): void {
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  for (const year of years) {
    const bodies = heldAt(root, year, 10);
    const ids = new Set(bodies.map((x) => x.slice(x.indexOf(':') + 1, x.indexOf('='))));
    const lons = new Set(bodies.map((x) => x.slice(x.indexOf('=') + 1)));
    expect({ ids: ids.size, lons: lons.size }, `${String(year)} 年: ${bodies.join(' ')}`).toEqual({ ids: 1, lons: 1 });
  }
}

/** 1000 年に N を経度 175.37 の縦の線で分け、西の片が N を継ぐ（新しくできた地物が b を引く）。分けるの束ね。 */
function splitN(root: DomainProject): DomainProject {
  const t = timePointYear(1000);
  const target = featuresAt(root, t).find((f) => f.id === asFeatureId('N'));
  if (target === undefined || target.kind !== FEATURE_KIND.Leaf) throw new Error('N が居ない');
  const store = verticesAt(root, t);
  const result = executeSplit(target, store, createOpenKnifeLine([createCoordinate(175.37, -80), createCoordinate(175.37, 80)]));
  if (result === undefined) throw new Error('分けられない線');
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`piece-${String((n += 1))}`),
    nextVertexId: () => asVertexId(`cut-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`cut-r-${String((n += 1))}`),
  };
  const west = (result.pieces ?? []).findIndex((p) => p.area.flat(2).every((q) => q.lon <= 175.37));
  const proposal = assembleSplitProposal({
    target,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(west),
    nonInherited: { attributes: createBasicAttributes('新しい片', 1000, 3000), color: COLOR },
    ids,
    reusable: createVertexReuseCheck(root.histories, t, CAL),
  });
  const piece = String(proposal.newFeature.id);
  const edit = toEditProposal(proposal, t);
  const binding = createLiveKnifeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
  let res = binding.startProcess(edit);
  if (res.status === PROCESS_STATUS.ConflictsPending) {
    res = applyToEnd(binding, edit)(
      res.conflicts.map((c) => ({
        conflictId: c.id,
        priorityFeatureId: proposal.newFeature.id,
        adjustFeatureId: String(c.a.featureId) === piece ? c.b.featureId : c.a.featureId,
      })),
    );
  }
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${res.status}`);
  return res.state;
}

/** 1000 年に N と NE を結ぶ（班のテストと同じ道）。 */
function mergeNorth(root: DomainProject): DomainProject {
  const t = timePointYear(1000);
  let n = 0;
  const r = buildMergeProposal({
    features: featuresAt(root, t),
    vertices: verticesAt(root, t),
    targetIds: [asFeatureId('N'), asFeatureId('NE')],
    parentDecision: parentNone,
    propertyDecision: propertyInherit(asFeatureId('N')),
    ids: {
      nextFeatureId: () => asFeatureId(`merged-${String((n += 1))}`),
      nextVertexId: () => asVertexId(`m-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`m-r-${String((n += 1))}`),
    },
    reusable: createMergeVertexReuseCheck(root.histories, t, CAL),
  });
  if (r.status !== MERGE_STATUS.Proposal) throw new Error(`結合できない: ${r.status}`);
  return applyMergeProposal(root, toMergeEditProposal(r.proposal, t), CAL);
}

// 動かし方: [名前, 1 回目の押す・離す画素, 2 回目の押す・離す画素]。
const A: ScreenPoint = { x: 404, y: 405 }; // N の中（≒ 経度 170.9, 緯度 19.1）
const MOVES: readonly (readonly [string, ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint])[] = [
  ['離した画素を押して、押した画素で離す', A, { x: 407, y: 403 }, { x: 407, y: 403 }, A],
  ['縦に 2 画素動かして、別の画素から縦に 2 画素戻す', A, { x: 404, y: 403 }, { x: 431, y: 418 }, { x: 431, y: 420 }],
];

describe('B344: 後の年に面を動かして元の位置へ戻した後、前の年に分ける・結ぶ', () => {
  for (const [name, p1, r1, p2, r2] of MOVES) {
    describe(name, () => {
      const moved = (): DomainProject => dragFace(dragFace(loaded(), 1200, p1, r1), 1200, p2, r2);

      it('入力: 0 年の錨は 180、1200 年の錨は同じ点の -180。読み込みの検査は空', () => {
        const root = moved();
        const anchors = anchorsAt(root, 10);
        // 0 年の錨は b=180 のまま。
        expect(anchors.filter((x) => x.includes('@0:'))).toEqual(['E@0:b=180', 'N@0:b=180', 'NE@0:b=180', 'W@0:b=180']);
        // 1200 年の錨は、b を引く 4 つの地物とも、同じ点の -180。
        expect(anchors.filter((x) => x.includes('@1200:'))).toEqual(['E@1200:b=-180', 'N@1200:b=-180', 'NE@1200:b=-180', 'W@1200:b=-180']);
        // 動かして戻したので、形は 0 年と同じ（継ぎ目でない頂点も元の座標）。
        const at1200 = verticesAt(root, timePointYear(1200));
        expect(getVertex(at1200, asVertexId('c'))?.coordinate).toEqual(createCoordinate(170, 10));
        expect(getVertex(at1200, asVertexId('n3'))?.coordinate).toEqual(createCoordinate(170, 20));
        expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
      });

      it('1000 年に N を分ける（新しくできた地物が b を引く）: 1200 年からも全員が 1 つの id で引く', () => {
        const after = splitN(moved());
        expectOneId(after, [1000, 1200, 2000]);
      });

      it('1000 年に N と NE を結ぶ: 1200 年からも全員が 1 つの id で引く', () => {
        const after = mergeNorth(moved());
        expectOneId(after, [1000, 1200, 2000]);
      });
    });
  }
});
