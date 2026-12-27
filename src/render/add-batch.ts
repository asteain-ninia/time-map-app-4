// U23 の追加セッション用描画バッチ作成処理（FR-78 仮表示 / クロージング線半透明 / FR-17 一定
// サイズ、教訓 5.18 / 5.25 / 5.29）。
//
// 描画層であり、ドメインの純粋な追加セッション状態を `MapRenderer`（U17）向けの宣言的な
// `DrawPrimitive` 一覧に変換する。Canvas API や ±360° の周回処理、世界座標と画面座標の変換は
// 持たない。ここでは画面座標で固定したサイズ（FR-17）を用いて、世界座標で何を描くかだけを記述する。
// 位置の変換、日付変更線をまたぐ複製描画（FR-07）、マーカーと線のサイズ固定は U17 が担当する。
//
// 追加中の仮表示のスタイルはここで 1 か所に定義し、確定済みの地物と見分けがつく見た目にする（仕様
// §仮スタイル、FR-78）。面情報の追加では、クロージング線（最後の頂点から最初の頂点へ戻る辺）を
// 半透明の破線で描く（仕様 §クロージング線半透明）。描くのはリングを閉じられる頂点数（3 点以上）に
// 達したときだけとする（教訓 5.18）。つぶれた自己ループではなく、実際の辺になるときだけ
// 描くためである。増分 3 で追加された要素として、半透明の下塗り（N-15。
// いま確定した場合の形）、琥珀の輪（吸着の予告）、赤い長辺（N-51。
// 1 辺で経度 180 度以上を渡る辺）がある。この見出しが古いまま残っていたため追記した。
// 置いた辺は実線のまま描く。描画層はセッション状態を直接購読し、60FPS の描画経路で React の再描画を
// 経由しないようにしている（技術方針 2.3 / 2.5）。
//
// 教訓 5.25: カーソル追従の仮表示辺は線情報と面情報だけに描き、点情報には描かない。
// 点情報には辺がないためである。また、面情報のクロージング線は線情報や点情報に広げない。
// 線情報には定義上クロージング線が存在しないためである。

import {
  ADD_TOOL_KIND,
  canCircleWorld,
  canConfirm,
  isClosedTool,
  longEdgeStartIndexes,
  placedVertex,
  placeVertex,
  readCircling,
  writtenVertices,
  type AddSession,
} from '../domain/add/index';
import type { WorldCoordinate } from '../domain/coordinate';
import { samePointAcrossSeam } from '../domain/geo/seam';
import { isPole } from '../domain/world-ring/pole-corner';
import { circlingCoast, isReadableRing, oneTurnRings, type CirclingRing } from '../domain/world-ring/world-ring';

import { draftOutline, type DraftOutline } from './draft-outline';
import { worldShapeOutline } from './feature-layer';
import type { DrawPrimitive } from './map-renderer';
import type { WorldPoint } from './vtransform';

// --- 仮表示の視覚スタイル（色とサイズを 1 か所で定義） ----------------------
//
// FR-17 に基づき、マーカー半径と線幅は画面座標で固定の px 値としてここで 1 か所に定義する。
// ズームしても U17 がサイズを一定に保つ。仮表示のスタイルは確定済みの地物と意図的に区別する（FR-78
// 仮スタイル）。クロージング線には半透明のストロークを使う（仕様 §クロージング線半透明）。

export interface AddStyle {
  /**
   * 仮表示の辺のストローク色。置いた辺とカーソル追従の辺に使い、確定済みと区別できる強調色にする。
   */
  readonly edgeStroke: string;
  /** 仮表示の頂点マーカーの塗りつぶし色。 */
  readonly markerFill: string;
  /** カーソル追従の仮表示マーカーの塗りつぶし色。現在のホバー位置に示す。 */
  readonly previewMarkerFill: string;
  /** 面情報の半透明クロージング線のストローク色（仕様 §クロージング線半透明）。 */
  readonly closingStroke: string;
  readonly edgeWidthPx: number;
  readonly previewWidthPx: number;
  readonly closingWidthPx: number;
  readonly markerRadiusPx: number;
  /**
   * N-15: 作成中の面の半透明の塗りつぶし色。線だけでは閉じたときの形が読み取りにくいため、
   * 確定前から面として見えるようにする。
   */
  readonly draftFill: string;
  /** クロージング線の破線パターン（CSS px）。実線で描く置いた辺と区別するために使う。 */
  readonly closingDashPx: readonly number[];
  /**
   * 吸着の予告である「琥珀の輪」のストローク色。実際に置かれる吸着後の座標に同心円を描き、
   * クリックした場所ではないことが視覚的に分かるようにする（設計書 §E.1 の V2）。
   */
  readonly snapRingStroke: string;
  readonly snapRingRadiusPx: number;
  readonly snapRingWidthPx: number;
  /**
   * N-51: 1 辺で経度 180 度以上を渡る辺を赤く描く色（技術方針 §6.8 の表現限界）。
   * 確定も止まるが、止まる前に見えていなければ利用者が修正できない。
   */
  readonly longEdgeStroke: string;
  readonly longEdgeWidthPx: number;
}

/** 仮表示の既定スタイル。プロジェクトのテーマなどで上書きできる。 */
export const DEFAULT_ADD_STYLE: AddStyle = {
  edgeStroke: '#e65100',
  markerFill: '#e65100',
  previewMarkerFill: '#ff9800',
  // rgba のアルファ値が 1 未満のため、クロージング線は半透明になる（仕様 §FR-78）。
  closingStroke: 'rgba(230, 81, 0, 0.55)',
  edgeWidthPx: 2,
  previewWidthPx: 1.5,
  closingWidthPx: 1.5,
  markerRadiusPx: 5,
  // N-15: 確定前の面を薄く塗る。確定後の地物より薄くして、仮表示であることを示す。
  draftFill: 'rgba(230, 81, 0, 0.16)',
  closingDashPx: [6, 4],
  // 琥珀色（amber 500 相当）。設計書 §E.1 の V2「琥珀の輪」に対応する。
  snapRingStroke: '#ffb300',
  snapRingRadiusPx: 9,
  snapRingWidthPx: 2,
  longEdgeStroke: '#d32f2f',
  longEdgeWidthPx: 3,
};

function toWorldPoint(c: WorldCoordinate): WorldPoint {
  return { lon: c.lon, lat: c.lat };
}

/**
 * カーソルの場所。極に吸着する予告が出ているときは、その極の点と読む。ほかの吸着先は琥珀の輪だけで示し、線は
 * カーソルの位置まで描く。
 */
export function draftCursor(preview: WorldCoordinate | null, snapped: WorldCoordinate | undefined): WorldCoordinate | null {
  return preview !== null && snapped !== undefined && isPole(snapped) ? snapped : preview;
}

// --- 部位ごとの生成関数 -----------------------------------------------------

/** 置いた全頂点の仮表示マーカーを生成する。 */
function markerPrimitives(
  { corners }: DraftOutline,
  style: AddStyle,
): DrawPrimitive[] {
  return corners.map((corner) => ({
    kind: 'point',
    at: toWorldPoint(corner),
    radiusPx: style.markerRadiusPx,
    fill: style.markerFill,
  }));
}

/** 置いた頂点を順に結ぶポリラインを生成する（2 頂点以上）。 */
function placedEdgePrimitives(
  { placed }: DraftOutline,
  style: AddStyle,
): DrawPrimitive[] {
  if (placed.length < 2) return [];
  return [
    {
      kind: 'line',
      points: placed.map(toWorldPoint),
      widthPx: style.edgeWidthPx,
      stroke: style.edgeStroke,
    },
  ];
}

/** 作図中の形が世界を一周する輪郭なら、その輪。一周しないか、まだ描けない並びなら null。 */
function drawableCircling(session: AddSession): CirclingRing | null {
  const ring = readCircling(session)?.ring;
  return ring !== undefined && isReadableRing(ring) ? ring : null;
}

/**
 * 世界を一周する輪郭の海岸線。閉じる辺を含めて 1 周を破線で描き、面情報の普通の輪郭の、置いた辺とクロージング線の
 * 代わりにする。1 周の両端は 360 度離れているので、周回の写しと続いて見える。
 */
export function circlingCoastPrimitive(
  ring: CirclingRing,
  style: Pick<AddStyle, 'edgeWidthPx' | 'edgeStroke' | 'closingDashPx'>,
): DrawPrimitive {
  return {
    kind: 'line',
    points: circlingCoast(ring, { first: 0, last: 0 }).map(toWorldPoint),
    widthPx: style.edgeWidthPx,
    stroke: style.edgeStroke,
    dashPx: style.closingDashPx,
  };
}

/** 世界を一周する輪郭の、内側になる極の側の塗り。 */
export function circlingFillPrimitive(ring: CirclingRing, fill: string): DrawPrimitive {
  const area = [{ outer: ring, holes: [] }];
  return { kind: 'shape', pieces: oneTurnRings(area), world: worldShapeOutline(area), fill };
}

/**
 * 最後に置いた頂点から現在の仮表示位置へのカーソル追従辺と、仮表示マーカーを生成する。
 * 対象は線情報と面情報だけであり、辺のない点情報には描かない（教訓 5.25）。
 * 描くのは置いた頂点が 1 つ以上あり、かつ仮表示位置が存在するときだけとする（教訓 5.18）。
 * 頂点を置いた直後でホバーがまだない状態は、辺を描かない正常な中間状態である。
 */
function previewPrimitives(session: AddSession, { cursor }: DraftOutline, style: AddStyle): DrawPrimitive[] {
  if (session.tool === ADD_TOOL_KIND.Point) return [];
  const at = cursor.at(-1);
  if (at === undefined) return [];
  const out: DrawPrimitive[] = [];
  if (cursor.length > 1) {
    // N-51: 頂点を打つ前から赤くする。打ってから赤くなるのでは「途中に点を打ってください」の案内が
    // 手遅れになり、一度戻す手間がかかる。判定には確定時の検査と同じドメインの規則を 1 本だけ使う
    // （教訓 5.29）。
    const tooLong = longEdgeStartIndexes(cursor, false).length > 0;
    out.push({
      kind: 'line',
      points: cursor.map(toWorldPoint),
      widthPx: tooLong ? style.longEdgeWidthPx : style.previewWidthPx,
      stroke: tooLong ? style.longEdgeStroke : style.edgeStroke,
    });
  }
  out.push({
    kind: 'point',
    at: toWorldPoint(at),
    radiusPx: style.markerRadiusPx,
    fill: style.previewMarkerFill,
  });
  return out;
}

/**
 * 最後に置いた頂点から最初の頂点へ戻る半透明のクロージング線を生成する（面情報のみ。
 * 仕様 §クロージング線半透明）。{@link canConfirm} でリングを閉じられる頂点数（3 点以上）に
 * 達したことを確認したときだけ描く。1〜2 点でつぶれたループを描かず、実際の辺になるときだけ
 * 描くためである（教訓 5.18）。
 */
function closingPrimitives(session: AddSession, { closing }: DraftOutline, style: AddStyle): DrawPrimitive[] {
  if (session.tool !== ADD_TOOL_KIND.Face) return [];
  if (!canConfirm(session) || closing.length < 2) return [];
  return [
    {
      kind: 'line',
      points: closing.map(toWorldPoint),
      widthPx: style.closingWidthPx,
      stroke: style.closingStroke,
      dashPx: style.closingDashPx,
    },
  ];
}

/**
 * N-15: 作成中の面の半透明の塗りつぶしを生成する。
 *
 * `canConfirm` とは頂点の数え方が異なる（増分 3 で実態に合わせて修正済み）。
 * ここはカーソルが乗っている仮表示の点も外周に含めて 3 点あるかを調べるため、
 * 置いた頂点が 2 個とカーソル 1 点でも塗りが出る。いま確定した場合の形を見せるのが目的であるため、
 * この挙動が正しい。`canConfirm`（`domain/add/session.ts`）は置いた頂点だけを数えるため、
 * この塗りが出ていても確定ボタンはまだ押せない。
 *
 * 世界を一周する輪郭は、土地になる極の側を塗る。利用者が一周と決めた 1〜2 点の輪は、次の点を置くまで
 * 置いた点だけで決まっているので、カーソルの点を含めない。
 */
function draftFillPrimitives(session: AddSession, { withCursor }: DraftOutline, style: AddStyle): DrawPrimitive[] {
  if (session.tool !== ADD_TOOL_KIND.Face) return [];
  const settled = session.preview === null || (session.circledByUser && canCircleWorld(session));
  const circling = drawableCircling(settled ? session : placeVertex(session, session.preview!));
  if (circling !== null) return [circlingFillPrimitive(circling, style.draftFill)];
  if (withCursor.length < 3) return [];
  return [{ kind: 'polygon', ring: withCursor.map(toWorldPoint), fill: style.draftFill }];
}

/**
 * N-51: 1 辺で経度 180 度以上を渡る辺を赤く描き直す（技術方針 §6.8）。
 * 判定にはドメインの {@link longEdgeStartIndexes} だけを呼び、規則を 1 か所で定義する
 * （教訓 5.29）。これにより、確定は止まるのに赤くならない食い違いを防ぐ。
 * ここでは確定時と同じ頂点列（置いた頂点と、面情報ならクロージング線）を見る。
 * カーソル追従の仮表示辺は確定の対象外であるため、{@link previewPrimitives} が同じ規則で別に
 * 判定して打つ前から赤くする。
 */
function longEdgePrimitives(
  session: AddSession,
  { corners: coords }: DraftOutline,
  style: AddStyle,
): DrawPrimitive[] {
  const closed = isClosedTool(session.tool);
  const indexes = longEdgeStartIndexes(coords, closed);
  const n = coords.length;
  return indexes.map((i) => ({
    kind: 'line',
    points: [toWorldPoint(coords[i]!), toWorldPoint(coords[(i + 1) % n]!)],
    widthPx: style.longEdgeWidthPx,
    stroke: style.longEdgeStroke,
  }));
}

/**
 * 吸着の予告である「琥珀の輪」を生成する。実際に置かれる吸着後の座標に描く。
 * 既存の頂点に吸着して共有頂点になる候補があるときだけ表示し、グリッドへの吸着や通常の座標では
 * 出さない。共有になることを予告するための表示だからである。
 *
 * 描画要素には既存の {@link HandlePrimitive}（`handleKind: 'vertex'`）を塗りの透明な状態で
 * 流用する。透明な円を塗ってから縁を描くことで、純粋な輪になる。
 * 新しい描画要素の種類を増やさずに済み、半径と線幅が画面固定（FR-17）である性質もそのまま使える。
 * 追加ツールの選択中しか出ないため、編集モードのハンドル数を数える E2E テストとは同じ画面に
 * 表示されない。
 *
 * 世界を一周した輪の最初の点へ戻ったときも、そこを押すと輪が閉じることを同じ輪で示す。
 */
function snapRingPrimitives(session: AddSession, circled: boolean, style: AddStyle): DrawPrimitive[] {
  const first = session.vertices[0]?.coordinate;
  if (circled && session.preview !== null && first !== undefined && samePointAcrossSeam(session.preview, first)) {
    return [snapRingPrimitive(session.preview, style)];
  }
  const snap = session.previewSnap;
  if (snap === null) return [];
  if (snap.sharedCandidateId === null) return [];
  return [snapRingPrimitive(snap.coordinate, style)];
}

/** 琥珀の輪の見た目（色・半径・線幅。画面固定 px）。 */
export type SnapRingStyle = Pick<AddStyle, 'snapRingStroke' | 'snapRingRadiusPx' | 'snapRingWidthPx'>;

/**
 * 吸着先の座標 `at` に描く「琥珀の輪」1 つ。地物の追加と、穴・飛び地の追加（`ring-edit-batch.ts`）が同じ描き方を使う。
 */
export function snapRingPrimitive(at: WorldCoordinate, style: SnapRingStyle): DrawPrimitive {
  return {
    kind: 'handle',
    at: toWorldPoint(at),
    radiusPx: style.snapRingRadiusPx,
    fill: 'rgba(0, 0, 0, 0)',
    stroke: style.snapRingStroke,
    strokeWidthPx: style.snapRingWidthPx,
    handleKind: 'vertex',
  };
}

// --- セッション全体の描画バッチ ---------------------------------------------

/**
 * セッションから仮表示の描画要素一式を奥から手前の順で組み立てる（増分 3 で 4 段から 7 段になった。
 * 古い列挙を修正済み）。
 *
 * - 面の下塗り（N-15。いま確定した場合の形）
 * - 置いた辺
 * - クロージング線（面情報。半透明の破線）。世界を一周する輪郭では、置いた辺とあわせて 1 周の破線にする
 * - カーソル追従の辺とマーカー
 * - 半周以上を渡る辺の赤い描き直し（N-51）
 * - 置いた頂点のマーカー
 * - 吸着の予告である「琥珀の輪」（最前面。置かれる場所を隠さない）
 *
 * セッションが `null`（追加作業中でない状態）のときは空配列 `[]` を返す。
 * これは有効な空のフレームであり（教訓 5.18）、falsy 判定による短絡で飛ばさない。
 * サイズはすべて画面固定（FR-17）であり、座標変換と日付変更線をまたぐ複製は U17 が行う（FR-07）。
 */
export function buildAddPrimitives(
  drawn: AddSession | null,
  style: AddStyle = DEFAULT_ADD_STYLE,
): DrawPrimitive[] {
  if (drawn === null) return [];
  // カーソルの点を置くと、その前に足される角（B665）も、置いた点と同じに描く。
  const session = drawn.previewCorner === null
    ? drawn
    : { ...drawn, vertices: [...drawn.vertices, drawn.previewCorner], returnedToFirst: false, previewCorner: null };
  const circling = drawableCircling(session);
  const outline = draftOutline(
    session.vertices.map((v) => v.coordinate),
    draftCursor(session.preview, session.previewSnap?.coordinate),
    isClosedTool(session.tool),
    (points) => writtenVertices({ ...session, vertices: points.map((p) => placedVertex(p)) }).map((v) => v.coordinate),
  );
  return [
    // N-15: いちばん下に、いま確定した場合の形の塗りを描く。
    // 線だけでは形が読み取りにくいためである。
    ...draftFillPrimitives(session, outline, style),
    ...(circling === null
      ? [...placedEdgePrimitives(outline, style), ...closingPrimitives(session, outline, style)]
      : [circlingCoastPrimitive(circling, style)]),
    ...previewPrimitives(session, outline, style),
    // N-51: 半周以上を渡る辺は上から赤で描き直して目立たせる。この状態の辺があると確定も止まる。
    // 一周する輪郭の半周以上の辺は、確定のときに点を足して割るので描かない。
    ...(circling === null ? longEdgePrimitives(session, outline, style) : []),
    ...markerPrimitives(outline, style),
    // 吸着の予告は最前面に描き、置かれる場所を隠さないようにする。
    ...snapRingPrimitives(session, circling !== null, style),
  ];
}
