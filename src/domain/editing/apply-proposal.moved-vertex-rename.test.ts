// 頂点不変化 塊1b: 動かした頂点には新しい番号を発行し、編集年の錨で旧番号を
// 引く地物を全部付け替え、後の錨へは付け替え方式の引き継ぎを当てる。
// 後条件は不変条件検査（同じ番号の体はどの錨でも同じ座標）で、
// 食い違いが増えていないことを見る。

import { describe, expect, it } from 'vitest';

import { applyEditProposal, reportVertexCarryForward } from './apply-proposal';
import { applyAddProposal } from './apply-add-proposal';
import type { FeatureSnapshot } from './edit-flow';
import { createEditProposal } from '../consistency/types';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, referencedVertexIds, type LeafFeature } from '../feature';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, getVertex, type Vertex } from '../vertex';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { resolveAt } from '../anchor-series';
import type { AddSnapshot } from '../add/proposal';
import type { DomainProject } from '../persistence/serialize';
import { checkVertexCoordinateInvariant } from '../vertex-coordinate-invariant';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const SHARED: VertexId = asVertexId('sv-shared');
const RENAMED: VertexId = asVertexId('sv-moved');
const OLD = { lon: 0, lat: 0 };
const NEW = { lon: 42, lat: 7 };

function emptyProject(): DomainProject {
  return {
    histories: [],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

function sharedTriangle(idRaw: string, privA: string, privB: string, baseLon: number): { feature: LeafFeature; vertices: Vertex[] } {
  const shared = createVertex(SHARED, OLD);
  const a = createVertex(asVertexId(privA), { lon: baseLon + 1, lat: 0 });
  const b = createVertex(asVertexId(privB), { lon: baseLon + 1, lat: 1 });
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), [shared.id, a.id, b.id]);
  const feature = createLeafFeature(asFeatureId(idRaw), createBasicAttributes('F', 0, 0), color, createShape([ring]));
  return { feature, vertices: [shared, a, b] };
}

function seedAdd(root: DomainProject, leaf: ReturnType<typeof sharedTriangle>, year: number): DomainProject {
  const proposal = createEditProposal(leaf.feature.id, timePointYear(year), {
    feature: leaf.feature,
    vertices: leaf.vertices,
    sharedCandidateIds: new Map(),
  } satisfies AddSnapshot);
  return applyAddProposal(root, proposal);
}

function snapshotAt(project: DomainProject, featureId: string, year: number) {
  const history = project.histories.find((h) => h.featureId === asFeatureId(featureId));
  const res = resolveAt(history!.series, timePointYear(year), calendar);
  if (res.kind !== 'present') throw new Error('居ない');
  return res.entry.anchor.snapshot;
}

function featureAt(project: DomainProject, featureId: string, year: number): LeafFeature {
  return snapshotAt(project, featureId, year).features.find((f) => f.id === asFeatureId(featureId)) as LeafFeature;
}

/** 共有頂点を新しい番号 RENAMED で NEW へ動かす提案（地物の記録は旧番号のまま）。 */
function moveRenamed(project: DomainProject, featureId: string, year: number, to = NEW): DomainProject {
  const snapshot: FeatureSnapshot = {
    feature: featureAt(project, featureId, year),
    vertices: [createVertex(RENAMED, to)],
    movedVertexRenames: new Map([[SHARED, RENAMED]]),
  };
  return applyEditProposal(project, createEditProposal(asFeatureId(featureId), timePointYear(year), snapshot), calendar);
}

function expectInvariantNotWorse(before: DomainProject, after: DomainProject): void {
  const beforeCount = checkVertexCoordinateInvariant(before.histories).divergences.length;
  const afterReport = checkVertexCoordinateInvariant(after.histories);
  expect(afterReport.divergences.length).toBeLessThanOrEqual(beforeCount);
}

describe('塊1b: 移動で新しい番号へ付け替える確定', () => {
  it('編集年では共有相手も新しい番号を引く。編集年より古い錨は旧番号のまま', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = seedAdd(project, sharedTriangle('f-b', 'vb-1', 'vb-2', 5), 0);

    const moved = moveRenamed(project, 'f-a', 1000);

    for (const id of ['f-a', 'f-b']) {
      expect(referencedVertexIds(featureAt(moved, id, 1000))).toContain(RENAMED);
      expect(referencedVertexIds(featureAt(moved, id, 1000))).not.toContain(SHARED);
      expect(getVertex(snapshotAt(moved, id, 1000).vertices, RENAMED)?.coordinate).toEqual(NEW);
      // 旧番号の体は編集年の写しに残らない（引く地物が無い）。
      expect(getVertex(snapshotAt(moved, id, 1000).vertices, SHARED)).toBeUndefined();
      // 編集年より古い年は旧番号・旧座標のまま。
      expect(referencedVertexIds(featureAt(moved, id, 0))).toContain(SHARED);
      expect(getVertex(snapshotAt(moved, id, 0).vertices, SHARED)?.coordinate).toEqual(OLD);
    }
    expectInvariantNotWorse(project, moved);
    expect(checkVertexCoordinateInvariant(moved.histories).divergences).toEqual([]);
  });

  it('後の錨へは付け替えが引き継がれ、本当に動く年で止まる', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = seedAdd(project, sharedTriangle('f-b', 'vb-1', 'vb-2', 5), 1500);
    // A は 2000 年に共有の角を別の場所へ動かす記録を持つ（旧番号のまま）。
    const genuine = { lon: -20, lat: -20 };
    const genuineSnapshot: FeatureSnapshot = {
      feature: featureAt(project, 'f-a', 2000),
      vertices: [createVertex(SHARED, genuine)],
    };
    project = applyEditProposal(project, createEditProposal(asFeatureId('f-a'), timePointYear(2000), genuineSnapshot), calendar);

    const moved = moveRenamed(project, 'f-a', 0);

    // 1500 年から現れる B も新しい番号を引く。
    expect(referencedVertexIds(featureAt(moved, 'f-b', 1500))).toContain(RENAMED);
    expect(getVertex(snapshotAt(moved, 'f-b', 1500).vertices, RENAMED)?.coordinate).toEqual(NEW);
    // 2000 年の記録は書き換えない（旧番号・記録の座標のまま）。
    expect(referencedVertexIds(featureAt(moved, 'f-a', 2000))).toContain(SHARED);
    expect(getVertex(snapshotAt(moved, 'f-a', 2000).vertices, SHARED)?.coordinate).toEqual(genuine);
    expectInvariantNotWorse(project, moved);
  });

  it('予告（reportVertexCarryForward）は付け替えでも同じ本数を言う', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    project = seedAdd(project, sharedTriangle('f-b', 'vb-1', 'vb-2', 5), 1500);
    const snapshot: FeatureSnapshot = {
      feature: featureAt(project, 'f-a', 0),
      vertices: [createVertex(RENAMED, NEW)],
      movedVertexRenames: new Map([[SHARED, RENAMED]]),
    };
    const proposal = createEditProposal(asFeatureId('f-a'), timePointYear(0), snapshot);
    expect(reportVertexCarryForward(project, proposal, calendar)).toEqual({ anchorCount: 1, firstYear: 1500 });
  });

  it('表記だけ変わる移動（経度 180 → -180）も新しい番号になる', () => {
    let project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    // 共有頂点の体を経度 180 にしておく（別の頂点だけ動かす錨で作る代わりに直接種を替える）。
    const at180: FeatureSnapshot = {
      feature: featureAt(project, 'f-a', 0),
      vertices: [createVertex(SHARED, { lon: 180, lat: 0 })],
    };
    project = applyEditProposal(project, createEditProposal(asFeatureId('f-a'), timePointYear(0), at180), calendar);

    const moved = moveRenamed(project, 'f-a', 1000, { lon: -180, lat: 0 });
    expect(referencedVertexIds(featureAt(moved, 'f-a', 1000))).toContain(RENAMED);
    expect(getVertex(snapshotAt(moved, 'f-a', 1000).vertices, RENAMED)?.coordinate).toEqual({ lon: -180, lat: 0 });
    expect(getVertex(snapshotAt(moved, 'f-a', 0).vertices, SHARED)?.coordinate).toEqual({ lon: 180, lat: 0 });
    expectInvariantNotWorse(project, moved);
  });

  it('書き置き（snapMarks）には記録しない', () => {
    const project = seedAdd(emptyProject(), sharedTriangle('f-a', 'va-1', 'va-2', 0), 0);
    const moved = moveRenamed(project, 'f-a', 1000);
    expect(moved.snapMarks ?? []).toEqual(project.snapMarks ?? []);
  });
});
