// 頂点不変化 ring-edit: 穴・飛び地でも結論は外周と同じ。穴・飛び地の追加は、配置した点を新規採番し
// （既存の頂点へ吸着した点だけは、その頂点をそのまま参照する。
// `apply-proposal.ring-reuse.test.ts`）、削除はリングを外すだけなので、既存頂点の番号と座標は
// 全履歴・全歴史の錨で不変。頂点引きと面の丸ごと移動はリング種別を問わず予約・付け替え・書き置きを
// 通る。これにより、共有相手とより新しい年の歴史の錨も新しい番号へ追従し、編集年より古い歴史の錨は
// 旧番号のまま残る。

import { describe, expect, it } from 'vitest';

import { applyEditProposal } from './apply-proposal';
import { applyAddProposal } from './apply-add-proposal';
import { RELEASE_OUTCOME, type FeatureSnapshot } from './edit-flow';
import { featureVertexIds } from './move';
import { createEditProposal, PROCESS_STATUS, type ConsistencyPorts } from '../consistency/types';
import type { Command } from '../command/command';
import { defineCommandKind } from '../command/command';
import { createCommandResult } from '../command/result';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, referencedVertexIds, type LeafFeature } from '../feature';
import { createHoleRing, createShape, createTerritoryRing, RING_KIND } from '../ring';
import {
  RING_COMMAND_STATUS,
  RING_DELETE_OUTCOME,
  addHole,
  deleteHoleRing,
  deleteTerritoryRing,
} from '../ring-edit/commands';
import { confirmRingEdit, snapshotForLeaf } from '../ring-edit/confirm';
import { idPorts } from '../ring-edit/fixtures';
import { createVertex, getVertex, type Vertex } from '../vertex';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { resolveAt } from '../anchor-series';
import type { AddSnapshot } from '../add/proposal';
import type { DomainProject } from '../persistence/serialize';
import { checkVertexCoordinateInvariant } from '../vertex-coordinate-invariant';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const SHARED: VertexId = asVertexId('hs');
const RENAMED: VertexId = asVertexId('hs-moved');
const SHARED_OLD = { lon: 30, lat: 10 };
const SHARED_NEW = { lon: 32, lat: 8 };

function emptyProject(): DomainProject {
  return {
    histories: [],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

type Corner = readonly [id: string, lon: number, lat: number];
const verticesOf = (list: readonly Corner[]): Vertex[] =>
  list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));

/** 外周 (0,0)-(40,40)、穴 (10,10)-(30,30)（角 hs を共有）、飛び地 (50,50)-(60,60) の面 A。 */
function faceA(): { feature: LeafFeature; vertices: Vertex[] } {
  const outer: Corner[] = [['a0', 0, 0], ['a1', 40, 0], ['a2', 40, 40], ['a3', 0, 40]];
  const hole: Corner[] = [['h0', 10, 10], ['hs', 30, 10], ['h2', 30, 30], ['h3', 10, 30]];
  const enclave: Corner[] = [['e0', 50, 50], ['e1', 60, 50], ['e2', 60, 60], ['e3', 50, 60]];
  return {
    feature: createLeafFeature(
      asFeatureId('f-a'),
      createBasicAttributes('A', 0, 9999),
      color,
      createShape([
        createTerritoryRing(asRingId('r-outer'), outer.map(([id]) => asVertexId(id))),
        createHoleRing(asRingId('r-hole'), hole.map(([id]) => asVertexId(id)), asRingId('r-outer')),
        createTerritoryRing(asRingId('r-enclave'), enclave.map(([id]) => asVertexId(id))),
      ]),
    ),
    vertices: verticesOf([...outer, ...hole, ...enclave]),
  };
}

/** 穴の中に居て穴の角 hs を共有する面。 */
function faceInsideHole(id: string, privates: readonly Corner[]): { feature: LeafFeature; vertices: Vertex[] } {
  const corners: Corner[] = [['hs', SHARED_OLD.lon, SHARED_OLD.lat], ...privates];
  return {
    feature: createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(id, 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId(`r-${id}`), corners.map(([cid]) => asVertexId(cid)))]),
    ),
    vertices: verticesOf(corners),
  };
}

function seedAdd(
  root: DomainProject,
  leaf: { feature: LeafFeature; vertices: Vertex[] },
  year: number,
): DomainProject {
  const proposal = createEditProposal(leaf.feature.id, timePointYear(year), {
    feature: leaf.feature,
    vertices: leaf.vertices,
    sharedCandidateIds: new Map(),
  } satisfies AddSnapshot);
  return applyAddProposal(root, proposal);
}

/** A と、穴の角を共有する B（0年から）と C（2000年から現れる後の錨）。 */
function world(): DomainProject {
  let project = seedAdd(emptyProject(), faceA(), 0);
  project = seedAdd(project, faceInsideHole('f-b', [['b1', 20, 15], ['b2', 25, 25]]), 0);
  project = seedAdd(project, faceInsideHole('f-c', [['c1', 28, 20], ['c2', 22, 12]]), 2000);
  return project;
}

function snapshotAt(project: DomainProject, featureId: string, year: number) {
  const history = project.histories.find((h) => h.featureId === asFeatureId(featureId));
  const res = resolveAt(history!.series, timePointYear(year), calendar);
  if (res.kind !== 'present') throw new Error('居ない');
  return res.entry.anchor.snapshot;
}

function featureAt(project: DomainProject, featureId: string, year: number): LeafFeature {
  return snapshotAt(project, featureId, year).features.find(
    (f) => f.id === asFeatureId(featureId),
  ) as LeafFeature;
}

function ringVertexIdsAt(project: DomainProject, featureId: string, year: number, ringId: string): VertexId[] {
  const ring = featureAt(project, featureId, year).shape.rings.find((r) => r.id === asRingId(ringId));
  if (ring === undefined) throw new Error(`リング ${ringId} が無い`);
  return [...ring.vertexIds];
}

/** 全履歴・全錨に現れる頂点の番号→座標（同じ番号で座標が違えばここで落ちる）。 */
function allVertexCoords(project: DomainProject): Map<string, { lon: number; lat: number }> {
  const coords = new Map<string, { lon: number; lat: number }>();
  for (const history of project.histories) {
    for (const entry of history.series.entries) {
      for (const vertex of entry.anchor.snapshot.vertices.byId.values()) {
        const prev = coords.get(String(vertex.id));
        if (prev !== undefined) expect(vertex.coordinate).toEqual(prev);
        coords.set(String(vertex.id), vertex.coordinate);
      }
    }
  }
  return coords;
}

/** before の全頂点が after の全履歴・全錨でも同じ番号・同じ座標で残ること。 */
function expectExistingVerticesUnchanged(before: DomainProject, after: DomainProject): void {
  const beforeCoords = allVertexCoords(before);
  const afterCoords = allVertexCoords(after);
  for (const [id, coord] of beforeCoords) {
    expect(afterCoords.get(id), `頂点 ${id}`).toEqual(coord);
  }
}

const RING_CMD_KIND = defineCommandKind('ring-edit:vertex-immutability-test');

/** ring-edit の確定経路（confirmRingEdit）を通し、適用は本物の applyEditProposal。 */
function confirmThroughRingEdit(
  project: DomainProject,
  snapshot: FeatureSnapshot,
  year: number,
): DomainProject {
  const ports: ConsistencyPorts<DomainProject, FeatureSnapshot> = {
    applyProposal: (current, proposal) => applyEditProposal(current, proposal, calendar),
    checkTime: () => ({ ok: true }),
    checkConstraints: () => [],
    detectSpatial: () => [],
    applyResolution: (state) => state,
    makeCommand: (baseline, finalState): Command<DomainProject> => ({
      kind: RING_CMD_KIND,
      label: '穴・飛び地',
      execute: () => ({ state: finalState, result: createCommandResult({}) }),
      undo: () => ({ state: baseline, result: createCommandResult({}) }),
      redo: () => ({ state: finalState, result: createCommandResult({}) }),
    }),
  };
  const outcome = confirmRingEdit<DomainProject>({
    snapshot,
    anchorTime: timePointYear(year),
    current: project,
    ports,
    changed: true,
  });
  if (outcome.kind !== RELEASE_OUTCOME.Processed) throw new Error('確定が処理されなかった');
  if (outcome.result.status !== PROCESS_STATUS.Committed) throw new Error('確定がコミットされなかった');
  return outcome.result.command.execute(project).state;
}

describe('ring-edit 頂点不変化', () => {
  it('穴の共有頂点を引くと、穴の中の隣と後の年の錨が新しい番号へ付け替わり、古い錨は旧番号のまま', () => {
    const project = world();
    const snapshot: FeatureSnapshot = {
      feature: featureAt(project, 'f-a', 1000),
      vertices: [createVertex(RENAMED, SHARED_NEW)],
      movedVertexRenames: new Map([[SHARED, RENAMED]]),
    };
    const moved = applyEditProposal(
      project,
      createEditProposal(asFeatureId('f-a'), timePointYear(1000), snapshot),
      calendar,
    );

    // 穴リング自体が新しい番号を引く（外周だけ付け替える実装ではここで落ちる）。
    expect(ringVertexIdsAt(moved, 'f-a', 1000, 'r-hole')).toEqual([
      asVertexId('h0'),
      RENAMED,
      asVertexId('h2'),
      asVertexId('h3'),
    ]);
    expect(getVertex(snapshotAt(moved, 'f-a', 1000).vertices, RENAMED)?.coordinate).toEqual(SHARED_NEW);
    // 穴の中の隣 B も編集年から新しい番号を引く。
    expect(referencedVertexIds(featureAt(moved, 'f-b', 1000))).toContain(RENAMED);
    expect(referencedVertexIds(featureAt(moved, 'f-b', 1000))).not.toContain(SHARED);
    expect(getVertex(snapshotAt(moved, 'f-b', 1000).vertices, RENAMED)?.coordinate).toEqual(SHARED_NEW);
    // 2000 年から現れる C（後の錨）も新しい番号を引く。
    expect(referencedVertexIds(featureAt(moved, 'f-c', 2000))).toContain(RENAMED);
    expect(referencedVertexIds(featureAt(moved, 'f-c', 2000))).not.toContain(SHARED);
    expect(getVertex(snapshotAt(moved, 'f-c', 2000).vertices, RENAMED)?.coordinate).toEqual(SHARED_NEW);
    // 編集年より古い錨は旧番号・旧座標のまま（穴も隣も）。
    expect(ringVertexIdsAt(moved, 'f-a', 0, 'r-hole')).toContain(SHARED);
    expect(referencedVertexIds(featureAt(moved, 'f-b', 0))).toContain(SHARED);
    expect(getVertex(snapshotAt(moved, 'f-a', 0).vertices, SHARED)?.coordinate).toEqual(SHARED_OLD);
    // 書き置きにも穴の頂点の呼び名の変更が残る。
    expect(moved.snapMarks).toEqual([
      { at: timePointYear(1000), from: SHARED, to: RENAMED, trackedBefore: null },
    ]);
    expect(checkVertexCoordinateInvariant(moved.histories).divergences).toEqual([]);
  });

  it('穴・飛び地を持つ面の丸ごと移動で全リングの頂点が新しい番号になり、共有相手も付いて行く', () => {
    const project = world();
    const feat = featureAt(project, 'f-a', 1000);
    const snap = snapshotAt(project, 'f-a', 1000);
    // 予約の口は丸ごと移動と同じ featureVertexIds（穴・飛び地を漏らすと下で落ちる）。
    const renames = new Map(
      featureVertexIds(feat).map((vid) => [vid, asVertexId(`${String(vid)}m`)] as const),
    );
    const vertices = [...renames].map(([from, to]) => {
      const coord = getVertex(snap.vertices, from)!.coordinate;
      return createVertex(to, { lon: coord.lon + 2, lat: coord.lat + 2 });
    });
    const moved = applyEditProposal(
      project,
      createEditProposal(asFeatureId('f-a'), timePointYear(1000), {
        feature: feat,
        vertices,
        movedVertexRenames: renames,
      } satisfies FeatureSnapshot),
      calendar,
    );

    // 外周・穴・飛び地のどのリングも旧番号を1つも引かず、全頂点が新しい番号。
    for (const ringId of ['r-outer', 'r-hole', 'r-enclave']) {
      const before = ringVertexIdsAt(project, 'f-a', 1000, ringId);
      const after = ringVertexIdsAt(moved, 'f-a', 1000, ringId);
      expect(after).toEqual(before.map((vid) => asVertexId(`${String(vid)}m`)));
      for (const vid of after) {
        const old = getVertex(snap.vertices, asVertexId(String(vid).slice(0, -1)))!.coordinate;
        expect(getVertex(snapshotAt(moved, 'f-a', 1000).vertices, vid)?.coordinate).toEqual({
          lon: old.lon + 2,
          lat: old.lat + 2,
        });
      }
    }
    // 穴の角を共有する隣 B は既存仕様どおり一緒に付いて行く（後の錨 C も）。
    expect(referencedVertexIds(featureAt(moved, 'f-b', 1000))).toContain(asVertexId('hsm'));
    expect(referencedVertexIds(featureAt(moved, 'f-b', 1000))).not.toContain(SHARED);
    expect(referencedVertexIds(featureAt(moved, 'f-c', 2000))).toContain(asVertexId('hsm'));
    // 編集年より古い錨は全リング旧番号のまま。
    expect(referencedVertexIds(featureAt(moved, 'f-a', 0))).toEqual(
      referencedVertexIds(featureAt(project, 'f-a', 0)),
    );
    expect(checkVertexCoordinateInvariant(moved.histories).divergences).toEqual([]);
  });

  it('穴追加（ring-edit 確定経路）で既存頂点の番号と座標が全履歴・全錨で不変、新しい穴は全頂点新規採番', () => {
    const project = world();
    const base = featureAt(project, 'f-a', 1000);
    const store = snapshotAt(project, 'f-a', 1000).vertices;
    const res = addHole(
      base,
      [createCoordinate(2, 32), createCoordinate(8, 32), createCoordinate(5, 38)],
      store,
      idPorts('new-hole'),
    );
    if (res.status !== RING_COMMAND_STATUS.Ok) throw new Error('穴追加が断られた');
    const after = confirmThroughRingEdit(project, snapshotForLeaf(res.feature, res.vertices), 1000);

    // 既存の全頂点（外周・既存の穴・飛び地・隣・後の錨）が番号も座標も不変。
    expectExistingVerticesUnchanged(project, after);
    // 既存リングの引く番号は編集年でも後の年でも元のまま。
    for (const ringId of ['r-outer', 'r-hole', 'r-enclave']) {
      expect(ringVertexIdsAt(after, 'f-a', 1000, ringId)).toEqual(
        ringVertexIdsAt(project, 'f-a', 1000, ringId),
      );
      expect(ringVertexIdsAt(after, 'f-a', 2000, ringId)).toEqual(
        ringVertexIdsAt(project, 'f-a', 2000, ringId),
      );
    }
    expect(referencedVertexIds(featureAt(after, 'f-b', 1000))).toContain(SHARED);
    expect(referencedVertexIds(featureAt(after, 'f-c', 2000))).toContain(SHARED);
    // 新しい穴リングの頂点は全部、既存のどの番号とも重ならない新規採番。
    const beforeIds = new Set(allVertexCoords(project).keys());
    const newHole = featureAt(after, 'f-a', 1000).shape.rings.find(
      (r) => r.kind === RING_KIND.Hole && r.id !== asRingId('r-hole'),
    );
    if (newHole === undefined) throw new Error('新しい穴が無い');
    expect(newHole.vertexIds).toHaveLength(3);
    for (const vid of newHole.vertexIds) expect(beforeIds.has(String(vid))).toBe(false);
    expect(
      newHole.vertexIds.map((vid) => getVertex(snapshotAt(after, 'f-a', 1000).vertices, vid)?.coordinate),
    ).toEqual([
      { lon: 2, lat: 32 },
      { lon: 8, lat: 32 },
      { lon: 5, lat: 38 },
    ]);
    expect(checkVertexCoordinateInvariant(after.histories).divergences).toEqual([]);
  });

  it('リング削除（飛び地・穴、ring-edit 確定経路）で残る既存頂点の番号と座標が全履歴・全錨で不変', () => {
    const project = world();

    // 飛び地リングの削除。
    const delEnclave = deleteTerritoryRing(
      featureAt(project, 'f-a', 1000),
      asRingId('r-enclave'),
      snapshotAt(project, 'f-a', 1000).vertices,
    );
    if (delEnclave.kind !== RING_DELETE_OUTCOME.FeatureSurvives) throw new Error('飛び地削除が断られた');
    const afterEnclave = confirmThroughRingEdit(
      project,
      snapshotForLeaf(delEnclave.feature, []),
      1000,
    );
    expectExistingVerticesUnchanged(project, afterEnclave);
    expect(
      featureAt(afterEnclave, 'f-a', 1000).shape.rings.map((r) => r.id),
    ).toEqual([asRingId('r-outer'), asRingId('r-hole')]);
    // 削除より古い錨には飛び地が残り、後の年にも戻ってこない。
    expect(ringVertexIdsAt(afterEnclave, 'f-a', 0, 'r-enclave')).toEqual(
      ringVertexIdsAt(project, 'f-a', 0, 'r-enclave'),
    );
    expect(
      featureAt(afterEnclave, 'f-a', 2000).shape.rings.map((r) => r.id),
    ).not.toContain(asRingId('r-enclave'));
    expect(referencedVertexIds(featureAt(afterEnclave, 'f-c', 2000))).toContain(SHARED);

    // 穴リングの削除。穴の角を共有していた隣・後の錨は旧番号のまま残る。
    const delHole = deleteHoleRing(
      featureAt(project, 'f-a', 1000),
      asRingId('r-hole'),
      snapshotAt(project, 'f-a', 1000).vertices,
    );
    if (delHole.kind !== RING_DELETE_OUTCOME.FeatureSurvives) throw new Error('穴削除が断られた');
    const afterHole = confirmThroughRingEdit(project, snapshotForLeaf(delHole.feature, []), 1000);
    expectExistingVerticesUnchanged(project, afterHole);
    expect(featureAt(afterHole, 'f-a', 1000).shape.rings.map((r) => r.id)).toEqual([
      asRingId('r-outer'),
      asRingId('r-enclave'),
    ]);
    expect(referencedVertexIds(featureAt(afterHole, 'f-b', 1000))).toContain(SHARED);
    expect(referencedVertexIds(featureAt(afterHole, 'f-c', 2000))).toContain(SHARED);
    expect(getVertex(snapshotAt(afterHole, 'f-c', 2000).vertices, SHARED)?.coordinate).toEqual(
      SHARED_OLD,
    );
    expect(checkVertexCoordinateInvariant(afterEnclave.histories).divergences).toEqual([]);
    expect(checkVertexCoordinateInvariant(afterHole.histories).divergences).toEqual([]);
  });
});
