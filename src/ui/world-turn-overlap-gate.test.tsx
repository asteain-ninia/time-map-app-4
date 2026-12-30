// 確定前の検査: 世界を 1 周ずらした自分の写しと土地が重なる面を作らない（B664）。
// 平らな輪としては辺が交わらないので、輪の傷の数え方（`domain/geometry/ring-flaws.ts`）が写しとも比べる。

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ADD_TOOL_KIND, type AddSnapshot } from '../domain/add/index';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { FEATURE_KIND } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { RING_ADD_MODE } from '../domain/ring-edit/auto-mode';
import { RING_COMMAND_STATUS, addRing } from '../domain/ring-edit/commands';
import { snapshotForLeaf } from '../domain/ring-edit/confirm';
import { ADD_PHASE, useAddTool, type UseAddToolOptions } from './add/useAddTool';
import { createLiveAddBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createEditRig, shapesAt, type EditRig } from './fixtures-edit-rig';
import { F, Y, hist, issues, leafOf, project, verts } from './fixtures-vanish-shape';
import { editRejectionMessage } from './ring-hierarchy-gate';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { TOOL_ID } from './shell/tools';

const SELF_CROSS = '輪郭が自分自身と交わる';

type Corner = readonly [id: string, lon: number, lat: number];

/** 経度 -180 から `east` まで、南緯 70〜80 度の帯。上下の辺に 90 度おきの頂点を持つ。 */
const band = (east: number): Corner[] => [
  ['a0', -180, -70], ['a1', -90, -70], ['a2', 0, -70], ['a3', 90, -70], ['a4', east, -70],
  ['a5', east, -80], ['a6', 90, -80], ['a7', 0, -80], ['a8', -90, -80], ['a9', -180, -80],
];

/** 地図の下端（緯度 -90）まで下ろした面。東の端は経度 180 の 1e-5 度手前。 */
const POLAR: Corner[] = [
  ['a0', -180, -70], ['a1', -90, -70], ['a2', 0, -70], ['a3', 90, -70], ['a4', 179.99999, -70],
  ['a5', 179.99999, -90], ['a6', 90, -90], ['a7', 0, -90], ['a8', -90, -90], ['a9', -180, -90],
];

function rigOf(corners: readonly Corner[], centerLon: number): EditRig {
  return createEditRig(
    [hist('A', [{ year: 0, features: [leafOf('A', corners.map((c) => c[0]))], vertices: verts(corners) }])],
    { zoom: 3, centerLon, centerLat: -70 },
  );
}

const ringText = (rig: EditRig): string =>
  (shapesAt(rig.root, Y(100)).get('A') ?? []).map((r) => r.map((v) => `(${String(v.lon)},${String(v.lat)})`).join(' ')).join(' | ');

describe('頂点の移動で、1 周先の自分と重なる面は確定しない（B664）', () => {
  it('帯の東の端の頂点を、西の端より東（経度 190）へ動かせない', () => {
    const rig = rigOf(band(179.99999), 180);
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    const outcome = rig.drag([179.99999, -70], [190, -70]);
    expect(outcome).toContain('rejected:');
    expect(outcome).toContain(SELF_CROSS);
    expect(outcome).toContain('「Aの名」の100年の形');
    expect(rig.root).toBe(before);
  });

  it('地図の下端まで下ろした面の東の端の頂点を、西の端より東（経度 182）へ動かせない', () => {
    const rig = rigOf(POLAR, 180);
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([179.99999, -70], [182, -70])).toContain(SELF_CROSS);
    expect(rig.root).toBe(before);
  });

  it('西の端の手前までなら動かせる（経度 179.99999 → 178）', () => {
    const rig = rigOf(band(179.99999), 180);
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([179.99999, -70], [178, -70])).toBe('committed');
    expect(ringText(rig)).toContain('(178,-70)');
    expect(issues(rig.root)).toEqual([]);
  });

  it('地図の下端まで下ろした面の海岸の頂点は動かせる。下端の途中の頂点だけを上げる移動は、同じ経線を往復する幅の無い切れ込みになるので断る', () => {
    const rig = rigOf(POLAR, 0);
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([0, -70], [2, -66])).toBe('committed');
    const before = rig.root;
    expect(rig.drag([90, -90], [92, -88])).toContain(SELF_CROSS);
    expect(rig.root).toBe(before);
  });

  it('日付変更線をまたぐ面の頂点は今までどおり動かせる', () => {
    const corners: Corner[] = [['a0', 170, -70], ['a1', -170, -70], ['a2', -170, -80], ['a3', 170, -80]];
    const rig = rigOf(corners, 180);
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([190, -70], [195, -68])).toBe('committed');
  });

  it('もとから 1 周先の自分と重なる面は、重なりを増やさない移動なら断らない', () => {
    const rig = rigOf(band(-170), 0);
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([0, -70], [2, -66])).toBe('committed');
  });
});

describe('頂点の削除・共有頂点の移動で、1 周先の自分と重なる面は確定しない（B664）', () => {
  it('西のくぼみの頂点を削除すると、東の出っ張りが 1 周先の自分に入る形は削除できない', () => {
    // 東の出っ張り a5（経度 181 = -179）が、1 周先の自分の西のくぼみ a11 をちょうど埋めている、幅 361 度の面。
    const corners: Corner[] = [
      ['a0', -180, -70], ['a1', -90, -70], ['a2', 0, -70], ['a3', 90, -70], ['a4', 180, -70], ['a5', -179, -75],
      ['a6', 180, -80], ['a7', 90, -80], ['a8', 0, -80], ['a9', -90, -80], ['a10', -180, -80], ['a11', -179, -75],
    ];
    const rig = rigOf(corners, 0);
    expect(issues(rig.root)).toEqual([]);
    const before = rig.root;
    const outcome = rig.deleteVertices('A', Y(100), ['a11']);
    expect(outcome).toContain('rejected:');
    expect(outcome).toContain(SELF_CROSS);
    expect(rig.root).toBe(before);
  });

  it('共有頂点を動かして、掴んでいない隣の帯が 1 周先の自分と重なる形は確定しない', () => {
    // 帯 B の東の端の頂点 s0 を、北の小さな面 A が共有する。A の頂点として s0 を B の西の端より東（経度 190、B の北の辺の
    // 少し北）へ動かすと、B の幅が 360 度を超え、東の端が 1 周先の B の北西の角に入る。
    const b: Corner[] = [
      ['b0', -180, -70], ['b1', -90, -70], ['b2', 0, -70], ['b3', 90, -70], ['s0', 179.99999, -70],
      ['b5', 179.99999, -80], ['b6', 90, -80], ['b7', 0, -80], ['b8', -90, -80], ['b9', -180, -80],
    ];
    const a: Corner[] = [['s0', 179.99999, -70], ['a1', 175, -60], ['a2', 165, -62]];
    const rig = createEditRig(
      [
        hist('A', [{ year: 0, features: [leafOf('A', a.map((c) => c[0]))], vertices: verts(a) }]),
        hist('B', [{ year: 0, features: [leafOf('B', b.map((c) => c[0]))], vertices: verts(b) }]),
      ],
      { zoom: 3, centerLon: 180, centerLat: -70 },
    );
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    const outcome = rig.drag([179.99999, -70], [190, -69]);
    expect(outcome).toContain('rejected:');
    expect(outcome).toContain(SELF_CROSS);
    expect(outcome).toContain('「Bの名」の100年の形');
    expect(rig.root).toBe(before);
  });
});

describe('追加で、1 周先の自分と重なる面は確定しない（B664）', () => {
  it('確定の手続きが断る（畳んだ座標で、東の端が西の端より東にある帯）', () => {
    let root: DomainRoot = project([]);
    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    });
    const add = (east: number) => {
      const corners = band(east);
      const snapshot: AddSnapshot = { feature: leafOf('A', corners.map((c) => c[0])), vertices: verts(corners), sharedCandidateIds: new Map() };
      return binding.startProcess(createEditProposal(F('A'), Y(100), snapshot));
    };
    const refused = add(-170);
    expect(refused.status).toBe(PROCESS_STATUS.Rejected);
    if (refused.status === PROCESS_STATUS.Rejected) expect(refused.message).toContain(SELF_CROSS);
    const accepted = add(179.99999);
    expect(accepted.status).toBe(PROCESS_STATUS.Committed);
    if (accepted.status === PROCESS_STATUS.Committed) root = accepted.state;
  });

  it('追加ツールは、形を確定するときに断り、作成中の形のまま留まる', () => {
    let v = 0;
    const options = {
      currentTime: Y(100),
      gridSpacing: 10,
      ids: { nextFeatureId: () => asFeatureId('f1'), nextVertexId: () => asVertexId(`v${String((v += 1))}`) },
      nextRingId: () => asRingId('r1'),
      startProcessWithProgress: () => {
        throw new Error('確定の手続きまで進んではいけない');
      },
      onCommitted: () => {},
      onConflicts: () => {},
    } as unknown as UseAddToolOptions<DomainRoot>;
    const { result } = renderHook(() => useAddTool(options));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    for (const [, lon, lat] of band(190)) act(() => result.current.placeAt({ lon, lat }));
    act(() => result.current.completeShape());
    expect(result.current.phase).toBe(ADD_PHASE.Drawing);
    expect(result.current.message).toBe('面の輪郭が自分自身と交差しています。交差しない形にしてください。');
  });

  it('追加ツールは、東の端が西の端の手前で止まる帯なら素性の入力へ進む', () => {
    let v = 0;
    const options = {
      currentTime: Y(100),
      gridSpacing: 10,
      ids: { nextFeatureId: () => asFeatureId('f1'), nextVertexId: () => asVertexId(`v${String((v += 1))}`) },
      nextRingId: () => asRingId('r1'),
      startProcessWithProgress: () => {
        throw new Error('この検査では呼ばない');
      },
      onCommitted: () => {},
      onConflicts: () => {},
    } as unknown as UseAddToolOptions<DomainRoot>;
    const { result } = renderHook(() => useAddTool(options));
    act(() => result.current.start(ADD_TOOL_KIND.Face));
    for (const [, lon, lat] of band(179.9)) act(() => result.current.placeAt({ lon, lat }));
    act(() => result.current.completeShape());
    expect(result.current.phase).toBe(ADD_PHASE.PropertyForm);
  });
});

describe('輪郭の編集で、1 周先の自分と重なる飛び地は確定しない（B664）', () => {
  const square: Corner[] = [['s0', 0, 0], ['s1', 10, 0], ['s2', 10, 10], ['s3', 0, 10]];
  const addEnclaveTo = (east: number) => {
    const root: DomainRoot = project([hist('S', [{ year: 0, features: [leafOf('S', square.map((c) => c[0]))], vertices: verts(square) }])]);
    const target = featuresAt(root, Y(100)).find((f) => f.id === F('S'));
    if (target === undefined || target.kind !== FEATURE_KIND.Leaf) throw new Error('面が無い');
    let n = 0;
    const ids = { nextVertexId: () => asVertexId(`e-v-${String((n += 1))}`), nextRingId: () => asRingId(`e-r-${String((n += 1))}`) };
    const added = addRing(target, RING_ADD_MODE.Enclave, band(east).map(([, lon, lat]) => ({ lon, lat })), verticesAt(root, Y(100)), ids);
    if (added.status !== RING_COMMAND_STATUS.Ok) throw new Error(`飛び地を組めない: ${JSON.stringify(added)}`);
    const binding = createLiveShapeEditBinding({ getRoot: () => root, ...ids }, UI_COMMAND_LABEL.RingAdd);
    return binding.startProcess(createEditProposal(F('S'), Y(100), snapshotForLeaf(added.feature, added.vertices)));
  };

  it('経度 -180〜190 の飛び地は確定しない', () => {
    const result = addEnclaveTo(190);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status === PROCESS_STATUS.Rejected) expect(editRejectionMessage(result)).toContain(SELF_CROSS);
  });

  it('経度 -180〜179.9 の飛び地は確定する', () => {
    expect(addEnclaveTo(179.9).status).toBe(PROCESS_STATUS.Committed);
  });
});
