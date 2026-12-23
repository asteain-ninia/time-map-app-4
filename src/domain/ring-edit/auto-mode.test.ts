// U25 — first-click hole/enclave auto-detection (FR-22, 受け入れ基準 1).

import { describe, expect, it } from 'vitest';
import { RING_ADD_MODE, classifyFirstClick, isPointInSolidFill } from './auto-mode';
import { coord, squareLeaf, squareWithHoleLeaf, store, leaf, territory, hole } from './fixtures';

describe('classifyFirstClick — hole vs enclave (FR-22)', () => {
  it('a click in the solid fill → hole mode', () => {
    const { feature, vertices } = squareLeaf();
    expect(classifyFirstClick(feature.shape, vertices, coord(50, 50))).toBe(RING_ADD_MODE.Hole);
  });

  it('a click OUTSIDE the face → enclave mode', () => {
    const { feature, vertices } = squareLeaf();
    expect(classifyFirstClick(feature.shape, vertices, coord(200, 200))).toBe(
      RING_ADD_MODE.Enclave,
    );
  });

  it('a click INSIDE a hole (void) → enclave mode', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    // (50,50) is inside H0's void, so it is NOT solid → enclave.
    expect(classifyFirstClick(feature.shape, vertices, coord(50, 50))).toBe(
      RING_ADD_MODE.Enclave,
    );
  });

  it('a click in the solid ring (outside the hole) → hole mode', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    // (10,10) is inside T0 but outside H0 → solid → hole.
    expect(classifyFirstClick(feature.shape, vertices, coord(10, 10))).toBe(RING_ADD_MODE.Hole);
  });

  it('isPointInSolidFill agrees with classifyFirstClick (对概念 partition)', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    for (const p of [coord(10, 10), coord(50, 50), coord(200, 0)]) {
      const solid = isPointInSolidFill(feature.shape, vertices, p);
      const mode = classifyFirstClick(feature.shape, vertices, p);
      expect(mode === RING_ADD_MODE.Hole).toBe(solid);
      expect(mode === RING_ADD_MODE.Enclave).toBe(!solid);
    }
  });

  it('empty shape (no territory) → always enclave (教訓 5.18 boundary)', () => {
    const { vertices } = squareLeaf();
    const empty = { rings: [] };
    expect(classifyFirstClick(empty, vertices, coord(50, 50))).toBe(RING_ADD_MODE.Enclave);
    expect(isPointInSolidFill(empty, vertices, coord(50, 50))).toBe(false);
  });
});

describe('穴の判定は表示する経度の周によらない', () => {
  const vertices = store(
    ['a', -175, 0], ['b', -120, 0], ['c', -120, 20], ['d', -175, 20],
    ['h0', -160, 5], ['h1', -150, 5], ['h2', -150, 15], ['h3', -160, 15],
  );
  const shape = leaf('F', [
    territory('T', ['a', 'b', 'c', 'd']),
    hole('H', ['h0', 'h1', 'h2', 'h3'], 'T'),
  ]).shape;
  it.each([-720, -360, 0, 360, 720])('経度の移動 %i 度: 面、穴、外側、境界', (turn) => {
    for (const [lon, lat, expected] of [
      [-170, 10, RING_ADD_MODE.Hole],
      [-155, 10, RING_ADD_MODE.Enclave],
      [-110, 10, RING_ADD_MODE.Enclave],
      [-175, 10, RING_ADD_MODE.Enclave],
    ] as const) {
      expect(classifyFirstClick(shape, vertices, coord(lon + turn, lat))).toBe(expected);
    }
  });
});

it('180 度をまたぐ穴とその内側の飛び地を、各輪の周に揃えて判定する', () => {
  const vertices = store(
    ['a', 170, 0], ['b', -170, 0], ['c', -170, 20], ['d', 170, 20],
    ['h0', -176, 5], ['h1', 176, 5], ['h2', 176, 15], ['h3', -176, 15],
    ['n0', 179, 8], ['n1', -179, 8], ['n2', -179, 12], ['n3', 179, 12],
  );
  const shape = leaf('F', [
    territory('T', ['a', 'b', 'c', 'd']),
    hole('H', ['h0', 'h1', 'h2', 'h3'], 'T'),
    territory('N', ['n0', 'n1', 'n2', 'n3'], 'H'),
  ]).shape;
  for (const shift of [-720, -360, 0, 360, 720]) {
    expect(classifyFirstClick(shape, vertices, coord(172 + shift, 10))).toBe(RING_ADD_MODE.Hole);
    expect(classifyFirstClick(shape, vertices, coord(177 + shift, 10))).toBe(RING_ADD_MODE.Enclave);
    expect(classifyFirstClick(shape, vertices, coord(180 + shift, 10))).toBe(RING_ADD_MODE.Hole);
    expect(classifyFirstClick(shape, vertices, coord(160 + shift, 10))).toBe(RING_ADD_MODE.Enclave);
  }
});

it('経度幅が180度より広い輪も最初の角でなく経度範囲の中央に合わせる', () => {
  const vertices = store(
    ['a', 0, 0], ['b', 120, 0], ['c', -120, 0],
    ['d', -120, 20], ['e', 120, 20], ['f', 0, 20],
  );
  const shape = leaf('F', [territory('T', ['a', 'b', 'c', 'd', 'e', 'f'])]).shape;
  for (const shift of [-360, 0, 360]) {
    expect(classifyFirstClick(shape, vertices, coord(230 + shift, 10))).toBe(RING_ADD_MODE.Hole);
    expect(classifyFirstClick(shape, vertices, coord(300 + shift, 10))).toBe(RING_ADD_MODE.Enclave);
  }
});
