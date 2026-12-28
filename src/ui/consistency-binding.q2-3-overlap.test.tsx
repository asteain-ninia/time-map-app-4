// 問 2 の段 Q2-3（第 1 段の審査の低い指摘 1）: 確定の重なりの検査は、その年に存在する地物の断面で見る。
// 上位領域の記録が末端地物の年（B252・B253 の形）の直轄領は存在しないので、その直轄領の記録と重なる面を足して
// 新しい面を優先しても、確定は直轄領を相手にせず、直轄領の記録は削られずに残る。読み込みの検査も同じ断面で
// 重なりを見るので、確定の後に新しい重なりを言わない（問 19「確定・保存の前・開くときで同じ判定」）。
//
//   npx vitest run src/ui/consistency-binding.q2-3-overlap.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ConflictsPendingResult, type ProcessResult } from '../domain/consistency/index';
import { createLeafFeature, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { checkConsistency, INCONSISTENCY } from '../domain/persistence/consistency';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';

import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { applyToEnd } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number) => timePointYear(y);
const P = asFeatureId('P');
const D = asFeatureId('D');
const N = asFeatureId('N');

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

function face(id: string, west: number, east: number, south: number, north: number, optional: { parentId?: FeatureId; directDomain?: true } = {}): Face {
  const p = id.toLowerCase();
  const corners: readonly (readonly [number, number])[] = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ];
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`${p}${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 1100, 1100),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    optional,
  );
  return { feature, vertices };
}

function history(owner: string, f: Face): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: [
        createAnchorEntry(createAnchor(asAnchorId(`a-${owner}`), { features: [f.feature], vertices: createVertexStore(f.vertices) }), Y(1100)),
      ],
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainRoot {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function access(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  };
}

function paused(result: ProcessResult<DomainRoot>): ConflictsPendingResult<DomainRoot> {
  if (result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`板が出ない: ${result.status}`);
  return result;
}

const overlapKinds: ReadonlySet<string> = new Set([INCONSISTENCY.TerminalExclusion, INCONSISTENCY.AnchorSpatialOverlap]);
const overlapRows = (root: DomainRoot): string[] =>
  checkConsistency(root, calendar)
    .inconsistencies.filter((i) => overlapKinds.has(i.kind))
    .map((i) => `${i.kind}:${i.featureIds.map(String).sort().join(',')}`);

describe('上位領域が末端地物の年の直轄領の記録と重なる面を足して、新しい面を優先する（審査の低い指摘 1）', () => {
  it('確定は直轄領を相手にせず、確定の後の読み込みの検査も重なりを言わない', () => {
    // P は 1100 年から末端地物（1 枚の面）。その直轄領 D の記録が残っている（P が末端地物の年なので D は存在しない）。
    const root = project([history('P', face('P', 0, 20, 0, 20)), history('D', face('D', 0, 10, 0, 10, { parentId: P, directDomain: true }))]);
    expect(overlapRows(root)).toEqual([]);

    const added = face('N', 5, 15, 5, 15);
    const proposal = createEditProposal(N, Y(1100), { feature: added.feature, vertices: added.vertices, sharedCandidateIds: new Map<never, never>() });
    const binding = createLiveAddBinding(access(root));
    const first = paused(binding.startProcess(proposal));
    // 確定が相手にするのは、存在する P だけ。
    expect(first.conflicts.map((c) => [String(c.a.featureId), String(c.b.featureId)].sort().join(','))).toEqual(['N,P']);
    const result = applyToEnd(binding, proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: N, adjustFeatureId: c.a.featureId === N ? c.b.featureId : c.a.featureId })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    // 直轄領 D の記録は削られずに残る（その年に存在しないので）。読み込みの検査でも、存在しない D との重なりは
    // 報告されない。
    expect(result.state.histories.some((h) => h.featureId === D)).toBe(true);
    expect(overlapRows(result.state)).toEqual([]);
  });
});
