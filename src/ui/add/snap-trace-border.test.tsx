// 隣の面の境を、頂点から頂点へ吸着でなぞって新しい面を描く（マニュアルの録画で見つけた不具合）。
//
// 練習の地図（Natural Earth 1:110m のチェコ）で、チェコの南の境の頂点を面の 2 点目以降として押すと、
// 押す前は「「チェコ」の頂点に合わせます」と予告するのに、押すと「ここは国「チェコ」の内側です」と断られた。
// 断られたのは両隣より北にある頂点（チェコの側から見て凹んだ角）だけで、1 点目としてなら置けた。
//
// 根は FR-29 の判定（`leavesAtPointIncludingBoundary`）が使う形にあった。判定は末端の形を
// `alignMultiPolygon` で連続の経度へ揃えてから厳密な `pointInPolygon` に掛けるが、揃える計算が
// 経度を「前の値＋差」で積み上げていたので、継ぎ目をまたがない輪でも経度が末尾の桁でずれた
// （34 頂点のうち 32 個）。吸着した点は保存された頂点の座標そのものなので、ずれた輪の上に載らず、
// 凹んだ角では「内側」、尖った角では「どの面にも触れていない」と答えていた。1 点目が通ったのは、
// 打った点が 0 個の下書きを入れ子の描き始めとして通す決まり（`terminalAroundAll`）のためである。
//
// 座標は練習の地図のチェコの輪をそのまま写した（6 桁の小数。整数の座標では積み上げてもずれない）。

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { ADD_TOOL_KIND, draftLookupCoordinates } from '../../domain/add/index';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createLeafFeature, referencedVertexIds, type Feature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { checkConsistency } from '../../domain/persistence/consistency';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import type { FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import type { Camera, Viewport } from '../../render';
import { createLiveAddBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { DEFAULT_FILTER_STATE } from '../discovery/index';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';

import { createAddSnapPorts, type AddSnapContext } from './snap-ports';
import { ADD_STRINGS, ADD_TEXT } from './strings';
import { ADD_PHASE, useAddTool } from './useAddTool';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const YEAR = timePointYear(1950);

/** 練習の地図のチェコの輪（頂点 id は練習の地図と同じ並び）。 */
const CZECH: readonly (readonly [string, number, number])[] = [
  ['v-0', 15.016996, 51.106674],
  ['v-1', 15.490972, 50.78473],
  ['v-2', 16.238627, 50.697733],
  ['v-3', 16.176253, 50.422607],
  ['v-4', 16.719476, 50.215747],
  ['v-5', 16.868769, 50.473974],
  ['v-6', 17.554567, 50.362146],
  ['v-7', 17.649445, 50.049038],
  ['v-8', 18.392914, 49.988629],
  ['v-9', 18.853144, 49.49623],
  ['v-a', 18.554971, 49.495015],
  ['v-b', 18.399994, 49.315001],
  ['v-c', 18.170498, 49.271515],
  ['v-d', 18.104973, 49.043983],
  ['v-e', 17.913512, 48.996493],
  ['v-f', 17.886485, 48.903475],
  ['v-g', 17.545007, 48.800019],
  ['v-h', 17.101985, 48.816969],
  ['v-i', 16.960288, 48.596982],
  ['v-j', 16.499283, 48.785808],
  ['v-k', 16.029647, 48.733899],
  ['v-l', 15.253416, 49.039074],
  ['v-m', 14.901447, 48.964402],
  ['v-n', 14.338898, 48.555305],
  ['v-o', 13.595946, 48.877172],
  ['v-p', 13.031329, 49.307068],
  ['v-q', 12.521024, 49.547415],
  ['v-r', 12.415191, 49.969121],
  ['v-s', 12.240111, 50.266338],
  ['v-t', 12.966837, 50.484076],
  ['v-u', 13.338132, 50.733234],
  ['v-v', 14.056228, 50.926918],
  ['v-w', 14.307013, 51.117268],
  ['v-x', 14.570718, 51.002339],
];

/** 日付変更線をまたぐ面（6 桁の小数。ずれは「保存した経度＋360 の整数倍」でも起きうる）。 */
const SEAM: readonly (readonly [string, number, number])[] = [
  ['s-0', 179.123457, 10.123457],
  ['s-1', -179.654321, 10.234567],
  ['s-2', -178.987654, 11.345678],
  ['s-3', -179.456789, 12.456789],
  ['s-4', 178.765432, 12.135791],
  ['s-5', 179.321987, 11.246802],
];

function leaf(name: string, corners: readonly (readonly [string, number, number])[], displayName: string = name) {
  const feature = createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(displayName, 1900, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), corners.map(([id]) => asVertexId(id)))]),
  );
  const vertices = corners.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));
  return { feature, vertices };
}

function history(f: { feature: Feature; vertices: readonly Vertex[] }): FeatureHistory {
  return {
    featureId: f.feature.id,
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${String(f.feature.id)}`), {
            features: [f.feature],
            vertices: createVertexStore(f.vertices),
          }),
          timePointYear(1900),
        ),
      ],
    },
  };
}

function project(...faces: { feature: Feature; vertices: readonly Vertex[] }[]): DomainRoot {
  return {
    histories: faces.map(history),
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

// 中心 (15.7, 48.9)・200 px/度。許容 12px は 0.06 度で、南の境の頂点どうし（0.36 度以上）は混ざらない。
const CAMERA: Camera = { centerLon: 15.7, centerLat: 48.9, zoom: 200 };
const VIEWPORT: Viewport = { widthCss: 800, heightCss: 600, devicePixelRatio: 1 };

function portsFor(root: DomainRoot, camera: Camera = CAMERA) {
  const ctx: AddSnapContext = {
    root,
    time: YEAR,
    displayControl: DEFAULT_DISPLAY_CONTROL,
    filter: DEFAULT_FILTER_STATE,
    snap: { enabled: true, vertex: true, tolerancePx: 12 },
  };
  return createAddSnapPorts({ readContext: () => ctx, readCamera: () => ({ camera, viewport: VIEWPORT }) });
}

const corner = (id: string) => {
  const c = CZECH.find(([v]) => v === id)!;
  return { lon: c[1], lat: c[2] };
};

describe('FR-29 の判定は、面の頂点そのものを「境界の上」と答える', () => {
  it('チェコの輪の全部の頂点で、境界の上（内側でも、どの面にも触れていない、でもない）', () => {
    const czech = leaf('czech', CZECH);
    const ports = portsFor(project(czech));
    const wrong = CZECH.filter(([, lon, lat]) => {
      const [hit] = ports.terminalsAt({ lon, lat });
      return hit === undefined || hit.featureId !== asFeatureId('czech') || hit.onBoundary !== true;
    }).map(([id]) => id);
    expect(wrong).toEqual([]);
  });

  it('日付変更線をまたぐ面でも、全部の頂点で境界の上', () => {
    const seam = leaf('seam', SEAM);
    const ports = portsFor(project(seam), { centerLon: 180, centerLat: 11, zoom: 200 });
    const wrong = SEAM.filter(([, lon, lat]) => {
      const [hit] = ports.terminalsAt({ lon, lat });
      return hit === undefined || hit.featureId !== asFeatureId('seam') || hit.onBoundary !== true;
    }).map(([id]) => id);
    expect(wrong).toEqual([]);
  });

  it('本当に内側の点は、今までどおり内側と答える', () => {
    const ports = portsFor(project(leaf('czech', CZECH)));
    const [hit] = ports.terminalsAt({ lon: 15.5, lat: 49.5 });
    expect(hit?.featureId).toBe(asFeatureId('czech'));
    expect(hit?.onBoundary).toBe(false);
  });
});

function drawingHook(root: DomainRoot, camera: Camera = CAMERA) {
  const ports = portsFor(root, camera);
  let n = 0;
  const binding = createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`bind-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`bind-r-${String((n += 1))}`),
  });
  let v = 0;
  let r = 0;
  const committed: { state: DomainRoot | null; featureId: FeatureId | null } = { state: null, featureId: null };
  const hook = renderHook(() =>
    useAddTool<DomainRoot>({
      currentTime: YEAR,
      gridSpacing: 10,
      ids: {
        nextFeatureId: () => asFeatureId('new-face'),
        nextVertexId: () => asVertexId(`new-v-${String((v += 1))}`),
      },
      nextRingId: () => asRingId(`new-r-${String((r += 1))}`),
      startProcess: (proposal) => binding.startProcess(proposal),
      onCommitted: (result, featureId) => {
        if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
        committed.state = result.state;
        committed.featureId = featureId;
      },
      resolveProximity: ports.resolveProximity,
      terminalsAt: ports.terminalsAt,
    }),
  );
  act(() => hook.result.current.start(ADD_TOOL_KIND.Face));
  return { hook, committed };
}

// 押す位置は頂点から 0.01 度（2px）北。吸着の許容の内側で、チェコの凹んだ角では内側に当たる場所。
const near = (id: string) => ({ lon: corner(id).lon, lat: corner(id).lat + 0.01 });

describe('隣の境を頂点から頂点へなぞって面を描く', () => {
  it('南の境の 4 頂点（v-m → v-l → v-k → v-j）を吸着でなぞった面が確定し、4 頂点をチェコと共有する', () => {
    const root = project(leaf('czech', CZECH));
    const { hook, committed } = drawingHook(root);
    const place = (c: { lon: number; lat: number }) => act(() => hook.result.current.placeAt(c));

    place({ lon: 14.95, lat: 48.5 }); // 空いた陸
    for (const id of ['v-m', 'v-l', 'v-k', 'v-j']) {
      place(near(id));
      expect(hook.result.current.message).toBeNull();
    }
    place({ lon: 16.45, lat: 48.5 }); // 空いた陸
    const session = hook.result.current.session!;
    expect(session.vertices.map((p) => p.sharedVertexId ?? null)).toEqual([
      null,
      asVertexId('v-m'),
      asVertexId('v-l'),
      asVertexId('v-k'),
      asVertexId('v-j'),
      null,
    ]);
    // 吸着した点は、チェコに触れていると記録される。
    expect(session.vertices.slice(1, 5).map((p) => p.touchingTerminalIds)).toEqual(
      Array.from({ length: 4 }, () => [asFeatureId('czech')]),
    );

    act(() => hook.result.current.completeShape());
    expect(hook.result.current.phase).toBe(ADD_PHASE.PropertyForm);
    act(() =>
      hook.result.current.save({ attributes: createBasicAttributes('新しい面', 1950, 9999), color: COLOR }),
    );
    // 確定した（重なりの解決へ止まらず、断られもしない）。onCommitted は確定したときだけ呼ばれる。
    expect(hook.result.current.phase).toBe(ADD_PHASE.Idle);
    expect(committed.featureId).toBe(asFeatureId('new-face'));
    const after = committed.state!;

    // 新しい面はチェコの 4 頂点を同じ id で引く（共有頂点）。
    const added = after.histories
      .find((h) => h.featureId === asFeatureId('new-face'))!
      .series.entries[0]!.anchor.snapshot.features.find((f) => f.id === asFeatureId('new-face'))!;
    expect(referencedVertexIds(added)).toEqual(
      expect.arrayContaining(['v-m', 'v-l', 'v-k', 'v-j'].map((id) => asVertexId(id))),
    );
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    expect(checkBeforeSave(after, calendar)).toEqual([]);
  });

  it('逆向き（v-j → v-k → v-l → v-m）でもなぞれる', () => {
    const { hook } = drawingHook(project(leaf('czech', CZECH)));
    act(() => hook.result.current.placeAt({ lon: 16.45, lat: 48.5 }));
    for (const id of ['v-j', 'v-k', 'v-l', 'v-m']) {
      act(() => hook.result.current.placeAt(near(id)));
      expect(hook.result.current.message).toBeNull();
    }
    expect(hook.result.current.session!.vertices).toHaveLength(5);
  });

  it('地図を 1 周東へ送った所（経度 +360）で描いても、同じようになぞれる', () => {
    // 吸着は押した位置と同じ周回の座標（頂点の経度 + 360）を返し、FR-29 の判定はそれを正準の周回へ
    // 戻してから照合する。戻した値が保存された経度と末尾の桁で食い違うと、同じ形で断られる。
    const root = project(leaf('czech', CZECH));
    const { hook } = drawingHook(root, { ...CAMERA, centerLon: CAMERA.centerLon + 360 });
    const east = (c: { lon: number; lat: number }) => ({ lon: c.lon + 360, lat: c.lat });
    act(() => hook.result.current.placeAt(east({ lon: 14.95, lat: 48.5 })));
    for (const id of ['v-m', 'v-l', 'v-k', 'v-j']) {
      act(() => hook.result.current.placeAt(east(near(id))));
      expect(hook.result.current.message).toBeNull();
    }
    const session = hook.result.current.session!;
    expect(session.vertices.slice(1).map((p) => [p.sharedVertexId ?? null, p.touchingTerminalIds])).toEqual(
      ['v-m', 'v-l', 'v-k', 'v-j'].map((id) => [asVertexId(id), [asFeatureId('czech')]]),
    );
  });

  it('境をなぞらずにチェコの内側を押すと、今までどおり断る', () => {
    const { hook } = drawingHook(project(leaf('czech', CZECH, 'チェコ')));
    act(() => hook.result.current.placeAt({ lon: 14.95, lat: 48.5 }));
    act(() => hook.result.current.placeAt({ lon: 15.5, lat: 49.5 }));
    expect(hook.result.current.message).toBe(ADD_STRINGS.insideTerminalRefused(ADD_TEXT.quotedName('チェコ')));
    expect(hook.result.current.session!.vertices).toHaveLength(1);
  });
});

describe('チェコの内側から頂点へ吸着して入れ子を描くと、既定の上位領域にチェコが入る', () => {
  // 上位領域の既定値は `AddToolController` が、確定した下書きの座標を `facesContaining` に渡して
  // 決める。地図を 1 周送って描くと、吸着した頂点の下書きの座標は「保存された経度 + 360」になり、
  // 判定はそれを戻して（- 360）から厳密に照合する。足して引いた値が末尾の桁で食い違うと、頂点が
  // チェコの線の上に乗らず、含む面が無いことになる。
  const nestingDraft = (id: string, shift: number) => {
    const camera: Camera = { centerLon: 15.5 + shift, centerLat: 49.8, zoom: 100 };
    const { hook } = drawingHook(project(leaf('czech', CZECH)), camera);
    const at = (c: { lon: number; lat: number }) => ({ lon: c.lon + shift, lat: c.lat });
    act(() => hook.result.current.placeAt(at({ lon: 15.5, lat: 49.8 })));
    act(() => hook.result.current.placeAt(at(corner(id))));
    act(() => hook.result.current.placeAt(at({ lon: 15.6, lat: 49.6 })));
    expect(hook.result.current.session!.vertices[1]?.sharedVertexId).toBe(asVertexId(id));
    act(() => hook.result.current.completeShape());
    return { draft: hook.result.current.draft!, ports: portsFor(project(leaf('czech', CZECH)), camera) };
  };
  const missing = (shift: number) =>
    CZECH.filter(([id]) => {
      const { draft, ports } = nestingDraft(id, shift);
      return !ports.facesContaining(draftLookupCoordinates(draft)).includes(asFeatureId('czech'));
    }).map(([id]) => id);

  it('正準の周で描くと、34 頂点のどれへ吸着しても入る', () => {
    expect(missing(0)).toEqual([]);
  });

  it('地図を 1 周東へ送って描いても、34 頂点のどれへ吸着しても入る', () => {
    expect(missing(360)).toEqual([]);
  });
});
