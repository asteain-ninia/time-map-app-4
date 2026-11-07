// B148: 頂点を置く・動かす道具が記録に入れる体は、量子化の目盛りの上にある。
//
// 面・線・点の道具、輪郭の道具の追加、頂点のドラッグは、画面→世界の換算のままの座標を受け取る。
// 以前はそのまま記録に入れていたので、目盛りの外の角と目盛りの上の点（分ける・結ぶ・穴あけ・重なりの
// 削りが作る頂点）が 1 つの面に混ざり、目盛りのちょうど半分の点が片ごとに別の向きへ丸まった。
// 置くとき（下書き）に揃え、記録に入れるとき（`storedCoordinate`）にもう一度揃える。下書きで揃えるのは、
// 確定の前の検査（自己交差・一直線・長い辺・緯度・他の面の内側）が記録と同じ座標を見るため。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { quantizeCoordinate } from '../geometry/quantize';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type RingId, type VertexId } from '../ids';
import { timePointYear } from '../time/time-point';
import { assembleAddProposal, type AddIdPorts } from '../add/proposal';
import { ADD_TOOL_KIND, PARENT_UNSET, placeVertex, startSession } from '../add/session';
import { CONFIRM_STATUS, confirmShape } from '../add/shape-draft';
import { resolveSnap } from '../add/snap';
import { RING_ADD_MODE } from '../ring-edit/auto-mode';
import { RING_COMMAND_STATUS, addRing, addRingVertex, moveRingVertex } from '../ring-edit/commands';
import { idPorts, rid, squareLeaf, squareWithHoleLeaf, vid } from '../ring-edit/fixtures';
import { EDIT_TOOL, beginDrag, updateDrag } from './drag-session';

function onGrid(c: WorldCoordinate): boolean {
  const q = quantizeCoordinate(c);
  return q.lon === c.lon && q.lat === c.lat;
}

// 探索の E2E が面の道具で描いた角（画面→世界の換算のまま）。
const CLICKS: readonly WorldCoordinate[] = [
  createCoordinate(-32.22818559556787, -14.906509695290854),
  createCoordinate(12.491343490304693, -14.906509695290854),
  createCoordinate(12.491343490304693, 29.813019390581708),
  createCoordinate(-32.22818559556787, 29.813019390581708),
];

function addIds(): { ids: AddIdPorts; nextRingId: () => RingId } {
  let v = 0;
  let f = 0;
  let r = 0;
  return {
    ids: {
      nextFeatureId: () => asFeatureId(`f${String(++f)}`) as FeatureId,
      nextVertexId: () => asVertexId(`v${String(++v)}`) as VertexId,
    },
    nextRingId: () => asRingId(`r${String(++r)}`) as RingId,
  };
}

describe('面・線・点の道具（B148）', () => {
  it('置いた点は目盛りに揃い、確定の前の検査も揃えた座標を見る', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    for (const c of CLICKS) {
      s = placeVertex(s, resolveSnap({ raw: c, gridSnap: false, gridSpacing: 10, proximity: null }).coordinate);
    }
    for (const v of s.vertices) expect(onGrid(v.coordinate), JSON.stringify(v.coordinate)).toBe(true);
  });

  it('格子に寄せた点も目盛りに揃う（0.1 刻みの格子は 0.30000000000000004 を作る）', () => {
    const r = resolveSnap({ raw: createCoordinate(0.31, 0.69), gridSnap: true, gridSpacing: 0.1, proximity: null });
    expect(r.coordinate).toEqual(createCoordinate(0.3, 0.7));
  });

  it('吸着した点は、吸着先の座標をそのまま使う（揃え直さない）', () => {
    const body = createCoordinate(1.23456789012, 2.3456789012);
    const r = resolveSnap({
      raw: createCoordinate(1.2, 2.3),
      gridSnap: false,
      gridSpacing: 10,
      proximity: { coordinate: body, featureId: asFeatureId('B') },
    });
    expect(r.coordinate).toBe(body);
  });

  it('確定した面の頂点の体は全部目盛りの上。吸着した頂点は吸着先の体のまま（目盛りの外でも）', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    // 生の座標のまま置く（下書きを揃えない呼び出し側があっても、記録に入るときに揃う）。
    CLICKS.forEach((c, i) => {
      s =
        i === 3
          ? placeVertex(s, c, asFeatureId('B'), asVertexId('legacy'), null, CLICKS[3]!)
          : placeVertex(s, c);
    });
    const confirmed = confirmShape(s);
    if (confirmed.status !== CONFIRM_STATUS.Ok) throw new Error('下書きが通らない');
    const { ids, nextRingId } = addIds();
    const proposal = assembleAddProposal({
      draft: confirmed.draft,
      properties: { attributes: createBasicAttributes('A', 0, 10), color: createColorInfo(true, '#fff', '#0ff', '#000') },
      parent: PARENT_UNSET,
      currentTime: timePointYear(0),
      ids,
      nextRingId,
    });
    const own = proposal.snapshot.vertices.filter((v) => v.id !== asVertexId('legacy'));
    expect(own).toHaveLength(3);
    for (const v of own) expect(onGrid(v.coordinate), String(v.id)).toBe(true);
    const shared = proposal.snapshot.vertices.find((v) => v.id === asVertexId('legacy'))!;
    expect(shared.coordinate).toBe(CLICKS[3]);
  });
});

describe('輪郭の道具（B148）', () => {
  it('穴・飛び地を足すと、新しい頂点の体は目盛りの上', () => {
    const { feature, vertices } = squareLeaf();
    const res = addRing(
      feature,
      RING_ADD_MODE.Hole,
      [createCoordinate(40.123456789, 40.98765432), createCoordinate(60.00000004, 40), createCoordinate(50, 59.99999996)],
      vertices,
      idPorts('h'),
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    expect(res.vertices.map((v) => v.coordinate)).toEqual([
      createCoordinate(40.1234568, 40.9876543),
      createCoordinate(60, 40),
      createCoordinate(50, 60),
    ]);
  });

  it('辺に足した頂点・動かした頂点の体も目盛りの上', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    const added = addRingVertex(feature, rid('H0'), vid('h0'), vid('h1'), createCoordinate(50.000000049, 38.123456789), vertices, idPorts('add'));
    expect(added.status).toBe(RING_COMMAND_STATUS.Ok);
    if (added.status !== RING_COMMAND_STATUS.Ok) return;
    expect(added.vertices.map((v) => v.coordinate)).toEqual([createCoordinate(50, 38.1234568)]);
    const moved = moveRingVertex(feature, vid('h0'), createCoordinate(42.123456789, 42), vertices);
    expect(moved.status).toBe(RING_COMMAND_STATUS.Ok);
    if (moved.status !== RING_COMMAND_STATUS.Ok) return;
    expect(moved.vertices.map((v) => v.coordinate)).toEqual([createCoordinate(42.1234568, 42)]);
  });
});

describe('頂点・面のドラッグの下書き（B148）', () => {
  it('ドラッグの下書きの位置は目盛りに揃う（押した位置と同じ扱い）', () => {
    const target = { tool: EDIT_TOOL.FeatureMove, featureId: asFeatureId('A') } as const;
    const session = updateDrag(beginDrag(target, createCoordinate(1.000000049, 2)), {
      preview: createCoordinate(3.123456789, 4.00000005),
    });
    expect(session.start).toEqual(createCoordinate(1, 2));
    expect(session.preview).toEqual(createCoordinate(3.1234568, 4.0000001));
  });
});
