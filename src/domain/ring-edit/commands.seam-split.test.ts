// 日付変更線をまたぐ輪を、［0度中心］の地図の左右の端に分けて打った列（176 → -176）でも、続けて打った列（176 → 184）と
// 同じ記録になること（FR-07）。面の幅にも、穴か飛び地かにもよらない。
import { describe, expect, it } from 'vitest';

import type { LeafFeature } from '../feature';
import type { VertexStore } from '../vertex';
import { RING_ADD_MODE } from './auto-mode';
import { addRing, RING_COMMAND_STATUS, RING_REJECT, type RingCommandResult } from './commands';
import { drawn, hole, idPorts, leaf, store, territory } from './fixtures';

type Point = readonly [number, number];
/** 西経側の点を地図の左端（-180〜0 度）で打った列にする。 */
const splitAtMapEdges = (points: readonly Point[]): readonly Point[] =>
  points.map(([lon, lat]) => [lon > 180 ? lon - 360 : lon, lat]);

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

describe('日付変更線をまたぐ輪を、地図の左右の端に分けて打つ', () => {
  it.each(STARTS)('穴: 続けて打った列と同じ記録になる（%s から）', (...ring) => {
    const { feature, vertices } = seamLeaf();
    const split = addRing(feature, RING_ADD_MODE.Hole, drawn(splitAtMapEdges(ring)), vertices, idPorts());
    expect(split.status).toBe(RING_COMMAND_STATUS.Ok);
    expect(split).toEqual(addRing(feature, RING_ADD_MODE.Hole, drawn(ring), vertices, idPorts()));
  });

  it.each(STARTS)('穴の中の飛び地: 続けて打った列と同じ記録になる（%s から）', (...ring) => {
    const { feature, vertices } = seamLeaf(true);
    const split = addRing(feature, RING_ADD_MODE.Enclave, drawn(splitAtMapEdges(ring)), vertices, idPorts());
    expect(split.status).toBe(RING_COMMAND_STATUS.Ok);
    expect(split).toEqual(addRing(feature, RING_ADD_MODE.Enclave, drawn(ring), vertices, idPorts()));
  });

  it('面からはみ出す穴は、長い辺でなく輪の入れ子の理由で断る', () => {
    const { feature, vertices } = seamLeaf();
    const result = addRing(feature, RING_ADD_MODE.Hole, drawn([[176, -5], [-160, -5], [-160, 5], [176, 5]]), vertices, idPorts());
    expect(result).toMatchObject({ status: RING_COMMAND_STATUS.Rejected, reason: RING_REJECT.HierarchyInvalid });
  });

  // 最初の点が面や穴の縁の真上だと飛び地になる。面の中へ描いた輪は、続けて打っても分けて打っても同じ理由で断る。
  it.each<[string, boolean, readonly Point[]]>([
    ['面の縁から面の中へ', false, [[170, 0], [186, -7], [186, 7]]],
    ['穴の縁から穴の中へ', true, [[174, 0], [182, -3], [182, 3]]],
  ])('%s描いた飛び地: 分けて打っても「階層が不正」で断る', (_name, withHole, points) => {
    const { feature, vertices } = seamLeaf(withHole);
    for (const ring of [points, splitAtMapEdges(points)]) {
      const result = addRing(feature, RING_ADD_MODE.Enclave, drawn(ring), vertices, idPorts());
      expect(result).toMatchObject({ status: RING_COMMAND_STATUS.Rejected, reason: RING_REJECT.HierarchyInvalid });
    }
  });

  const box: LeafFeature = leaf('F', [territory('T', ['a', 'b', 'c', 'd'])]);
  const boxVertices = store(['a', 100, 0], ['b', 120, 0], ['c', 120, 20], ['d', 100, 20]);
  const EIGHT = leaf('F', [territory('T', ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])]);
  const beltVertices = store(
    ['a', -179, -20], ['b', -60, -20], ['c', 60, -20], ['d', 179, -20],
    ['e', 179, 20], ['f', 60, 20], ['g', -60, 20], ['h', -179, 20],
  );
  const wideVertices = store(
    ['a', 162, -20], ['b', -98, -20], ['c', 2, -20], ['d', 106, -20],
    ['e', 106, 20], ['f', 2, 20], ['g', -98, 20], ['h', 162, 20],
  );
  const enclaveIn = (feature: LeafFeature, vertices: VertexStore) => (points: readonly Point[]) =>
    addRing(feature, RING_ADD_MODE.Enclave, drawn(points), vertices, idPorts());
  const holeIn = (feature: LeafFeature, vertices: VertexStore) => (points: readonly Point[]) =>
    addRing(feature, RING_ADD_MODE.Hole, drawn(points), vertices, idPorts());

  it.each<[string, (points: readonly Point[]) => RingCommandResult, readonly Point[], readonly Point[]]>([
    ['面の縁に触れる最上位の飛び地', enclaveIn(seamLeaf().feature, seamLeaf().vertices), [[170, 10], [-170, 10], [180, 40]], [[170, 10], [190, 10], [180, 40]]],
    ['最上位の飛び地', enclaveIn(box, boxVertices), splitAtMapEdges(ACROSS), ACROSS],
    ['幅が 180 度以上の面の穴', holeIn(EIGHT, wideVertices), [[291, 3], [79, 3], [79, 15], [291, 15]], [[291, 3], [439, 3], [439, 15], [291, 15]]],
  ])('面の幅や置き場によらず、短いほうへ続けて打った列と同じ記録になる: %s', (_name, add, apart, continuous) => {
    const result = add(apart);
    expect(result.status).toBe(RING_COMMAND_STATUS.Ok);
    expect(result).toEqual(add(continuous));
  });

  it('短いほうが面の外へ出る穴は、輪の入れ子の理由で断る', () => {
    // 面は -179〜179 度。170 度と -170 度を短いほうで結ぶと、面の無い 179〜181 度を通る。
    const result = holeIn(EIGHT, beltVertices)([[170, -5], [-170, -5], [-170, 5], [170, 5]]);
    expect(result).toMatchObject({ status: RING_COMMAND_STATUS.Rejected, reason: RING_REJECT.HierarchyInvalid });
  });

  it.each<[string, readonly Point[]]>([
    ['ちょうど 180 度の辺', [[-90, -5], [90, -5], [90, 5], [-90, 5]]],
    ['世界を一周する輪の閉じる辺', [[-100, -5], [0, 5], [100, -5]]],
  ])('短いほうが決まらない辺があれば断る: %s', (_name, points) => {
    const expected = { status: RING_COMMAND_STATUS.Rejected, reason: RING_REJECT.LongEdge };
    expect(holeIn(EIGHT, beltVertices)(points)).toEqual(expected);
    expect(enclaveIn(box, boxVertices)(points)).toEqual(expected);
  });
});
