// 描いている間の吸着と、面の内側に点を置けるかの判定を、地図の当たり判定につなぐ。

import type { DomainProject } from '../../domain/persistence/index';
import { asFeatureId, type FeatureId, type VertexId } from '../../domain/ids';
import { snapRadiusPx } from '../../domain/editing/index';
import { ADD_TOOL_KIND, type AddToolKind, type joinedFaceShape } from '../../domain/add/index';
import { FEATURE_KIND, visibleFeatureName, type Feature, type FeatureKind } from '../../domain/feature';
import { isSliverPolygon, ringHasNoArea, type GeoMultiPolygon } from '../../domain/geometry/index';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { buildForest } from '../../domain/hierarchy/forest';
import { resolveFeatureWorldArea } from '../../domain/world-ring/feature-world-area';
import type { WorldArea } from '../../domain/world-ring/world-ring';
import { HIT_KIND } from '../../domain/selection/index';
import { detectTerminalOverlaps, type TerminalShape } from '../../domain/spatial/overlap';
import { terminalShapeOf, type TerminalGeometry } from '../../domain/spatial/terminals';
import type { TimePoint } from '../../domain/time/time-point';
import { getVertex } from '../../domain/vertex';
import type { Camera, Viewport } from '../../render';
import { worldToScreen } from '../../render/vtransform';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { LONGITUDE_PERIOD, unwrapRingClosed } from '../../domain/geo/seam';

import {
  featureByIdAt,
  featuresAt,
  foldToCanonicalTurn,
  leavesAtPointIncludingBoundary,
  verticesAt,
} from '../live-lookup';
import { liveHitTestAt } from '../map/live-hit-test';
import type { DisplayControl, SnapSettings } from '../state/session';
import { ZOOM_LIMIT_CEIL } from '../state/settings';
import type { FilterState } from '../discovery/index';

import type { LeafPointHit } from '../live-lookup';

import type { AddProximityCandidate, AddTerminalHit } from './useAddTool';

import { ADD_TEXT } from './strings';

/**
 * 描いた形を丸ごと含む面を探す関数。`drawn` は、一周の輪郭に直した面の、
 * 記録される形（`joinedFaceShape`）。
 */
export type FacesContaining = (
  coordinates: readonly WorldCoordinate[],
  drawn?: ReturnType<typeof joinedFaceShape>,
) => readonly FeatureId[];

/** 供給元が 1 回の問い合わせで必要とする「いまの世界」。呼び出しのたびに読み直す。 */
export interface AddSnapContext {
  readonly root: DomainProject;
  readonly time: TimePoint;
  readonly displayControl: DisplayControl;
  readonly filter: FilterState;
  readonly snap: SnapSettings;
}

export interface AddSnapPortsDeps {
  /** いまの記録。写しを持たず、毎回読み直す。 */
  readonly readContext: () => AddSnapContext;
  /**
   * いま描いている表示範囲と、画面の大きさ。地図が無ければ null。描画と同じものを使わないと、
   * 見えている場所と吸着する場所がずれる。
   */
  readonly readCamera: () => { readonly camera: Camera; readonly viewport: Viewport } | null;
}

export interface AddSnapPorts {
  /**
   * 許容範囲の中にある、既存の頂点。無いか、吸着が無効なら null。候補は、`tool` で描いている
   * 地物と同じ種類の地物の頂点だけ。`exclude` の頂点は除く（穴・飛び地の 1 点目は、対象の面自身の
   * 頂点に吸着しない）。
   */
  readonly resolveProximity: (
    raw: WorldCoordinate,
    tool: AddToolKind,
    exclude?: ReadonlySet<VertexId>,
  ) => AddProximityCandidate | null;
  /** 既存の頂点の、いまの年の座標（いまの年に無ければ null）。 */
  readonly vertexBodyOf: (vertexId: VertexId) => WorldCoordinate | null;
  /**
   * その点が、内側か境界の上にある末端地物。内側のものが先で、それぞれ後に描かれるものが先。
   *
   * 境界の上の面も返す。点がすべて同じ末端地物に触れているかで、その中に下位領域を描いていると
   * 見分けるためである。
   */
  readonly terminalsAt: (coordinate: WorldCoordinate) => readonly AddTerminalHit[];
  /** 地物の表示名（吸着の予告「『◯◯』の頂点に合わせます」に使う）。 */
  readonly featureNameOf: (featureId: FeatureId) => string | null;
  /**
   * すべての頂点を含む面を、内側から返す。描いた形に土地があれば、土地が重なるものに絞る。
   * 境界の頂点だけで囲んだ湾のように、頂点が触れていても土地が重ならないことがある。
   *
   * 上位領域の既定を決めるためのもので、候補は絞らない。離れた面も選べるためである。
   */
  readonly facesContaining: FacesContaining;
  readonly parentLand: (id: FeatureId) => WorldArea | undefined;
}

/** 吸着する相手の種類。線は線、面は面。点は頂点を共有しないので null。 */
function snapOwnerKindFor(tool: AddToolKind): FeatureKind | null {
  switch (tool) {
    case ADD_TOOL_KIND.Line:
      return FEATURE_KIND.Line;
    case ADD_TOOL_KIND.Face:
      return FEATURE_KIND.Leaf;
    case ADD_TOOL_KIND.Point:
      return null;
  }
}

/** 設定できる一番大きい拡大でも、画面で 1 ピクセルに満たない幅（度）。 */
const INVISIBLE_WIDTH = 1 / ZOOM_LIMIT_CEIL;
const isInvisiblyThin = (shape: GeoMultiPolygon): boolean =>
  shape.every((polygon) => isSliverPolygon(polygon.map((ring) => ring.map(({ lon, lat }) => [lon, lat] as const)), INVISIBLE_WIDTH));

export function createAddSnapPorts(deps: AddSnapPortsDeps): AddSnapPorts {
  const { readContext, readCamera } = deps;

  const resolveProximity = (
    raw: WorldCoordinate,
    tool: AddToolKind,
    exclude?: ReadonlySet<VertexId>,
  ): AddProximityCandidate | null => {
    const ctx = readContext();
    // 吸着の設定は、ここだけで見る。
    if (!ctx.snap.enabled || !ctx.snap.vertex) return null;
    const ownerKind = snapOwnerKindFor(tool);
    if (ownerKind === null) return null;
    const view = readCamera();
    if (view === null) return null; // 地図がまだ載っていない ⇒ 画面上の距離が定義できない。
    const toScreen = (world: WorldCoordinate) => worldToScreen(world, view.camera, view.viewport);
    const hit = liveHitTestAt(
      {
        root: ctx.root,
        time: ctx.time,
        displayControl: ctx.displayControl,
        filter: ctx.filter,
        toScreen,
        wrap: { camera: view.camera, viewport: view.viewport },
        point: toScreen(raw),
        // 許容 px に地図上の度数の上限を通す（頂点のドラッグと同じ 1 本）。
        radiusPx: snapRadiusPx(ctx.snap.tolerancePx, view.camera.zoom),
        // 選択中の地物の辺の中点は、既存の共有頂点とは異なるため候補にしない。
        activeFeature: null,
        // 種類の違う頂点は、最も近いものを選ぶ前に除く。後で除くと、近くの別の種類の頂点に隠れて、
        // 同じ種類の頂点に吸着できない。
        vertexOwnerKind: ownerKind,
        // 国を 1 つの面として表示している間も、下位領域の頂点を候補にする。しないと、同じ場所に別の
        // 頂点ができて、境界がつながらない。
        includeOmittedVertices: true,
        ...(exclude === undefined ? {} : { excludeVertexIds: exclude }),
      },
      raw,
    );
    if (hit.kind !== HIT_KIND.Vertex) return null;
    const vertex = getVertex(verticesAt(ctx.root, ctx.time), hit.vertexId);
    if (vertex === undefined) return null;
    return {
      // 押した位置に近い経度に直して返す。直さないと、±180 度の境の向こうを見ているときに、点が
      // 1 周離れた所に置かれる。
      coordinate: createCoordinate(
        vertex.coordinate.lon +
          LONGITUDE_PERIOD * Math.round((raw.lon - vertex.coordinate.lon) / LONGITUDE_PERIOD),
        vertex.coordinate.lat,
      ),
      // 保存する座標は、元の値のまま。同じ頂点が、2 つの座標を持たないようにする。
      bodyCoordinate: vertex.coordinate,
      featureId: hit.featureId,
      vertexId: hit.vertexId,
    };
  };

  const vertexBodyOf = (vertexId: VertexId): WorldCoordinate | null => {
    const ctx = readContext();
    return getVertex(verticesAt(ctx.root, ctx.time), vertexId)?.coordinate ?? null;
  };

  /**
   * その点に触れている末端地物。子を持つ面は含めない。重なりの検査の対象ではないので、
   * 中に点を置ける。
   */
  const terminalHitsAt = (coordinate: WorldCoordinate): readonly LeafPointHit[] => {
    const ctx = readContext();
    const hits = leavesAtPointIncludingBoundary(ctx.root, ctx.time, coordinate);
    if (hits.length === 0) return hits;
    const parents = new Set(featuresAt(ctx.root, ctx.time).map((f) => f.parentId));
    return hits.filter((hit) => !parents.has(hit.featureId));
  };

  const featureNameOf = (featureId: FeatureId): string | null => {
    const ctx = readContext();
    const feature = featureByIdAt(ctx.root, ctx.time, featureId);
    if (feature === undefined) return null;
    return visibleFeatureName(feature);
  };

  /** 同名の面を区別できるよう、断り文には取得できる上位領域名と種別も添える。 */
  const describeTerminal = (featureId: FeatureId): string | null => {
    const name = featureNameOf(featureId);
    if (name === null) return null;
    const ctx = readContext();
    const feature = featureByIdAt(ctx.root, ctx.time, featureId);
    const kind = feature?.kindLabel ?? '';
    const parentId = feature?.parentId;
    const parentName = parentId === undefined ? null : featureNameOf(parentId);
    if (parentName === null) return kind === '' ? ADD_TEXT.quotedName(name) : ADD_TEXT.kindQuotedName(kind, name);
    return kind === '' ? ADD_TEXT.parentQuotedName(parentName, name) : ADD_TEXT.parentKindQuotedName(parentName, kind, name);
  };

  /** その id の面と、その先祖を根まで（自分を含む）。 */
  const selfAndAncestors = (
    featureId: FeatureId,
    parentOf: ReadonlyMap<FeatureId, FeatureId | undefined>,
  ): FeatureId[] => {
    const out: FeatureId[] = [];
    const seen = new Set<FeatureId>();
    let at: FeatureId | undefined = featureId;
    while (at !== undefined && !seen.has(at)) {
      seen.add(at); // 環になったデータでも止まる。
      out.push(at);
      at = parentOf.get(at);
    }
    return out;
  };

  const facesContaining: FacesContaining = (coordinates, drawn) => {
    if (coordinates.length === 0) return [];
    const ctx = readContext();
    const features = featuresAt(ctx.root, ctx.time);
    // 上位領域は、その年に存在するものだけをたどる。
    const present = new Set<FeatureId>(features.map((f) => f.id));
    const parentOf = new Map<FeatureId, FeatureId | undefined>(
      features.map((f) => [f.id, effectiveParentId(f, present)]),
    );
    // 点ごとの、触れている末端地物から上位領域への連なり。点が内側にあるものが先。
    const chainsAt = (c: WorldCoordinate): FeatureId[][] =>
      leavesAtPointIncludingBoundary(ctx.root, ctx.time, c).map((hit) => selfAndAncestors(hit.featureId, parentOf));
    const first = chainsAt(coordinates[0]!);
    const common = new Set<FeatureId>(first.flat());
    for (const c of coordinates.slice(1)) {
      if (common.size === 0) return []; // 1 点でもどの面にも入っていなければ、共通の親は無い。
      const here = new Set<FeatureId>(chainsAt(c).flat());
      for (const id of [...common]) if (!here.has(id)) common.delete(id);
    }
    // どの点にも共通する面だけを残す。先頭が、いちばん内側になる。
    const chains = first.map((chain) => chain.filter((id) => common.has(id))).filter((chain) => chain.length > 0);
    const isInnermost = (id: FeatureId): boolean => chains.every((chain) => chain.indexOf(id) <= 0);
    const containing = [...new Set(chains.filter((chain) => isInnermost(chain[0]!)).flat())];
    if (containing.length === 0) return containing;
    if (drawn === undefined && (coordinates.length < 3 || ringHasNoArea(coordinates, unwrapRingClosed(coordinates)))) return containing;
    const land = drawn === undefined ? { shape: [[coordinates.map(foldToCanonicalTurn)]] } : terminalShapeOf(drawn.shape, drawn.vertices);
    if (land === undefined) return [];
    const overlapped = facesOverlapping(land, containing, features, (id) => selfAndAncestors(id, parentOf));
    return containing.filter((id) => overlapped.has(id));
  };

  /**
   * `faces` のうち、自分か下位領域の土地が、描いた形の土地と重なるもの。線や角で接するだけの面は
   * 入れない。
   *
   * 拡大しても見えないほど細い重なりは、重なりと数えない。海岸線の頂点を飛ばして湾を埋めると、
   * 細い重なりができるためである。描いた形そのものが細いときは、数える。
   */
  const facesOverlapping = (
    land: TerminalGeometry,
    faces: readonly FeatureId[],
    features: readonly Feature[],
    chainOf: (id: FeatureId) => readonly FeatureId[],
  ): ReadonlySet<FeatureId> => {
    const ctx = readContext();
    const store = verticesAt(ctx.root, ctx.time);
    const drawnId = asFeatureId('drawn-shape');
    const wanted = new Set(faces);
    const shapes: TerminalShape[] = [{ id: drawnId, ...land }];
    for (const feature of features) {
      if (feature.kind !== FEATURE_KIND.Leaf || !chainOf(feature.id).some((id) => wanted.has(id))) continue;
      const geometry = terminalShapeOf(feature.shape, store);
      if (geometry !== undefined) shapes.push({ id: feature.id, ...geometry });
    }
    const drawnThin = land.world === undefined && isInvisiblyThin(land.shape);
    return new Set(
      detectTerminalOverlaps(shapes, { onlyInvolving: new Set([drawnId]) })
        .filter((pair) => pair.belowGrid !== true && (drawnThin || !isInvisiblyThin(pair.overlap)))
        .flatMap((pair) => chainOf(pair.a === drawnId ? pair.b : pair.a)),
    );
  };

  return {
    resolveProximity,
    vertexBodyOf,
    facesContaining,
    parentLand: (id) => {
      const { root, time } = readContext();
      return resolveFeatureWorldArea(buildForest(featuresAt(root, time)), verticesAt(root, time), id);
    },
    terminalsAt: (coordinate) => terminalHitsAt(coordinate).map((hit) => ({
      featureId: hit.featureId,
      name: featureNameOf(hit.featureId),
      where: describeTerminal(hit.featureId),
      onBoundary: hit.onBoundary,
    })),
    featureNameOf,
  };
}
