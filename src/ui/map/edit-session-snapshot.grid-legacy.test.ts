// B148・B987: 目盛り上の頂点の移動と、計算途中の端数を保存に持ち込まないことを確かめる。
import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createAggregateFeature, createLeafFeature, type Feature } from '../../domain/feature';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { EDIT_TOOL, beginDrag, updateDrag, type DragSession } from '../../domain/editing/drag-session';
import { confirmRelease, EDIT_REFUSAL, RELEASE_OUTCOME } from '../../domain/editing/edit-flow';
import { hasLongEdge } from '../../domain/geo/long-edge';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';

import { buildEditSnapshot, buildMovingRings } from './edit-session-snapshot';

const T = timePointYear(10);
const ATTRS = createBasicAttributes('t', 0, 100);
const COLOR = createColorInfo(true, '#111', '#222', '#333');
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));
const ring = (id: string, ids: readonly string[]) => createShape([createTerritoryRing(asRingId(id), ids.map((x) => asVertexId(x)))]);
const ctx = (root: DomainProject) => ({ getRoot: () => root, getTime: () => T });

describe('目盛り上の吸着先へ複数の頂点を引く', () => {
  // 面 F の主の頂点 p (0,0) と一緒に動く頂点 c (1,1)。隣 N の頂点 t は目盛り上の体 (1.0000001, 0)。
  function root(): DomainProject {
    const f = createLeafFeature(asFeatureId('F'), ATTRS, COLOR, ring('F-r', ['p', 'c', 'f2']));
    const n = createLeafFeature(asFeatureId('N'), ATTRS, COLOR, ring('N-r', ['t', 'n1', 'n2']));
    return {
      histories: [
        singleAnchorHistory('F', [f], createVertexStore([v('p', 0, 0), v('c', 1, 1), v('f2', -1, 1)])),
        singleAnchorHistory('N', [n], createVertexStore([v('t', 1.0000001, 0), v('n1', 2, -1), v('n2', 1, -1)])),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
  }

  function snapped(): DragSession {
    const begun = beginDrag(
      {
        tool: EDIT_TOOL.VertexMove,
        featureId: asFeatureId('F'),
        vertexId: asVertexId('p'),
        companionVertexIds: new Set([asVertexId('c')]),
      },
      createCoordinate(0, 0),
    );
    // 吸着が効いている間の下書きは吸着先の体に乗る（edit-session-adapter の applyMove）。
    return updateDrag(begun, {
      preview: createCoordinate(1.0000001, 0),
      snap: { vertexId: asVertexId('t'), screenDistance: 1 },
    });
  }

  it('吸着が効いている下書きは、吸着先の体のまま（揃えない）', () => {
    expect(snapped().preview).toEqual(createCoordinate(1.0000001, 0));
  });

  it('確定の材料で、主の頂点は吸着先の体に、一緒に動く頂点は同じだけ動いた所に来る', () => {
    const snapshot = buildEditSnapshot(ctx(root()), snapped());
    const moved = new Map(snapshot.vertices.map((x) => [String(x.id), x.coordinate]));
    expect(moved.get('p')).toEqual(createCoordinate(1.0000001, 0));
    expect(moved.get('c')).toEqual(createCoordinate(2.0000001, 1));
    expect(snapshot.sharePair).toEqual({ dragged: asVertexId('p'), target: asVertexId('t') });
  });
});

describe('確定の前の長い辺の検査は、記録に入る体で見る（審査 2）', () => {
  // 国（集約地物）の下の州 L の三角形 A・B・C（目盛り上の体）。A と C は外の隣 N とも共有して動かない。
  function root(): DomainProject {
    const country = createAggregateFeature(asFeatureId('国'), ATTRS, COLOR);
    const l = createLeafFeature(asFeatureId('L'), ATTRS, COLOR, ring('L-r', ['A', 'B', 'C']), {
      parentId: asFeatureId('国'),
    });
    const n = createLeafFeature(asFeatureId('N'), ATTRS, COLOR, ring('N-r', ['A', 'C', 'n1']));
    const inside: readonly Feature[] = [country, l];
    const a = v('A', -0.0000001, 0);
    const b = v('B', 0, 1);
    const c = v('C', -0.0000001, 2);
    return {
      histories: [
        {
          featureId: country.id,
          series: {
            entries: [
              createAnchorEntry(createAnchor(asAnchorId('a-国'), { features: inside, vertices: createVertexStore([a, b, c]) }), T),
            ],
          },
        },
        singleAnchorHistory('N', [n], createVertexStore([a, c, v('n1', -1, 1)])),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
  }

  it('B だけを東へ 179.9999999 度動かす: 関門の判断と、記録に入る輪の長い辺が一致する', () => {
    const r = root();
    const session = updateDrag(beginDrag({ tool: EDIT_TOOL.FeatureMove, featureId: asFeatureId('国') }, createCoordinate(0, 0)), {
      preview: createCoordinate(179.9999999, 0),
    });
    const snapshot = buildEditSnapshot(ctx(r), session);
    const outcome = confirmRelease({
      session,
      anchorTime: T,
      snapshot,
      current: r,
      movingRings: buildMovingRings(ctx(r), session),
      runProcess: () => ({ status: 'committed' }) as never,
    });
    const moved = new Map(snapshot.vertices.map((x) => [String(x.id), x.coordinate]));
    // 記録に入る輪（この形は継ぎ目をまたがないので、保存されている値のまま隣り合う差を見る）。
    const stored = [createCoordinate(-0.0000001, 0), moved.get('B')!, createCoordinate(-0.0000001, 2)];
    const refused = outcome.kind === RELEASE_OUTCOME.Refused && outcome.reason === EDIT_REFUSAL.LongDrag;
    expect(refused).toBe(hasLongEdge(stored, true));
  });

  it('関門は、動く頂点を「元の座標 + 移動量」でなく、確定の材料の体で見る', () => {
    const r = root();
    const session = updateDrag(beginDrag({ tool: EDIT_TOOL.FeatureMove, featureId: asFeatureId('国') }, createCoordinate(0, 0)), {
      preview: createCoordinate(179.9999999, 0),
    });
    const snapshot = buildEditSnapshot(ctx(r), session);
    // 記録に入る体を、A から見てちょうど 180 度の所に置き換えた材料（揃えると起きる形）。
    const forced = {
      ...snapshot,
      vertices: snapshot.vertices.map((x) => (String(x.id) === 'B' ? v('B', 179.9999999, 1) : x)),
    };
    const outcome = confirmRelease({
      session,
      anchorTime: T,
      snapshot: forced,
      current: r,
      movingRings: buildMovingRings(ctx(r), session),
      runProcess: () => {
        throw new Error('断るので手続きへ進まない');
      },
    });
    expect(outcome).toEqual({ kind: RELEASE_OUTCOME.Refused, reason: EDIT_REFUSAL.LongDrag });
  });
});

it('B987: 周回をずらした吸着先の計算途中の端数を、伴う頂点の保存に持ち込まない', () => {
  const f = createLeafFeature(asFeatureId('F'), ATTRS, COLOR, ring('F-r', ['p', 'c', 'f2']));
  const n = createLeafFeature(asFeatureId('N'), ATTRS, COLOR, ring('N-r', ['t', 'n1', 'n2']));
  const r: DomainProject = {
    histories: [
      singleAnchorHistory('F', [f], createVertexStore([v('p', -100, 0), v('c', -99.9, 1), v('f2', -101, 1)])),
      singleAnchorHistory('N', [n], createVertexStore([v('t', -99.017753, 0), v('n1', -98, -1), v('n2', -99, -1)])),
    ],
    settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS,
  };
  const session = updateDrag(beginDrag({
    tool: EDIT_TOOL.VertexMove, featureId: asFeatureId('F'), vertexId: asVertexId('p'),
    companionVertexIds: new Set([asVertexId('c')]),
  }, createCoordinate(260, 0)), {
    preview: createCoordinate(-99.017753 + 360, 0),
    snap: { vertexId: asVertexId('t'), screenDistance: 1 },
  });
  // 下書きの周回位置はそのまま、記録の体は同じ移動量の目盛り上の座標。
  expect(session.preview.lon).toBe(-99.017753 + 360);
  const moved = new Map(buildEditSnapshot(ctx(r), session).vertices.map(x => [String(x.id), x.coordinate]));
  expect(moved.get('p')).toEqual(createCoordinate(-99.017753, 0));
  expect(moved.get('c')).toEqual(createCoordinate(-98.917753, 1));
});
