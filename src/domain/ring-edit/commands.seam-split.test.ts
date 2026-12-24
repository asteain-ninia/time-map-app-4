// 日付変更線をまたぐ輪を、［0度中心］の地図の左右の端に分けて打った列（176 → -176）でも、続けて打った列（176 → 184）と
// 同じ記録になること（B467）。居場所が 1 つに決まるのは、幅が経度 180 度未満の輪の中に足す穴と飛び地だけ。
// 最上位の飛び地と、幅が 180 度以上の面の穴は、描いた形を決められないので断る。
import { describe, expect, it } from 'vitest';

import type { LeafFeature } from '../feature';
import type { VertexStore } from '../vertex';
import { addEnclave, addHole, RING_COMMAND_STATUS, RING_REJECT, type RingCommandResult } from './commands';
import { coord, hole, idPorts, leaf, store, territory } from './fixtures';

type Point = readonly [number, number];
/** 西経側の点を地図の左端（-180〜0 度）で打った列にする。 */
const splitAtMapEdges = (points: readonly Point[]): readonly Point[] =>
  points.map(([lon, lat]) => [lon > 180 ? lon - 360 : lon, lat]);
const at = (points: readonly Point[]) => points.map(([lon, lat]) => coord(lon, lat));

/** 日付変更線をまたぐ面（170〜190 度）。`withHole` なら中に 174〜186 度の穴。 */
function seamLeaf(withHole = false): { feature: LeafFeature; vertices: VertexStore } {
  return {
    vertices: store(
      ['a', 170, -10], ['b', -170, -10], ['c', -170, 10], ['d', 170, 10],
      ['h0', 174, -8], ['h1', -174, -8], ['h2', -174, 8], ['h3', 174, 8],
    ),
    feature: leaf('F', [
      territory('T', ['a', 'b', 'c', 'd']),
      ...(withHole ? [hole('H', ['h0', 'h1', 'h2', 'h3'], 'T')] : []),
    ]),
  };
}

const ACROSS: readonly Point[] = [[176, -5], [184, -5], [184, 5], [176, 5]];
/** 打ち始めを変えた列（閉じる辺がまたぐ形も入る）。 */
const STARTS = [0, 1, 2, 3].map((k) => [...ACROSS.slice(k), ...ACROSS.slice(0, k)]);

function expectLongEdge(result: RingCommandResult): void {
  expect(result).toEqual({ status: RING_COMMAND_STATUS.Rejected, reason: RING_REJECT.LongEdge });
}

describe('日付変更線をまたぐ輪を、地図の左右の端に分けて打つ', () => {
  it.each(STARTS)('穴: 続けて打った列と同じ記録になる（%s から）', (...ring) => {
    const { feature, vertices } = seamLeaf();
    const split = addHole(feature, at(splitAtMapEdges(ring)), vertices, idPorts());
    expect(split.status).toBe(RING_COMMAND_STATUS.Ok);
    expect(split).toEqual(addHole(feature, at(ring), vertices, idPorts()));
  });

  it.each(STARTS)('穴の中の飛び地: 続けて打った列と同じ記録になる（%s から）', (...ring) => {
    const { feature, vertices } = seamLeaf(true);
    const split = addEnclave(feature, at(splitAtMapEdges(ring)), idPorts(), vertices);
    expect(split.status).toBe(RING_COMMAND_STATUS.Ok);
    expect(split).toEqual(addEnclave(feature, at(ring), idPorts(), vertices));
  });

  it('面からはみ出す穴は、長い辺でなく輪の入れ子の理由で断る', () => {
    const { feature, vertices } = seamLeaf();
    const result = addHole(feature, at([[176, -5], [-160, -5], [-160, 5], [176, 5]]), vertices, idPorts());
    expect(result).toMatchObject({ status: RING_COMMAND_STATUS.Rejected, reason: RING_REJECT.HierarchyInvalid });
  });

  // 最初の点が面や穴の縁の真上だと飛び地になる。面の中へ描いた輪は、続けて打っても分けて打っても同じ理由で断る。
  it.each<[string, boolean, readonly Point[]]>([
    ['面の縁から面の中へ', false, [[170, 0], [186, -7], [186, 7]]],
    ['穴の縁から穴の中へ', true, [[174, 0], [182, -3], [182, 3]]],
  ])('%s描いた飛び地: 分けて打っても「階層が不正」で断る', (_name, withHole, points) => {
    const { feature, vertices } = seamLeaf(withHole);
    for (const drawn of [points, splitAtMapEdges(points)]) {
      const result = addEnclave(feature, at(drawn), idPorts(), vertices);
      expect(result).toMatchObject({ status: RING_COMMAND_STATUS.Rejected, reason: RING_REJECT.HierarchyInvalid });
    }
  });

  it('面の縁に触れるだけの最上位の飛び地は、広い輪とも読めるので断る', () => {
    const { feature, vertices } = seamLeaf();
    expectLongEdge(addEnclave(feature, at(splitAtMapEdges([[170, 10], [190, 10], [180, 40]])), idPorts(), vertices));
  });

  it('最上位の飛び地は、広い輪とも読めるので断る', () => {
    const vertices = store(['a', 100, 0], ['b', 120, 0], ['c', 120, 20], ['d', 100, 20]);
    const feature = leaf('F', [territory('T', ['a', 'b', 'c', 'd'])]);
    expectLongEdge(addEnclave(feature, at(splitAtMapEdges(ACROSS)), idPorts(), vertices));
  });

  it('世界をほぼ一周する帯の穴は、広い輪としても収まるので断る', () => {
    const vertices = store(
      ['a', -179, -20], ['b', -60, -20], ['c', 60, -20], ['d', 179, -20],
      ['e', 179, 20], ['f', 60, 20], ['g', -60, 20], ['h', -179, 20],
    );
    const feature = leaf('F', [territory('T', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])]);
    expectLongEdge(addHole(feature, at([[170, -5], [-170, -5], [-170, 5], [170, 5]]), vertices, idPorts()));
  });

  it('幅 180 度以上の面に、半周以上の辺で描いた穴は、反対側の土地と取り違えずに断る', () => {
    // 面は 162〜466 度。描いたのは 79〜291 度（面の外へはみ出す）で、最短の向きに読むと 291〜439 度の穴になる。
    const vertices = store(
      ['a', 162, -20], ['b', -98, -20], ['c', 2, -20], ['d', 106, -20],
      ['e', 106, 20], ['f', 2, 20], ['g', -98, 20], ['h', 162, 20],
    );
    const feature = leaf('F', [territory('T', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])]);
    expectLongEdge(addHole(feature, at([[291, 3], [79, 3], [79, 15], [291, 15]]), vertices, idPorts()));
  });

  it('日付変更線に触れない面の、半周以上の辺を持つ穴は断る', () => {
    const vertices = store(
      ['a', -150, -20], ['b', 0, -20], ['c', 150, -20], ['d', 150, 20], ['e', 0, 20], ['f', -150, 20],
    );
    const feature = leaf('F', [territory('T', ['a', 'b', 'c', 'd', 'e', 'f'])]);
    expectLongEdge(addHole(feature, at([[-100, -5], [100, -5], [100, 5], [-100, 5]]), vertices, idPorts()));
  });
});
