// 確定の重なりの検出が、1 つの断面を調べているあいだも、進みを組ごとに返すこと。
import { describe, expect, it } from 'vitest';

import { createEditProposal, type ProcessProgress } from '../domain/consistency/index';
import { asRingId, asVertexId } from '../domain/ids';
import { snapshotForLeaf } from '../domain/ring-edit/index';
import { createTerminalShapeCache } from '../domain/spatial/index';
import { applyEditProposal } from '../domain/editing/apply-proposal';
import { withLeafShape } from '../domain/feature';
import { flippedCircling } from '../domain/world-ring/circling-shape';

import { calendar } from './consistency-context';
import { introducedOverlapsDetector } from './consistency-overlap-detector';
import { project, Y } from './fixtures-vanish-shape';
import { box, circle, face, N, oneYear } from './fixtures-world-circling';

describe('重なりの検出の進み', () => {
  it('一周の輪郭を反対側にすると、海の側の国を調べるたびに組の番号が進む', () => {
    const pole = face('P', circle(60, N));
    const others = Array.from({ length: 6 }, (_, i) => face(`Q${String(i)}`, box(-170 + i * 50, 0, -140 + i * 50, 30)));
    const root = project([pole, ...others].map((f) => oneYear(f)));
    const at = Y(1000);
    const proposal = createEditProposal(pole.feature.id, at,
      snapshotForLeaf(withLeafShape(pole.feature, flippedCircling(pole.feature.shape)!), []));
    const access = { getRoot: () => root, nextVertexId: () => asVertexId('x'), nextRingId: () => asRingId('x') };
    const steps = introducedOverlapsDetector(createTerminalShapeCache())(access, proposal).steps!(applyEditProposal(root, proposal, calendar));
    const seen: ProcessProgress[] = [];
    let step = steps.next();
    for (; step.done !== true; step = steps.next()) seen.push(step.value);
    expect(step.value).toHaveLength(6);
    const pairs = seen.flatMap((p) => (p.stage === 'detect' && p.part === 'overlaps' && p.pairs !== undefined ? [p.pairs] : []));
    expect(pairs).toEqual([1, 2, 3, 4, 5, 6].map((current) => ({ current, total: 6 })));
  });
});
