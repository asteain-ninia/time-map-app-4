// 分割ツールの描画要素を、奥から手前の順に作る。
//
// 1. 地図全体を暗くする半透明の塗り。
// 2. 対象の面の強調。線を決めた後は、分けた後の片の色分け。
// 3. 分断線。閉じていれば、囲んだ所の塗りと閉じる辺。
// 4. 最初の点の周りの円。ここを押すと閉じられる。大きさは画面上で決まっている。
// 5. 置いた点の印。
//
// ツールを使っていなければ空。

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
import { toWorldPoint, type WorldPoint } from './vtransform';

// 分割ツールの色と大きさ。大きさは画面上の px。

export interface KnifeStyle {
  /** 地図全体を覆う半透明オーバーレイの塗り色。 */
  readonly overlayFill: string;
  /** 選択した対象面を強調表示する塗り色。オーバーレイの上に描く。 */
  readonly targetFill: string;
  /** 選択した対象面を強調表示する輪郭色。線幅は画面座標で固定する。 */
  readonly targetStroke: string;
  readonly targetStrokeWidthPx: number;
  /** 仮表示の分断線の線色。確定済みの地物とは区別する。 */
  readonly cutStroke: string;
  readonly cutWidthPx: number;
  /** 分割点マーカーの塗り色と画面固定の半径。 */
  readonly markerFill: string;
  readonly markerRadiusPx: number;
  /** 固定円の輪郭色。 */
  readonly circleStroke: string;
  readonly circleWidthPx: number;
  /** 固定円の画面上の半径（CSS px）。ズーム値に関わらず一定とする。 */
  readonly circleRadiusPx: number;
  /** 閉じた分断線の内側の塗り。閉じたことが分かるようにする。 */
  readonly closedFill: string;
  /**
   * 分けた後の片の色。引き継ぐ片は {@link inheritFill}、ほかはこの色を順に使う。隣どうしが同じ
   * 色にならないよう、4 色ある。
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

/** 地図全体を覆う範囲。 */
const WORLD_OVERLAY_RING: readonly WorldPoint[] = [
  { lon: -180, lat: -90 },
  { lon: 180, lat: -90 },
  { lon: 180, lat: 90 },
  { lon: -180, lat: 90 },
];

/** 地図全体の半透明オーバーレイ。対象選択中および描画中に表示する。 */
function overlayPrimitive(style: KnifeStyle): DrawPrimitive {
  return {
    kind: 'polygon',
    ring: WORLD_OVERLAY_RING,
    fill: style.overlayFill,
  };
}

/** 対象の面の強調。`targetShape` が無ければ何も描かない。 */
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

/** 分断線。`points` は切り口の通る線。 */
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
  // 閉じた分断線は、内側を塗り、閉じる辺も分断線と同じ実線で描く。閉じる辺が薄いと、閉じたことに
  // 気づきにくい。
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
 * 最初の点の周りの円。画面上の大きさを保つため、世界座標の半径は
 * `circleRadiusPx / zoom` にする。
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
 * 分けた後の片を色分けし、番号を付ける。番号とその位置は、パネルの下見と同じ
 * `summarizePieces` から取る。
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

/** ツールの状態のほかに要る入力。 */
export interface KnifeBatchInput {
  /** 現在の分割ツールのセッション状態。ドメイン上の状態の実体は UI ストアで管理する。 */
  readonly state: KnifeState;
  /** 対象の面の形。選んでいなければ `undefined`。 */
  readonly targetShape: TargetShape | undefined;
  /** カメラのズーム値（度あたりの CSS px）。固定円の描画にだけ使用する唯一の変換用入力。 */
  readonly zoom: number;
}

/** 分割ツールの描画要素を作る。順番はファイルの頭の説明のとおり。 */
export function buildKnifePrimitives(
  input: KnifeBatchInput,
  style: KnifeStyle = DEFAULT_KNIFE_STYLE,
): DrawPrimitive[] {
  const { state, targetShape, zoom } = input;
  if (state.phase === KNIFE_PHASE.Inactive) return [];

  const out: DrawPrimitive[] = [];

  // 新しい片の名前を入力している間も暗くし、地図を操作できないことを示す。
  if (
    isOverlayVisible(state) ||
    state.phase === KNIFE_PHASE.EnteringProperties
  ) {
    out.push(overlayPrimitive(style));
  }

  // 線を決めた後は、対象の強調の代わりに、分けた後の片を見せる。
  if (
    state.phase === KNIFE_PHASE.ChoosingInheritor ||
    state.phase === KNIFE_PHASE.EnteringProperties
  ) {
    const pieces = state.result.pieces;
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
    // 閉じた後は、円は要らない。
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
