// 任意実行: npx vite-node scripts/bench-repeat-edit.ts -- moves
//           npx vite-node scripts/bench-repeat-edit.ts -- edges
// 測るのは確定の純粋な書き込み口。通常の検査に時間の閾値は持ち込まない。
import { performance } from 'node:perf_hooks';

import { applyAddProposal } from '../src/domain/editing/apply-add-proposal';
import { applyEditProposal } from '../src/domain/editing/apply-proposal';
import { createEditProposal } from '../src/domain/consistency/index';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { createLeafFeature, referencedVertexIds, withAttributes, withLeafShape } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { getCalendar } from '../src/domain/time/calendar';
import { timePointYear } from '../src/domain/time/time-point';
import { checkVertexCoordinateInvariant } from '../src/domain/vertex-coordinate-invariant';
import { serialize, manifestToProject, projectsEqual, parseManifest, PARSE_OUTCOME } from '../src/domain/persistence/index';
import { featureByIdAt, verticesAt } from '../src/ui/live-lookup';
import type { DomainRoot } from '../src/ui/consistency-context';
import type { FeatureSnapshot } from '../src/domain/editing/edit-flow';
import { DEFAULT_UI_SETTINGS } from '../src/domain/persistence/fixtures';

const cal = getCalendar('gregorian');
const featureId = asFeatureId('P');
const ringId = asRingId('P-ring');
const at = timePointYear(1000);
const grid = (x: number): number => Math.round(x * 1e7) / 1e7;
const empty = (): DomainRoot => ({
  histories: [],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
});

function sample(size: number): DomainRoot {
  const vertices = Array.from({ length: size }, (_, i) => {
    const angle = 2 * Math.PI * i / size;
    return createVertex(asVertexId('v' + String(i)), {
      lon: grid(10 * Math.cos(angle)), lat: grid(10 * Math.sin(angle)),
    });
  });
  const feature = createLeafFeature(
    featureId, createBasicAttributes('P', 0, 9999), createColorInfo(true, '#123456', '#234567', '#345678'),
    createShape([createTerritoryRing(ringId, vertices.map((v) => v.id))]),
  );
  return applyAddProposal(empty(), createEditProposal(featureId, timePointYear(0),
    { feature, vertices, sharedCandidateIds: new Map() }), cal);
}

function check(root: DomainRoot): void {
  if (checkVertexCoordinateInvariant(root.histories).divergences.length !== 0) throw new Error('divergence');
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok || !projectsEqual(root, manifestToProject(parsed.manifest))) {
    throw new Error('roundtrip failed');
  }
}

type Operation =
  | 'all-move' | 'one-move' | 'rename' | 'shape-insert'
  | 'edge-insert' | 'vertex-delete' | 'edge-after-move' | 'delete-after-move';

function moveSnapshot(root: DomainRoot, stem: string, single: boolean): FeatureSnapshot {
  const feature = featureByIdAt(root, at, featureId)!;
  const source = verticesAt(root, at);
  const ids = referencedVertexIds(feature);
  const renames = new Map((single ? [ids[0]!] : ids).map((from, i) => [from, asVertexId(stem + String(i))]));
  return {
    feature,
    vertices: [...renames].map(([from, to]) => {
      const c = source.byId.get(from)!.coordinate;
      return createVertex(to, { lon: grid(c.lon + 0.125), lat: c.lat });
    }),
    movedVertexRenames: renames,
  };
}

function snapshotOf(root: DomainRoot, operation: Operation, step: number): FeatureSnapshot {
  const feature = featureByIdAt(root, at, featureId)!;
  if (operation === 'all-move' || operation === 'one-move') {
    return moveSnapshot(root, 'p-' + String(step) + '-', operation === 'one-move');
  }
  if (operation === 'rename') {
    return { feature: withAttributes(feature, { ...feature.attributes, name: 'P' + String(step) }), vertices: [] };
  }
  if (feature.kind !== 'leaf') throw new Error('leaf expected');
  const ring = feature.shape.rings[0]!;
  const i = operation === 'shape-insert' ? 0 : step * 2;
  const withRing = (ids: typeof ring.vertexIds) =>
    withLeafShape(feature, createShape([createTerritoryRing(ringId, ids)]));
  if (operation === 'vertex-delete' || operation === 'delete-after-move') {
    return {
      feature: withRing([...ring.vertexIds.slice(0, i), ...ring.vertexIds.slice(i + 1)]),
      vertices: [], vertexDelete: { vertexIds: [ring.vertexIds[i]!] },
    };
  }
  const bodies = verticesAt(root, at);
  const a = bodies.byId.get(ring.vertexIds[i]!)!;
  const b = bodies.byId.get(ring.vertexIds[i + 1]!)!;
  const mid = createVertex(asVertexId('insert-' + String(step)), {
    lon: grid((a.coordinate.lon + b.coordinate.lon) / 2),
    lat: grid((a.coordinate.lat + b.coordinate.lat) / 2),
  });
  return {
    feature: withRing([...ring.vertexIds.slice(0, i + 1), mid.id, ...ring.vertexIds.slice(i + 1)]),
    vertices: [mid],
    ...(operation === 'shape-insert' ? {} : { edgeInsert: {
      startVertexId: a.id, endVertexId: b.id, vertexId: mid.id,
    } }),
  };
}

const operations: readonly Operation[] = process.argv.includes('edges')
  ? ['edge-insert', 'vertex-delete', 'edge-after-move', 'delete-after-move']
  : ['all-move', 'one-move', 'rename', 'shape-insert'];

for (const size of [1600, 6400, 12800]) {
  const original = sample(size);
  for (const op of operations) {
    const times: number[] = [];
    let last = original;
    // 各規模・種類について4試行×8手。最初の試行と各試行の1手目を除いた21値。
    for (let trial = 0; trial < 4; trial += 1) {
      let root = original;
      if (op.endsWith('after-move')) {
        root = applyEditProposal(root, createEditProposal(featureId, at, moveSnapshot(root, 'pref-', false)), cal);
      }
      for (let step = 1; step <= 8; step += 1) {
        const proposal = createEditProposal(featureId, at, snapshotOf(root, op, step));
        const start = performance.now();
        root = applyEditProposal(root, proposal, cal);
        const elapsed = performance.now() - start;
        if (trial > 0 && step > 1) times.push(elapsed);
      }
      check(root);
      const actual = referencedVertexIds(featureByIdAt(root, at, featureId)!).length;
      const expected = op.startsWith('edge') || op === 'shape-insert' ? size + 8 : op.includes('delete') ? size - 8 : size;
      if (actual !== expected) throw new Error('vertex count mismatch');
      if (op === 'all-move' && (root.snapMarks?.length ?? 0) !== size) throw new Error('rename marks grew');
      if (op === 'one-move' && (root.snapMarks?.length ?? 0) !== 1) throw new Error('rename marks grew');
      last = root;
    }
    times.sort((a, b) => a - b);
    console.log(JSON.stringify({
      size, op, median: times[Math.floor(times.length / 2)], min: times[0], max: times.at(-1),
      n: times.length, marks: last.snapMarks?.length ?? 0,
      vertices: referencedVertexIds(featureByIdAt(last, at, featureId)!).length,
    }));
  }
}
