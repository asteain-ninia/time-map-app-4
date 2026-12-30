// 作図中の吸着と FR-29 の **供給元**（`snap-ports.ts`）の単体テスト。
//
// ここが守るのは 3 つ。
//  1. **吸着は「押した位置と同じ周回」の座標を返し、保存する体は元の値を別に運ぶ。**
//     日付変更線をまたいで描いているとき、この 2 つは 360 度ちょうど食い違う。片方に
//     揃えると、①下書きの中に 360 度の飛びが生まれて N-51 が誤爆する（利用者から見れば
//     小さな形なのに「世界を半周以上します」と断られる）か、②同じ id を指す 2 つの地物の
//     体が食い違って読み込みの整合チェックに引っかかる、のどちらかが起きる。
//  2. **吸着の ON/OFF はここ 1 か所で見る**（呼び出し側で二重に判定しない）。
//  3. **FR-29 の「末端地物」は子を持たない leaf**（排他検証と同じ定義。`spatial/terminals.ts`）。
//     子を持つ面は排他検証の対象外なので、その内側でも頂点を置ける。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createEditProposal } from '../../domain/consistency/index';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import {
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  withParentId,
  type Feature, type LeafFeature,
} from '../../domain/feature';
import {
  B191_ABSENT_YEAR,
  B191_CHILD,
  B191_PARENT,
  B191_RETURNED_YEAR,
  b191Root,
} from '../../domain/hierarchy/fixtures-b191';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, type Vertex } from '../../domain/vertex';
import { ADD_TOOL_KIND, type AddSnapshot } from '../../domain/add/index';
import type { Camera, Viewport } from '../../render';
import { DEFAULT_FILTER_STATE, setIndividualHidden } from '../discovery/index';
import type { DomainRoot } from '../consistency-context';
import { aggOf, F, hist, leafOf, project, verts, Y } from '../fixtures-vanish-shape';
import { box, circle, face, N, oneYear } from '../fixtures-world-circling';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';

import { createAddSnapPorts, type AddSnapContext } from './snap-ports';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const time = timePointYear(0);

function emptyProject(): DomainRoot {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** `size` 度四方の正方形の面。左下が (ox, oy)。 */
function squareLeaf(
  idRaw: string,
  vPrefix: string,
  ox: number,
  oy: number,
  size: number,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [0, 0],
    [size, 0],
    [size, size],
    [0, size],
  ];
  const vertices = corners.map((c, i) =>
    createVertex(asVertexId(`${vPrefix}-${i}`), { lon: c[0]! + ox, lat: c[1]! + oy }),
  );
  const ring = createTerritoryRing(
    asRingId(`r-${idRaw}`),
    vertices.map((v) => v.id),
  );
  const feature = createLeafFeature(
    asFeatureId(idRaw),
    createBasicAttributes(idRaw, 0, 0),
    color,
    createShape([ring]),
  );
  return { feature, vertices };
}

/** 点情報を 1 つ確定する（D6 の検査用）。 */
function commitPoint(
  root: DomainRoot,
  idRaw: string,
  vId: string,
  lon: number,
  lat: number,
): DomainRoot {
  const v = createVertex(asVertexId(vId), { lon, lat });
  const feature = createPointFeature(
    asFeatureId(idRaw),
    createBasicAttributes(idRaw, 0, 0),
    color,
    v.id,
  );
  return commit(root, { feature, vertices: [v] });
}

/** 線情報を 1 つ確定する（頂点 id は `${vPrefix}-${i}`）。 */
function commitLine(
  root: DomainRoot,
  idRaw: string,
  vPrefix: string,
  coords: readonly (readonly [number, number])[],
): DomainRoot {
  const vertices = coords.map(([lon, lat], i) => createVertex(asVertexId(`${vPrefix}-${i}`), { lon, lat }));
  const feature = createLineFeature(
    asFeatureId(idRaw),
    createBasicAttributes(idRaw, 0, 0),
    color,
    vertices.map((v) => v.id),
  );
  return commit(root, { feature, vertices });
}

function commit(root: DomainRoot, f: { feature: Feature; vertices: Vertex[] }): DomainRoot {
  const snapshot: AddSnapshot = {
    feature: f.feature,
    vertices: f.vertices,
    sharedCandidateIds: new Map(),
  };
  return applyAddProposal(root, createEditProposal(f.feature.id, time, snapshot));
}

function portsFor(
  root: DomainRoot,
  camera: Camera,
  snap = { enabled: true, vertex: true, tolerancePx: 12 },
) {
  const viewport: Viewport = { widthCss: 200, heightCss: 200, devicePixelRatio: 1 };
  const ctx: AddSnapContext = {
    root,
    time,
    displayControl: DEFAULT_DISPLAY_CONTROL,
    filter: DEFAULT_FILTER_STATE,
    snap,
  };
  return createAddSnapPorts({
    readContext: () => ctx,
    readCamera: () => ({ camera, viewport }),
  });
}

describe('createAddSnapPorts — 地物の名前', () => {
  it('名前の欄が内部 id と同じなら、名前が無いものとして返す', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    expect(ports.featureNameOf(asFeatureId('f-a'))).toBeNull();
  });
});

describe('createAddSnapPorts — 吸着（FR-31）', () => {
  it('許容内の既存の頂点に当たると、その頂点と持ち主を返す', () => {
    const leaf = squareLeaf('f-a', 'v-a', 0, 0, 4);
    const root = commit(emptyProject(), leaf);
    // 10 px/度・中心 (2,2) の 200×200。(4,4) は画面の (120, 80)。
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    // 頂点 (4,4) の 0.5 度 ＝ 5px 外を押す。
    const hit = ports.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Face);
    expect(hit).not.toBeNull();
    expect(hit?.coordinate).toEqual({ lon: 4, lat: 4 });
    expect(hit?.featureId).toBe(asFeatureId('f-a'));
    expect(hit?.vertexId).toBe(asVertexId('v-a-2'));
  });

  it('許容の外なら null（吸着しない）', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    // 3 度 ＝ 30px 離れている（許容 12px の外）。
    expect(ports.resolveProximity({ lon: 7, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
  });

  it('吸着を切ってあれば、当たる場所でも null（判定はここ 1 か所）', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const off = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 }, {
      enabled: false,
      vertex: true,
      tolerancePx: 12,
    });
    expect(off.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
    const noVertex = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 }, {
      enabled: true,
      vertex: false,
      tolerancePx: 12,
    });
    expect(noVertex.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
  });

  it('許容 px を狭めると、同じクリックで吸着しなくなる', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const wide = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    const narrow = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 }, {
      enabled: true,
      vertex: true,
      tolerancePx: 2,
    });
    expect(wide.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Face)).not.toBeNull();
    expect(narrow.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
  });

  it('B102: 全体図では許容 px の内側でも、地図上の上限の度数より遠い頂点へは吸着しない', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const wide = { enabled: true, vertex: true, tolerancePx: 50 };
    // 2 px/度。頂点 (4,4) から 8 度 ＝ 16px。許容 50px の内側で、上限 7.4 度の外。
    const low = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 2 }, wide);
    expect(low.resolveProximity({ lon: 12, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
    // 7 度なら上限の内側。
    expect(low.resolveProximity({ lon: 11, lat: 4 }, ADD_TOOL_KIND.Face)?.vertexId).toBe(asVertexId('v-a-2'));
    // 寄った表示（10 px/度）では許容の 50px がそのまま効く。3 度 ＝ 30px。
    const high = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 }, wide);
    expect(high.resolveProximity({ lon: 7, lat: 4 }, ADD_TOOL_KIND.Face)?.vertexId).toBe(asVertexId('v-a-2'));
  });

  it('B102: 日付変更線の向こうの頂点も、上限の度数は最短の向きで測る', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', -177, 0, 4));
    const wide = { enabled: true, vertex: true, tolerancePx: 50 };
    const ports = portsFor(root, { centerLon: 180, centerLat: 2, zoom: 2 }, wide);
    // 頂点 (-177, 4) の複製は 183 度。そこから 7 度は内側、8 度は外。
    expect(ports.resolveProximity({ lon: 176, lat: 4 }, ADD_TOOL_KIND.Face)?.vertexId).toBe(asVertexId('v-a-3'));
    expect(ports.resolveProximity({ lon: 175, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
  });

  it('**日付変更線の向こうで描いているときは、押した位置と同じ周回へ寄せて返す**', () => {
    // 保存されている頂点の 1 つは lon = -173。地図は **1 周回東**の 187 度あたりを
    // 見ている（＝ 日付変更線の向こうへパンして描いている状態）。
    const leaf = squareLeaf('f-a', 'v-a', -177, 0, 4);
    const root = commit(emptyProject(), leaf);
    const ports = portsFor(root, { centerLon: 187, centerLat: 2, zoom: 10 });
    // -173 の複製は 187 に描かれている。その 0.5 度（5px）外を押す。
    const hit = ports.resolveProximity({ lon: 186.5, lat: 4 }, ADD_TOOL_KIND.Face);
    expect(hit).not.toBeNull();
    // 下書きへ入れる座標は **押した位置と同じ周回**（187）。ここを元の値のままにすると、隣の
    // 頂点との経度差が 360 度近くになり、N-51 が誤動作する。
    expect(hit?.coordinate.lon).toBeCloseTo(187, 6);
    // 保存する体は **元の値**（-173）。共有頂点は同じ id を 2 つの地物が指すので、
    // 体が食い違ってはいけない。
    expect(hit?.bodyCoordinate.lon).toBeCloseTo(-173, 6);
    // 2 つはちょうど 1 周回ぶん違う。
    expect(hit!.coordinate.lon - hit!.bodyCoordinate.lon).toBeCloseTo(360, 6);
  });

  it('同じ周回で描いているときは、2 つの座標が一致する（普通の場合は何も変わらない）', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    const hit = ports.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Face);
    expect(hit?.coordinate).toEqual(hit?.bodyCoordinate);
  });

  it('地図がまだ載っていなければ null（画面上の距離が定義できない）', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const ports = createAddSnapPorts({
      readContext: () => ({
        root,
        time,
        displayControl: DEFAULT_DISPLAY_CONTROL,
        filter: DEFAULT_FILTER_STATE,
        snap: { enabled: true, vertex: true, tolerancePx: 12 },
      }),
      readCamera: () => null,
    });
    expect(ports.resolveProximity({ lon: 4, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
  });
});

describe('createAddSnapPorts — 1 つの面として表示している国の下位領域の頂点（B678）', () => {
  // 国 N の下に、州 A（0〜4 度）と直轄領 B（4〜8 度）。どちらも国の土地として 1 つの面にまとまる。
  const root = project([
    hist('N', [{ year: 0, features: [aggOf('N')], vertices: [] }]),
    hist('A', [
      {
        year: 0,
        features: [leafOf('A', ['a0', 'b0', 'b3', 'a3'], { parent: 'N' })],
        vertices: verts([['a0', 0, 0], ['b0', 4, 0], ['b3', 4, 4], ['a3', 0, 4]]),
      },
    ]),
    hist('B', [
      {
        year: 0,
        features: [leafOf('B', ['b0', 'c0', 'c3', 'b3'], { parent: 'N', directDomain: true })],
        vertices: verts([['b0', 4, 0], ['c0', 8, 0], ['c3', 8, 4], ['b3', 4, 4]]),
      },
    ]),
  ]);
  const camera: Camera = { centerLon: 4, centerLat: 2, zoom: 10 };
  const portsWith = (context: Partial<AddSnapContext>) =>
    createAddSnapPorts({
      readContext: () => ({
        root,
        time,
        displayControl: DEFAULT_DISPLAY_CONTROL,
        filter: DEFAULT_FILTER_STATE,
        snap: { enabled: true, vertex: true, tolerancePx: 12 },
        ...context,
      }),
      readCamera: () => ({ camera, viewport: { widthCss: 200, heightCss: 200, devicePixelRatio: 1 } }),
    });

  it('表示の深さが 0 でも、下位領域と直轄領の頂点へ吸着する。相手は下位領域を表示しているときと同じ', () => {
    const shallow = portsWith({});
    const deep = portsWith({ displayControl: { ...DEFAULT_DISPLAY_CONTROL, globalDepth: 1 } });
    for (const [at, vertexId, owner] of [
      [{ lon: 0.5, lat: 4 }, 'a3', 'A'],
      [{ lon: 7.5, lat: 4 }, 'c3', 'B'],
      [{ lon: 4, lat: 0.5 }, 'b0', 'A'],
    ] as const) {
      const hit = shallow.resolveProximity(at, ADD_TOOL_KIND.Face);
      expect(hit?.vertexId).toBe(asVertexId(vertexId));
      expect(hit?.featureId).toBe(F(owner));
      expect(hit).toEqual(deep.resolveProximity(at, ADD_TOOL_KIND.Face));
    }
  });

  it('同じ位置に別々の頂点があるときも、表示の深さによらず同じ頂点へ吸着する', () => {
    // 国でない面 C が、州 A の角 (0,4) と同じ位置に、自分の頂点を持つ。
    const lone = hist('C', [{
      year: 0,
      features: [leafOf('C', ['a3-c', 'c5', 'c6'])],
      vertices: verts([['a3-c', 0, 4], ['c5', 0, 8], ['c6', -4, 8]]),
    }]);
    for (const histories of [[lone, ...root.histories], [...root.histories, lone]]) {
      const hitAt = (globalDepth: number) =>
        portsWith({ root: { ...root, histories }, displayControl: { ...DEFAULT_DISPLAY_CONTROL, globalDepth } })
          .resolveProximity({ lon: 0.2, lat: 4 }, ADD_TOOL_KIND.Face);
      expect(hitAt(0)).not.toBeNull();
      expect(hitAt(0)).toEqual(hitAt(1));
    }
  });

  it('線を描いているときは、下位領域の頂点へ吸着しない（FR-30）', () => {
    expect(portsWith({}).resolveProximity({ lon: 0.5, lat: 4 }, ADD_TOOL_KIND.Line)).toBeNull();
  });

  it('候補から外した頂点へは吸着しない', () => {
    expect(
      portsWith({}).resolveProximity({ lon: 0.5, lat: 4 }, ADD_TOOL_KIND.Face, new Set([asVertexId('a3')])),
    ).toBeNull();
  });

  it('国か下位領域を非表示にしているときは、その下位領域の頂点へ吸着しない', () => {
    const hiding = (id: string) =>
      portsWith({ filter: setIndividualHidden(DEFAULT_FILTER_STATE, F(id), true) });
    expect(hiding('N').resolveProximity({ lon: 0.5, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
    expect(hiding('A').resolveProximity({ lon: 0.5, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
    // A と B が共有する頂点は、見えている B の頂点として吸着する。
    expect(hiding('A').resolveProximity({ lon: 4, lat: 3.5 }, ADD_TOOL_KIND.Face)?.featureId).toBe(F('B'));
  });
});

describe('createAddSnapPorts — 吸着先は描いている地物と同じ種類だけ（FR-30）', () => {
  // 共有頂点を作れるのは面情報どうしと線情報どうしだけ。線を描いて面の頂点の近くで押しても、
  // 面を描いて線の頂点の近くで押しても、候補は出ない（吸着の印も出ない）。

  it('線を描いているとき、面の頂点の近くを押しても候補は出ない', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    expect(ports.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Line)).toBeNull();
    // 同じ場所でも、面を描いているなら吸着する（場所のせいではない）。
    expect(ports.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Face)?.vertexId).toBe(
      asVertexId('v-a-2'),
    );
  });

  it('面を描いているとき、線の頂点の近くを押しても候補は出ない', () => {
    const root = commitLine(emptyProject(), 'l-a', 'v-l', [
      [0, 0],
      [4, 4],
    ]);
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    expect(ports.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Face)).toBeNull();
    // 線を描いているなら、線の頂点へ吸着する（線情報どうしの共有は残っている）。
    const hit = ports.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Line);
    expect(hit?.featureId).toBe(asFeatureId('l-a'));
    expect(hit?.vertexId).toBe(asVertexId('v-l-1'));
  });

  it('手前に別の種類の頂点があっても、その後ろの同じ種類の頂点へ吸着する', () => {
    // 面の角 (4,4) と、それより押した点に近い線の頂点 (4.4,4)。
    let root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    root = commitLine(root, 'l-a', 'v-l', [
      [4.4, 4],
      [8, 8],
    ]);
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    const asFace = ports.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Face);
    expect(asFace?.featureId).toBe(asFeatureId('f-a'));
    expect(asFace?.vertexId).toBe(asVertexId('v-a-2'));
    const asLine = ports.resolveProximity({ lon: 4.3, lat: 4 }, ADD_TOOL_KIND.Line);
    expect(asLine?.featureId).toBe(asFeatureId('l-a'));
    expect(asLine?.vertexId).toBe(asVertexId('v-l-0'));
  });

  it('点を置く道具は、どの頂点にも吸着しない', () => {
    let root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    root = commitLine(root, 'l-a', 'v-l', [
      [0, 4],
      [4, 8],
    ]);
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    expect(ports.resolveProximity({ lon: 4.5, lat: 4 }, ADD_TOOL_KIND.Point)).toBeNull();
    expect(ports.resolveProximity({ lon: 0, lat: 4 }, ADD_TOOL_KIND.Point)).toBeNull();
  });
});

describe('createAddSnapPorts — FR-29 の末端判定', () => {
  it('子を持たない面の内側は「末端の内側」', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    const [hit] = ports.terminalsAt({ lon: 2, lat: 2 });
    expect(hit?.featureId).toBe(asFeatureId('f-a'));
    // 材料の名前の欄は内部 id と同じなので、名前が無いものとして返す。
    expect(hit?.name).toBeNull();
    expect(hit?.onBoundary).toBe(false);
  });

  it('境界の上は「内側」ではなく「線の上」として返る（増分 3 の手直し B1）', () => {
    // 初版はここで null を返していた。断らない点は同じだが、**入れ子の見分けに使えない**
    // ので、親の角へ吸着した瞬間に入れ子と認められなくなっていた（打つ順で結果が変わる）。
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    const [hit] = ports.terminalsAt({ lon: 0, lat: 0 });
    expect(hit?.featureId).toBe(asFeatureId('f-a'));
    expect(hit?.onBoundary).toBe(true);
  });

  it('D6: 点情報の頂点には、面でも線でも吸着しない', () => {
    // 国境の角を都市（点情報）と共有すると、国境を動かすたびに都市が動く。点情報は
    // どの地物とも頂点を共有しない（FR-30）。
    const leaf = squareLeaf('f-a', 'v-a', 0, 0, 4);
    let root = commit(emptyProject(), leaf);
    root = commitPoint(root, 'pt-city', 'v-city', 2, 2);
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    // 都市の真上を狙っても吸着しない。
    expect(ports.resolveProximity({ lon: 2, lat: 2 }, ADD_TOOL_KIND.Face)).toBeNull();
    expect(ports.resolveProximity({ lon: 2, lat: 2 }, ADD_TOOL_KIND.Line)).toBeNull();
    // 面の角には今までどおり吸着する。
    const onCorner = ports.resolveProximity({ lon: 0, lat: 0 }, ADD_TOOL_KIND.Face);
    expect(onCorner?.featureId).toBe(asFeatureId('f-a'));
  });

  it('B2: 形を含む面を **内側から外側の順** で返す（2 人目以降の子でも既定が決まる）', () => {
    // 実測（再検証 r3）: 「一意なら既定」だと、含む面が「1 人目の子＋親」の 2 つになる 2 人目以降で
    // 既定が入らず、そのまま「上位領域なし」で保存されていた。
    const parent = squareLeaf('f-parent', 'v-p', 0, 0, 10);
    let root = commit(emptyProject(), parent);
    const childBase = squareLeaf('f-child', 'v-c', 2, 2, 6); // 親の内側
    root = commit(root, { feature: withParentId(childBase.feature, asFeatureId('f-parent')), vertices: childBase.vertices });
    const ports = portsFor(root, { centerLon: 5, centerLat: 5, zoom: 10 });
    // 子の内側の点だけで描いた形は「子 → 親」の順に返る。
    const inChild = ports.facesContaining([
      { lon: 4, lat: 4 },
      { lon: 6, lat: 4 },
      { lon: 5, lat: 6 },
    ]);
    expect(inChild).toEqual([asFeatureId('f-child'), asFeatureId('f-parent')]);
    // 親の内側だが子の外の点だけなら「親」だけ。
    const inParentOnly = ports.facesContaining([
      { lon: 1, lat: 1 },
      { lon: 1.5, lat: 1 },
      { lon: 1, lat: 1.5 },
    ]);
    expect(inParentOnly).toEqual([asFeatureId('f-parent')]);
    // またぐ形（子の中と、子の外＝親だけ）は共通の「親」だけになる。
    const straddling = ports.facesContaining([
      { lon: 4, lat: 4 },
      { lon: 1, lat: 1 },
    ]);
    expect(straddling).toEqual([asFeatureId('f-parent')]);
    // 1 点でも外に出たら空。
    expect(ports.facesContaining([{ lon: 4, lat: 4 }, { lon: 50, lat: 50 }])).toEqual([]);
  });

  it('どの面にも触れていない場所は空', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    expect(ports.terminalsAt({ lon: 50, lat: 50 })).toEqual([]);
  });

  it('**子を持つ面の内側は塞がない**（排他検証と同じ定義＝子を持たない leaf）', () => {
    const parent = squareLeaf('f-parent', 'v-p', 0, 0, 10);
    let root = commit(emptyProject(), parent);
    const childBase = squareLeaf('f-child', 'v-c', 2, 2, 2);
    const child = {
      feature: withParentId(childBase.feature, asFeatureId('f-parent')),
      vertices: childBase.vertices,
    };
    root = commit(root, child);
    const ports = portsFor(root, { centerLon: 5, centerLat: 5, zoom: 10 });
    // 親の内側だが子の外側の点。親は子を持つので末端ではない ⇒ 塞がない。
    expect(ports.terminalsAt({ lon: 8, lat: 8 })).toEqual([]);
    // 子そのものの内側は末端なので塞ぐ。
    expect(ports.terminalsAt({ lon: 3, lat: 3 })[0]?.featureId).toBe(asFeatureId('f-child'));
  });

  it('どの面の内側でもなければ空', () => {
    const root = commit(emptyProject(), squareLeaf('f-a', 'v-a', 0, 0, 4));
    const ports = portsFor(root, { centerLon: 2, centerLat: 2, zoom: 10 });
    expect(ports.terminalsAt({ lon: 50, lat: 50 })).toEqual([]);
  });
});

// B191: 上位領域がその年に存在しないとき、その下位領域は最上位として扱う。描いた形を含む面の候補に、その年に
// 存在しない上位領域を入れない（候補は「いま描いた形を丸ごと含む面」なので、存在しない面は含めない）。
describe('createAddSnapPorts — その年に存在しない上位領域（B191）', () => {
  const portsAt = (year: number) => {
    const ctx: AddSnapContext = {
      root: b191Root(),
      time: timePointYear(year),
      displayControl: DEFAULT_DISPLAY_CONTROL,
      filter: DEFAULT_FILTER_STATE,
      snap: { enabled: true, vertex: true, tolerancePx: 12 },
    };
    return createAddSnapPorts({ readContext: () => ctx, readCamera: () => null });
  };
  // C（(10,10)-(20,20)）の内側の 3 点。
  const insideC = [
    { lon: 12, lat: 12 },
    { lon: 18, lat: 12 },
    { lon: 15, lat: 18 },
  ];

  it('上位領域が存在しない年は、下位領域だけを返し、上位領域の id を返さない', () => {
    expect(portsAt(B191_ABSENT_YEAR).facesContaining(insideC)).toEqual([B191_CHILD]);
  });

  it('上位領域が戻った年は、下位領域 → 上位領域の順に返す', () => {
    expect(portsAt(B191_RETURNED_YEAR).facesContaining(insideC)).toEqual([B191_CHILD, B191_PARENT]);
  });
});

describe('createAddSnapPorts — 世界を一周する輪郭を持つ国の内側（FR-07）', () => {
  // 国 A は北緯 60 度より北の全部で、北緯 80 度までの範囲に普通の穴を 1 つ持つ。
  const portsOf = (...faces: Parameters<typeof oneYear>[0][]) => {
    const ctx: AddSnapContext = {
      root: project(faces.map(oneYear)),
      time: Y(1000),
      displayControl: DEFAULT_DISPLAY_CONTROL,
      filter: DEFAULT_FILTER_STATE,
      snap: { enabled: true, vertex: true, tolerancePx: 12 },
    };
    return createAddSnapPorts({ readContext: () => ctx, readCamera: () => null });
  };
  const A = face('A', circle(60, N), [box(40, 70, 60, 80)]);

  it.each([
    ['土地の中', 10, 70, false], ['経度 180 度の近く', 179.9, 70, false], ['地図を 1 周送った所', 370, 70, false],
    ['海岸線の頂点', 120, 60, true], ['海岸線の辺', 50, 60, true], ['穴の縁', 50, 70, true],
  ])('%sは、国 A の内側か線の上と答える', (_, lon, lat, onBoundary) => {
    expect(portsOf(A).terminalsAt({ lon, lat })).toMatchObject([{ featureId: F('A'), onBoundary }]);
  });

  it.each([['海', 10, 50], ['穴の中', 50, 75]])('%sでは、どの国の内側とも答えない', (_, lon, lat) => {
    expect(portsOf(A).terminalsAt({ lon, lat })).toEqual([]);
  });

  it('全部の頂点が内側か海岸線の上にある形は、国 A を上位領域の既定にする', () => {
    const at = (points: readonly (readonly [number, number])[]) =>
      portsOf(A).facesContaining(points.map(([lon, lat]) => ({ lon, lat })));
    expect(at([[10, 65], [30, 65], [20, 75]])).toEqual([F('A')]);
    expect(at([[0, 60], [120, 60], [20, 75]])).toEqual([F('A')]);
    expect(at([[10, 55], [30, 65], [20, 75]])).toEqual([]);
  });

  it('下位領域を持つ国の、下位領域の無い所は塞がない', () => {
    const child = face('B', box(10, 65, 30, 75), [], [], { parent: 'A' });
    const ports = portsOf(A, child);
    expect(ports.terminalsAt({ lon: -90, lat: 70 })).toEqual([]);
    expect(ports.facesContaining([{ lon: 20, lat: 70 }])).toEqual([F('B'), F('A')]);
  });
});

// B725: 隣の国との境の上の点は、両方の国の線の上にある。片方の国だけを見ると、もう片方の国の中に描いた形の既定が消える。
describe('createAddSnapPorts — 隣の国との境の角を使って描いた形（B725）', () => {
  type Points = readonly (readonly [number, number])[];
  const LEFT = face('L', { at: [[-40, 0], [0, 0], [0, 30], [-40, 30]] });
  const RIGHT = face('R', { at: [[0, 0], [40, 0], [40, 30], [0, 30]] });
  const facesOf = (faces: readonly Parameters<typeof oneYear>[0][], points: Points, aggregates: readonly string[] = []) => {
    const above = aggregates.map((id) => hist(id, [{ year: 1000, features: [aggOf(id)], vertices: [] }]));
    const ctx: AddSnapContext = {
      root: project([...above, ...faces.map(oneYear)]),
      time: Y(1000),
      displayControl: DEFAULT_DISPLAY_CONTROL,
      filter: DEFAULT_FILTER_STATE,
      snap: { enabled: true, vertex: true, tolerancePx: 12 },
    };
    return createAddSnapPorts({ readContext: () => ctx, readCamera: () => null })
      .facesContaining(points.map(([lon, lat]) => ({ lon, lat })));
  };
  const IN_LEFT: Points = [[0, 0], [0, 30], [-20, 30], [-20, 0]];
  const IN_RIGHT: Points = [[0, 0], [20, 0], [20, 30], [0, 30]];

  it.each([['左国が先', [LEFT, RIGHT]], ['右国が先', [RIGHT, LEFT]]])('描いた側の国を返す（%s）', (_, faces) => {
    expect(facesOf(faces, IN_LEFT)).toEqual([F('L')]);
    expect(facesOf(faces, IN_RIGHT)).toEqual([F('R')]);
    // 境の角を最後に置いても、内側の点が混ざっても同じ。
    expect(facesOf(faces, [[-20, 30], [-20, 0], [0, 0], [0, 30]])).toEqual([F('L')]);
    expect(facesOf(faces, [[0, 0], [0, 30], [-20, 15]])).toEqual([F('L')]);
  });

  it('両方の国に当てはまる形では、後に描かれる国を先に返す', () => {
    const onBorder: Points = [[0, 0], [0, 10], [0, 30]];
    expect(facesOf([LEFT, RIGHT], onBorder)).toEqual([F('R'), F('L')]);
    expect(facesOf([RIGHT, LEFT], onBorder)).toEqual([F('L'), F('R')]);
  });

  it('両方の国にまたがる形では、どちらの国も返さない', () => {
    expect(facesOf([LEFT, RIGHT], [[0, 0], [20, 0], [-20, 30]])).toEqual([]);
  });

  it('隣り合う州の境の角を使った形は、描いた側の州、上位領域の順に返す', () => {
    const child = (id: string, west: number) =>
      face(id, { at: [[west, 0], [west + 20, 0], [west + 20, 30], [west, 30]] }, [], [], { parent: 'P' });
    const root = [child('A', -40), child('B', -20), RIGHT];
    expect(facesOf(root, [[-20, 0], [-20, 30], [-30, 30], [-30, 0]], ['P'])).toEqual([F('A'), F('P')]);
    // 2 つの州にまたがる形は、上位領域だけになる。右国との境の角を含んでも同じ。
    expect(facesOf(root, [[0, 0], [0, 30], [-30, 15]], ['P'])).toEqual([F('P')]);
  });

  // B743: 置いた点が全部その国の線の上にあっても、湾を埋める形は国の土地に重ならない。
  describe('海岸の頂点だけを使って湾を埋めた形（B743）', () => {
    /** 北へ開いた湾 (10,10)-(20,30) を持つ国。`east` だけ東へずらす。 */
    const bayCountry = (id: string, east = 0, parent?: string) =>
      face(id, { at: [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [10, 10], [10, 30], [0, 30]].map(([x, y]) => [x! + east, y!] as const) },
        [], [], parent === undefined ? {} : { parent });
    const BAY: Points = [[10, 10], [20, 10], [20, 30], [10, 30]];

    it('湾を埋めた形には、その国もその上位領域も返さない', () => {
      expect(facesOf([bayCountry('C')], BAY)).toEqual([]);
      expect(facesOf([bayCountry('C', 0, 'P')], BAY, ['P'])).toEqual([]);
    });

    it('経度 180 度の線をまたぐ湾でも返さない', () => {
      const across = BAY.map(([x, y]) => [x + 165 > 180 ? x + 165 - 360 : x + 165, y] as const);
      expect(facesOf([bayCountry('C', 165)], across)).toEqual([]);
      // 地図を 2 周送って描いた形も、同じ場所の形として扱う。
      const inLand: Points = [[2, 2], [28, 2], [28, 8], [2, 8]];
      expect(facesOf([bayCountry('C')], BAY.map(([x, y]) => [x + 720, y] as const))).toEqual([]);
      expect(facesOf([bayCountry('C')], inLand.map(([x, y]) => [x + 720, y] as const))).toEqual([F('C')]);
    });

    it('国の土地に一部でも重なる形には、今までどおりその国を返す', () => {
      expect(facesOf([bayCountry('C')], [[10, 10], [15, 5], [20, 10], [20, 30], [10, 30]])).toEqual([F('C')]);
    });

    it('海岸線の頂点を飛ばした分だけ細く重なる形には、見えない細さならその国を返さない', () => {
      const shore = (lat: number) =>
        face('C', { at: [[0, 0], [30, 0], [30, 30], [20, 30], [20, 10], [15, lat], [10, 10], [10, 30], [0, 30]] });
      expect(facesOf([shore(10.00005)], BAY)).toEqual([]);
      expect(facesOf([shore(10.001)], BAY)).toEqual([F('C')]);
      // 描いた形そのものが見えない細さなら、国の中に描いた形として扱う。
      expect(facesOf([shore(10)], [[2, 2], [8, 2], [8, 2.00005], [2, 2.00005]])).toEqual([F('C')]);
    });

    it('頂点の触れていない州にだけ重なる形には、上位領域だけを返す', () => {
      const bay = face('B', { at: [[10, 10], [20, 10], [20, 30], [10, 30]] }, [], [], { parent: 'P' });
      const inner = face('B', { at: [[12, 12], [18, 12], [18, 28], [12, 28]] }, [], [], { parent: 'P' });
      expect(facesOf([bayCountry('C', 0, 'P'), bay], BAY, ['P'])).toEqual([F('B'), F('P')]);
      expect(facesOf([bayCountry('C', 0, 'P'), inner], BAY, ['P'])).toEqual([F('P')]);
    });
  });
});
