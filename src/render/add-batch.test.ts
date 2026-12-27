import { describe, expect, it } from 'vitest';

import {
  ADD_TOOL_KIND,
  circleWorld,
  flipLandSide,
  placeVertex,
  pressFirst,
  startSession,
  updatePreview,
} from '../domain/add/index';

import { DEFAULT_ADD_STYLE, buildAddPrimitives } from './add-batch';

const C = (lon: number, lat: number) => ({ lon, lat });

function face3() {
  let s = startSession(ADD_TOOL_KIND.Face);
  s = placeVertex(s, C(0, 0));
  s = placeVertex(s, C(2, 0));
  s = placeVertex(s, C(1, 2));
  return s;
}

describe('buildAddPrimitives (FR-78 / 教訓 5.18)', () => {
  it('a null session yields an empty frame', () => {
    expect(buildAddPrimitives(null)).toEqual([]);
  });

  it('draws a marker per placed vertex', () => {
    let s = startSession(ADD_TOOL_KIND.Line);
    s = placeVertex(s, C(0, 0));
    s = placeVertex(s, C(1, 1));
    const prims = buildAddPrimitives(s);
    const markers = prims.filter((p) => p.kind === 'point');
    expect(markers).toHaveLength(2);
  });

  it('draws the placed-edge polyline for line/face (≥2 vertices)', () => {
    let s = startSession(ADD_TOOL_KIND.Line);
    s = placeVertex(s, C(0, 0));
    s = placeVertex(s, C(1, 1));
    const lines = buildAddPrimitives(s).filter((p) => p.kind === 'line');
    expect(lines.length).toBeGreaterThanOrEqual(1);
  });

  it('a face closing line is TRANSLUCENT and only drawn once closable (≥3)', () => {
    // 2 vertices: not closable yet — no closing line.
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(0, 0));
    s = placeVertex(s, C(2, 0));
    const closingStroke = DEFAULT_ADD_STYLE.closingStroke;
    const before = buildAddPrimitives(s).filter(
      (p) => p.kind === 'line' && p.stroke === closingStroke,
    );
    expect(before).toHaveLength(0);

    // 3 vertices: closing line appears, with the translucent stroke.
    const s3 = face3();
    const closing = buildAddPrimitives(s3).filter(
      (p) => p.kind === 'line' && p.stroke === closingStroke,
    );
    expect(closing).toHaveLength(1);
    expect(closingStroke).toMatch(/rgba\(/);
  });

  it('a point tool never draws an edge or closing line', () => {
    let s = startSession(ADD_TOOL_KIND.Point);
    s = placeVertex(s, C(3, 3));
    s = updatePreview(s, C(4, 4));
    const lines = buildAddPrimitives(s).filter((p) => p.kind === 'line');
    expect(lines).toHaveLength(0);
  });

  it('draws a cursor-follow preview edge for line once a vertex + preview exist', () => {
    let s = startSession(ADD_TOOL_KIND.Line);
    s = placeVertex(s, C(0, 0));
    s = updatePreview(s, C(5, 5));
    const lines = buildAddPrimitives(s).filter((p) => p.kind === 'line');
    // The placed edge needs ≥2 vertices; with 1 vertex + preview the only line is
    // the preview edge.
    expect(lines).toHaveLength(1);
  });

  it('uses screen-fixed sizes (FR-17): marker radius / line width are px constants', () => {
    let s = startSession(ADD_TOOL_KIND.Line);
    s = placeVertex(s, C(0, 0));
    const marker = buildAddPrimitives(s).find((p) => p.kind === 'point');
    expect(marker && marker.kind === 'point' && marker.radiusPx).toBe(
      DEFAULT_ADD_STYLE.markerRadiusPx,
    );
  });
});

// --- 増分 3: 塗り（N-15）・琥珀の輪（吸着の予告）・赤い辺（N-51）--------------

describe('buildAddPrimitives — 描いている最中に見えるもの（増分 3）', () => {
  it('N-15: 面は 3 頂点そろうと半透明の塗りが出る（線だけでは形が読めなかった）', () => {
    const fills = buildAddPrimitives(face3()).filter((p) => p.kind === 'polygon');
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({ fill: DEFAULT_ADD_STYLE.draftFill });
  });

  it('N-15: 2 頂点までは塗らない（まだ面ではない）', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(0, 0));
    s = placeVertex(s, C(2, 0));
    expect(buildAddPrimitives(s).filter((p) => p.kind === 'polygon')).toHaveLength(0);
  });

  it('N-15: カーソルの位置も塗りの輪郭に入る（いま確定したらこの形、が読める）', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(0, 0));
    s = placeVertex(s, C(2, 0));
    s = updatePreview(s, C(1, 2));
    const fills = buildAddPrimitives(s).filter((p) => p.kind === 'polygon');
    expect(fills).toHaveLength(1);
    if (fills[0]?.kind === 'polygon') expect(fills[0].ring).toHaveLength(3);
  });

  it('閉じる辺は破線で描く（打った辺の実線と見分けが付く）', () => {
    const closing = buildAddPrimitives(face3()).find(
      (p) => p.kind === 'line' && p.stroke === DEFAULT_ADD_STYLE.closingStroke,
    );
    expect(closing).toBeDefined();
    if (closing?.kind === 'line') expect(closing.dashPx).toEqual(DEFAULT_ADD_STYLE.closingDashPx);
  });

  it('吸着の予告: 共有相手が居るときだけ、置かれる場所に琥珀の輪が出る', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(0, 0));
    // 押した場所は (5, 5) だが、置かれるのは吸着先の (4, 4)。輪は置かれる場所に描く。
    s = updatePreview(s, C(5, 5), {
      coordinate: C(4, 4),
      sharedCandidateId: 'f-1' as never,
    });
    const rings = buildAddPrimitives(s).filter((p) => p.kind === 'handle');
    expect(rings).toHaveLength(1);
    expect(rings[0]).toMatchObject({
      at: { lon: 4, lat: 4 },
      stroke: DEFAULT_ADD_STYLE.snapRingStroke,
      // 塗り透明 ＝ 純粋な輪（新しい primitive 種別を足さずに済ませている）。
      fill: 'rgba(0, 0, 0, 0)',
    });
  });

  it('吸着の予告: 共有相手が居ない（グリッド吸着・素の座標）なら輪は出ない', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(0, 0));
    s = updatePreview(s, C(5, 5), { coordinate: C(5, 5), sharedCandidateId: null });
    expect(buildAddPrimitives(s).filter((p) => p.kind === 'handle')).toHaveLength(0);
  });

  it('吸着の予告: 頂点を置いた瞬間に消える（教訓 5.2 一時状態は全経路で破棄）', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = updatePreview(s, C(5, 5), { coordinate: C(4, 4), sharedCandidateId: 'f-1' as never });
    s = placeVertex(s, C(4, 4), 'f-1' as never);
    expect(buildAddPrimitives(s).filter((p) => p.kind === 'handle')).toHaveLength(0);
  });

  it('N-51: ちょうど 180 度の辺は赤く描き直される', () => {
    let s = startSession(ADD_TOOL_KIND.Line);
    s = placeVertex(s, C(-90, 0));
    s = placeVertex(s, C(90, 0));
    const red = buildAddPrimitives(s).filter(
      (p) => p.kind === 'line' && p.stroke === DEFAULT_ADD_STYLE.longEdgeStroke,
    );
    expect(red).toHaveLength(1);
    if (red[0]?.kind === 'line') {
      expect(red[0].points).toEqual([{ lon: -90, lat: 0 }, { lon: 90, lat: 0 }]);
    }
  });

  it('N-51: 面の閉じる辺が長いときも赤くなる（確定を断る相手と同じ列を見ている）', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(0, 0));
    s = placeVertex(s, C(90, 5));
    s = placeVertex(s, C(180, 10));
    const red = buildAddPrimitives(s).filter(
      (p) => p.kind === 'line' && p.stroke === DEFAULT_ADD_STYLE.longEdgeStroke,
    );
    expect(red).toHaveLength(1);
    if (red[0]?.kind === 'line') {
      expect(red[0].points).toEqual([{ lon: 180, lat: 10 }, { lon: 0, lat: 0 }]);
    }
  });

  it('カーソルを追う辺と塗りは、最後の点から短いほうに描き、赤くしない（FR-07）', () => {
    let s = startSession(ADD_TOOL_KIND.Face);
    s = placeVertex(s, C(165, 0));
    s = placeVertex(s, C(170, 0));
    s = updatePreview(s, C(-170, 3));
    const prims = buildAddPrimitives(s);
    const at = { lon: 190, lat: 3 };
    const lines = prims.filter((p) => p.kind === 'line');
    expect(lines.map((p) => p.points)).toContainEqual([{ lon: 170, lat: 0 }, at]);
    expect(lines.filter((p) => p.stroke === DEFAULT_ADD_STYLE.longEdgeStroke)).toHaveLength(0);
    expect(prims.filter((p) => p.kind === 'polygon').map((p) => p.ring.at(-1))).toEqual([at]);
  });

  it('N-51: 短い辺だけなら赤い辺は 1 本も出ない', () => {
    const red = buildAddPrimitives(face3()).filter(
      (p) => p.kind === 'line' && p.stroke === DEFAULT_ADD_STYLE.longEdgeStroke,
    );
    expect(red).toHaveLength(0);
  });
});

describe('世界を一周する輪郭の仮表示（FR-07）', () => {
  const faceOf = (points: readonly (readonly [number, number])[]) =>
    points.reduce((s, [lon, lat]) => placeVertex(s, C(lon, lat)), startSession(ADD_TOOL_KIND.Face));
  const coast = [[-150, 62], [-90, 55], [-30, 66], [30, 50], [90, 64], [150, 58]] as const;
  const linesOf = (prims: ReturnType<typeof buildAddPrimitives>) =>
    prims.flatMap((p) => (p.kind === 'line' ? [p] : []));
  const worldOf = (prims: ReturnType<typeof buildAddPrimitives>) =>
    prims.flatMap((p) => (p.kind === 'shape' ? [p.world] : []));

  it('海岸線を 1 周の破線にし、近い極の側を塗る。地図を横切る線を引かない', () => {
    const prims = buildAddPrimitives(faceOf(coast));
    const [line, ...rest] = linesOf(prims);
    expect(rest).toEqual([]);
    expect(line?.dashPx).toEqual(DEFAULT_ADD_STYLE.closingDashPx);
    expect(line!.points.at(-1)!.lon - line!.points[0]!.lon).toBe(360);
    expect(worldOf(prims)[0]?.bands[0]?.to).toBe(90);
    expect(prims.filter((p) => p.kind === 'polygon')).toEqual([]);
  });

  it('反対側にすると、塗りが反対の極へ変わる', () => {
    expect(worldOf(buildAddPrimitives(flipLandSide(faceOf(coast))))[0]?.bands[0]?.to).toBe(-90);
  });

  it('一周と決めた 1 点は、カーソルによらず緯度の円を描く。決める前は描かない', () => {
    const one = updatePreview(faceOf([[20, -60]]), C(50, 10));
    expect(worldOf(buildAddPrimitives(one))).toEqual([]);
    const prims = buildAddPrimitives(circleWorld(one));
    expect(worldOf(prims)[0]?.bands[0]).toMatchObject({ coast: [C(20, -60), C(380, -60)], to: -90 });
  });

  it('カーソルの位置に点を置くと一周する形は、置く前から塗る', () => {
    const two = faceOf([[0, 60], [120, 60]]);
    expect(worldOf(buildAddPrimitives(updatePreview(two, C(-120, 60))))).toHaveLength(1);
    expect(worldOf(buildAddPrimitives(updatePreview(two, C(60, 70))))).toHaveLength(0);
  });

  it('最初の点へ戻ると、最初の点に輪を描く', () => {
    const rings = (at: { lon: number; lat: number }) =>
      buildAddPrimitives(updatePreview(faceOf(coast), at)).filter((p) => p.kind === 'handle');
    expect(rings(C(210, 62))).toHaveLength(1);
    expect(rings(C(200, 62))).toHaveLength(0);
  });

  it('最初の点を押して閉じた後の仮の線は、置いた後の形と同じに、右の端の角を通る（B665）', () => {
    const line = pressFirst(faceOf([[-180, -60], [-90, -70], [0, -58], [90, -68]]), null);
    const fill = (s: Parameters<typeof buildAddPrimitives>[0]) => buildAddPrimitives(s).filter((p) => p.kind === 'polygon');
    const pole = C(180, -90);
    expect(fill(updatePreview(line, pole))).toEqual(fill(placeVertex(line, pole)));
    expect(fill(updatePreview(line, pole))).toHaveLength(1);
    expect(linesOf(buildAddPrimitives(updatePreview(line, pole))).map((p) => p.points)).toContainEqual([C(180, -60), pole]);
    // 角を足さない所（最後の点と最初の点の間）では、最後の点から直に伸びる。
    const between = C(140, -62);
    expect(linesOf(buildAddPrimitives(updatePreview(line, between))).map((p) => p.points)).toContainEqual([C(90, -68), between]);
  });

  it('折り返して初めて角になる所も、仮の線と塗りは、置いた後の形と同じである。角の印は 1 つだけ（B665）', () => {
    const line = placeVertex(pressFirst(faceOf([[-170, -50], [-60, -50], [60, -50]]), null), C(60, -30));
    const next = C(-60, -30);
    const [ahead, placed] = [buildAddPrimitives(updatePreview(line, next)), buildAddPrimitives(placeVertex(line, next))];
    const fill = (prims: typeof ahead) => prims.filter((p) => p.kind === 'polygon');
    expect(fill(ahead)).toHaveLength(1);
    expect(fill(ahead)).toEqual(fill(placed));
    const marks = (prims: typeof ahead) => prims.flatMap((p) => (p.kind === 'point' ? [p.at] : []));
    const corners = [[-170, -50], [-60, -50], [60, -50], [190, -50], [60, -30], [-60, -30]].map(([lon, lat]) => C(lon!, lat!));
    for (const prims of [ahead, placed]) {
      expect(marks(prims)).toHaveLength(corners.length);
      expect(marks(prims)).toEqual(expect.arrayContaining(corners));
    }
  });

  it('ちょうど半周の辺を赤く描かない。極に点がある並びは今までの線で描く', () => {
    const red = (prims: ReturnType<typeof buildAddPrimitives>) =>
      linesOf(prims).filter((p) => p.stroke === DEFAULT_ADD_STYLE.longEdgeStroke);
    expect(red(buildAddPrimitives(faceOf([[-170, 60], [10, 70], [100, 60]])))).toEqual([]);
    expect(worldOf(buildAddPrimitives(faceOf([[-150, 70], [-30, 90], [90, 75]])))).toEqual([]);
  });
});
