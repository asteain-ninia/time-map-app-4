// 後の年に境の角を動かしてあると、それより前の年の結合を新しく断っていた形（先読み審査 範囲2・止める指摘）。
//
// 1000 年から横に並ぶ面 3 枚 T00・T10・T20（隣どうしの角は共有頂点）。2500 年に T00 と T10 が共有する
// 角 (10,10) を (10,12) へ動かして確定した後、2000 年に T10 と T20 を結合する。直す前は、結合の結果の
// 地物が後の年の角の動きを引き継がず、2500 年に T00 と共有している頂点の位置が食い違うとして確定を断って
// いた。結果の地物は主体の後の年の形の変化を引き継ぐ（`domain/merge/result-series.ts`）ので、2500 年に歴史の
// 錨を持ち、その角は (10,12) で、T00 と同じ頂点を共有し続ける。
//
//   npx vitest run src/ui/merge/merge-later-vertex-move.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentNone } from '../../domain/affiliation/decision';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { referencedVertexIds } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts } from '../../domain/ids';
import {
  buildMergeProposal,
  MERGE_STATUS,
  toMergeEditProposal,
} from '../../domain/merge/index';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { createMergeVertexReuseCheck } from '../../domain/vertex-reuse';
import { createLiveMergeBinding } from '../consistency-binding';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

type Rec = readonly [number, readonly Feature[], readonly Vertex[]];

function hist(id: string, records: readonly Rec[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, features, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, features, vertices), Y(start), null),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function named(feature: Feature, name: string): Feature {
  return { ...feature, attributes: { ...feature.attributes, name } };
}

function featuresAt(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

function verticesAt(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

/** `year` 年に `id` の地物が引く頂点のうち、座標が (lon, lat) のものの id。 */
function vertexIdAt(root: DomainProject, year: number, id: string, lon: number, lat: number): string | undefined {
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind !== 'present') continue;
    const feature = r.entry.anchor.snapshot.features.find((f) => String(f.id) === id);
    if (feature === undefined) continue;
    for (const vid of referencedVertexIds(feature)) {
      const body = r.entry.anchor.snapshot.vertices.byId.get(vid);
      if (body !== undefined && body.coordinate.lon === lon && body.coordinate.lat === lat) return String(vid);
    }
  }
  return undefined;
}

function idPorts(): ShapeToolIdPorts {
  let n = 0;
  return {
    nextFeatureId: () => asFeatureId(`RES${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
}

describe('後の年に動かした境の角と、それより前の年の結合', () => {
  // 結果の地物が元の角の id を使い回す形（直す前は 2500 年に同じ id の体が食い違い、確定を断っていた）と、
  // 画面と同じ判定で、後の年の錨が同じ id を別の座標で持つ角を新しい id に作り直す形（直す前は確定は通るが、
  // 結果の地物の角が付いて行かず T00 との共有が 2500 年で切れていた）の両方。
  for (const reuse of [true, false]) {
  it(`2500 年に角を (10,12) へ動かした後で 2000 年に T10・T20 を結合しても確定し、結果の地物の 2500 年の角は (10,12) で T00 と共有する（使い回し: ${reuse ? 'する' : 'しない'}）`, () => {
    const t00 = leafTile('T00', 0, 0, 10, 10);
    const t10 = leafTile('T10', 10, 0, 10, 10, undefined, [t00]);
    const t20 = leafTile('T20', 20, 0, 10, 10, undefined, [t10]);
    // T00 と T10 が共有する角 (10,10) を 2500 年に (10,12) へ動かした記録。
    const shared = t00.vertices.find((v) => v.coordinate.lon === 10 && v.coordinate.lat === 10)!;
    const moved = createVertex(shared.id, createCoordinate(10, 12));
    const moveIn = (vertices: readonly Vertex[]): Vertex[] =>
      vertices.map((v) => (v.id === shared.id ? moved : v));
    const root = project([
      hist('T00', [
        [1000, [named(t00.feature, 'T00')], t00.vertices],
        [2500, [named(t00.feature, 'T00')], moveIn(t00.vertices)],
      ]),
      hist('T10', [
        [1000, [named(t10.feature, 'T10')], t10.vertices],
        [2500, [named(t10.feature, 'T10')], moveIn(t10.vertices)],
      ]),
      hist('T20', [[1000, [named(t20.feature, 'T20')], t20.vertices]]),
    ]);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);

    const ids = idPorts();
    const merge = buildMergeProposal({
      features: featuresAt(root, 2000),
      vertices: createVertexStore(verticesAt(root, 2000)),
      targetIds: [fid('T10'), fid('T20')],
      parentDecision: parentNone,
      propertyDecision: {
        kind: PROPERTY_DECISION.New,
        properties: { attributes: createBasicAttributes('T1020', 0, 1), color: t00.feature.color },
      },
      ids,
      ...(reuse
        ? {}
        : {
            // 画面と同じ判定。後の年の錨に出てくる角も、体がどの錨でも同じ座標なら使い回し、2500 年の錨が別の座標で
            // 持つ (10,10) の角だけを作り直す。
            reusable: createMergeVertexReuseCheck(root.histories, Y(2000), calendar),
          }),
    });
    if (merge.status !== MERGE_STATUS.Proposal) throw new Error(`提案が断られた: ${JSON.stringify(merge)}`);
    const result = createLiveMergeBinding({
      getRoot: () => root,
      nextVertexId: ids.nextVertexId,
      nextRingId: ids.nextRingId,
    }).startProcess(toMergeEditProposal(merge.proposal, Y(2000)));

    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const next = result.state;
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    // 結合した年の角は元の位置、2500 年の角は動かした先で、T00 と同じ頂点を共有する。
    expect(vertexIdAt(next, 2000, 'RES1', 10, 10)).toBeDefined();
    const resultCorner = vertexIdAt(next, 2500, 'RES1', 10, 12);
    expect(resultCorner).toBeDefined();
    expect(vertexIdAt(next, 2500, 'T00', 10, 12)).toBe(resultCorner);
  });
  }
});
