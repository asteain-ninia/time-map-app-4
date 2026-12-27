// U26: 分割ツールの描画バッチ生成（FR-90 / FR-92 / FR-17、教訓 5.2 / 5.18 / 5.25 / 5.29）。
//
// 描画層として、ドメイン層の純粋な分割ツールセッション状態から、`MapRenderer`（U17）向けの宣言的な
// `DrawPrimitive` 一覧を生成する。ここでは Canvas API を持たず、±360° の周回処理や世界座標と画面
// 座標の変換も行わない。例外は固定円の画面固定半径の変換 1 か所のみである（FR-17）。
// 描画内容は世界座標と画面固定サイズで記述し、位置の変換、日付変更線をまたぐ複製（FR-07）、
// ズーム時にマーカー・線・輪郭の太さを一定に保つ処理は U17 が行う。
//
// 奥から手前への描画順は次のとおり（spec §実装方針 3）。
// 1. 地図全体の薄いオーバーレイ。ツールが有効な間、世界全体を半透明で塗る（FR-90）。
//    世界全体を覆うポリゴンとして描画し、U17 に通常の領域と同じように塗らせることで、
//    ベースマップや地物を暗く落とす。
// 2. 対象面の強調。選択した末端地物の解決済み形状を、オーバーレイの上に強調色と画面固定の太い輪郭で
//    描く（FR-90）。穴の透過と飛び地の独立表示は、偶奇規則による `shape` 描画要素で実現される
//    （FR-21）。
// 3. 分断線のプレビュー。配置済みの分割点とそれらを結ぶ折れ線を、確定済みの地物とは異なるスタイルで
//    描く（FR-78 仮表示）。閉じた分断線では最初の点へ戻る閉じる辺も描く。
// 4. 固定円。最初の分割点を中心とした画面固定サイズの円（FR-92 / FR-17）。
//    ズーム値に関わらず画面上の半径を一定に保つため、世界座標での半径は `radiusPx / zoom` とする。
//    これは閉じてよいことを示す視覚ガイドおよび当たり判定の領域であり、閉じた形状そのものではない
//    （FR-92 円形に限定しない）。
// 5. 分割点のマーカーを最前面に描く。
//
// 教訓 5.18: 無効状態や null 状態でも処理を飛ばさず、正規の空配列 `[]` を返す。
// 教訓 5.2: セッションをリセットすると次の生成で自然に `[]` が返るため、別途消去処理を
// 書かなくても、どの終了経路でもオーバーレイ・プレビュー・固定円が消える。

import type { WorldCoordinate } from '../domain/coordinate';
import {
  KNIFE_LINE_KIND,
  KNIFE_PHASE,
  confirmedArea,
  isFixedCircleVisible,
  isOverlayVisible,
  summarizePieces,
  type KnifeState,
  type SplitSide,
} from '../domain/knife/index';
import { drawnCirclingCut } from '../domain/knife/circling-cut';
import { drawnCut } from '../domain/knife/drawn-cut';
import { oneTurnRings } from '../domain/world-ring/world-ring';

import type { DrawPrimitive } from './map-renderer';
import { targetShapePrimitive, type TargetShape } from './reaffiliation-batch';
import type { WorldPoint } from './vtransform';

// --- スタイル ---
// 分割ツールの色とサイズをここだけで定義する。サイズは FR-17 に従い画面座標で固定する。

export interface KnifeStyle {
  /** 地図全体を覆う半透明オーバーレイの塗り色（FR-90 薄オーバーレイ）。 */
  readonly overlayFill: string;
  /** 選択した対象面を強調表示する塗り色。オーバーレイの上に描く（FR-90）。 */
  readonly targetFill: string;
  /** 選択した対象面を強調表示する輪郭色。線幅は画面座標で固定する。 */
  readonly targetStroke: string;
  readonly targetStrokeWidthPx: number;
  /** 仮表示の分断線の線色。確定済みの地物とは区別する（FR-78）。 */
  readonly cutStroke: string;
  readonly cutWidthPx: number;
  /** 分割点マーカーの塗り色と画面固定の半径。 */
  readonly markerFill: string;
  readonly markerRadiusPx: number;
  /** 固定円の輪郭色（FR-92 / FR-17）。 */
  readonly circleStroke: string;
  readonly circleWidthPx: number;
  /** 固定円の画面上の半径（CSS px）。ズーム値に関わらず一定とする（FR-17）。 */
  readonly circleRadiusPx: number;
  /**
   * 閉じた分断線の囲みの塗り（N-10「閉じても画面が何も変わらない」）。閉じた瞬間に
   * 囲みが塗られ、閉じる辺も実線になり、固定円が消える。
   */
  readonly closedFill: string;
  /**
   * 分割の下見（V10 / N-09）で使う、片ごとの塗り色。継承先に選んでいる片は {@link inheritFill} を
   * 使い、ほかの片はこの配列を順に使う。隣り合う片が同じ色にならないよう 4 色で循環させる。
   */
  readonly pieceFills: readonly string[];
  /** 継承先（元の地物として残る片）の塗り。 */
  readonly inheritFill: string;
  readonly pieceStroke: string;
  readonly pieceStrokeWidthPx: number;
  /** 引き継ぎ先を選ぶ画面で行き先を選んでいる島の輪郭。 */
  readonly shownIslandStroke: string;
  readonly shownIslandStrokeWidthPx: number;
  /** 番号札の文字サイズ（画面座標で固定）。板の下見と同じ番号を地図上にも表示する。 */
  readonly tagFontPx: number;
  readonly tagFill: string;
  readonly tagHalo: string;
}

/** 分割ツールの既定の描画スタイル。プロジェクトのテーマ等で上書き可能である。 */
export const DEFAULT_KNIFE_STYLE: KnifeStyle = {
  // alpha < 1 とし、地図全体のオーバーレイを半透明にする（spec §実装方針3 薄オーバーレイ）。
  overlayFill: 'rgba(20, 24, 33, 0.35)',
  targetFill: 'rgba(255, 193, 7, 0.30)',
  targetStroke: '#ffc107',
  targetStrokeWidthPx: 2.5,
  cutStroke: '#d50000',
  cutWidthPx: 2,
  markerFill: '#d50000',
  markerRadiusPx: 5,
  circleStroke: 'rgba(213, 0, 0, 0.7)',
  circleWidthPx: 1.5,
  circleRadiusPx: 28,
  closedFill: 'rgba(213, 0, 0, 0.18)',
  pieceFills: [
    'rgba(66, 165, 245, 0.45)',
    'rgba(102, 187, 106, 0.45)',
    'rgba(171, 71, 188, 0.45)',
    'rgba(38, 198, 218, 0.45)',
  ],
  inheritFill: 'rgba(255, 193, 7, 0.55)',
  pieceStroke: '#263238',
  pieceStrokeWidthPx: 1.5,
  shownIslandStroke: '#d50000',
  shownIslandStrokeWidthPx: 4,
  tagFontPx: 18,
  tagFill: '#102027',
  tagHalo: '#ffffff',
};

/** 地図全体のオーバーレイが覆う世界全体の範囲。U17 が日付変更線をまたいで複製する。 */
const WORLD_OVERLAY_RING: readonly WorldPoint[] = [
  { lon: -180, lat: -90 },
  { lon: 180, lat: -90 },
  { lon: 180, lat: 90 },
  { lon: -180, lat: 90 },
];

function toWorldPoint(c: WorldCoordinate): WorldPoint {
  return { lon: c.lon, lat: c.lat };
}

// --- 部品ごとの生成関数 -----------------------------------------------------

/** 地図全体の半透明オーバーレイ（FR-90）。対象選択中および描画中に表示する。 */
function overlayPrimitive(style: KnifeStyle): DrawPrimitive {
  return {
    kind: 'polygon',
    ring: WORLD_OVERLAY_RING,
    fill: style.overlayFill,
  };
}

/**
 * 対象面の強調用の描画要素。選択した末端地物の解決済み形状を、オーバーレイの上に強調色と太い輪郭で
 * 描く（FR-90）。穴の透過と飛び地の独立表示は、偶奇規則の `shape` 描画要素で処理する（FR-21）。
 * `targetShape` が `undefined` の場合は強調表示を行わない（選択中などの正規状態。
 * 教訓 5.18 により、形状がない状態をそのまま扱う）。
 */
function targetPrimitive(
  shape: TargetShape | undefined,
  style: KnifeStyle,
): DrawPrimitive | undefined {
  return targetShapePrimitive(shape, {
    fill: style.targetFill,
    stroke: style.targetStroke,
    strokeWidthPx: style.targetStrokeWidthPx,
  });
}

/** 分断線の折れ線（2 点以上）。`points` は切り口の通る線。仮表示のスタイルで描く（FR-78）。 */
function cutLinePrimitives(
  points: readonly WorldCoordinate[],
  closed: boolean,
  style: KnifeStyle,
): DrawPrimitive[] {
  // 世界を一周する線は、囲む内側が無いので、端から端まで続く線だけを描く。
  const around = closed ? drawnCirclingCut({ kind: KNIFE_LINE_KIND.Closed, points }) : null;
  const path = around ?? points;
  if (path.length < 2) return [];
  const out: DrawPrimitive[] = [
    {
      kind: 'line',
      points: path.map(toWorldPoint),
      widthPx: style.cutWidthPx,
      stroke: style.cutStroke,
    },
  ];
  // 閉じた分断線では、囲まれた領域を線の下に塗りつぶし、閉じる辺も分断線と同じ実線で描く（N-10:
  // 従来の半透明の細い辺では見落としやすかったため、閉じたことが画面上で明確に分かるようにする）。
  // 開いた分断線では閉じる辺を描かない。
  if (closed && around === null) {
    const first = points[0];
    const last = points[points.length - 1];
    if (first !== undefined && last !== undefined) {
      out.unshift({
        kind: 'polygon',
        ring: points.map(toWorldPoint),
        fill: style.closedFill,
      });
      out.push({
        kind: 'line',
        points: [toWorldPoint(last), toWorldPoint(first)],
        widthPx: style.cutWidthPx,
        stroke: style.cutStroke,
      });
    }
  }
  return out;
}

/** 配置済みの各分割点に対するマーカー。仮表示のスタイルで描く。 */
function markerPrimitives(
  points: readonly WorldCoordinate[],
  style: KnifeStyle,
): DrawPrimitive[] {
  return points.map((p) => ({
    kind: 'point',
    at: toWorldPoint(p),
    radiusPx: style.markerRadiusPx,
    fill: style.markerFill,
  }));
}

/** 固定円を近似する分割数。28px 程度で十分に滑らかな円になる値とする。 */
const CIRCLE_SEGMENTS = 32;

/**
 * 最初の分割点を中心とした固定円（FR-92）。FR-17 に基づきズームに依存しない画面固定の半径を
 * 保つため、世界座標の半径は `circleRadiusPx / zoom` とする。
 * ズーム（度あたりの CSS px）が増えると世界座標の半径が小さくなり、画面上の半径が一定になる。
 * 正距円筒図法に合わせて経度方向と緯度方向で同じ `zoom` を使うため、画面上では真円になる。
 * 塗りつぶさず画面固定幅の輪郭だけを描くため、U17 には閉じた折れ線として渡す。
 */
function fixedCirclePrimitive(
  center: WorldCoordinate,
  zoom: number,
  style: KnifeStyle,
): DrawPrimitive | undefined {
  if (!(zoom > 0)) return undefined;
  const worldRadius = style.circleRadiusPx / zoom;
  const ring: WorldPoint[] = [];
  for (let i = 0; i <= CIRCLE_SEGMENTS; i += 1) {
    const t = (i / CIRCLE_SEGMENTS) * Math.PI * 2;
    ring.push({
      lon: center.lon + Math.cos(t) * worldRadius,
      lat: center.lat + Math.sin(t) * worldRadius,
    });
  }
  return {
    kind: 'line',
    points: ring,
    widthPx: style.circleWidthPx,
    stroke: style.circleStroke,
  };
}

/** 片や島を地図に描く形。 */
const drawnShape = (side: SplitSide): TargetShape =>
  side.world === undefined ? confirmedArea(side) : { world: side.world, range: oneTurnRings(side.world) };

/**
 * 分割の下見（V10 / N-09）。継承先の選択中および属性入力中、地図上に片ごとに異なる色で分割結果を
 * 描き、各片に番号札を配置する。穴は `shape` の偶奇規則でそのまま穴として描画される（FR-21）。
 * 番号と札の位置は、板の下見と共通の関数（`summarizePieces`）から取得する（教訓 5.29）。
 */
function piecePreviewPrimitives(
  pieces: readonly SplitSide[],
  inheritIndex: number,
  style: KnifeStyle,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  let other = 0;
  pieces.forEach((piece, i) => {
    let fill = style.inheritFill;
    if (i !== inheritIndex) {
      fill =
        style.pieceFills[other % Math.max(style.pieceFills.length, 1)] ??
        style.inheritFill;
      other += 1;
    }
    const drawn = targetShapePrimitive(drawnShape(piece), { fill, stroke: style.pieceStroke, strokeWidthPx: style.pieceStrokeWidthPx });
    if (drawn !== undefined) out.push(drawn);
  });
  for (const s of summarizePieces(pieces.map(confirmedArea))) {
    out.push({
      kind: 'label',
      at: toWorldPoint(s.labelPoint),
      text: String(s.number),
      fontPx: style.tagFontPx,
      fill: style.tagFill,
      halo: style.tagHalo,
      align: 'center',
      baseline: 'middle',
    });
  }
  return out;
}

// --- 全体の描画バッチ -------------------------------------------------------

/**
 * セッション状態以外に生成関数が必要とする入力。呼び出し側で解決して渡す（描画層からドメイン層への
 * 参照）。
 */
export interface KnifeBatchInput {
  /** 現在の分割ツールのセッション状態。ドメイン上の状態の実体は UI ストアで管理する。 */
  readonly state: KnifeState;
  /**
   * 選択した末端地物の解決済み形状。呼び出し側が U08 を使ってドメイン層から解決する（描画層から
   * ドメイン層へのインポートは許可されている）。対象未選択時は `undefined`。
   */
  readonly targetShape: TargetShape | undefined;
  /** カメラのズーム値（度あたりの CSS px）。固定円の描画にだけ使用する唯一の変換用入力。 */
  readonly zoom: number;
}

/**
 * セッション状態から分割ツールの仮表示描画バッチ全体を生成する。
 * 描画順は奥から手前に、地図全体のオーバーレイ、対象面の強調、分断線の折れ線（と閉じる辺）、
 * 画面固定の固定円、分割点マーカーである。無効状態や待機状態では正規の空配列 `[]` を返す
 * （教訓 5.18）。これにより、別途消去処理を書かなくても、どのリセット経路でもオーバーレイ・固定円・
 * プレビューが消える（教訓 5.2）。サイズはすべて画面座標で固定し（FR-17）、
 * 座標変換と日付変更線をまたぐ複製は U17 が行う（FR-07）。
 */
export function buildKnifePrimitives(
  input: KnifeBatchInput,
  style: KnifeStyle = DEFAULT_KNIFE_STYLE,
): DrawPrimitive[] {
  const { state, targetShape, zoom } = input;
  if (state.phase === KNIFE_PHASE.Inactive) return [];

  const out: DrawPrimitive[] = [];

  // 1. 地図全体のオーバーレイ。選択中および描画中に表示する（FR-90）。
  //    また N-13 以降、新しい片の名称入力中も背後の地図を見せたまま操作対象外であることを示すために
  //    表示する。
  if (
    isOverlayVisible(state) ||
    state.phase === KNIFE_PHASE.EnteringProperties
  ) {
    out.push(overlayPrimitive(style));
  }

  // 2. 分断線の確定後は、単色の対象面強調に代わって分割の下見（片ごとの色分け、穴の透過表示、
  //    番号札）を表示する（V10 / N-09）。
  if (
    state.phase === KNIFE_PHASE.ChoosingInheritor ||
    state.phase === KNIFE_PHASE.EnteringProperties
  ) {
    const pieces = state.result.pieces ?? [state.result.sideA, state.result.sideB];
    const inherit =
      state.phase === KNIFE_PHASE.ChoosingInheritor
        ? state.selectedIndex
        : state.inheritIndex;
    out.push(...piecePreviewPrimitives(pieces, inherit, style));
    const shown =
      state.phase === KNIFE_PHASE.ChoosingInheritor && state.shownIsland !== null
        ? state.result.outlines?.islands[state.shownIsland]
        : undefined;
    const outline = shown === undefined ? undefined : targetShapePrimitive(drawnShape(shown.whole), {
      fill: 'transparent',
      stroke: style.shownIslandStroke,
      strokeWidthPx: style.shownIslandStrokeWidthPx,
    });
    if (outline !== undefined) out.push(outline);
    return out;
  }

  // 2'. 対象面の強調表示（オーバーレイの上）。
  const target = targetPrimitive(targetShape, style);
  if (target !== undefined) out.push(target);

  // 3/4/5. 分断線のプレビュー、固定円、マーカー（描画中のみ）。
  if (state.phase === KNIFE_PHASE.DrawingCut) {
    const points = state.line.points;
    out.push(
      ...cutLinePrimitives(drawnCut(state.line), state.line.kind === KNIFE_LINE_KIND.Closed, style),
    );
    // 分断線を閉じたら固定円は不要になる。N-10 に従い、閉じたことが画面上で分かるように円を消して
    // 囲みを塗る。
    if (
      isFixedCircleVisible(state) &&
      state.line.kind !== KNIFE_LINE_KIND.Closed
    ) {
      const center = points[0];
      if (center !== undefined) {
        const circle = fixedCirclePrimitive(center, zoom, style);
        if (circle !== undefined) out.push(circle);
      }
    }
    out.push(...markerPrimitives(points, style));
  }

  return out;
}
