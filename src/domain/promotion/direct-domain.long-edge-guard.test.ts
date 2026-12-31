// B105 — 打ち直しが効かなかったときの断り（守り）が、直轄領を作る 2 つの入口で実際に効くこと。
//
// 打ち直しは長い辺を必ず消すので、いまの実装で断りに届く形は作れない。だから打ち直しの関数を
// 差し替えて「打ち直しが効かなかった」場面を作る（§5.41）。守りは 2 段ある。
//   (a) 打ち直したあとに長い辺が残っている。
//   (b) 長い辺は無いことになっているが、組み立てた形を読み直すと面積が合わない。

import { afterEach, describe, expect, it, vi } from 'vitest';

import { parentExisting } from '../affiliation/decision';
import {
  MSG_AFFILIATION_LONG_EDGE,
  MSG_AFFILIATION_REMAINDER_MISMATCH,
} from '../affiliation/messages';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import type { GeoRing } from '../geometry/index';
import { buildForest } from '../hierarchy/forest';
import { createIdGeneratorState } from '../id-generator';
import { asFeatureId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { applyRepair, REPAIR_OPTION } from '../persistence/repair';
import { getCalendar } from '../time/calendar';
import { createVertexStore } from '../vertex';

import { buildDirectDomainForLeaf } from './promote';
import { box, outerRingLeaf, projectOfLeaves, sequentialIdPorts } from './fixtures';

const fakes = vi.hoisted(() => ({ reportNoLongEdges: false }));

vi.mock('../geo/long-edge', async (importOriginal) => {
  const real = await importOriginal<typeof import('../geo/long-edge')>();
  return {
    ...real,
    // 打ち直しが何もしない。
    restoreDroppedPoints: (mp: unknown) => mp,
    subdivideLongEdges: (mp: unknown) => mp,
    // (b) の段へ届かせるとき、長い辺の検出を素通りさせる。
    countLongEdgesInMultiPolygon: (mp: Parameters<typeof real.countLongEdgesInMultiPolygon>[0]) =>
      fakes.reportNoLongEdges ? 0 : real.countLongEdgesInMultiPolygon(mp),
  };
});

const CAL = getCalendar('gregorian');
const P = asFeatureId('P');
const C = asFeatureId('C');
const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);

const band = (): GeoRing => {
  const ring: WorldCoordinate[] = [];
  for (let lon = -180; lon < 179; lon += 30) ring.push(c(lon, -90));
  ring.push(c(179.99, -90), c(179.99, -59));
  for (let lon = 150; lon > -180; lon -= 30) ring.push(c(lon, -59));
  ring.push(c(-180, -59));
  return ring;
};
const childRing = box(40, -86, 42, -84);

describe('長い辺が残ったら断る（読み直しの面積が合う形でも）', () => {
  it('ちょうど 180 度の辺は読み直しても面積が同じなので、長い辺の検査だけが断る', () => {
    // 南北の辺がちょうど 180 度。読み直すと西回りの -180〜0 に裏返るが、面積は変わらない。
    const parent = outerRingLeaf('P', [c(0, 0), c(90, 0), c(180, 0), c(180, 10), c(90, 10), c(0, 10)]);
    const child = outerRingLeaf('C', box(40, 2, 42, 4), { parentId: P });
    const r = buildDirectDomainForLeaf(
      parent.feature,
      buildForest([parent.feature, child.feature]),
      [C],
      createVertexStore([...parent.vertices, ...child.vertices]),
      sequentialIdPorts(),
    );
    expect(r).toEqual({ kind: 'unresolved', stage: 'long-edge' });
  });
});

describe.each([
  ['(a) 長い辺が残る', false],
  ['(b) 読み直した面積が合わない', true],
] as const)('打ち直しが効かないとき %s', (_name, reportNoLongEdges) => {
  afterEach(() => {
    fakes.reportNoLongEdges = false;
  });

  it('所属変更: 理由が読める文で断る', () => {
    fakes.reportNoLongEdges = reportNoLongEdges;
    const parent = outerRingLeaf('P', band());
    const child = outerRingLeaf('C', childRing);
    const r = buildAffiliationProposalForTargets([parent.feature, child.feature], [C], parentExisting(P), {
      idState: createIdGeneratorState(),
      now: () => 1000,
      vertexStore: createVertexStore([...parent.vertices, ...child.vertices]),
    });
    if (r.status === 'proposal') throw new Error('確定してしまった');
    // 半周の形が残っているときだけ「世界を半周以上する」と表示する。面積が合わないだけの (b) は形が
    // 半周していないため、別の文言になる（B110）。
    expect(r.kind).toBe(reportNoLongEdges ? 'remainder-mismatch' : 'long-edge');
    expect(r.message).toBe(
      reportNoLongEdges ? MSG_AFFILIATION_REMAINDER_MISMATCH : MSG_AFFILIATION_LONG_EDGE,
    );
  });

  it('読み込みの修復: 記録を変えない（行は残る）', () => {
    fakes.reportNoLongEdges = reportNoLongEdges;
    const parent = outerRingLeaf('P', band());
    const child = outerRingLeaf('C', childRing, { parentId: P });
    const root = projectOfLeaves(parent, child);
    const target = checkConsistency(root, CAL).inconsistencies[0]!;
    expect(applyRepair(root, target, REPAIR_OPTION.MaterializeDirectDomain, CAL)).toBe(root);
  });
});
