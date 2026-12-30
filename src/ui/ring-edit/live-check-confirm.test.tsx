// 描画中の通知（B894）を、実際の確定処理（`createRingEditBootstrap` の `startProcess`）とランダムな入力で比べる。
// 通知が出ないのに確定できない形は、FR-25 の制約とは別の理由（輪郭の自己交差など）で拒否される形だけである。

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { RELEASE_OUTCOME } from '../../domain/editing/index';
import { FEATURE_KIND, withLeafShape } from '../../domain/feature';
import { asRingId, asVertexId } from '../../domain/ids';
import {
  addDraftedRing,
  placeFirstVertex,
  placeVertex,
  RING_COMMAND_STATUS,
  ringDraftBreak,
  ringPlacementAt,
  snapshotForLeaf,
  startDraft,
  type RingAddDraft,
} from '../../domain/ring-edit/index';
import { createHoleRing, createShape, createTerritoryRing } from '../../domain/ring';
import { F, hist, leafOf, project, verts, Y } from '../fixtures-vanish-shape';
import { RING_BREAK_PHRASE_TEXT } from '../strings';
import { startAtOnce } from '../../test-support/start-at-once';
import { createRingEditBootstrap } from '../tool-bootstraps';

/** 幅 12 の外周に、幅 5 の穴と、その中の幅 2 の飛び地がある国 A。 */
const corners = (id: string, at: number, size: number) =>
  [[`${id}0`, at, at], [`${id}1`, at + size, at], [`${id}2`, at + size, at + size], [`${id}3`, at, at + size]] as const;
const ids = (id: string) => [0, 1, 2, 3].map((k) => asVertexId(`${id}${String(k)}`));
const root = project([hist('A', [{
  year: 1000,
  features: [withLeafShape(leafOf('A', ['t0', 't1', 't2', 't3']), createShape([
    createTerritoryRing(asRingId('T'), ids('t')),
    createHoleRing(asRingId('H'), ids('h'), asRingId('T')),
    createTerritoryRing(asRingId('N'), ids('n'), asRingId('H')),
  ]))],
  vertices: verts([...corners('t', 0, 12), ...corners('h', 5, 5), ...corners('n', 6, 2)]),
}])]);

describe('描いている途中の知らせと、本物の確定の手続き', () => {
  it('対象の面と頂点の表は、引き直しても同じ値を返す。知らせの覚えが、ポインターの動きで無効にならない', () => {
    const { resolveFeature, resolveStore } = createRingEditBootstrap(() => root, () => Y(1000), (prefix) => prefix, () => true, startAtOnce);
    expect(resolveFeature(F('A'))).toBe(resolveFeature(F('A')));
    expect(resolveStore()).toBe(resolveStore());
  });

  it('知らせの無い形は、確定できるか、FR-25 の制約とは別の理由で断られる', () => {
    let minted = 0;
    const bootstrap = createRingEditBootstrap(() => root, () => Y(1000), (prefix) => `${prefix}-new-${String((minted += 1))}`, () => true, startAtOnce);
    const leaf = bootstrap.resolveFeature(F('A'));
    if (leaf?.kind !== FEATURE_KIND.Leaf) throw new Error('A');
    const seen = { committed: 0, otherReason: 0, noticed: 0 };
    const at = fc.integer({ min: -2, max: 15 });
    fc.assert(
      fc.property(fc.array(fc.tuple(at, at), { minLength: 3, maxLength: 6 }), (points) => {
        const vertices = bootstrap.resolveStore();
        const draft = points.reduce<RingAddDraft>((d, [lon, lat], i) => {
          const c = createCoordinate(lon, lat);
          return i === 0 ? placeFirstVertex(d, c, ringPlacementAt(leaf.shape, vertices, c)) : placeVertex(d, c);
        }, startDraft(leaf.id));
        const added = addDraftedRing(leaf, draft, vertices, bootstrap.ids);
        if (ringDraftBreak(leaf, draft, vertices) !== null) {
          expect(added.status).toBe(RING_COMMAND_STATUS.Rejected);
          seen.noticed += 1;
          return;
        }
        if (added.status !== RING_COMMAND_STATUS.Ok) throw new Error(added.reason);
        const finished = vi.fn<Parameters<typeof bootstrap.startProcess>[2]>();
        bootstrap.startProcess(snapshotForLeaf(added.feature, added.vertices, added.reusedVertices), Y(1000), finished);
        const outcome = finished.mock.calls[0]![0];
        if (outcome?.kind !== RELEASE_OUTCOME.Processed) throw new Error(outcome?.kind);
        if (outcome.result.status !== PROCESS_STATUS.Rejected) {
          seen.committed += 1;
          return;
        }
        const { message } = outcome.result;
        const { selfCross, zeroLengthEdge, noArea, vertexRevisit } = RING_BREAK_PHRASE_TEXT;
        expect([selfCross, zeroLengthEdge, noArea, vertexRevisit].some((phrase) => message.includes(phrase)), message).toBe(true);
        seen.otherReason += 1;
      }),
      { numRuns: 1500 },
    );
    expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(5);
  });
});
