// ring-edit の変異検査で生き残った「一番深い親を選ぶ」判定を固定する検査。
//
// 領土 T0 の中に穴 H0、その中に飛び地 T1、その中に穴 H1 が入った入れ子で、
// 穴を足すときは一番深い領土（T1）が親になり、飛び地を足すときは一番深い
// 穴（H1）が親になること、穴の空き（どの領土の実にも入らない所）に穴を
// 足そうとしたら「囲む領土が無い」で断ることを確かめる。親の深さの数え方や
// 直接の穴の集め方が崩れると、親が外側の輪に付け替わるか、断る理由が変わる。

import { describe, expect, it } from 'vitest';
import { RING_KIND } from '../ring';
import { RING_ADD_MODE } from './auto-mode';
import { RING_COMMAND_STATUS, RING_REJECT, addRing } from './commands';
import { coord, hole, idPorts, leaf, rid, store, territory } from './fixtures';

/** T0（0〜100）→ H0（20〜80）→ T1（30〜70）→ H1（40〜60）の入れ子。 */
function nestedLeaf() {
  const vertices = store(
    ['a', 0, 0],
    ['b', 100, 0],
    ['c', 100, 100],
    ['d', 0, 100],
    ['h0a', 20, 20],
    ['h0b', 80, 20],
    ['h0c', 80, 80],
    ['h0d', 20, 80],
    ['t1a', 30, 30],
    ['t1b', 70, 30],
    ['t1c', 70, 70],
    ['t1d', 30, 70],
    ['h1a', 40, 40],
    ['h1b', 60, 40],
    ['h1c', 60, 60],
    ['h1d', 40, 60],
  );
  const feature = leaf('F', [
    territory('T0', ['a', 'b', 'c', 'd']),
    hole('H0', ['h0a', 'h0b', 'h0c', 'h0d'], 'T0'),
    territory('T1', ['t1a', 't1b', 't1c', 't1d'], 'H0'),
    hole('H1', ['h1a', 'h1b', 'h1c', 'h1d'], 'T1'),
  ]);
  return { feature, vertices };
}

describe('入れ子で一番深い親を選ぶ', () => {
  it('飛び地の実に穴を足すと、親は外側の領土ではなく飛び地になる', () => {
    const { feature, vertices } = nestedLeaf();
    // 最初の点 (35,35) は T1 の実の中（H1 の外）。T0 の実でもあるが深いのは T1。
    const res = addRing(
      feature,
      RING_ADD_MODE.Hole,
      [coord(35, 35), coord(38, 35), coord(36, 38)],
      vertices,
      idPorts('h'),
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    const added = res.feature.shape.rings.find(
      (r) => r.kind === RING_KIND.Hole && r.id !== rid('H0') && r.id !== rid('H1'),
    );
    expect(added?.parentRingId).toBe(rid('T1'));
  });

  it('飛び地の穴の空きに飛び地を足すと、親は外側の穴ではなくその穴になる', () => {
    const { feature, vertices } = nestedLeaf();
    // 最初の点 (45,45) は H1 の空きの中。H0 の空きでもあるが深いのは H1。
    const res = addRing(
      feature,
      RING_ADD_MODE.Enclave,
      [coord(45, 45), coord(48, 45), coord(46, 48)],
      vertices,
      idPorts('e'),
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    const added = res.feature.shape.rings.find(
      (r) => r.kind === RING_KIND.Territory && r.id !== rid('T0') && r.id !== rid('T1'),
    );
    expect(added?.parentRingId).toBe(rid('H1'));
  });

  it('穴の空き（飛び地の外）に穴を足そうとすると、囲む領土が無いで断る', () => {
    const { feature, vertices } = nestedLeaf();
    // 最初の点 (25,25) は H0 の空きで、T1 の外。どの領土の実にも入らない。
    const res = addRing(
      feature,
      RING_ADD_MODE.Hole,
      [coord(25, 25), coord(28, 25), coord(26, 28)],
      vertices,
      idPorts('h'),
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status === RING_COMMAND_STATUS.Rejected) {
      expect(res.reason).toBe(RING_REJECT.NoEnclosingTerritory);
    }
  });
});
