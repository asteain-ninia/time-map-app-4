// U24 → render: 編集ハンドルの描画層（FR-87 / FR-17、HB3-9）。
//
// このファイルは描画接続の欠落を補うためのものである（HB3-9）。
// `domain/editing/handles.computeHandles` は選択された地物に対して、移動と削除の対象になる頂点
// ハンドルを頂点ごとに 1 つ、新規頂点の追加対象になる辺ハンドルを辺の中点ごとに 1 つ、
// いずれも世界座標で求める（FR-87）。しかしその出力を使う箇所が単体テストしかなく、
// 描画パイプライン（feature-layer / canvas2d-renderer / map-renderer）では一切使われていなかった。
// そのため、利用者が編集モードで地物を選択してもハンドルが表示されず、どこをつかめるかが
// 分からなかった（診断 HB3-9、教訓 5.7「ロジックはあるが UI から呼ばれない」）。
// このモジュールは、ドメイン層の `EditHandles`（世界座標）から `MapRenderer` 用の宣言的な
// {@link HandlePrimitive} を生成する唯一の箇所である。FR-17 に基づく画面固定サイズは、
// この描画層の境界で適用する。`handles.ts` は純粋なドメイン層であり、画面座標を計算しないため、
// その責務をここに置いている。
//
// レイヤー（技術方針 2.13）: render に属し、内側の `domain/editing` に依存する。
// ここには Canvas API を使わない。頂点用の塗りつぶし円や辺用の白抜き四角形といった実際の描画は
// `canvas2d-renderer.drawHandle` が行い、このモジュールは何を描くかだけを決める。
// これにより、受け入れ基準 6 を Canvas なしで vitest から検証できる。
//
// 毎フレームの評価（HB3-9、教訓 5.5）: 合成ルートはフレームを合成するたびにアクティブ
// 地物に対してこのモジュールを呼ぶ。そのため、ハンドルは現在のカメラに対して毎回再投影され、
// 地物の塗りがズームで拡大縮小されても画面上のサイズは一定に保たれる（FR-17）。
// サイズは点マーカーと同じく、`camera.zoom` を掛けない画面固定の CSS ピクセル単位の半径として持つ
// （教訓 5.30 単一サイズ源）。
//
// 純粋性: 新しい配列を作成して返す。入力のハンドル集合は変更しない。

import type { PointIcon } from '../domain/point-appearance';
import type { EditHandles } from '../domain/editing/handles';
import type { VertexId } from '../domain/ids';

import type { DrawPrimitive, HandlePrimitive, HandleRing } from './map-renderer';

/**
 * 編集ハンドルのサイズ（画面上で固定）と色である（FR-17 / FR-87）。サイズは CSS ピクセル単位で、
 * ズームでは変えない。頂点ハンドル、辺ハンドル、輪郭線でサイズが不統一にならないよう、この 1 か所で
 * 定義する（教訓 5.30）。
 */
export interface EditHandleStyle {
  /** 頂点ハンドル（塗りつぶし円）の半径。単位は CSS ピクセルである（FR-17）。 */
  readonly vertexRadiusPx: number;
  /** 辺ハンドル（白抜き四角形）の半分の幅。単位は CSS ピクセルである（FR-17）。 */
  readonly edgeRadiusPx: number;
  /** 輪郭線の幅。単位は CSS ピクセルで、画面固定とする（FR-17）。 */
  readonly strokeWidthPx: number;
  /** 頂点ハンドルの塗り色である。 */
  readonly vertexFill: string;
  /**
   * 共有頂点ハンドルの塗り色である（FR-30）。共有頂点とは、異なる 2 つ以上の形状参照（複数の地物や
   * 複数のリング）から参照されている頂点を指す。ドラッグすると他の地物も連動して動く頂点を、
   * 利用者がひと目で判別できるようにする。通常の `vertexFill` や、選択・ドラッグ時の強調色とは
   * 異なる色相にして、3 種類が重ならないようにする。
   */
  readonly sharedVertexFill: string;
  /**
   * 辺ハンドルの塗り色である。頂点追加の操作が移動操作と区別しやすいよう、頂点ハンドルとは異なる
   * 色にする。
   */
  readonly edgeFill: string;
  /** ハンドルの輪郭線の色である。どのベースマップや地物の色の上でも判別できる色にする。 */
  readonly stroke: string;
  /**
   * FR-80 / FR-82: 選択中の頂点ハンドルの周囲に描くリングの見た目である。
   * 対象は選択集合に入っており、現在はドラッグ中でない頂点とする。
   */
  readonly selectedRing: VertexRingStyle;
  /**
   * FR-82: 現在ドラッグ中の頂点の周囲に描くリングの見た目である。
   * 選択中と移動開始後の状態を区別するため、選択リングとは別スタイルにする。
   */
  readonly draggingRing: VertexRingStyle;
}

/**
 * 選択リングの画面固定の寸法と色である（FR-82 / FR-17）。
 * リングの位置は絶対半径ではなく、ハンドル半径の外側の隙間として指定する。
 * これにより、誤って円の内側に配置されて FR-30 の共有頂点の塗り色を覆い隠すことを防ぐ。
 * 絶対半径は `ringRadiusPx = vertexRadiusPx + gapPx` で求め、隙間を正の値にすることで塗りの視認性を
 * 保つ。この構造により、塗り色とリングの種類を同時に表現できる（共有∧選択）。
 */
export interface VertexRingStyle {
  /** ハンドル半径の外側からリングまでの隙間。単位は CSS ピクセルで、0 より大きい値にする。 */
  readonly gapPx: number;
  /** リングの線幅。単位は CSS ピクセルで、画面固定とする（FR-17）。 */
  readonly widthPx: number;
  /** リングの線の色である。種類ごとの色相を表す。 */
  readonly stroke: string;
}

/**
 * FR-80 / FR-82 の強調表示の入力である。描画する頂点のうち、選択中のものと現在ドラッグ中のものを
 * 指定する。どちらも省略でき、省略時は従来どおり通常のハンドルを描画する（既定は無変化）。
 * 両方の集合に含まれる頂点は、より限定的なドラッグ中として扱う。
 * この優先順位は、実際に使われるこの 1 か所だけで決める。
 * ドメインの分類処理は地物側のみを決める（B2、教訓 5.29）。
 */
export interface HandleHighlightInput {
  /** 選択集合に含まれる頂点である（FR-80）。 */
  readonly selectedVertexIds?: ReadonlySet<VertexId>;
  /** 現在ドラッグによって移動中の頂点である（FR-82）。 */
  readonly draggingVertexIds?: ReadonlySet<VertexId>;
}

const NO_HIGHLIGHT: HandleHighlightInput = {};

/**
 * ハンドルの既定の見た目である（FR-87）。頂点には明るくコントラストの高い円を、
 * 辺の中点にはそれより淡い色の四角形を使う。どちらにも輪郭線を付け、選択中の地物の強調塗りの上でも
 * 目立つようにする。つかむ対象として分かりやすくするため、地物の点マーカーよりやや大きくする
 * （受け入れ基準 1）。
 */
export const DEFAULT_EDIT_HANDLE_STYLE: EditHandleStyle = {
  vertexRadiusPx: 5,
  edgeRadiusPx: 3.5,
  strokeWidthPx: 1.5,
  vertexFill: '#ffffff',
  // FR-30: 暖かい琥珀色にする。通常の白の頂点塗り、淡い青の辺塗り（#bde3ff）、
  // 青い輪郭線（#0a66c2）と区別でき、選択やドラッグの強調色とも離れているため、
  // 共有頂点が選択中に見えることがない。
  sharedVertexFill: '#ffd54a',
  edgeFill: '#bde3ff',
  stroke: '#0a66c2',
  // FR-82 の選択中: 明るいシアン色のリングにする。アクティブ地物の輪郭線や塗りと同じ系統の色とし、
  // 地物と頂点の両方で、選択中であることを同じ系統の色で示す。半径 5px の円の外側に 3px の隙間を
  // 空けて描くため、リング半径は 8px になる。これにより、通常の白や FR-30 の共有頂点の琥珀色の
  // 塗りが隠れず、共有と選択の両方を同時に判別できる。
  selectedRing: { gapPx: 3, widthPx: 2, stroke: '#00e5ff' },
  // FR-82 のドラッグ中: より外側で太いオレンジ色のリングにする。
  // ドラッグ中のプレビュー輪郭線（DEFAULT_EDIT_PREVIEW_STYLE.stroke）と同じ強調色を使い、
  // 移動する頂点と移動する形状が一体の操作として見えるようにする。
  // 選択リングとは色相と半径の両方を変えるため、グレースケール表示でも 2 種類を区別できる。
  draggingRing: { gapPx: 5.5, widthPx: 2.5, stroke: '#ff8a00' },
};

/**
 * 1 つの地物について解決済みの {@link EditHandles} から、宣言的なハンドル描画要素を生成する（HB3-9
 * / FR-87）。各 {@link VertexHandle} は `position` に `handleKind: 'vertex'` の `handle` 描画
 * 要素として出力する。各 {@link EdgeHandle} は `midpoint` に `handleKind: 'edge'` の `handle` 描画
 * 要素として出力する。世界座標はそのまま渡し、描画側が毎フレーム現在のカメラで投影する（FR-17）。
 * サイズは上記の画面固定の見た目を使い、この描画層の境界で適用する。
 * `handles.ts` は画面座標を計算しない。辺ハンドルより後に頂点ハンドルを出力し、
 * 隣接して重なった場合は移動対象である頂点ハンドルが前面に描かれるようにする（教訓 5.14 描画順）。
 * 純粋関数であり、新しい配列を返し、入力は変更しない。空のハンドル集合を渡すと空配列を返す
 * （受け入れ基準: 非存在は描画指示に現れない、教訓 5.18）。
 *
 * FR-30 共有頂点の視覚区別: `sharedVertexIds` は共有頂点、すなわち異なる 2 つ以上の形状参照から
 * 参照されている頂点 ID の集合である。呼び出し側がドメインの `shared-vertex` 逆引き索引から求める。
 * この集合に含まれる `vertexId` の頂点ハンドルには、`style.vertexFill` の代わりに
 * `style.sharedVertexFill` を使う。これにより、ドラッグすると他の地物も動く頂点を利用者がひと目で
 * 判別できる。ハンドルの種類は `'vertex'` のままで移動・削除の対象であることは変わらず、
 * 塗り色だけが変わる。この集合を省略した場合や空集合の場合は、共有の有無が不明なため全頂点を通常
 * 色で塗る。
 *
 * FR-80 / FR-82 選択頂点・ドラッグ中頂点の視覚区別: `highlight` には選択中の頂点とドラッグ中の
 * 頂点を指定する。対象の頂点には、塗りとは意図的に分けた外側の {@link HandleRing} を付ける。
 * 選択状態を塗りで表すと FR-30 の共有頂点の琥珀色を上書きしてしまうが、頂点は共有と選択を
 * 兼ねることがある。リングならどの塗りの上にも重ねられるため、共有∧選択の両方を判別できる。
 * 優先順位はドラッグ中が選択中より上で、辺ハンドルには選択状態が無いためリングを付けない。
 * `highlight` が無い場合はリングを付けず、出力は従来とバイト単位で一致する（既定は無変化）。
 */
export function buildEditHandlePrimitives(
  handles: EditHandles,
  style: EditHandleStyle = DEFAULT_EDIT_HANDLE_STYLE,
  sharedVertexIds?: ReadonlySet<VertexId>,
  highlight: HandleHighlightInput = NO_HIGHLIGHT,
  pointIcon?: PointIcon,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  // 辺（頂点追加用）のハンドルを先に並べ、頂点ハンドルをその上に描く。
  for (const edge of handles.edges) {
    out.push({
      kind: 'handle',
      at: { lon: edge.midpoint.lon, lat: edge.midpoint.lat },
      radiusPx: style.edgeRadiusPx,
      fill: style.edgeFill,
      stroke: style.stroke,
      strokeWidthPx: style.strokeWidthPx,
      handleKind: 'edge',
    } satisfies HandlePrimitive);
  }
  for (const vertex of handles.vertices) {
    // FR-30: 共有頂点には専用の sharedVertexFill を使い、それ以外は通常の塗り色を使う。
    const shared = sharedVertexIds !== undefined && sharedVertexIds.has(vertex.vertexId);
    // FR-80 / FR-82: 選択状態は塗りとは別のリングで表現し、共有状態と独立させる。
    // これにより、共有かつ選択中の頂点では琥珀色の塗りとリングが両方表示される。
    const ring = ringFor(vertex.vertexId, style, highlight);
    out.push({
      kind: 'handle',
      at: { lon: vertex.position.lon, lat: vertex.position.lat },
      ...(pointIcon === undefined ? {} : { pointIcon }),
      radiusPx: style.vertexRadiusPx,
      fill: shared ? style.sharedVertexFill : style.vertexFill,
      stroke: style.stroke,
      strokeWidthPx: style.strokeWidthPx,
      handleKind: 'vertex',
      ...(ring === undefined ? {} : { ring }),
    } satisfies HandlePrimitive);
  }
  return out;
}

/**
 * 頂点に FR-82 のリング（選択中またはドラッグ中）が付く場合に `true` を返す。{@link ringFor} が
 * リングを返す条件と同じである。FR-110 の `vertexMarkerCap` の制限（ui/map/active-feature-handles）
 * で、上限を超えても残すハンドルを判定するために公開している。この上限は FR-79 の全頂点
 * マーカーのみに効き、選択中とドラッグ中は別経路として除外される（`domain/selection/visual.ts`）。
 * リングが付く条件をここで 1 か所に定義することで、上限の判定と実際のリング描画が食い
 * 違わないようにする（二重実装禁止、教訓 5.29）。
 */
export function isRingedVertex(
  vertexId: VertexId,
  highlight: HandleHighlightInput,
): boolean {
  return (
    highlight.draggingVertexIds?.has(vertexId) === true ||
    highlight.selectedVertexIds?.has(vertexId) === true
  );
}

/**
 * 1 つの頂点に対する FR-82 のリングを決める。優先順位はドラッグ中 > 選択中 > なしの順とし、
 * ここだけで決める。ドメインの分類処理 `domain/selection/visual.ts` は地物側だけを決める（B2、教訓
 * 5.29）。強調対象でない頂点には `undefined` を返し、描画要素からこの項目を省く（無いものは
 * 描画指示に含めない、教訓 5.18）。リングの絶対半径はここで `vertexRadiusPx + gapPx` から算出する。
 * 1 か所で計算することで、リングが円の内側に描かれる事態を防ぐ。
 */
function ringFor(
  vertexId: VertexId,
  style: EditHandleStyle,
  highlight: HandleHighlightInput,
): HandleRing | undefined {
  if (highlight.draggingVertexIds?.has(vertexId) === true) {
    return toRing(style.vertexRadiusPx, style.draggingRing);
  }
  if (highlight.selectedVertexIds?.has(vertexId) === true) {
    return toRing(style.vertexRadiusPx, style.selectedRing);
  }
  return undefined;
}

function toRing(vertexRadiusPx: number, ring: VertexRingStyle): HandleRing {
  return {
    radiusPx: vertexRadiusPx + ring.gapPx,
    stroke: ring.stroke,
    widthPx: ring.widthPx,
  };
}
