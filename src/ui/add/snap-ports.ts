// 作図の吸着と排他判定を、地図の当たり判定へつなぐ。表示深さで省略された頂点も
// 共有できるようにし、境界への吸着は面の内側への配置とは区別する。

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

/** 描いた形を丸ごと含む面を引く口。`drawn` は、一周の輪郭に書き直した面の、記録される形（`joinedFaceShape`）。 */
export type FacesContaining = (
  coordinates: readonly WorldCoordinate[],
  drawn?: ReturnType<typeof joinedFaceShape>,
) => readonly FeatureId[];

/** 供給元が 1 回の問い合わせで要る「いまの世界」。呼び出しのたびに読み直す（教訓 5.3）。 */
export interface AddSnapContext {
  readonly root: DomainProject;
  readonly time: TimePoint;
  readonly displayControl: DisplayControl;
  readonly filter: FilterState;
  readonly snap: SnapSettings;
}

export interface AddSnapPortsDeps {
  /** いまの世界（毎回読み直す。掴んだ写しを持ち回さない）。 */
  readonly readContext: () => AddSnapContext;
  /**
   * いま描いているカメラと画面の大きさ。地図がまだ載っていなければ null。
   * **描いたのと同じ変換**でなければ「見えている場所」と「吸着する場所」がずれる。
   */
  readonly readCamera: () => { readonly camera: Camera; readonly viewport: Viewport } | null;
}

export interface AddSnapPorts {
  /**
   * FR-31: 許容範囲内にある既存の頂点（無ければ null）。吸着が無効なときも null。候補は `tool` で描いている地物と **
   * 同じ種類の地物の頂点だけ**（線なら線情報、面なら面情報。点のツールは吸着しない）。`exclude` の頂点は候補から外す
   * （穴・飛び地ツールの 1 点目は、対象の面情報自身の頂点を外す）。
   */
  readonly resolveProximity: (
    raw: WorldCoordinate,
    tool: AddToolKind,
    exclude?: ReadonlySet<VertexId>,
  ) => AddProximityCandidate | null;
  /** 既存の頂点の、いまの年の座標（いまの年に無ければ null）。 */
  readonly vertexBodyOf: (vertexId: VertexId) => WorldCoordinate | null;
  /**
   * FR-29: その点が内側か境界の上にある末端地物の全部（内側のものが先、それぞれ後に描かれるものが先）。
   * 可否も断り文の名前も、この 1 回の解決から作る（判定を 2 経路に割らない）。
   *
   * 断るのは内側のときだけだが、入れ子の見分け（置いた頂点の全部が、同じ末端地物の内側か境界の上か）に、
   * どの面の線の上にあるかも使う。
   */
  readonly terminalsAt: (coordinate: WorldCoordinate) => readonly AddTerminalHit[];
  /** 地物の表示名（吸着の予告「『◯◯』の頂点に合わせます」に使う）。 */
  readonly featureNameOf: (featureId: FeatureId) => string | null;
  /**
   * 全頂点を含む面を内側から返し、土地を持つ下書きでは重なるものに絞る。
   * 親の実領域は子の和なので、末端の先祖も候補にする。境界の頂点だけで描いた湾や
   * 一周する面では、頂点が全部触れていても土地が重ならないことがある。
   * ここで親候補そのものを制限しないのは、離れた下位領域も選べるようにするため。
   */
  readonly facesContaining: FacesContaining;
  readonly parentLand: (id: FeatureId) => WorldArea | undefined;
}

/**
 * 使用中のツールの吸着先になる地物の種類（FR-30）。線を描くなら線情報、面を描くなら面情報。
 * 点情報はどの地物とも頂点を共有しないので null（吸着しない）。
 */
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
    // 吸着の ON/OFF と「頂点」のチェックはここ 1 か所で見る（呼び出し側で二重に見ない）。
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
        // **同じ種類の地物の頂点だけを候補にする**。共有頂点を作れるのは面情報どうしと
        // 線情報どうしだけで、点情報はどの地物とも共有しない。最寄りを選んでから外すと、
        // 手前の別の種類の頂点に隠れて、後ろの同じ種類の頂点へ吸着できなくなるので、
        // 当たり判定が選ぶ前に外す。
        vertexOwnerKind: ownerKind,
        // 表示の深さは見え方の設定なので、国を 1 つの面として表示している間も、下位領域と直轄領の頂点を
        // 候補にする。候補にしないと、同じ場所に置いた点が別の頂点になり、境界がつながらない。
        includeOmittedVertices: true,
        ...(exclude === undefined ? {} : { excludeVertexIds: exclude }),
      },
      raw,
    );
    if (hit.kind !== HIT_KIND.Vertex) return null;
    const vertex = getVertex(verticesAt(ctx.root, ctx.time), hit.vertexId);
    if (vertex === undefined) return null;
    return {
      // **押した位置と同じ周回へ寄せて返す。** 当たり判定は ±360 度の複製まで見て
      // 「見えているものは掴める」を成り立たせているが、保存されている座標は 1 つの周回に
      // しかない。そのまま返すと、地図を日付変更線の向こうへパンして描いているときに
      // 吸着の印と下書きの点が、押した所から 1 周離れた所に置かれる。
      coordinate: createCoordinate(
        vertex.coordinate.lon +
          LONGITUDE_PERIOD * Math.round((raw.lon - vertex.coordinate.lon) / LONGITUDE_PERIOD),
        vertex.coordinate.lat,
      ),
      // 保存する本体の座標は **元の値**（共有頂点は同じ id を 2 つの地物が指すので、値が食い
      // 違ってはいけない。読み込み側はリングごとに連続した座標へ戻すので形は正しく復元される）。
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
   * その点が触れている末端地物の全部（FR-29）。
   *
   * 「末端地物」は子を持たない leaf である（FR-27 の定義。ドメイン側の `spatial/terminals.ts` と同じ規則）。
   * 子を持つ面は排他検証の対象から外れているので、FR-29 でも塞がない。でないと、排他違反にならない場所なのに
   * 頂点が置けない、という食い違いが生まれる。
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
    // その年の実効の上位領域でたどる（その年に存在しない上位領域は面ではないので候補に入れない。B191）。
    const present = new Set<FeatureId>(features.map((f) => f.id));
    const parentOf = new Map<FeatureId, FeatureId | undefined>(
      features.map((f) => [f.id, effectiveParentId(f, present)]),
    );
    // 点ごとの、触れている末端の連なり（末端 → 先祖）。点が内側にある末端のものが先で、それぞれ後に描かれるものが先。
    const chainsAt = (c: WorldCoordinate): FeatureId[][] =>
      leavesAtPointIncludingBoundary(ctx.root, ctx.time, c).map((hit) => selfAndAncestors(hit.featureId, parentOf));
    const first = chainsAt(coordinates[0]!);
    const common = new Set<FeatureId>(first.flat());
    for (const c of coordinates.slice(1)) {
      if (common.size === 0) return []; // 1 点でもどの面にも入っていなければ、共通の親は無い。
      const here = new Set<FeatureId>(chainsAt(c).flat());
      for (const id of [...common]) if (!here.has(id)) common.delete(id);
    }
    // 連なりから共通でない面を除いた先頭が、その連なりのいちばん内側。ほかの連なりの途中にある面は、内側の面を持つ
    // 連なりを先に並べてから出す。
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
   * `faces` のうち、自分か下位領域の土地が、描いた形の土地と重なるもの。線や角で接するだけの面は入れない。
   *
   * 海岸線の頂点を飛ばして湾を埋めると、飛ばした頂点のずれの分だけ、細い帯で国と重なる。重なりの全部がどこまで拡大しても
   * 見えない細さなら、その国の中に描いたとは読まない（読むと、帯だけが州になり、描いた湾が消える）。描いた形そのものが
   * それほど細いときは、目盛りより太い重なりを全部数える。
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
