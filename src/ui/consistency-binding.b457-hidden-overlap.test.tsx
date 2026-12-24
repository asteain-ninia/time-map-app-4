// B457: 角を相手の辺の上に置いて描いた面が、相手と大きく重なるのに、重なりの解決を求められずに確定していた。
// 交点を目盛りへ丸めた共通部分が検査に落ち、検出が「計算できない」を「重なり無し」と読んでいたため。
// 画面と同じ束ねで、面の追加が重なりの解決へ止まることと、どちらを残しても確定して重なりが残らないことを見る。
//
//   npx vitest run src/ui/consistency-binding.b457-hidden-overlap.test.tsx

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { difference, isOk } from '../domain/geometry/index';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';

import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { Y, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { applyToEnd } from '../test-support/apply-to-end';

type Corner = readonly [string, number, number];
interface Case {
  readonly name: string;
  readonly old: readonly Corner[];
  readonly added: readonly Corner[];
  /** 2 つの面が重なる広さ（平方度）。 */
  readonly overlap: number;
}
const CASES: readonly Case[] = [
  {
    name: '細片が 2 点に潰れる形',
    old: [['a0', 5, 7], ['a1', -7, -15], ['a2', 17, -20]],
    added: [['b0', 8.0463114, 0.1457994], ['b1', 15, -18], ['b2', -2.3501464, -6.4752684]],
    overlap: 117.3464,
  },
  {
    name: '尖った先で丸めた辺どうしが交わる形',
    old: [['a0', -6, -4], ['a1', -6, 12], ['a2', 5, -11]],
    added: [['b0', -1.0381304, 1.6251818], ['b1', -6, -0.6949926], ['b2', -0.9449821, -7.2168296]],
    overlap: 22.0445,
  },
  {
    name: 'カーネルが例外を投げる形',
    old: [['a0', 14, 11], ['a1', 20, 2], ['a2', -5, -8]],
    added: [['b0', 2.1339925, -0.8660075], ['b1', 20, 2], ['b2', -18, 13]],
    overlap: 46.7502,
  },
];
const OLD = asFeatureId('A');
const ADDED = asFeatureId('B');

/** その面の 1000 年の形。相手に全部覆われて居なくなった面（B77）は空。 */
function shapeAt(root: DomainRoot, id: FeatureId): GeoMultiPolygon {
  const feature = featuresAt(root, Y(1000)).find((f) => f.id === id);
  if (feature?.kind !== 'leaf') return [];
  const shape = resolveLeafShape(feature.shape, verticesAt(root, Y(1000)));
  if (shape === undefined) throw new Error(`${String(id)} の形が無い`);
  return shape;
}

describe('B457: 計算の失敗で見えなかった重なりを、追加の確定が止める', () => {
  for (const { name, old, added, overlap } of CASES) {
    for (const keep of [OLD, ADDED]) {
      it(`${name}: 重なりの解決へ止まり、${keep === OLD ? '元の面' : '足した面'}を残して確定すると重なりが残らない`, () => {
        const root = project([
          hist('A', [{ year: 1000, features: [leafOf('A', old.map(([id]) => id))], vertices: verts(old) }]),
        ]);
        let n = 0;
        const binding = createLiveAddBinding({
          getRoot: () => root,
          nextVertexId: () => asVertexId(`v${String((n += 1))}`),
          nextRingId: () => asRingId(`r${String((n += 1))}`),
        });
        const proposal = createEditProposal(ADDED, Y(1000), {
          feature: leafOf('B', added.map(([id]) => id)),
          vertices: verts(added),
          sharedCandidateIds: new Map(),
        });
        const first = binding.startProcess(proposal);
        if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
        expect(first.conflicts).toHaveLength(1);

        const adjust = keep === OLD ? ADDED : OLD;
        const done = applyToEnd(binding, proposal)([
          { conflictId: first.conflicts[0]!.id, priorityFeatureId: keep, adjustFeatureId: adjust },
        ]);
        if (done.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(done));

        // 残った重なりは、検出を使わずに測る: 削った面から残した面を引いても、広さが減らない。
        const trimmed = shapeAt(done.state, adjust);
        const rest = difference(trimmed, shapeAt(done.state, keep));
        if (!isOk(rest)) throw new Error('引けない');
        expect(netLonLatArea(rest.result)).toBeCloseTo(netLonLatArea(trimmed), 4);
        const corners = adjust === OLD ? old : added;
        const before = netLonLatArea([[corners.map(([, lon, lat]) => ({ lon, lat }))]] as unknown as GeoMultiPolygon);
        expect(before - netLonLatArea(trimmed)).toBeCloseTo(overlap, 3);
      });
    }
  }
});
