// HB-15 / Codex #2。画面座標の 1 点を U22 の {@link HitResult} へ変換する、
// 実行時の地図当たり判定の規則を定義する。
//
// 理由（教訓 5.7 合成ルートの結線漏れ / 教訓 5.29 単一真実源）: 画面座標から世界座標への変換
// （HB-7）と実行時のドメイン検索（`live-lookup.ts`）はどちらも実装済みで正しく動作していた。
// しかし、合成ルート内の地図ポインター振り分け処理が `EMPTY_HIT_TESTER` のままだったため、
// 編集モードで頂点や地物をクリックしても何もヒットせず選択できなかった。
// このモジュールは「画面上のこの位置をクリックした」という入力を「この頂点または地物に
// 当たった」という結果へ変換する唯一の場所である。
//
// CODEX #2 の根本修正（集約表示中の不一致 P1）: 当たり判定は生の末端地物の集合ではなく、
// レンダラーが実際に描画する集合と同じものに対して行う必要がある。
// 地図は U34 の表示パイプライン（`resolveDisplayControl` → `committed-features` /
// `buildDisplayAreas`）を通して面情報を描画する。このパイプラインはストアの `displayControl`
// （全体の階層深度 N と個別フォーカス M、FR-42 / FR-43）を適用し、U08 の単一の `resolveFeatureArea`
// によって各地物の集約表示と実形状表示を解決する。既定値の N=0 では、地図は最上位の集約
// 地物をまとめて表示し、子の末端地物は省略して描画しない。
// 以前の当たり判定はこれを無視して生の末端地物の本体（`live-lookup.leafAtPoint`）とすべての確定済み
// 末端地物の頂点を調べていた。そのため、集約地物の本体をクリックすると非表示の子末端地物が選ばれ、
// 非表示の子の頂点付近をクリックすると「描画されていないものがクリックで選ばれる」
// 状態になっていた。
//
// この修正では、当たり判定をレンダラーと同じ表示解決にそろえる。
// 面情報の当たり判定は、`committed-features` が `buildDisplayAreas` に渡すのと同じ
// `resolveDisplayControl` を実行する。これにより、集約・実形状・省略の判定が単一真実源になる。
// 頂点は、自身の実形状で描画されている面情報（判定結果が Real のもの）でのみ選択できる。
// 集約表示されている地物の本体をクリックすると、その集約地物（その `featureId`）が選ばれ、
// 非表示の子地物や派生頂点は選ばれない。なお、レンダラーは低ズーム時に描画前に LOD による簡略化を
// 追加で適用するが、当たり判定では簡略化前の解決済み形状を使う。
// したがって、ここで一致させているのはピクセル単位の描画輪郭ではなく表示制御の判定である。
// P1 の集約・省略の不一致はこれで解消される。
//
// 点情報と線情報は階層による集約を持たず、`committed-features` がどの深度でもそのまま描画する。
// そのため、これらの近接による当たり判定は変更せず、常に表示どおりで選択できる。
//
// 優先順位（受け入れ基準: 頂点優先、なければ地物。教訓 5.9 排他分岐の優先順位）:
//
// - 1. カーソルから画面座標で `radiusPx` px 以内にある、最も近い描画済みの頂点。
//   対象は自身の実形状で描画されている地物の頂点（Real 判定の面情報と、すべての点情報・線
//   情報）のみである。集約または省略された面情報は対象外とする。
//   ただしアクティブ地物は自身の頂点ハンドル（`active-feature-handles`）が描画されるため、
//   集約により省略されていても選択できるようにする。描画処理と同じ `computeHandles` を使い、
//   draw ⊇ hit を保つ。これは FR-87 のパターンを辺から頂点へ広げたものである。
// - 1.5. そうでなければ、画面座標の半径内にあるアクティブ地物の最も近い辺中点ハンドル（FR-87 の頂点
//   追加）。辺ハンドルは選択時のみの操作対象であり、アクティブ地物しか持たないため、
//   アクティブ地物が指定されたときだけ実行する。同じ半径内では手順 1 の頂点が依然として優先される。
// - 2. そうでなければ、画面座標の半径内にある点情報または線情報（塗りつぶす本体を持たないため）。
// - 3. そうでなければ、解決済み形状がカーソルを含む最前面の描画済み面情報（世界座標での包含判定、
//   穴透過）。集約地物の場合は集約地物自体の集約形状で判定するため、非表示の子末端地物ではなく集約
//   地物が選ばれる。
// - 4. そうでなければ {@link EMPTY_HIT}（空白部分のクリックとして、後段で選択を解除する）。
//
// 本体の判定順は描画順の逆である（bughunt 前面の line をクリックして背面の area が選ばれる、
// 教訓 5.14）。レンダラーは面情報、線情報、点情報の順に描画する（`feature-layer` の
// `buildFeaturePrimitives`）。そのため、面情報の上に描かれた点情報や線情報は視覚的に手前にある。
// 本体の当たり判定では点情報と線情報（手順 2）を面情報（手順 3）より先に調べ、
// 利用者が手前に見えている地物を選べるようにする（『見えている＝掴める』）。
// 頂点（手順 1）はすべての本体より優先される。
//
// 純粋性: React、ストア、Canvas に依存しない。常に新しい配列を生成し、入力を変更しない。

import {
  FEATURE_KIND,
  referencedVertexIds,
  type FeatureKind,
  type PointFeature,
} from '../../domain/feature';
import { pointIconOf, pointSizeOf, DEFAULT_POINT_ICON, DEFAULT_POINT_SIZE } from '../../domain/point-appearance';
import { maxPointGrabReachPx, pointMarkerContains, pointMarkerRadiusPx } from '../../render/point-marker';
import type { FeatureId, VertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import { getVertex, type VertexStore } from '../../domain/vertex';
import { unwrapLonSequence } from '../../domain/geo/longitude';
import {
  EMPTY_HIT,
  featureBodyHit,
  vertexHit,
  edgeHit,
  type HitResult,
  type RectangleHit,
} from '../../domain/selection';
import {
  computeHandles,
  EMPTY_HANDLES,
  type EdgeHandle,
  type EditHandles,
} from '../../domain/editing/handles';
import type { ScreenPoint } from '../../render';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { ResolvedDisplayShape } from '../../domain/display';
import { pointInPolygon, POINT_LOCATION } from '../../domain/geometry/predicates';
import type { DisplayControlInput } from '../../render/display-pipeline';
import { DEFAULT_FILTER_STATE, type FilterState } from '../discovery/index';
import {
  resolveDisplayFor,
  lineFullyResolved,
  vertexOwners,
  type DisplayResolution,
} from './display-resolution-cache';
import { selectionPathFor } from './always-drawn';
import {
  isFeatureVisibleUnderFilter,
  resolveFilteredDisplay,
  vertexOwnersUnderFilter,
  vertexOwnersWithOmitted,
} from './filtered-display';
import { wrapTurnsForLonSpan, type Camera, type Viewport } from '../../render';
import { LONGITUDE_PERIOD } from '../../domain/geo/seam';
import { SpatialIndex, type IndexEntry } from '../../domain/spatial/rtree';
import { multiPolygonBBox, type BBox } from '../../domain/spatial/bbox';
import { locateInWorldArea } from '../../domain/world-ring/world-ring';

/** 世界座標をサーフェス基準の画面座標（px）へ射影する関数である（U17 の順変換）。 */
export type ProjectToScreen = (world: WorldCoordinate) => ScreenPoint;

/**
 * 1 回の当たり判定に必要な入力である。現在のデータルート、歴上点、座標変換関数、
 * クリック位置を含む。
 */
export interface LiveHitTestInput {
  readonly root: DomainProject;
  readonly time: TimePoint;
  /**
   * このフレームの描画に使った表示制御（FR-42 / FR-43）である。全体の階層深度 N と個別フォーカス M
   * を指定する。当たり判定はレンダラーが描画する集合（`committed-features`）と同じ集約形状・
   * 実形状の集合を解決するため、当たる対象と描画される対象が一致する（Codex #2: 単一の情報源）。
   * 省略時は N=0、フォーカスなしを代わりに使用する。これはストアおよびレンダラーの既定値と
   * 同じである。
   */
  readonly displayControl?: DisplayControlInput;
  /**
   * このフレームの描画に使った FR-113 の表示フィルタ（種別 / 深度 / 個別非表示 / 不透明度）である。
   * 当たり判定はレンダラーが描画したのと同じ表示対象の母集合に候補を絞る（`committed-features` が
   * 同じ集合を除外する）。そのため、フィルタで隠れた地物は選択できず、クリックはその背面に
   * 描画されている地物へ通る（教訓 5.29 単一解決。「消したのに掴める」という矛盾を作らない）。
   * 省略時や無効時（既定）は、従来どおり描画される全地物を対象とし、追加の負荷はかからない。
   */
  readonly filter?: FilterState;
  /**
   * 世界座標をサーフェス基準の画面座標（px）へ変換する関数である。
   * レンダラーが描画に使ったものと同じ変換を渡す。
   */
  readonly toScreen: ProjectToScreen;
  /**
   * このフレームの描画に使ったカメラと表示領域である。レンダラーが各描画要素を描いた ±360° の周回
   * 回数の集合を、当たり判定でも厳密に求めるために渡す（Canvas レンダラーと同じ
   * `wrapTurnsForLonSpan` を使う。単一真実源）。
   *
   * 理由（bughunt: ラップ複製で表示される点/頂点/線が掴めない）: レンダラーは、
   * 各描画要素の連続した経度の範囲が表示領域に重なる ±360° の周回回数ごとに、
   * 描画要素を 1 回ずつ描画する（`canvas2d-renderer` の `drawBatch`）。
   * そのため、元の位置の経度が画面外でも、周回した複製が画面内に見えている点・頂点・線が存在する。
   * しかし元の位置の経度だけを射影する画面座標の近接判定では、それらの複製に届かなかった。
   * `wrap` を渡すと、近接判定は描画されたすべての周回回数で各描画要素を射影し、
   * 面情報本体の判定も固定の ±1 ではなく同じ形状ごとの周回回数を列挙する。
   * これにより、どのパンやズームでも『見えている＝掴める』が成り立つ（clip ⊇ draw ⊇ hit）。
   *
   * 省略時（従来の呼び出し側や、周回しない 1 フレームだけを描画する単体テスト）は、
   * 元の位置の射影に加えて面情報を ±1 周回で調べる従来の動作になる。
   */
  readonly wrap?: { readonly camera: Camera; readonly viewport: Viewport };
  /**
   * サーフェス基準の画面座標（px）で表したクリック位置である。
   * ボックスのオフセットはあらかじめ取り除いておく。
   */
  readonly point: ScreenPoint;
  /** 頂点・点情報・線情報の当たり判定に使う半径（画面座標 px）である。既定値は 8 である。 */
  readonly radiusPx?: number;
  /**
   * 現在アクティブな地物（FR-87）である。未選択の場合は null または undefined とする。選択できる
   * 辺中点ハンドル（頂点追加、U24 の `EDIT_TOOL.EdgeAdd`）があるのはこの地物だけである。
   * 描画されているどの地物でも選択できる頂点や本体とは異なり、辺ハンドルは選択時のみの
   * 操作対象である。この値が指定されているときだけ、頂点判定と本体判定の間（手順 1.5）で辺中点を
   * 調べる。これにより、辺中点をクリックすると背面の地物本体ではなく {@link HIT_KIND.Edge} の結果が
   * 返る。
   */
  readonly activeFeature?: FeatureId | null;
  /**
   * 頂点ハンドルおよび辺中点ハンドルがいま実際に描画されているかどうかを表す（増分 5 の手直し A6 /
   * GPT #2 / バグ狩り #15）。既定値は `true`（従来どおり）である。
   *
   * `false` を渡すと、当たり判定は頂点も辺中点も返さず、地物の本体だけを返す。
   *
   * 理由: ハンドルを描く条件は、編集ロックが解除されており、頂点を操作するツールが
   * 選択されているときだけである（`mount/render.ts` の `editHandles`）。
   * しかし当たり判定は同じ条件を見ておらず、「読むだけ」のときも頂点を最優先で返していた。
   * その結果、見えていない頂点の近くを押すと地物ではなく頂点が選ばれ、辺中点では選択が
   * 変わらないことすらあった。これは「見えているものを選ぶ」という「読むだけ」の操作と正面から
   * 食い違う。さらに `app-active-vertex` が設定されるため、Escape キーで選択を解除する段数が
   * 「見えない頂点を外す」ぶんだけ 1 段増えていた。
   *
   * 描く条件と選択できる条件を同じ入力で決めることで、「描かれている == 掴める」（教訓 5.29）が
   * 「読むだけ」のときにも成り立つ。
   */
  readonly handlesDrawn?: boolean;
  /**
   * 頂点の判定段階で候補にする頂点の、所有地物の種類である。
   * 指定すると、この種類の地物が所有する頂点だけを候補にする。既定値は全種類である。
   * 追加ツールの吸着（`ui/add/snap-ports.ts`）が使う。共有頂点を作れるのは面情報どうしと線
   * 情報どうしだけなので、作成中の地物と同じ種類の頂点だけが吸着先になる。
   * 最寄りの 1 つを選んでから除外するのではなく、選ぶ前に除外する。
   * 除外した頂点の後ろにある同じ種類の頂点を拾えるようにするためである。
   * 頂点の判定段階で何も当たらなければ、既定どおり本体の判定段階へ進む。
   */
  readonly vertexOwnerKind?: FeatureKind;
  /**
   * 頂点の判定段階で候補から外す頂点である。穴・飛び地ツールの 1 点目の吸着が、対象の面情報自身の頂点を外すのに使う
   * （`ui/ring-edit/useRingEditTool.ts`）。{@link vertexOwnerKind} と同じく、選ぶ前に除外するので、除外した頂点の
   * 後ろにある別の頂点を拾える。
   */
  readonly excludeVertexIds?: ReadonlySet<VertexId>;
  /**
   * 頂点の判定段階で、上位領域が 1 つの面として表示されているために地図に出ていない末端地物の頂点も候補にする
   * （B678）。既定値は `false` で、地図に出ている頂点だけを候補にする。追加ツールと穴・飛び地ツールの吸着
   * （`ui/add/snap-ports.ts`）だけが使う。選択に使うと、見えていない地物が選ばれる。
   */
  readonly includeOmittedVertices?: boolean;
}

/** 頂点・点情報・線情報の当たり判定に使う既定の半径（画面座標 px）である。 */
export const DEFAULT_HIT_RADIUS_PX = 8;

/**
 * 表示制御が指定されないときに使う代わりの値である。ストアおよびレンダラーの既定値と同じである。
 */
const DEFAULT_DISPLAY_CONTROL: DisplayControlInput = {
  globalDepth: 0,
  focus: { originId: null, depth: 0, emphasize: false },
};

// `lineFullyResolved`（「描かれる線か」の判定関数）と `vertexOwners`（選択可能な頂点から所有
// 地物への対応表）は、`display-resolution-cache` に移動した。
// これにより、ポインターイベントのたびに作り直す（bughunt3、pointerdown ごとの O(n·v) の Map 再
// 構築）のではなく、（`root`, `time`, `displayControl`）の世代ごとに 1 回だけ構築し、
// 描画処理と当たり判定で共有する。下部の線情報本体の判定と、フレームごとの既定表示制御の代わりの
// 処理やテストのために、ここからそのまま再エクスポートしている（単一真実源、教訓 5.30）。
export { lineFullyResolved, vertexOwners };

/**
 * レンダラーが描画した各 ±360° の周回複製を通して、`point` から単一の世界座標までの最小の画面距離の
 * 2 乗を返す（bughunt: 元の位置の経度が画面外でも複製が画面内にある頂点や点を、引き続き
 * 選択できるようにする）。複製の経度は `coord.lon + offset` であり、緯度は周回させない。`wrap`
 * フレームが無い場合、`drawnLonOffsets` は元の位置を含む ±1 の集合を返すため、元の位置の射影は常に
 * 探索対象に含まれる。
 */
function nearestDrawnDistSq(
  coord: WorldCoordinate,
  point: ScreenPoint,
  toScreen: ProjectToScreen,
  wrap: WrapFrame,
): number {
  // 画面端に印が届く複製も候補に残し、実際の採否を呼び出し側の距離判定に委ねる。
  const margin = wrap?.marginDeg ?? 0;
  const offsets = drawnLonOffsets(coord.lon - margin, coord.lon + margin, wrap);
  let best = Infinity;
  for (const off of offsets) {
    const d = distSq(toScreen({ lon: coord.lon + off, lat: coord.lat }), point);
    if (d < best) best = d;
  }
  return best;
}

const pointOwnersCache = new WeakMap<DisplayResolution, {
  readonly byId: ReadonlyMap<FeatureId, PointFeature>;
  readonly custom: boolean;
}>();
function pointOwnersFor(resolution: DisplayResolution) {
  const known = pointOwnersCache.get(resolution);
  if (known !== undefined) return known;
  const byId = new Map<FeatureId, PointFeature>();
  let custom = false;
  for (const f of resolution.features) if (f.kind === FEATURE_KIND.Point) {
    byId.set(f.id,f);
    custom ||= pointIconOf(f)!==DEFAULT_POINT_ICON || pointSizeOf(f)!==DEFAULT_POINT_SIZE;
  }
  const result={byId,custom};
  pointOwnersCache.set(resolution,result);
  return result;
}

function markerDistSq(
  feature: PointFeature, coord: WorldCoordinate, point: ScreenPoint, toScreen: ProjectToScreen,
  wrap: WrapFrame, grabRadius: number,
): number {
  const icon=pointIconOf(feature), size=pointSizeOf(feature);
  if(icon===DEFAULT_POINT_ICON&&size===DEFAULT_POINT_SIZE){
    const d=nearestDrawnDistSq(coord,point,toScreen,wrap);
    return d<=grabRadius*grabRadius?d:Infinity;
  }
  const r=pointMarkerRadiusPx(size);
  // 掴める範囲が端に掛かる周回を残す。本体の幅だけで絞ると、選択輪が見えていても
  // 元の周から ±360° 移しただけで頂点と候補が消える。採否は下の輪郭で厳密に決める。
  const delta = wrap?.marginDeg ?? 0;
  let best=Infinity;
  for(const off of drawnLonOffsets(coord.lon-delta,coord.lon+delta,wrap)){
    const centre=toScreen({lon:coord.lon+off,lat:coord.lat}),dx=point.x-centre.x,dy=point.y-centre.y;
    if(pointMarkerContains(icon,r,grabRadius,dx,dy))best=Math.min(best,dx*dx+dy*dy);
  }
  return best;
}

function ownerDistSq(
  owner: FeatureId, coord:WorldCoordinate, point:ScreenPoint, toScreen:ProjectToScreen, wrap:WrapFrame,
  grabRadius:number, pointOwners:ReadonlyMap<FeatureId,PointFeature>
):number{
  const feature=pointOwners.get(owner);
  if(feature!==undefined)return markerDistSq(feature,coord,point,toScreen,wrap,grabRadius);
  const d=nearestDrawnDistSq(coord,point,toScreen,wrap);
  return d<=grabRadius*grabRadius?d:Infinity;
}



/** 2 点間の画面座標での距離の 2 乗を返す。頻繁に呼ばれる比較処理で平方根の計算を省くために使う。 */
function distSq(a: ScreenPoint, b: ScreenPoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/**
 * 点 `p` から線分 `a`→`b` までの画面座標での距離の 2 乗を返す（線情報の本体は端点だけでなく
 * 線分そのものである。Codex P1）。`p` を線分上へ射影して両端点の間にクランプし、
 * その足までの距離の 2 乗を返す。
 */
function distToSegmentSq(p: ScreenPoint, a: ScreenPoint, b: ScreenPoint): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 === 0) return distSq(p, a); // つぶれた線分（a === b）。
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const foot: ScreenPoint = { x: a.x + t * vx, y: a.y + t * vy };
  return distSq(p, foot);
}

/**
 * 当たり判定が周回回数を解決するときに使う周回設定である（`LiveHitTestInput.wrap` を参照）。
 * ここにカーソルの連続した経度と、度数のマージンを追加している。
 * これらのカーソル項目により、{@link drawnLonOffsets} は描画済みの周回回数の列挙を、
 * 画面上でカーソルに届きうる少数の複製だけに制限できる。
 * 同関数の最悪時の遅延に関する注記を参照すること。これらの値は描画要素ごとではなく、
 * `liveHitTestAt` の呼び出しごとに 1 回だけ計算する（呼び出し側が渡すカーソルの世界座標と画面座標の
 * 半径から導出する）。
 */
type WrapFrame =
  | {
      readonly camera: Camera;
      readonly viewport: Viewport;
      /** カーソル位置の連続した経度（度）である。クリック位置の世界座標の経度を表す。 */
      readonly cursorLon: number;
      /** カーソル位置を中心として、複製が当たり判定の対象になりうる範囲の片側の幅（度）である。 */
      readonly marginDeg: number;
      /**
       * このフレームのズームが有限かつ正の値でないときに true になる。
       * 変換層における「未計測のカメラ」を表す番兵状態である（`worldToScreen` はすべての世界座標を
       * 表示領域の中央へつぶす。`vtransform.ts` の不正値に対する保護）。
       * この状態では世界座標上の距離から画面座標上の近接性を判定できないため、
       * 世界座標の外接矩形を使った広域フェーズでは候補を除外してはならない。
       * 候補検索は全件走査へ切り替える（Codex fix-forward #2）。
       * 上記の厳密判定用の項目は有効なままなので（`marginDeg` は 0、カーソル位置の周回回数は
       * 解決される）、`drawnLonOffsets` の動作は変わらない。
       */
      readonly degenerateZoom: boolean;
    }
  | undefined;

/** 呼び出し側が渡す、2 項目（カメラと表示領域）の公開用周回設定である。 */
type WrapInput = { readonly camera: Camera; readonly viewport: Viewport } | undefined;

/**
 * 呼び出し側が渡した `wrap` 入力、カーソルの世界経度、画面座標の半径から、内部用の
 * {@link WrapFrame} を生成する。あわせて、描画済みの周回回数の列挙を制限するための、
 * 呼び出しごとのカーソル範囲を求める（{@link drawnLonOffsets} の最悪時の遅延対策の制限を参照）。
 *
 * `marginDeg` はフレームのズーム（1 度あたりの px 数）を使って画面座標の半径を度数へ変換した
 * 値である。これにより同じ範囲を、近接判定（頂点・点情報・線情報は `radiusPx` 以内なら当たる）と面
 * 情報本体の包含判定の両方に使える。後者では両側に最大 1 周回多く含めることはあっても、
 * カーソルを含みうる複製を取りこぼすことはない。ズームが非有限または 0 以下（未計測の
 * カメラ）のとき、`marginDeg` は 0 になる。この場合もカーソル位置の周回回数自体は解決され、
 * そもそもこのフレームでは実体のある複製は描画されない。
 * 同時に {@link WrapFrame.degenerateZoom} に true を設定し、世界座標の外接矩形による広域フェーズを
 * 無効にする。全座標が表示領域の中央へつぶれる状態では、世界座標の候補矩形を使うと描画要素を誤って
 * 除外してしまうためである（Codex fix-forward #2）。
 */
function buildWrapFrame(wrap: WrapInput, cursorLon: number, radiusPx: number): WrapFrame {
  if (wrap === undefined) return undefined;
  const zoom = wrap.camera.zoom;
  const measured = Number.isFinite(zoom) && zoom > 0;
  const marginDeg = measured ? radiusPx / zoom : 0;
  return {
    camera: wrap.camera,
    viewport: wrap.viewport,
    cursorLon,
    marginDeg,
    degenerateZoom: !measured,
  };
}

/**
 * 連続した経度で `[lonMin, lonMax]` に収まる描画要素をレンダラーが描画した際の、
 * ±360° の周回オフセット（度）のうち、複製がカーソルに到達しうるものを返す（bughunt 単一の真実源と
 * 最悪時の遅延の抑制）。
 * `wrap` がある場合は、Canvas レンダラーと同じ `wrapTurnsForLonSpan` に委譲する。
 * そのため、近傍判定や包含判定はレンダラーが実際に描いた複製を対象にできる（clip ⊇ draw ⊇ hit）。
 * `wrap` がない場合（従来の処理や単一フレームのテスト）は、従来の固定調査と同じく元の周回と ±1 周を
 * 返す。そのため、そうした呼び出し側の振る舞いは変わらない。
 * 最悪時の遅延の抑制（bughunt2、病的なズームでの O(features × wrap-replicas) の抑制）:
 * `wrapTurnsForLonSpan` には上限（`MAX_WRAP_REPLICAS`）があるが、病的な最大ズームアウトでは数万周
 * 分を返すことがある。そのままでは pointerdown のたびに全頂点、全線頂点、全
 * ポリゴンリングについてすべての複製を調べることになり、数千万回の同期射影で UI スレッドが
 * 引っかかる。しかし複製が当たり判定に関わるのは、移動後の範囲 `[lonMin + off, lonMax + off]` が
 * カーソル経度の `marginDeg` 以内にある場合だけである。頂点・点情報・線情報は画面座標の半径内にある
 * 場合だけつかめ、面情報の本体はカーソルが内部にある場合だけ当たりになる。
 * 複製はちょうど 1 周期ごとに並ぶため、関係する周回は次の狭い連続区間に収まる。
 * すなわち `off ∈ [cursorLon − lonMax − margin, cursorLon − lonMin + margin]` であり、
 * `turns ∈ [ceil(lo/period), floor(hi/period)]` である。
 * このカーソル区間とレンダラーが描画した周回範囲の共通部分を取るため、結果はレンダラーが描いた
 * 範囲の部分集合になる。clip ⊇ draw ⊇ hit は保たれ、描いていない周回を調べることも、
 * カーソル付近の描いた周回を取りこぼすこともない。調査回数はカーソル区間に抑えられた O
 * (span-in-turns)、おおよそ 1 + 2·margin/period 周となり、表示領域がまたぐ全周回数に依存しない。
 * 上限に達している状況でも pointerdown 1 回あたりの計算量は小さく保たれる。
 */
function drawnLonOffsets(lonMin: number, lonMax: number, wrap: WrapFrame): number[] {
  if (wrap === undefined) {
    return [0, LONGITUDE_PERIOD, -LONGITUDE_PERIOD];
  }
  const turns = wrapTurnsForLonSpan(lonMin, lonMax, wrap.camera, wrap.viewport);
  if (turns.length <= 1) return turns.map((t) => t * LONGITUDE_PERIOD);

  // 描画済みの周回を、カーソルが到達できる区間に絞る（{@link drawnLonOffsets} の最悪時の遅延の
  // 抑制を参照）。区間の両端は、カーソル経度が `[lonMin+off−margin, lonMax+off+margin]` に収まる
  // 条件から決まる。`wrapTurnsForLonSpan` は昇順に連続する整数範囲を返すため、
  // その両端は `turns[0]` から `turns[last]` である。この範囲とカーソル区間の共通部分を算術的に
  // 求め、狭い重なり部分だけを列挙する。長大になりうる周回リスト全体は走査しない。
  // 範囲やカーソルが有限値でない場合（描画済みの形状では起こらないが、防御的に扱う）は絞り込みを
  // 省略し、描画済みの集合全体を返す。正しさが最適化に依存しないようにするためである。
  if (
    !Number.isFinite(lonMin) ||
    !Number.isFinite(lonMax) ||
    !Number.isFinite(wrap.cursorLon) ||
    !Number.isFinite(wrap.marginDeg)
  ) {
    return turns.map((t) => t * LONGITUDE_PERIOD);
  }
  const drawnMin = turns[0]!;
  const drawnMax = turns[turns.length - 1]!;
  // 浮動小数点の境界に対する安全策（Codex fix-forward #1、HIGH）。
  // ceil と floor でそのまま求めた区間は、ちょうど k·period の境界を丸め誤差で
  // 通り過ぎることがある。例えば `cursorLon − lonMax − margin` が k·period より 1 ULP 大きくなると
  // ceil が k+1 になり、つかみ半径のちょうど上にある描画要素の複製を黙って落としてしまう。
  // そうなると正確な判定が実行されない。そのためカーソル区間を両側に 1 周ずつ広げる。
  // 1 周はどの丸め誤差よりもはるかに大きい。結果はさらに下で描画済み範囲との共通部分を取るため描画
  // 範囲の部分集合に収まり、レンダラーが描いていない周回を含むことはない。
  // また、最終的な当否は複製ごとの正確な距離判定や包含判定が決めるため、広めにとっても誤った
  // 当たりにはならない。一方で境界の複製を取りこぼすことはなくなる。
  // 決定論的な回帰テストは live-hit-test-index.property.test.ts の「camera OFFSET from the
  // replica」である。
  const windowLo =
    Math.ceil((wrap.cursorLon - lonMax - wrap.marginDeg) / LONGITUDE_PERIOD) - 1;
  const windowHi =
    Math.floor((wrap.cursorLon - lonMin + wrap.marginDeg) / LONGITUDE_PERIOD) + 1;
  // 描画済み範囲 `[drawnMin, drawnMax]` とカーソル区間の共通部分。
  const lo = windowLo > drawnMin ? windowLo : drawnMin;
  const hi = windowHi < drawnMax ? windowHi : drawnMax;
  // 描画済みの範囲のうちカーソル付近に複製が 1 つもない場合は何も寄与しない（単にカーソル下にその
  // 描画要素が無い）。そのため全周回リストではなく空配列を返す。
  const result: number[] = [];
  for (let t = lo; t <= hi; t += 1) result.push(t * LONGITUDE_PERIOD);
  return result;
}

/**
 * 描画済みの面情報のうち、解決済みの（描画された）形状に `worldPoint` が含まれる最も手前のものを
 * 返す。該当がなければ null を返す。形状は U34 が判定結果に対して解決したもの（集約表示では集約
 * 地物の形状、実形状表示では末端地物の形状）である。そのため本体をクリックすると、
 * 利用者が実際に画面で見ている地物（集約時は集約地物、実形状時は末端地物）が選ばれる。
 * 穴の透過はドメインの `pointInPolygon` 述語（単一の包含判定規則）で守られており、
 * 穴の境界上や内部の点は当たりにならない。重なっている場合は後続の（上に描かれる）描画要素が
 * 優先され、描画順と一致する。
 *
 * レンダラーは各ポリゴンを元の位置の経度と、表示領域に重なる ±360° の各複製に描画するため、
 * 当たり判定もこれに一致させる必要がある。`+offset°` に描画された複製は世界座標の
 * `polygon.lon + offset` を覆うため、`worldPoint` がその中に入るのは `worldPoint.lon − offset` が
 * 元の位置のポリゴン内に入る場合と一致する。そこで、`drawnLonOffsets` が返す各オフセット（面情報
 * 自身の経度範囲に対してレンダラーと同じように使う `wrapTurnsForLonSpan` に基づく）について
 * `worldPoint.lon − offset` で判定する。そのため大きくズームアウトしたときの ±720° などの複製も
 * 取りこぼさない。`wrap` がない場合は、従来の固定 ±1 周の判定を代わりの処理として使う。
 */
function drawnAreaAtPoint(
  areas: readonly ResolvedDisplayShape[],
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
  visibleIds: ReadonlySet<FeatureId> | null,
): FeatureId | null {
  let hit: FeatureId | null = null;
  for (const area of areas) {
    // FR-113 により、非表示の面情報はクリックを透過する。描画されていないため、クリックはその下に
    // 描かれている可視の面情報に届く（描画と当たり判定で共通の規則: draw == hit）。`visibleIds === null`
    // （無効またはフィルタなし）の場合は、従来どおりすべての面情報を候補にする（教訓 5.29）。表示条件で
    // 隠れていても塗りつぶして描く選択中の地物は、呼び出し側（{@link topDrawnArea}）が先に判定する。
    if (visibleIds !== null && !visibleIds.has(area.featureId)) continue;
    if (areaContainsPoint(area, worldPoint, wrap)) hit = area.featureId; // 後続の（上にある）面情報を優先する。
  }
  return hit;
}

/**
 * 描画済みの `area`（レンダラーが描いた任意の ±360° 複製を含む）が `worldPoint` を含むかどうかを
 * 返す。全件走査の {@link drawnAreaAtPoint} と索引で絞り込む {@link drawnAreaAtPointIndexed} が
 * 共有する、共通の包含判定規則である（教訓 5.30 単一判定）。2 つの経路が食い違わないよう、以前の
 * インラインのループからそのまま抽出した。`+off°` に描画された複製は `polygon.lon + off` を
 * 覆うため、クリック位置がその中に入るのは `worldPoint.lon − off` が元の位置のポリゴン内に入る
 * 場合と一致する。穴の透過はドメインの `pointInPolygon` で扱う。
 */
function areaContainsPoint(
  area: ResolvedDisplayShape,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
): boolean {
  // 世界を一周する輪を持つ面。経度の周は判定が自分で畳む。
  if (area.world !== undefined) return locateInWorldArea(worldPoint, area.world) === POINT_LOCATION.Inside;
  const span = multiPolygonLonSpan(area.shape);
  const offsets = span === undefined ? [0] : drawnLonOffsets(span.min, span.max, wrap);
  return offsets.some((off) => {
    const probe: WorldCoordinate = { lon: worldPoint.lon - off, lat: worldPoint.lat };
    return area.shape.some(
      (polygon) => pointInPolygon(probe, polygon) === POINT_LOCATION.Inside,
    );
  });
}

// 経度範囲のキャッシュ（bughunt3 #medium、当たり判定ごとの面情報の再計算）。`drawnAreaAtPoint` は
// 本体判定に到達した pointerdown や pointermove のたびに、すべての面情報に対して
// `multiPolygonLonSpan(area.shape)` を呼ぶ。この計算は全頂点に対する 3 重ループ（ポリゴン、リング、
// 座標）になる。一方、`shape` 配列は表示解決の世代間では不変であり、`display-resolution-cache` の
// キャッシュ（`(root, time, displayControl)` の同一性をキーとする）を通じてフレーム間で共有される。
// そのため一連のポインタイベントでは同じ配列参照が繰り返し渡される。経度範囲はこの配列だけで
// 決まるため、配列参照をキーとしてキャッシュする。解決結果が変わらない間の連続したイベントは O(1)
// でキャッシュに当たり、新しい解決結果では新しい `shape` 配列が渡されて 1 回だけ再計算される。
// WeakMap を使うことで、次の世代で不要になった `shape` とキャッシュ値を一緒に
// ガベージコレクションでき、メモリが無制限に増えない。これは `canvas2d-renderer.ts` の
// `lonSpanCache` と同じ構成である。`undefined`（空の形状）も有効なキャッシュ値であり、`.has` で
// 区別する。
const lonSpanCache = new WeakMap<
  ResolvedDisplayShape['shape'],
  { min: number; max: number } | undefined
>();

/**
 * マルチポリゴンの全リングにおける元の位置の経度範囲 `[min, max]` を返す。空の場合は undefined を
 * 返す。結果は `shape` 配列の参照をキーとしてキャッシュする（`lonSpanCache` を参照）。参照を
 * キーとするキャッシュの仕様を検証する回帰テストのために公開している。
 */
export function multiPolygonLonSpan(
  shape: ResolvedDisplayShape['shape'],
): { min: number; max: number } | undefined {
  if (lonSpanCache.has(shape)) return lonSpanCache.get(shape);
  const span = computeMultiPolygonLonSpan(shape);
  lonSpanCache.set(shape, span);
  return span;
}

function computeMultiPolygonLonSpan(
  shape: ResolvedDisplayShape['shape'],
): { min: number; max: number } | undefined {
  let min = Infinity;
  let max = -Infinity;
  for (const polygon of shape) {
    for (const ring of polygon) {
      for (const c of ring) {
        if (c.lon < min) min = c.lon;
        if (c.lon > max) max = c.lon;
      }
    }
  }
  return min === Infinity ? undefined : { min, max };
}

// 広域探索用の空間索引（S3c、ポインタの当たり判定の高速化）
//
// 理由: 実データ full での実測では liveHitTestAt が 1 イベントあたり約 35 ms かかり、
// pointermove の連続発生時にフレーム予算の 16.6 ms を超過した。主な原因は 2 つある。
// 1 つ目は頂点の近傍走査（段階 1）で、つかめる全頂点（derle の世界データでは 99,314 個）を画面
// 座標に射影している。2 つ目は面情報本体の包含走査（段階 3）で、描画済みの全面情報（リングの辺は
// 合計 99,314 本）に対して点包含判定を行っている。どちらもポインタイベント 1 回あたり O(全頂点)
// で、データ量に対して線形に増える（S2 の分析を参照）。1 回のクリックなら 100 ms の予算に収まるが、
// 60 fps の pointermove によるドラッグやホバーでは間に合わない。
//
// 対策として一般的な広域探索の絞り込みを使う。既存の依存である RBush（U10 の `SpatialIndex`）を世界
// 座標の形状に対して構築し、外接矩形がカーソル付近にある少数の頂点や面情報だけを抽出する。
// その後、従来と同じ正確な個別判定（`nearestDrawnDistSq` と `areaContainsPoint`）をそのまま
// 実行する。候補集合は全件走査が到達範囲内として見つける要素をすべて含む保守的な上位集合であり、
// 同じ順序（頂点は `owners` の反復順、面情報は `resolved.shapes` の配列順）で走査する。
// そのため返される HitResult は全件走査とバイト単位で一致し、索引は正確な判定でどうせ弾かれる形状を
// 飛ばすだけである。
//
// 寿命（教訓 5.29 単一の真実源、単一の計算）: この索引は共有される `DisplayResolution`（`owners`、
// `vertices`、`resolved.shapes`）の純粋関数なので、レンダラーと当たり判定がすでに共有している
// (root, time, displayControl) の世代の同一性をキーにする。
// 各世代で最初の当たり判定が呼ばれたときに遅延構築するため、描画だけのパンやズームのフレームでは
// コストを払わない。構築後は WeakMap にキャッシュして変更のないドメインに対する連続ポインタ
// イベントで再利用し、解決結果が破棄されるときに一緒にガベージコレクションする。
// これは上の `lonSpanCache` の WeakMap と同じ構成である。
//
// 周回の単一の真実源: 候補の列挙は正確な判定と同じ ±360° の複製を対象にする。
// 元の位置の頂点や面情報が複製によってカーソル付近に現れうる少数の周回をたどり、
// 世界座標の索引を周回ごとに 1 回検索する。真の当たりとなる描画済み複製はこの集合に含まれることが
// 保証される（元の位置の経度が索引対象のデータ範囲内にあるため）。
// そのため到達可能な複製を取りこぼすことはない（描画 ⊇ ヒット）。

/** 索引に入れたつかめる頂点 1 つを表す。ID、所有者、および `owners` の反復位置を持つ。 */
interface VertexRef {
  readonly vertexId: VertexId;
  readonly featureId: FeatureId;
  /**
   * `owners` Map の反復順における位置。距離が同値のとき、候補走査をこの値で並べ替えることで、
   * 全件走査の後勝ちの `<=` と同じ頂点を選ぶ。これにより、共有頂点や同座標頂点の同値判定を
   * 索引ありでも完全に一致させる。
   */
  readonly order: number;
}

/** 頂点の持ち主の表 1 つに対する広域探索索引。 */
interface VertexIndex {
  readonly vertexIndex: SpatialIndex<VertexRef>;
  readonly vertexLon: { readonly min: number; readonly max: number } | undefined;
}

/**
 * 1 つの `DisplayResolution` に対する世代ごとの広域探索索引。つかめる全頂点（元の位置の lon=X、
 * lat=Y）の RBush と、描画済みのすべての面情報の外接矩形（ref は `resolved.shapes` の添字）の RBush
 * を持つ。`*Lon` の範囲は、候補検索がたどる ±360° 周回の列挙を制限するために使う。
 */
interface HitIndex extends VertexIndex {
  readonly areaIndex: SpatialIndex<number>;
  readonly areaLon: { readonly min: number; readonly max: number } | undefined;
}

/**
 * 頂点の広域探索クエリ矩形を相対値と絶対値で広げる幅。世界座標と画面座標の往復変換に伴う
 * 浮動小数点の丸め誤差によって、つかみ半径ちょうどで正確な画面距離判定に通るはずの頂点が
 * 除外されないようにする（閾値ちょうどの距離の境界対策）。ごく小さい値で候補を広めに
 * 含めるだけなので、最終的な当否は正確な判定で決まる。
 */
const BROAD_PHASE_EPS_REL = 1e-9;
const BROAD_PHASE_EPS_ABS = 1e-9;

/**
 * 候補列挙がたどる ±360° 周回の回数の上限（両端を含む周回数で、`turnHi − turnLo + 1 > cap` で
 * 比較する、Codex #3）。通常のフレームでは約 3 周（データ範囲が 360° 未満、それに浮動小数点の
 * 安全策の ±1 周）しかたどらない。極端な縮小表示（つかみ半径が巨大な世界座標幅になる場合や、
 * 連続した経度が多数の周回にまたがる場合）のフレームだけがこれを超える。その状況では索引の
 * 利点もないため、全件走査へ切り替える（極端な入力に対する安全策。`drawnLonOffsets` の最悪時の
 * 遅延の抑制や `MAX_WRAP_REPLICAS` と同じ方針）。
 */
const MAX_BROAD_PHASE_TURNS = 1024;

/**
 * `DisplayResolution` ごとの索引キャッシュ。遅延構築され、解決結果と一緒にガベージ
 * コレクションされる。
 */
const hitIndexCache = new WeakMap<DisplayResolution, HitIndex>();

/**
 * テスト専用の切り替え。`liveHitTestAt` と `drawnAreaAt` に広域探索索引を飛ばさせて全件の線形走査を
 * 実行させる。同じ入力に対して索引ありとなしの経路がバイト単位で同じ HitResult を返すことを
 * プロパティテストで確認するために使う。本番では切り替えない。
 * 戻すときは `setHitIndexEnabledForTest(true)` を呼ぶ。
 */
let hitIndexEnabled = true;
export function setHitIndexEnabledForTest(enabled: boolean): void {
  hitIndexEnabled = enabled;
}

/** 解決結果 1 つごとの、種類別の地物 ID の集合（{@link LiveHitTestInput.vertexOwnerKind}）。 */
const featureIdsByKindCache = new WeakMap<DisplayResolution, Map<FeatureKind, ReadonlySet<FeatureId>>>();

/**
 * その解決結果で種類が `kind` の地物の ID 集合を返す。ポインタが動くたびに参照するため、
 * 解決結果ごとに 1 度だけ作成し、頂点ごとに地物一覧を走査しないようにする。
 */
function featureIdsOfKind(resolution: DisplayResolution, kind: FeatureKind): ReadonlySet<FeatureId> {
  let byKind = featureIdsByKindCache.get(resolution);
  if (byKind === undefined) {
    byKind = new Map();
    featureIdsByKindCache.set(resolution, byKind);
  }
  const cached = byKind.get(kind);
  if (cached !== undefined) return cached;
  const ids = new Set<FeatureId>();
  for (const f of resolution.features) if (f.kind === kind) ids.add(f.id);
  byKind.set(kind, ids);
  return ids;
}

/** `resolution` に対する広域探索索引を返す。1 度だけ構築し、その同一性をキーにキャッシュする。 */
function getHitIndex(resolution: DisplayResolution): HitIndex {
  const cached = hitIndexCache.get(resolution);
  if (cached !== undefined) return cached;
  const built = buildHitIndex(resolution);
  hitIndexCache.set(resolution, built);
  return built;
}

const omittedVertexIndexCache = new WeakMap<ReadonlyMap<VertexId, FeatureId>, VertexIndex>();

/** 地図に出ていない末端地物の頂点も入れた表（`vertexOwnersWithOmitted`）の索引を返す。表ごとに 1 度だけ構築する。 */
function getOmittedVertexIndex(owners: ReadonlyMap<VertexId, FeatureId>, vertices: VertexStore): VertexIndex {
  const cached = omittedVertexIndexCache.get(owners);
  if (cached !== undefined) return cached;
  const built = buildVertexIndex(owners, vertices);
  omittedVertexIndexCache.set(owners, built);
  return built;
}

function buildVertexIndex(owners: ReadonlyMap<VertexId, FeatureId>, vertices: VertexStore): VertexIndex {
  // 頂点索引。つかめる各頂点について、元の位置の `(lon, lat)` に面積 0 の点の外接矩形を 1 つ
  // 入れる。`order` には `owners` の反復位置を記録する。undefined の頂点は全件走査と同様に
  // 飛ばすが、有効な頂点の相対順が走査と一致するようにカウンタだけは進める。
  const vertexEntries: IndexEntry<VertexRef>[] = [];
  let vLonMin = Infinity;
  let vLonMax = -Infinity;
  let order = 0;
  for (const [vertexId, featureId] of owners) {
    const v = getVertex(vertices, vertexId);
    if (v !== undefined) {
      const { lon, lat } = v.coordinate;
      vertexEntries.push({ ref: { vertexId, featureId, order }, minX: lon, minY: lat, maxX: lon, maxY: lat });
      if (lon < vLonMin) vLonMin = lon;
      if (lon > vLonMax) vLonMax = lon;
    }
    order += 1;
  }
  return {
    vertexIndex: new SpatialIndex<VertexRef>().bulkLoad(vertexEntries),
    vertexLon: vLonMin === Infinity ? undefined : { min: vLonMin, max: vLonMax },
  };
}

function buildHitIndex(resolution: DisplayResolution): HitIndex {
  const { owners, vertices, resolved } = resolution;

  // 面情報索引。描画済みの各面情報について外接矩形を 1 つ入れ、ref には `resolved.shapes` 内の
  // 位置を入れる。これにより、ref 順で並べ替えた候補走査が配列順の「後勝ち」の上下規則を再現する。
  // 形状が空の面情報は外接矩形を持たずどの点も含み得ないため登録しない。
  // 正確な判定でも何もしない（教訓 5.18）。
  const areaEntries: IndexEntry<number>[] = [];
  let aLonMin = Infinity;
  let aLonMax = -Infinity;
  resolved.shapes.forEach((area, i) => {
    const box = multiPolygonBBox(area.shape);
    if (box === undefined) return;
    areaEntries.push({ ref: i, minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY });
    if (box.minX < aLonMin) aLonMin = box.minX;
    if (box.maxX > aLonMax) aLonMax = box.maxX;
  });
  const areaIndex = new SpatialIndex<number>().bulkLoad(areaEntries);

  return {
    ...buildVertexIndex(owners, vertices),
    areaIndex,
    areaLon: aLonMin === Infinity ? undefined : { min: aLonMin, max: aLonMax },
  };
}

/**
 * 最も近い描画済みの ±360° 複製がカーソルから画面座標のつかみ半径内に収まる可能性がある、つかめる
 * 頂点の候補を返す。全件走査が範囲内と判定する頂点をすべて含む保守的な上位集合を、`owners` の
 * 反復順で返す（そのため呼び出し側の後勝ちの `<=` による同値判定がバイト単位で一致する）。索引を
 * 正しく使えない場合（索引が無効、`wrap` がない、ズームが未計測、周回幅が極端に広い）は `null` を
 * 返し、全件走査へ切り替えるよう呼び出し側に伝える。
 */
function vertexCandidates(
  hitIndex: VertexIndex,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
): VertexRef[] | null {
  // `degenerateZoom`（未計測のカメラ）のとき、`worldToScreen` はすべての点を表示領域の
  // 中央につぶす。そのため世界座標での近さは画面座標での近さを示さず、世界座標の候補矩形を使うと
  // 正確な画面判定に通るはずの頂点を除外してしまう。ここでは全件走査を行う（Codex fix-forward #2。
  // vtransform の不正ズーム用ガードと同じ番兵値の方針）。
  if (!hitIndexEnabled || wrap === undefined || wrap.degenerateZoom) return null;
  const lonExtent = hitIndex.vertexLon;
  if (lonExtent === undefined) return []; // つかめる頂点がないため候補なし。
  const worldLon = worldPoint.lon;
  const worldLat = worldPoint.lat;
  const marginDeg = wrap.marginDeg; // `radiusPx / zoom` に相当する、画面座標のつかみ半径の世界座標での半径。
  if (
    !Number.isFinite(worldLon) ||
    !Number.isFinite(worldLat) ||
    !Number.isFinite(marginDeg) ||
    marginDeg < 0
  ) {
    return null;
  }
  // 浮動小数点の丸め誤差に対する安全幅で、世界座標のつかみ半径を広げる（`BROAD_PHASE_EPS_*` を
  // 参照）。
  const m = marginDeg * (1 + BROAD_PHASE_EPS_REL) + BROAD_PHASE_EPS_ABS;
  const refs = collectCandidateRefs(hitIndex.vertexIndex, worldLon, worldLat, m, lonExtent);
  if (refs === null) return null;
  refs.sort((a, b) => a.order - b.order);
  return refs;
}

/**
 * ±360° のいずれかの複製位置で外接矩形がカーソルを含む、描画対象の面情報候補（`resolved.shapes` の
 * 添え字）を返す。厳密な包含判定が成り立ちうる面情報の集合を必ず包含する上位集合であり、
 * 配列の昇順で返すため「後勝ち」の最前面ルールが保たれる。
 *
 * インデックス無効、周回フレーム無し、または周回数が異常に大きい場合は `null` を返し、
 * 全件走査に切り替える。包含判定は厳密でつかみ半径を持たないため、点検索の範囲は極小の浮動小数点
 * イプシロンだけ広げる。
 */
function areaCandidates(
  hitIndex: HitIndex,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
): number[] | null {
  // ズームが未確定（未計測）な場合は全件走査にする。理由は `vertexCandidates` と同じである。
  // 面情報本体の包含判定は世界座標で行うが、`drawnLonOffsets` の列挙はフレームに依存する。
  // そのため、2 つの経路の適用規則を同一にする（Codex #2）。
  if (!hitIndexEnabled || wrap === undefined || wrap.degenerateZoom) return null;
  const lonExtent = hitIndex.areaLon;
  if (lonExtent === undefined) return []; // 描画対象の面情報が無い。
  const worldLon = worldPoint.lon;
  const worldLat = worldPoint.lat;
  if (!Number.isFinite(worldLon) || !Number.isFinite(worldLat)) return null;
  const refs = collectCandidateRefs(
    hitIndex.areaIndex,
    worldLon,
    worldLat,
    BROAD_PHASE_EPS_ABS,
    lonExtent,
  );
  if (refs === null) return null;
  refs.sort((a, b) => a - b);
  return refs;
}

/**
 * ±360° のいずれかの周回位置で、`m` だけ広げた外接矩形がカーソルと重なるインデックス項目の
 * 参照をすべて集める。頂点と面情報で共通して使う、粗い候補抽出処理である。
 *
 * 経度が `[lonExtent.min, lonExtent.max]` にある基準の形状がカーソルから距離 `m` 以内に
 * 複製されるのは、`worldLon − k·period ∈ [min−m, max+m]` を満たす周回 `k` だけである。
 * これは小さな連続整数範囲（おおよそ span/period + 1、通常は 1〜2）になる。
 * 周回 `k` ごとに `worldLon − k·period` を中心とした外接矩形で世界座標のインデックスを 1 回ずつ
 * 検索し、周回をまたぐ参照の重複を除いて返す。緯度は周回しない。
 * 周回範囲が範囲外または異常に大きい場合は `null` を返し、呼び出し側で全件走査に切り替える（病的
 * 入力の安全性）。
 */
function collectCandidateRefs<Ref>(
  index: SpatialIndex<Ref>,
  worldLon: number,
  worldLat: number,
  m: number,
  lonExtent: { readonly min: number; readonly max: number },
): Ref[] | null {
  // 浮動小数点境界への対策として ±1 周広げる。これは厳密な判定経路のカーソル範囲に
  // `drawnLonOffsets` が適用するのと同じ拡張である（Codex fix-forward #1）。ceil や floor
  // をそのまま使うと、丸め誤差で k·period の厳密な境界を越えてしまい、複製がちょうどつかみ
  // 半径にある周回を取りこぼすおそれがある。両側に 1 周ずつ足せば丸め誤差より十分に大きい。余分な
  // 周回で増えるのはたいてい空のインデックス検索だけであり、最終的な当否は厳密な判定で決まる。
  // したがって候補集合は、厳密な判定経路が到達できる複製の上位集合に保たれる。
  const turnLo = Math.ceil((worldLon - lonExtent.max - m) / LONGITUDE_PERIOD) - 1;
  const turnHi = Math.floor((worldLon - lonExtent.min + m) / LONGITUDE_PERIOD) + 1;
  if (!Number.isSafeInteger(turnLo) || !Number.isSafeInteger(turnHi)) return null;
  if (turnHi < turnLo) return []; // カーソル付近に複製が無い。
  // 走査する周回数に基づく上限である（Codex #3）。走査回数は `turnHi − turnLo + 1` で、
  // `MAX_BROAD_PHASE_TURNS` を超えたら全件走査に切り替える。
  // そのような異常なズームではインデックスによる高速化は見込めない。
  if (turnHi - turnLo + 1 > MAX_BROAD_PHASE_TURNS) return null;
  const seen = new Set<Ref>();
  const out: Ref[] = [];
  const minY = worldLat - m;
  const maxY = worldLat + m;
  for (let k = turnLo; k <= turnHi; k += 1) {
    const shift = k * LONGITUDE_PERIOD;
    const box: BBox = { minX: worldLon - shift - m, maxX: worldLon - shift + m, minY, maxY };
    for (const entry of index.search(box)) {
      if (!seen.has(entry.ref)) {
        seen.add(entry.ref);
        out.push(entry.ref);
      }
    }
  }
  return out;
}

/**
 * `worldPoint` の下にある最前面の描画済み面情報を返す。粗い面情報インデックスでカーソル付近の
 * 外接矩形を持つ候補集合に絞り込み、各候補に対して `resolved.shapes` の配列順で厳密な
 * {@link areaContainsPoint} を実行する。そのため結果は {@link drawnAreaAtPoint} と完全に一致する。
 * インデックスを適用できない場合は全件走査に切り替える。
 */
function drawnAreaAtPointIndexed(
  areas: readonly ResolvedDisplayShape[],
  hitIndex: HitIndex,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
  visibleIds: ReadonlySet<FeatureId> | null,
): FeatureId | null {
  const candidates = areaCandidates(hitIndex, worldPoint, wrap);
  if (candidates === null) return drawnAreaAtPoint(areas, worldPoint, wrap, visibleIds);
  let hit: FeatureId | null = null;
  for (const i of candidates) {
    const area = areas[i]!;
    // FR-113 に基づき、非表示の面情報は透過して背後にクリックを通す（`drawnAreaAtPoint` を参照）。
    // 全件走査と結果が完全に一致するよう、インデックス経由の経路でも同じ条件を適用する。
    if (visibleIds !== null && !visibleIds.has(area.featureId)) continue;
    if (areaContainsPoint(area, worldPoint, wrap)) hit = area.featureId; // 後にある（最前面の）面情報を優先する。
  }
  return hit;
}

/**
 * `worldPoint` の位置で描画順の最前面に描かれている面情報を返す。無ければ `null` を返す。選択の
 * 当たり判定（{@link liveHitTestAt} の面情報の段階）と {@link drawnAreaAt} は、どちらもこの
 * 関数だけで判定する。
 */
function topDrawnArea(
  resolution: DisplayResolution,
  visibleIds: ReadonlySet<FeatureId> | null,
  activeFeature: FeatureId | null,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
): FeatureId | null {
  // 選択中の地物は面情報の列の最前面に置かれ、表示条件で隠れていても、FR-42 で折り畳まれていても
  // 描画される（設計書 §D.6 の規則 1・3。増分 4 の手直し B7 / `docs/実装済み.md` の B47）。
  // ところが以前の当たり判定は `resolved.shapes` と `visibleIds` しか見ていなかったため、
  // 描かれている州の上をクリックすると親の集約地物が選ばれ、州が選択から外れて消えていた。
  // 編集モードの選択は増分 4 で表に出たため、これは日常的に起きていた。
  // 描画されたものは選択できるという関係（描画 ⊇ ヒット）をここで保証する。
  //
  // 上から先に判定する列は、描画と同じく選択した地物そのもの（現在の深さで描画されているものか、
  // 塗りを補って追加したもの）だけである。塗って描かれている上位領域は、
  // 描画列の元の位置で判定する。
  //
  // 枠線だけで描く上位領域（現在の深さで描かれていないか、表示条件で隠れているもの）と、現在の深さで展開されている選択中の集約地物は当たり判定の対象にしない
  // （B128）。以前はそれらを塗って上に重ねていたため、隣の地物をクリックすると上位領域が
  // 選ばれていた。何を追加するか、塗るか枠線だけにするか、どの順に重ねるかは、
  // 描画と同じ `selectionPathFor`（決定処理は `missingAlwaysDrawnDecisions` の 1 つ）だけを参照する
  // （教訓 5.29・5.44）。
  const path = selectionPathFor(resolution, activeFeature, visibleIds);
  const raisedShapes = path.hitOnTop;
  // 描画列の末尾（最前面）から走査する。
  for (let i = raisedShapes.length - 1; i >= 0; i -= 1) {
    const shape = raisedShapes[i]!;
    if (areaContainsPoint(shape, worldPoint, wrap)) return shape.featureId;
  }
  return drawnAreaAtPointIndexed(
    resolution.resolved.shapes,
    getHitIndex(resolution),
    worldPoint,
    wrap,
    visibleIds,
  );
}

/** 表示制御を考慮した面情報検索に必要な入力（現在のルート、歴上点、表示制御）。 */
export interface DrawnAreaAtPointInput {
  readonly root: DomainProject;
  readonly time: TimePoint;
  /**
   * そのフレームの描画に使った表示制御（FR-42 / FR-43）。
   * 全体の階層深度 N と個別フォーカス M を含む。検索はレンダラー（`committed-features`）が
   * 塗りつぶすのと同じ集約地物・実形状の集合を解決するため、返る地物は描画されているものと正確に
   * 一致する。省略時はレンダラーの既定値である N=0・フォーカス無しになる。
   */
  readonly displayControl?: DisplayControlInput | undefined;
  /**
   * そのフレームの描画に使った FR-113 の表示フィルタ。ここでも非表示の面情報は透過して背後に
   * クリックを通すため、所属変更の対象選択で地図に描かれていない地物が選ばれることはない（単一の
   * 真実源。描画 == 当たり判定 == ツールの対象）。省略時や無効時は、すべての描画済み面情報が
   * 候補になる。
   */
  readonly filter?: FilterState | undefined;
  /**
   * そのフレームの描画に使ったカメラと表示領域。レンダラーが各面情報を描画した ±360° の周回を、
   * `wrapTurnsForLonSpan` で正確に列挙するために使う。省略時は従来の動作どおり、
   * 固定で ±1 周を探索する。
   */
  readonly wrap?: { readonly camera: Camera; readonly viewport: Viewport } | undefined;
  /**
   * 選択中の地物。階層深度で折り畳まれていても表示条件で隠れていても描画されるため（設計書 §D.6 の
   * 規則 1）、この値を渡すと描画どおりに当たり判定を行う。
   */
  readonly activeFeature?: FeatureId | null | undefined;
}

/**
 * 解決済み（描画対象）の形状が `worldPoint` を含む最前面の描画済み面情報を返す。
 * 無ければ `null` を返す。指定された表示制御で U34 の表示パイプラインを通して解決するため、
 * 対象集合はレンダラーが描画するもの、および通常の当たり判定（`liveHitTestAt`）の面情報の分岐が
 * 選ぶものと正確に一致する（単一の真実源）。
 *
 * 理由（bughunt。対象面探索が displayControl を無視していた）: `live-lookup.leafAtPoint` を直接
 * 呼ぶと、描画内容にかかわらず確定済みの全末端地物を判定してしまう。
 * 既定の N=0 では地図上に最上位の集約地物だけが表示され、子の末端地物は省略される。
 * そのため集約地物をクリックしても、非表示の子末端地物が選ばれていた（描画されていないものが
 * 選ばれる、二重の真実源）。この関数は `liveHitTestAt` と同じ {@link topDrawnArea} を使い、
 * 「カーソル下でユーザーが実際に見ている面情報は何か」に答える。
 * ストアの表示制御、FR-113 の表示フィルタ、最前面に描かれる選択経路、レンダラーの ±360° の周回を
 * 考慮するため、N=0 では集約地物が返る。点情報と線情報は対象外とし、それらの上をクリックした場合は
 * 背後に描かれている面情報を返す。
 *
 * 合体（結合）ツールの対象と、所属変更ツールの対象・移動先はこれで選ぶ（要件定義書の原則 11。
 * 集約地物も対象にできる）。リング編集・穴あけ・分割ツールの対象検索には使わない（HB3-16 / W3-A）。
 * これらは末端地物への操作であり、集約表示中でも対象を選べる必要がある。
 * そのため、生の `leafAtPoint` と FR-113 の表示判定で対象を選び、同じ `leafShapeAt` から解決した
 * 独自の対象強調を描画することで、集約状態でも選択した末端地物を見えるようにしている。
 */
export function drawnAreaAt(
  input: DrawnAreaAtPointInput,
  worldPoint: WorldCoordinate,
): FeatureId | null {
  const control = input.displayControl ?? DEFAULT_DISPLAY_CONTROL;
  // `committed-features` の描画および `liveHitTestAt` の当たり判定と同一の共通解決結果であり、
  // `(root, time, control)` の世代ごとに 1 回だけ計算する（教訓 5.29、bughunt2 perf）。
  // ツールのクリック時は階層・表示パイプラインを何度も再構築せず、そのフレームで解決済みの面情報
  // 集合を再利用する。
  const resolution = resolveDisplayFor(input.root, input.time, control);
  // 面情報の選択は独自のつかみ半径を持たず、世界座標での包含判定で決まる。
  // そのためカーソル範囲の余白には既定のつかみ半径を使う。
  // これにより最大 1 周多めに含むことはあっても、包含する複製を取りこぼすことはない
  // （`drawnLonOffsets` の最悪時の遅延の抑制を参照）。
  const wrap = buildWrapFrame(input.wrap, worldPoint.lon, DEFAULT_HIT_RADIUS_PX);
  // FR-113 に基づき、表示フィルタで隠された面情報を検索対象から除く（描画 == 当たり判定の対象）。
  const filtered = resolveFilteredDisplay(resolution, input.filter ?? DEFAULT_FILTER_STATE);
  const visibleIds = filtered === null ? null : filtered.visibleIds;
  return topDrawnArea(resolution, visibleIds, input.activeFeature ?? null, worldPoint, wrap);
}

/** 矩形範囲選択の頂点検索に必要な入力（現在のルート、歴上点、表示制御）。 */
export interface VerticesInRectangleInput {
  readonly root: DomainProject;
  readonly time: TimePoint;
  /**
   * そのフレームの描画に使った表示制御（FR-42 / FR-43）。
   * レンダラーが描画し `liveHitTestAt` が選択対象にするのと同じ、掴める頂点集合を列挙する（単一の
   * 真実源。集約や省略で描かれていない地物の頂点は、矩形範囲選択でも選ばれない）。
   * 省略時は既定値の N=0・フォーカス無しになる。
   */
  readonly displayControl?: DisplayControlInput | undefined;
  /**
   * そのフレームの描画に使った FR-113 の表示フィルタ。表示フィルタで隠された地物はハンドルが
   * 描画されないため、矩形範囲選択でもその頂点を選ばない。これによりクリックの当たり判定と
   * 対象をそろえる（情報源を 1 つに統一し、描画 ⊇ ヒットを保つ）。省略時や無効時は動作を変えない。
   */
  readonly filter?: FilterState | undefined;
  /**
   * そのフレームの描画に使ったカメラと表示領域。レンダラーが各頂点を描画した ±360° の周回を、
   * `wrapTurnsForLonSpan` 経由の {@link drawnLonOffsets} で列挙するために渡す。
   * これはクリックの当たり判定（`liveHitTestAt` の手順 1）と同じヘルパーである。
   * 以前は頂点を基準経度だけで判定していたため、+360° の複製としてだけ見えていてクリックでは掴める
   * 頂点を矩形で囲んでも何も選ばれなかった（描画 ⊇ クリック ⊋ 矩形）。
   * 省略時は従来どおり基準位置から ±1 周を列挙する（周回しない単一フレームや単体テストの動作は
   * 変わらない）。
   */
  readonly wrap?: { readonly camera: Camera; readonly viewport: Viewport } | undefined;
  /** 選択中の地物。矩形内に頂点があれば、この地物の頂点を選ぶ。 */
  readonly activeFeature?: FeatureId | null | undefined;
  /** 頂点選択の持ち主。アクティブ地物の次に優先する。 */
  readonly vertexOwner?: FeatureId | null | undefined;
}

/**
 * 対角の 2 点 `a` と `b` が張る世界座標の矩形内にある頂点を返す（FR-80 範囲選択）。
 * U22 の {@link RectangleResolver} の実装である。単一の所有地物と、その矩形内に含まれる頂点の集合を
 * 返す。掴める頂点が矩形内に無い場合は `null` を返す（教訓 5.18。
 * 単一の所有地物がある場合と区別して「中に何も無い」という結果を正しく表す）。
 *
 * 単一の真実源（教訓 5.29）: 候補頂点は、描画経路とクリックの当たり判定がすでに使っている共通の表示
 * 解決結果の `owners` マップ（`VertexId → owning FeatureId`。
 * 自身の実形状で描画された地物に限定）と `vertices` ストアから取得する。
 * これにより矩形範囲選択はユーザーに見えている頂点だけを正確に掴み、集約で省略された頂点や派生
 * 頂点は選ばれない（描画 ⊇ ヒット）。
 *
 * 単一の所有地物（FR-81 / リデューサーの規約）: U22 の頂点選択は所有地物を 1 つしか持たないため、
 * この関数も 1 つだけ返す。アクティブ地物、頂点選択の持ち主、矩形内に頂点を持つ最初の掴める所有地物の
 * 順に調べ、矩形内に頂点を持つ最初の地物を採用する（アクティブ地物を優先するのは、クリックの
 * 当たり判定と同じ）。返すのは、その地物が参照する矩形内の頂点の全部である。`owners` は共有頂点に
 * 持ち主を 1 つしか記録しないため、頂点を `owners` の持ち主で絞ると、境を共有する隣の面情報に
 * 取られた頂点が抜ける。別の地物だけが参照する頂点は無視する。
 *
 * 矩形は世界座標の軸（経度・緯度）に沿う。2 点の最小・最大に対して、経度が `[min lon, max lon]`、
 * 緯度が `[min lat, max lat]`（境界を含む）の範囲にある頂点を内部とみなす。緯度は周回しない。
 *
 * 周回の単一の真実源（bughunt。敵対レビューで確認済み: 矩形が ±360° 複製を取りこぼしていた）: レン
 * ダラーは頂点の経度が表示領域と重なる ±360° の周回ごとに頂点を 1 回ずつ描画し、
 * クリックの当たり判定は描かれた複製をどれでも掴める（`liveHitTestAt` の手順 1 から
 * {@link drawnLonOffsets} を呼ぶ）。矩形範囲選択の 2 点の世界座標も同じレンダラーの逆変換から
 * 得られるため、地図を移動・周回させると、矩形には基準値ではなく見えている複製の連続した経度が入る
 * （例: 東へ 1 周分表示された基準経度 0 の頂点なら約 360）。
 * そのため保存されている生の経度を `[lonMin, lonMax]` と比較すると、ユーザーが囲んだ複製そのものを
 * 取りこぼしていた（描画 ⊇ クリック ⊋ 矩形）。現在はクリック経路と同じ `drawnLonOffsets` で、
 * 矩形自身の経度範囲に収まるオフセットを頂点ごとに列挙し、いずれかの複製の経度 `c.lon + off` が
 * `[lonMin, lonMax]` に入れば内部とみなす。非常に広い矩形に同一頂点の複製が 2 つ入った場合でも、
 * Set によって二重に追加されることはない。`wrap` フレームが無い場合、`drawnLonOffsets` は基準
 * 位置から ±1 周の集合を返すため、オフセット 0 が必ず探索に含まれ、移動していない矩形は従来どおり
 * 動作する。
 */
export function verticesInRectangle(
  input: VerticesInRectangleInput,
  a: WorldCoordinate,
  b: WorldCoordinate,
): RectangleHit | null {
  const control = input.displayControl ?? DEFAULT_DISPLAY_CONTROL;
  // `committed-features` の描画および `liveHitTestAt` の当たり判定と同じ `(root, time, control)` の
  // 解決結果を使う。`owners` は掴める頂点から所有地物へのマップ、`vertices` は頂点ストアである。
  const resolution = resolveDisplayFor(input.root, input.time, control);
  const { vertices } = resolution;
  // FR-113 に基づき、表示フィルタで隠された所有地物は掴める頂点を持たない（クリック経路・レン
  // ダラーと同じ母集合）。そのため矩形範囲選択から除外する（教訓 5.29）。
  // 隠れている所有地物の頂点であっても、表示されている別の地物が参照していれば、
  // その地物の頂点として扱う（B42）。
  const owners = vertexOwnersUnderFilter(resolution, input.filter ?? DEFAULT_FILTER_STATE);
  const lonMin = a.lon < b.lon ? a.lon : b.lon;
  const lonMax = a.lon < b.lon ? b.lon : a.lon;
  const latMin = a.lat < b.lat ? a.lat : b.lat;
  const latMax = a.lat < b.lat ? b.lat : a.lat;

  // クリックの当たり判定と同じ `drawnLonOffsets` の列挙に使う周回フレームを作る（単一の真実源）。
  // 矩形範囲選択にはカーソル位置が無いため、調べる周回の範囲を矩形自身の経度範囲の中央に合わせ、
  // `cursorLon` に矩形の中央を渡す。
  // `buildWrapFrame` の半径は画素単位なので、矩形の半幅（度）を zoom で画素へ変換してから
  // 既定のつかみ半径（画素）を足す。これで逆変換後の余白が矩形の半幅を覆う。
  // 捕捉したポインターを画面外まで引くと、矩形の中央が描画領域から離れることもある。
  // 度をそのまま渡すと、前後 1 周の安全策でも画面内にある複製を落としうる。
  // 最後の経緯度による包含判定は従来どおりで、余白そのものを選択範囲には含めない。
  const boxCenterLon = (lonMin + lonMax) / 2;
  const boxHalfWidthDeg = (lonMax - lonMin) / 2;
  const zoom = input.wrap?.camera.zoom;
  const boxHalfWidthPx =
    zoom !== undefined && Number.isFinite(zoom) && zoom > 0
      ? boxHalfWidthDeg * zoom
      : 0;
  const wrap = buildWrapFrame(input.wrap, boxCenterLon, boxHalfWidthPx + DEFAULT_HIT_RADIUS_PX);

  // 緯度が矩形内にあり、かつ経度の ±360° のいずれかの複製（レンダラーが描画し、クリックの当たり判定で
  // 対象になるのと同じ周回）が矩形の経度範囲に入る頂点を内部とみなす。
  const isInside = (vertexId: VertexId): boolean => {
    const v = getVertex(vertices, vertexId);
    if (v === undefined) return false;
    const c = v.coordinate;
    if (c.lat < latMin || c.lat > latMax) return false;
    return drawnLonOffsets(c.lon, c.lon, wrap).some((off) => {
      const lon = c.lon + off;
      return lon >= lonMin && lon <= lonMax;
    });
  };
  const hitOf = (featureId: FeatureId): RectangleHit | null => {
    const feature =
      resolution.areaFeaturesById.get(featureId) ??
      resolution.features.find((f) => f.id === featureId);
    if (feature === undefined) return null;
    const inside = new Set(referencedVertexIds(feature).filter(isInside));
    return inside.size === 0 ? null : { ownerFeatureId: featureId, vertexIds: inside };
  };

  // アクティブ地物の頂点ハンドルは、集約表示で省略された末端地物でも描画される（クリックの手順 1 と
  // 同じ）。頂点選択の持ち主は、自身の形状で描画されているときだけ優先する。
  const { activeFeature, vertexOwner } = input;
  const preferred = [
    activeFeature,
    vertexOwner != null && resolution.grabbable.has(vertexOwner) ? vertexOwner : null,
  ];
  for (const featureId of preferred) {
    if (featureId == null) continue;
    if (!isFeatureVisibleUnderFilter(resolution, input.filter ?? DEFAULT_FILTER_STATE, featureId)) {
      continue;
    }
    const hit = hitOf(featureId);
    if (hit !== null) return hit;
  }
  for (const [vertexId, featureId] of owners) {
    if (isInside(vertexId)) return hitOf(featureId);
  }
  return null;
}

/**
 * アクティブ地物自身の編集ハンドル集合（頂点ハンドルと辺ハンドル）を返す。
 * アクティブ地物が無い、描画されていない、または集約地物の場合は `EMPTY_HANDLES` を返す。
 * 描画層（`active-feature-handles`）がハンドルを描画するのと同じ `computeHandles(feature, store)`
 * を、当たり判定が使うのと同じ共通の表示頂点ストアに対して呼び出して解決する（単一の真実源、
 * 教訓 5.29。描画 ⊇ ヒット）。
 *
 * 理由（active-leaf-handles-draw-hit）: アクティブ地物のハンドルは表示判定の結果にかかわらず
 * 描画される。たとえば、集約によって頂点が省略された末端地物でも、ユーザーが選択していれば自身の
 * ハンドルは表示される。そのため表示判定にかかわらず掴める必要があるが、`owners` / `grabbable` の
 * 集合には実形状判定（Real）の頂点しか入らない。FR-87 ではまさにこの理由で辺の当たり判定を
 * `computeHandles(activeFeature)` 経由にしており、この共通解決結果から頂点と辺の両方の判定に 1 回の
 * 呼び出しで供給する。
 */
function resolveActiveHandles(input: LiveHitTestInput, resolution: DisplayResolution): EditHandles {
  const {activeFeature} = input;
  if (input.handlesDrawn === false || activeFeature == null ||
      !isFeatureVisibleUnderFilter(resolution, input.filter ?? DEFAULT_FILTER_STATE, activeFeature)) return EMPTY_HANDLES;
  const feature =
    resolution.areaFeaturesById.get(activeFeature) ?? resolution.features.find((f) => f.id === activeFeature);
  if (feature === undefined) return EMPTY_HANDLES;
  return computeHandles(feature, resolution.vertices);
}

/**
 * 画面クリックの当たり判定を行い、頂点、地物本体の順で解決する（受け入れ基準: 頂点優先、
 * なければ地物）。対象となる集合は、レンダラーがこのフレームで描画したものと一致する。
 * 面情報は U34 の表示パイプラインを通し、`displayControl` に従って集約、実形状、省略を判定する。
 * 点情報と線情報は直接対象とする。頂点、点情報、線情報の近接判定には画面座標のピクセル半径を
 * 用いるため、どのズーム倍率でも掴める範囲は画面上で一定になる。
 * 面情報の本体判定には、描画された形状に対する世界座標の包含判定を用い、穴は透過する。
 *
 * 地物本体は描画順の逆順、つまり点情報と線情報を面情報より先に検査する。
 * レンダラーは面情報を線情報と点情報の下に描画する（feature-layer）ため、面情報の上に重なる点情報や
 * 線情報を優先して掴む必要がある（bughunt: 前面の line をクリックして背面の area が選ばれる
 * 不具合への対応）。頂点（手順 1）は引き続きすべての地物本体より優先される。
 *
 * 描画されている要素が届く範囲になければ {@link EMPTY_HIT} を返す。
 */
export function liveHitTestAt(
  input: LiveHitTestInput,
  worldPoint: WorldCoordinate,
): HitResult {
  const { root, time, toScreen, point, activeFeature } = input;
  const control = input.displayControl ?? DEFAULT_DISPLAY_CONTROL;
  const radius = input.radiusPx ?? DEFAULT_HIT_RADIUS_PX;
  const radiusSq = radius * radius;
  // 呼び出し側の周回設定に、カーソルの世界座標の経度と度単位の余白を加える。これにより、描画された
  // 周回の列挙をカーソルに届きうる少数の複製だけに絞り、最大ズームアウト時の pointerdown の計算量を
  // O(features × total-turns) ではなく O(features × cursor-window) に抑える（bughunt2 の最悪時の
  // 遅延対策。`drawnLonOffsets` を参照）。

  // 共有の解決結果を取得する。featuresAt、verticesAt、描画される面情報の集合（集約と実形状）、
  // および選択に依存しない `grabbable` 集合と頂点から地物への `owners` マップを、(root, time,
  // control) の世代ごとに 1 回だけ計算し、描画側の committed-features と共有して再利用する。
  // これにより、pointerdown で直前の描画フレームと同じ U34 の階層・表示パイプラインを再実行したり、
  // ポインターイベントのたびに全末端地物のリング頂点から O(n·v) の owner Map を作り直したりしない
  // （bughunt3 では、5000 末端地物 × 100 頂点の Map を作るだけで、近接判定の前に
  // ポインターイベントあたり 500,000 回の挿入が発生していた）。ドメインが変わっていなければ
  // ポインター移動時にキャッシュがヒットし、再挿入は 0 回になる（教訓 5.29。正本は単一の計算で
  // 得る）。`grabbable` と `owners` は以前この関数内で組み立てていたものと同じ値であり、キャッシュ
  // 化しただけなので振る舞いは変わらない（`vertexOwners` を参照）。
  const resolution = resolveDisplayFor(root, time, control);
  const pointOwners = pointOwnersFor(resolution);
  const wrap = buildWrapFrame(input.wrap, worldPoint.lon, pointOwners.custom ? maxPointGrabReachPx(radius) : radius);
  const { features, vertices } = resolution;
  // この (resolution, filter) に対する FR-113 の表示対象である。レンダラー（committed-features）の
  // 除外判定と同一の結果を使うことで「描画されている == 掴める」を保ち、非表示の地物が
  // 選ばれないようにする（教訓 5.29、単一解決、部分結線禁止）。`null` はフィルター無効または
  // 未指定を表し、従来どおり描画される全候補を掴める（追加コストなし）。
  const filtered = resolveFilteredDisplay(resolution, input.filter ?? DEFAULT_FILTER_STATE);
  const visibleIds = filtered === null ? null : filtered.visibleIds;
  // 頂点の段の持ち主。共有頂点の最初の持ち主が隠れていても、見えている別の地物が使っていればその
  // 地物の頂点として当たる（B42）。隠れている地物しか使っていない頂点は `undefined`。
  const includeOmitted = input.includeOmittedVertices === true;
  const drawnOwners = (includeOmitted ? vertexOwnersWithOmitted : vertexOwnersUnderFilter)(
    resolution,
    input.filter ?? DEFAULT_FILTER_STATE,
  );
  const drawnOwnerOf = (vertexId: VertexId): FeatureId | undefined => drawnOwners.get(vertexId);
  // この (root, time, control) の世代に対する粗い絞り込み用の空間索引である。最初の当たり判定で
  // 遅延構築し、同じ世代のポインターイベント列で共有する（S3c）。下の 2 つの全走査（頂点の
  // 近接判定と面情報の包含判定）をカーソル付近の少数の候補に絞り込み、最終決定は各候補への厳密な
  // 判定で行うため、HitResult は索引なしの走査と完全に一致する。
  const hitIndex = getHitIndex(resolution);

  // アクティブ地物自身のハンドル集合（頂点と辺）である。描画層（active-feature-handles）と同じ
  // `computeHandles` を使い、頂点判定と同じ共有の表示用頂点ストアから 1 回だけ計算する（単一真実
  // 源、教訓 5.29、描画 ⊇ ヒット）。頂点の手順（1）と辺の手順（1.5）の両方がこれを参照するため、
  // ハンドルは描画されている場所で正確に掴める。集約表示で省略されたアクティブ末端地物も
  // 対象になる。この場合は `owners` と `grabbable` からは外れるが、ハンドルは描画されるため当たり
  // 判定の対象に残す（FR-87 で辺に導入した仕組みを頂点にも広げたもの）。
  // `computeHandles` は集約地物（自身の形状を持たない、FR-35）に対して EMPTY_HANDLES を返し、
  // 未解決の頂点を飛ばすため、集約地物や未描画のアクティブ地物は何も追加しない。
  //
  // FR-113（Codex F2、多層防御）: 表示フィルターで隠されたアクティブ地物はハンドルを描画しない
  // （active-feature-handles）ため、当たり判定でも掴めないようにする。
  // 通常は選択修復処理が非表示のアクティブ地物を選択解除するが、描画と当たり判定を一致させる多層
  // 防御としてここでも防ぐ。描画集合の visibleIds ではなく元の地物に対する FR-113 の判定を
  // 使うため、集約表示で省略されたアクティブ末端地物のハンドルは掴めるまま、
  // 個別非表示・種別・深度で隠されたものは掴めない（単一解決、教訓 5.29）。
  //
  // ハンドルが描画されていない局面では、頂点も辺の中点も掴ませない（増分 5 の手直し A6）。
  // 閲覧のみのときや、掴めないツールを選択しているときは、当たり判定は地物の本体だけを返す。
  const probeHandles = input.handlesDrawn ?? true;
  const activeHandles = resolveActiveHandles(input, resolution);

  // 1. 画面座標のピクセル半径内にある最も近い描画済み頂点を探す（頂点優先）。
  //    掴める `owners` マップは自身の形状で描画されるすべての地物を網羅する。
  //    これに加えてアクティブ地物自身の頂点ハンドルも検査し、集約表示で省略されたアクティブ末端
  //    地物の描画済み頂点も掴めるようにする（描画 ⊇ ヒット）。
  //    両方の経路に現れる頂点は同じ (featureId, vertexId) に解決されるため、
  //    和集合として扱っても問題ない。
  let bestVertex: { featureId: FeatureId; vertexId: VertexId } | null = null;
  let bestDistSq = Infinity;
  // 粗い絞り込みを行う。外接矩形がカーソルから画面座標のピクセル半径以内にある、掴める頂点だけを
  // 検査する（真の当たりを含む上位集合を `owners` の反復順で得る）。`null` はこのフレームで索引を
  // 適用できないことを表し、下の全走査を従来どおり実行する。スキップされた頂点はすべての描画済み
  // 複製が半径より遠くにあり、届かないことが保証されているため、選ばれる頂点は `owners` 全体の
  // 走査と一致する（索引ありなしで結果不変）。`probeHandles` が偽なら候補を空の配列にする。`null`
  // は「索引が使えないため全走査する」という意味なので渡してはいけない。空配列であれば下の走査は
  // 実行されず、`bestVertex` は `null` のまま地物本体の判定へ進む。追加する頂点が無く、絞り込みも
  // 無ければ、対象の表は `owners` そのものなので、同じ索引を使う。
  const vertexIndex =
    includeOmitted && drawnOwners !== resolution.owners ? getOmittedVertexIndex(drawnOwners, vertices) : hitIndex;
  const vertexCands = probeHandles ? vertexCandidates(vertexIndex, worldPoint, wrap) : [];
  // 持ち主の種類の条件。指定されたときだけ、索引ありの走査と全走査の両方に同じ条件を適用する。
  const ownerKindIds =
    input.vertexOwnerKind === undefined ? null : featureIdsOfKind(resolution, input.vertexOwnerKind);
  const excluded = input.excludeVertexIds;
  if (vertexCands === null) {
    for (const [vertexId, featureId] of drawnOwners) {
      // FR-113: フィルターで隠された地物だけが参照する頂点は描画されないため飛ばす。
      // レンダラーが描画したのと同じ母集合を使う（教訓 5.29）。
      if (ownerKindIds !== null && !ownerKindIds.has(featureId)) continue;
      if (excluded?.has(vertexId) === true) continue;
      const v = getVertex(vertices, vertexId);
      if (v === undefined) continue;
      const d = ownerDistSq(featureId, v.coordinate, point, toScreen, wrap, radius, pointOwners.byId);
      if (Number.isFinite(d) && d <= bestDistSq) {
        bestDistSq = d;
        bestVertex = { featureId, vertexId };
      }
    }
  } else {
    for (const ref of vertexCands) {
      const featureId = drawnOwnerOf(ref.vertexId);
      if (featureId === undefined) continue;
      if (ownerKindIds !== null && !ownerKindIds.has(featureId)) continue;
      if (excluded?.has(ref.vertexId) === true) continue;
      const v = getVertex(vertices, ref.vertexId);
      if (v === undefined) continue;
      const d = ownerDistSq(featureId, v.coordinate, point, toScreen, wrap, radius, pointOwners.byId);
      if (Number.isFinite(d) && d <= bestDistSq) {
        bestDistSq = d;
        bestVertex = { featureId, vertexId: ref.vertexId };
      }
    }
  }
  for (const vh of activeHandles.vertices) {
    if (ownerKindIds !== null && !ownerKindIds.has(vh.featureId)) continue;
    if (excluded?.has(vh.vertexId) === true) continue;
    const d = ownerDistSq(vh.featureId, vh.position, point, toScreen, wrap, radius, pointOwners.byId);
    if (Number.isFinite(d) && d <= bestDistSq) {
      bestDistSq = d;
      bestVertex = { featureId: vh.featureId, vertexId: vh.vertexId };
    }
  }
  if (bestVertex !== null) {
    return vertexHit(bestVertex.featureId, bestVertex.vertexId);
  }

  // 1.5. 画面座標のピクセル半径内にある、アクティブ地物の最も近い辺の中点ハンドルを探す（FR-87 の
  // 頂点追加機能）。辺ハンドルは選択範囲に限定された操作要素であり、任意の描画済み地物で掴める
  // 頂点や本体と違ってアクティブ地物にしか存在しないため、アクティブ地物が与えられたときだけ
  // 検査する。同じ半径内では頂点を優先するため（受け入れ基準: 頂点優先。
  // 頂点と重なる辺の中点が操作を奪わない）、頂点の手順の後に検査する。
  // 一方で、辺の中点をクリックしたときに背面の本体を選択するのではなく EdgeAdd を開始するため
  // （『見えている＝掴める』）、点情報・線情報・面情報の本体より前に検査する。
  //
  // 中点は描画層が辺ハンドルを描画するのと同じ `computeHandles` から取得し、
  // 頂点判定と同じ共有の表示用頂点ストアで解決する（単一真実源、教訓 5.29、描画 ⊇ ヒット）。
  // これによりハンドルは描画されている場所で正確に掴める。
  // 上で計算済みの `activeHandles` を再利用するため、1 回の当たり判定で `computeHandles` を呼ぶのは
  // 1 回だけである。`computeHandles` は集約地物（自身の形状を持たない、FR-35）に対して
  // EMPTY_HANDLES を返し、未解決の頂点を飛ばすため、集約地物からは辺ハンドルが生じない。
  {
    let bestEdge: EdgeHandle | null = null;
    let bestEdgeDistSq = radiusSq;
    for (const edge of activeHandles.edges) {
      const d = nearestDrawnDistSq(edge.midpoint, point, toScreen, wrap);
      if (d <= bestEdgeDistSq) {
        bestEdgeDistSq = d;
        bestEdge = edge;
      }
    }
    if (bestEdge !== null) {
      return edgeHit(
        bestEdge.featureId,
        bestEdge.startVertexId,
        bestEdge.endVertexId,
        bestEdge.ringId,
      );
    }
  }

  // 2. カーソル付近の点情報または線情報を探す（塗りつぶし領域を持たないため、
  //    画面座標のピクセル単位の近接判定を使う）。最も近い代表頂点または線分が選ばれるため、
  //    単独の点情報や線情報をクリックするとその地物の本体が選択される。
  //
  // 描画順と当たり判定順の一致（bughunt: 前面の line をクリックして背面の area が選ばれる不具合への
  // 対応）: レンダラーは面情報、線情報、点情報、ラベルの順に描画する（feature-layer の
  // buildFeaturePrimitives における `[...areas, ...lines, ...points, ...labels]`）ため、
  // 面情報の上に描かれた点情報や線情報は手前に表示される。
  // したがって地物本体の当たり判定は描画順の逆順で解決し、利用者が手前に見ている地物が
  // 選ばれるよう、点情報と線情報の本体を面情報の本体より先に検査する（『見えている＝掴める』、
  // 教訓 5.14、描画順を当たり判定の優先順位へ適用）。以前は面情報の本体を先に検査して即座に
  // 返していたため、面情報を横切る線情報の中央をクリックすると前面の線情報ではなく背面の面情報が
  // 選ばれていた。
  //
  // 受け入れ基準（頂点 → 地物）に従い、頂点優先（手順 1）は引き続きすべての本体より優先される。
  let bestBody: FeatureId | null = null;
  // 点は線より後に描くので、同じ距離なら記録順にかかわらず点が手前になる（B702）。
  // 距離が異なる場合と同種どうしの優先順は今までどおりとする。
  let bestBodyIsPoint = false;
  bestDistSq = Infinity;
  for (const f of features) {
    // FR-113: 非表示の点情報と線情報は描画されないため本体の候補から外し、その下にある表示中の
    // 地物を判定対象にする（単一解決、教訓 5.29）。
    if (visibleIds !== null && !visibleIds.has(f.id)) continue;
    if (f.kind === FEATURE_KIND.Point) {
      const v = getVertex(vertices, f.vertexId);
      if (v === undefined) continue;
      const d = markerDistSq(f, v.coordinate, point, toScreen, wrap, radius);
      if (Number.isFinite(d) && d <= bestDistSq) {
        bestDistSq = d;
        bestBody = f.id;
        bestBodyIsPoint = true;
      }
    } else if (f.kind === FEATURE_KIND.Line) {
      // 線情報の本体はその端点だけでなく各線分である（Codex P1）。
      // 長い線分の中央をクリックしても選択できるよう、カーソルから各線分までの画面上の距離を
      // 検査する。
      //
      // 日付変更線の単一真実源（bughunt）: レンダラー（committed-features）は各頂点の保存された
      // 経度をそのまま投影しない。先に U04 の `unwrapLonSequence` を実行し、日付変更線をまたぐ線を
      // 1 本の連続した列として描画する。例えば保存値 [179, -179] は [179, 181] となり、
      // 約 2° の短い線分になる。当たり判定も同じ連続した経度の形状を投影しなければならない。
      // 保存された経度 -179 をそのまま投影すると画面中央を横切る約 358° の線分になり、
      // 描画された日付変更線付近の線分を外れて画面中央で誤って当たる。
      // 独自に再計算せず、レンダラーと同じ変換規則に委譲する。
      //
      // 全か無かの原則（bughunt、描画と当たり判定の不一致）: committed-features は vertexId が 1
      // つでも未解決（resolvable=false）であれば線の描画要素を丸ごと破棄する。
      // 当たり判定も同じ扱いにしないと、描画されていない一部破損した線が残った線分で
      // 選択できてしまう。描画と当たり判定を一致させるため（clip ⊇ draw ⊇ hit）、
      // 線分を 1 本も追加する前に拒否する。
      if (!lineFullyResolved(f.vertexIds, vertices)) continue;
      // 線情報の頂点を座標または欠損の配列に解決し、解決できる連続区間ごとに経度を連続した値に
      // 直す。欠損があると下の線分分割と同じく連続区間が途切れる。緯度は折り返さない。
      const resolved = f.vertexIds.map((vid) => getVertex(vertices, vid));
      // 経度を連続した値に直した各区間の `{lon, lat}` 配列。
      const runs: { lon: number; lat: number }[][] = [];
      let runStart = 0;
      while (runStart < resolved.length) {
        if (resolved[runStart] === undefined) {
          runStart += 1;
          continue;
        }
        let runEnd = runStart;
        while (runEnd < resolved.length && resolved[runEnd] !== undefined) {
          runEnd += 1;
        }
        const run = resolved.slice(runStart, runEnd).map((v) => v!.coordinate);
        const unwrappedLons = unwrapLonSequence(run.map((c) => c.lon));
        runs.push(run.map((c, i) => ({ lon: unwrappedLons[i]!, lat: c.lat })));
        runStart = runEnd;
      }
      // 周回の判定元の統一（bughunt）: レンダラーは、連続した経度の範囲が表示領域に重なる ±360°
      // の周回ごとに線の描画要素全体を描画する。日付変更線をまたぐ線は元の位置が画面外でも複製が
      // 表示されるため、本体の当たり判定でも描画されたすべての複製を検査する必要がある。
      // 線の太さが画面端に届く周回も、掴める距離以内なら調べる。厳密判定は線分までの距離。
      let lonMin = Infinity;
      let lonMax = -Infinity;
      for (const run of runs) {
        for (const c of run) {
          if (c.lon < lonMin) lonMin = c.lon;
          if (c.lon > lonMax) lonMax = c.lon;
        }
      }
      const margin = wrap?.marginDeg ?? 0;
      const offsets =
        lonMin === Infinity ? [0] : drawnLonOffsets(lonMin - margin, lonMax + margin, wrap);
      for (const off of offsets) {
        for (const run of runs) {
          let prev: ScreenPoint | null = null;
          for (const c of run) {
            const cur = toScreen({ lon: c.lon + off, lat: c.lat });
            const d = prev === null ? distSq(cur, point) : distToSegmentSq(point, prev, cur);
            if (d <= radiusSq && (d < bestDistSq || (d === bestDistSq && !bestBodyIsPoint))) {
              bestDistSq = d;
              bestBody = f.id;
              bestBodyIsPoint = false;
            }
            prev = cur;
          }
        }
      }
    }
  }
  if (bestBody !== null) return featureBodyHit(bestBody);

  // 3. カーソル下にある最も手前の描画済み面情報の本体を探す（解決済み形状の包含判定、穴透過）。
  //    面情報は点情報と線情報の下に描画されるため、描画順の逆順としてそれらの後に検査する（手順 2
  //    を参照）。集約地物の場合は集約形状で判定されるため、隠された下位領域の末端地物ではなく集約
  //    地物自体が選ばれる。
  //
  // 並び順の判定は {@link topDrawnArea} を使う（所属変更ツールの対象探索と同じ処理）。
  const area = topDrawnArea(resolution, visibleIds, activeFeature ?? null, worldPoint, wrap);
  if (area !== null) return featureBodyHit(area);

  return EMPTY_HIT;
}

// ---------------------------------------------------------------------------
// 頂点の候補一覧（V9 / 設計書 §B.5 の台帳 #12）
// ---------------------------------------------------------------------------

/** 掴める距離にある頂点 1 つ（画面上の距離付き）。 */
export interface NearVertexCandidate {
  readonly featureId: FeatureId;
  readonly vertexId: VertexId;
  /** クリック位置からの画面上の距離（px）。 */
  readonly distancePx: number;
}

/**
 * 掴める距離にある頂点を近い順にすべて返す。`liveHitTestAt` は最も近い 1 つしか返さないため、
 * 候補が複数あることを利用者に示すための別の関数である。
 * §F.3 によれば、実データでは世界全体表示で隣の頂点までの距離の中央値が 0.40〜0.44px しかなく、
 * 拡大しない限り必ず隣の頂点が範囲に入り、どれを掴んだのか分からないまま形が動いてしまう。
 *
 * 母集合、可視判定、周回の数え方は `liveHitTestAt` の頂点の段と同じである（教訓 5.29、単一の解決。
 * 描かれている == 掴める == 候補に出る）。
 */
export function verticesNearPoint(
  input: LiveHitTestInput,
  worldPoint: WorldCoordinate,
): readonly NearVertexCandidate[] {
  const { root, time, toScreen, point } = input;
  const control = input.displayControl ?? DEFAULT_DISPLAY_CONTROL;
  const radius = input.radiusPx ?? DEFAULT_HIT_RADIUS_PX;
  if (input.handlesDrawn === false) return [];
  const resolution = resolveDisplayFor(root, time, control);
  const pointOwners = pointOwnersFor(resolution);
  const wrap = buildWrapFrame(input.wrap, worldPoint.lon, pointOwners.custom ? maxPointGrabReachPx(radius) : radius);
  const { vertices } = resolution;
  const drawnOwners = vertexOwnersUnderFilter(resolution, input.filter ?? DEFAULT_FILTER_STATE);
  const hitIndex = getHitIndex(resolution);
  const cands = vertexCandidates(hitIndex, worldPoint, wrap);
  // 頂点の番号ごとに一行だけ。共有角でも、当たり判定で後から調べる選択中の地物を持ち主にする。
  const out = new Map<VertexId, NearVertexCandidate>();
  const ownerKindIds = input.vertexOwnerKind === undefined ? null : featureIdsOfKind(resolution, input.vertexOwnerKind);
  const push = (vertexId: VertexId, featureId = drawnOwners.get(vertexId)): void => {
    if (featureId === undefined || (ownerKindIds !== null && !ownerKindIds.has(featureId)) ||
        input.excludeVertexIds?.has(vertexId) === true) return;
    const v = getVertex(vertices, vertexId);
    if (v === undefined) return;
    const d = ownerDistSq(featureId, v.coordinate, point, toScreen, wrap, radius, pointOwners.byId);
    if (!Number.isFinite(d)) return;
    out.set(vertexId, { featureId, vertexId, distancePx: Math.sqrt(d) });
  };
  if (cands === null) {
    for (const vertexId of drawnOwners.keys()) push(vertexId);
  } else {
    for (const ref of cands) push(ref.vertexId);
  }
  for (const handle of resolveActiveHandles(input, resolution).vertices) {
    push(handle.vertexId, handle.featureId);
  }
  return [...out.values()].sort((a, b) => a.distancePx - b.distancePx);
}
