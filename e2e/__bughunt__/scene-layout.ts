// 探索の図形を、地図のいまの大きさに合わせて置く。中心からの固定 px で置くと、地図の大きさが変わったときに、
// クリックが地図の外へ出て落ちる。
//   - 位置は、入力層の範囲に対する割合で決める。
//   - クリックする点（四隅と、切り線の両端）を、余白の内側かつ世界の範囲の内側に収める。
//   - 収まらなければ、数値を添えて例外を投げる。頼まれた大きさを黙って縮めない。解くのは中心の位置だけ。

import type { Locator } from '@playwright/test';
import { DEFAULT_SNAP_TOLERANCE_PX } from '../../src/ui/state/session';

export interface SceneBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** 起動直後の全体表示と違うときの、カメラの実測値。 */
  readonly camera?: { readonly zoom: number; readonly centerLon: number; readonly centerLat: number };
}

/** 入力層の範囲とカメラを、同じ DOM の読み取りで取る。 */
export async function readSceneBox(layer: Locator): Promise<SceneBox> {
  return layer.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const zoom = Number(el.getAttribute('data-zoom'));
    const centerLon = Number(el.getAttribute('data-pan-x'));
    const centerLat = Number(el.getAttribute('data-pan-y'));
    if (width <= 0 || height <= 0 || zoom <= 0 ||
        ![x, y, width, height, zoom, centerLon, centerLat].every(Number.isFinite) ||
        !el.hasAttribute('data-pan-x') || !el.hasAttribute('data-pan-y')) {
      throw new Error('scene-layout: invalid live camera or box');
    }
    return { x, y, width, height, camera: { zoom, centerLon, centerLat } };
  });
}

function verticalMargin(b: SceneBox): number {
  // 地図の中でも、極から吸着の距離以内に置いた点は極になる。既定の吸着の距離に、クリック座標を整数へ丸めるぶんの
  // 余裕を足す。
  return b.camera === undefined ? SCENE_MARGIN : Math.max(SCENE_MARGIN, DEFAULT_SNAP_TOLERANCE_PX + 2);
}

/** クリックする点と、地図の端・避ける帯とのあいだに空ける距離 (px)。 */
export const SCENE_MARGIN = 10;

interface Band {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** 地図の下端で避ける帯。いまは避けるものが無いので、どの点とも交差しない空の帯を返す。 */
export function bottomChromeBand(b: SceneBox): Band {
  const xc = b.x + b.width / 2;
  return { left: xc, right: xc, top: b.y + b.height, bottom: b.y + b.height };
}

/** 地図の上端で避ける帯。いまは避けるものが無いので、どの点とも交差しない空の帯を返す。 */
export function topChromeBand(b: SceneBox): Band {
  const xc = b.x + b.width / 2;
  return { left: xc, right: xc, top: b.y, bottom: b.y };
}

/**
 * 地図に写っている世界の範囲（px）。この外側には日付変更線の向こう側が回り込んで描かれるので、そこへ図形を置くと、
 * 反対の端の図形と世界座標で重なって確定が止まる。
 *
 * カメラの実測値が無い箱は、起動直後の全体表示とみなす。世界（360° × 180°）全体が収まるので、1 度あたりの px は
 * `min(幅/360, 高さ/180)` になる。起動後にカメラや箱が変わった場面では、readSceneBox で実測値を渡す。Ctrl+Home の
 * 倍率は起動時と違う。
 */
export function worldBand(b: SceneBox): Band {
  const perDeg = b.camera?.zoom ?? Math.min(b.width / 360, b.height / 180);
  const halfW = (perDeg * 360) / 2;
  const halfH = (perDeg * 180) / 2;
  const xc = b.x + b.width / 2 - (b.camera?.centerLon ?? 0) * perDeg;
  const yc = b.y + b.height / 2 + (b.camera?.centerLat ?? 0) * perDeg;
  return { left: xc - halfW, right: xc + halfW, top: yc - halfH, bottom: yc + halfH };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * `v` を、[lo, hi] からはみ出さない整数にする。範囲に収めてから丸めると、上限に張り付いた値が丸めで最大 0.5px 外へ
 * 出るので、範囲のほうを先に整数へ寄せる。
 */
function snapInside(v: number, lo: number, hi: number): number {
  const loI = Math.ceil(lo);
  const hiI = Math.floor(hi);
  // 範囲に整数が 1 つも入らないときだけ、そのまま丸める。
  if (loI > hiI) return Math.round(clamp(v, lo, hi));
  return clamp(Math.round(v), loI, hiI);
}

export interface SquareSceneSpec {
  /** 横の位置。箱の幅に対する割合（0〜1）。 */
  readonly fx: number;
  /** 縦の位置。箱の高さに対する割合（0〜1）。 */
  readonly fy: number;
  /** 正方形の半径 (px)。四隅を中心 ± half でクリックする。 */
  readonly half: number;
  /** 縦の切り線の長さの半分 (px)。渡すと、両端（中心の y ± pierce）も地図に収める。 */
  readonly pierce?: number;
  /** 地図の上端の帯（{@link topChromeBand}）を避けるか。 */
  readonly avoidTopChrome: boolean;
  /** 置けなかったときの例外に書く名前。 */
  readonly name: string;
}

export interface PlacedSquareScene {
  readonly cx: number;
  readonly cy: number;
  /** 切り線の両端の y。`pierce` が無ければ中心 ± half。 */
  readonly cutTopY: number;
  readonly cutBottomY: number;
}

/** 位置の割合から正方形の中心を求める。指定された大きさが収まらなければ、縮めずに例外を投げる。 */
export function placeSquareScene(b: SceneBox, spec: SquareSceneSpec): PlacedSquareScene {
  const m = SCENE_MARGIN;
  const { half, name } = spec;
  const reach = spec.pierce ?? half;

  // 余白の内側、かつ世界の範囲の内側（日付変更線をまたがない）。
  const world = worldBand(b);
  const cxMin = Math.max(b.x + m, world.left + m) + half;
  const cxMax = Math.min(b.x + b.width - m, world.right - m) - half;
  if (cxMin > cxMax) {
    throw new Error(
      `scene-layout: "${name}" half=${half} exceeds the world band inside the box ` +
        `(world x∈[${Math.round(world.left)}, ${Math.round(world.right)}], box=${JSON.stringify(b)})`,
    );
  }
  // 帯を避けられるかの判定が丸めで変わらないように、実際にクリックする整数の座標を先に決める。
  const cx = snapInside(b.x + spec.fx * b.width, cxMin, cxMax);

  const bottom = bottomChromeBand(b);
  const top = topChromeBand(b);

  // 縦も世界の範囲の内側に留める。地図が縦に長いと、上下に極の外側が見える。
  let cyMin = Math.max(b.y + m, world.top + verticalMargin(b)) + reach;
  let cyMax = Math.min(b.y + b.height - m, world.bottom - verticalMargin(b)) - reach;

  const laneClearOfBottom = cx + half < bottom.left - m || cx - half > bottom.right + m;
  if (!laneClearOfBottom) {
    cyMax = Math.min(cyMax, bottom.top - m - half);
  }
  if (spec.pierce !== undefined && cx > bottom.left - m && cx < bottom.right + m) {
    cyMax = Math.min(cyMax, bottom.top - m - spec.pierce);
  }

  if (spec.avoidTopChrome) {
    const laneClearOfTop = cx + half < top.left - m || cx - half > top.right + m;
    if (!laneClearOfTop) {
      cyMin = Math.max(cyMin, top.bottom + m + half);
    }
    if (spec.pierce !== undefined && cx > top.left - m && cx < top.right + m) {
      cyMin = Math.max(cyMin, top.bottom + m + spec.pierce);
    }
  }

  if (cyMin > cyMax) {
    throw new Error(
      `scene-layout: "${name}" infeasible (half=${half}, pierce=${spec.pierce ?? '-'}, ` +
        `avoidTop=${spec.avoidTopChrome}): cy∈[${Math.round(cyMin)}, ${Math.round(cyMax)}] ` +
        `is empty for box=${JSON.stringify(b)} — shrink the scene or move its lane`,
    );
  }
  const cy = snapInside(b.y + spec.fy * b.height, cyMin, cyMax);

  return {
    cx,
    cy,
    // 端点も内側へ丸める。
    cutTopY: Math.ceil(cy - reach),
    cutBottomY: Math.floor(cy + reach),
  };
}

/**
 * その箱に収まるいちばん大きい half。四隅と切り線の両端が余白の内側に入る。収まらなければ 0 以下を返す。
 * `placeSquareScene` は縮めずに例外を投げるので、呼び出し側はこれで大きさを決める。
 */
export function maxFeasibleHalf(
  b: SceneBox,
  opts: { readonly avoidTopChrome: boolean; readonly pierceExtra?: number },
): number {
  const m = SCENE_MARGIN;
  const extra = opts.pierceExtra ?? 0;
  const bottomTop = bottomChromeBand(b).top;
  const topBottom = topChromeBand(b).bottom;
  // 縦の範囲は `placeSquareScene` と同じく、世界の範囲でも制限する。食い違うと、収まると判定された大きさを
  // 配置できずに例外が発生する。
  const world = worldBand(b);
  const upper = Math.max(
    opts.avoidTopChrome ? Math.max(b.y + m, topBottom + m) : b.y + m,
    world.top + verticalMargin(b),
  );
  const lower = Math.min(bottomTop - m, world.bottom - verticalMargin(b));
  // half + extra が上下に収まる最大の half。
  const half = Math.floor((lower - upper) / 2) - extra;
  // カメラの実測値があるときは、中心を整数へ丸めても余白に収まるようにする。
  if (b.camera !== undefined && Math.ceil(upper + half + extra) > Math.floor(lower - half - extra)) {
    return half - 1;
  }
  return half;
}

/** 要求した half と、収まる最大の half の小さいほう。下限を下回ったら例外を投げる（潰れた図形で続けない）。 */
export function fitHalf(
  b: SceneBox,
  requested: number,
  opts: {
    readonly avoidTopChrome: boolean;
    readonly pierceExtra?: number;
    readonly min: number;
    readonly name: string;
  },
): number {
  const feasible = maxFeasibleHalf(b, opts);
  const half = Math.min(requested, feasible);
  if (half < opts.min) {
    throw new Error(
      `scene-layout: "${opts.name}" は最小の half=${opts.min} すら入らない ` +
        `(要求 ${requested}, 成立する最大 ${feasible}, box=${JSON.stringify(b)}) — ` +
        `地図セルが小さくなりすぎている`,
    );
  }
  return half;
}

/**
 * 置いた図形のまわりでクリックする点が、全部、余白の内側で帯の外にあることを確かめる。外れた点があれば例外を
 * 投げる（黙ってクリックが落ちるのを防ぐ）。
 */
export function assertClickable(
  b: SceneBox,
  points: ReadonlyArray<readonly [number, number]>,
  opts: { readonly avoidTopChrome: boolean; readonly name: string },
): void {
  const m = SCENE_MARGIN;
  const bottom = bottomChromeBand(b);
  const top = topChromeBand(b);
  for (const [x, y] of points) {
    const insideBox =
      x >= b.x + m && x <= b.x + b.width - m && y >= b.y + m && y <= b.y + b.height - m;
    const inBottom =
      x > bottom.left - m && x < bottom.right + m && y > bottom.top - m;
    const inTop =
      opts.avoidTopChrome && x > top.left - m && x < top.right + m && y < top.bottom + m;
    if (!insideBox || inBottom || inTop) {
      throw new Error(
        `scene-layout: "${opts.name}" click (${Math.round(x)}, ${Math.round(y)}) is not ` +
          `clear (insideBox=${insideBox} inBottomChrome=${inBottom} inTopChrome=${inTop}) ` +
          `for box=${JSON.stringify(b)}`,
      );
    }
  }
}


/**
 * 左右対称に並べた内側の 2 つの正方形を、外側の正方形と同じ比で縮める。整数へ丸めたあとも、2 つは外側の内側に
 * 収まり、互いに離れている。
 */
export function scaleSiblingSquares(
  parentHalf: number, referenceHalf: number, childHalf: number, childOffset: number,
): { half: number; offset: number } {
  const half = Math.round(childHalf * parentHalf / referenceHalf);
  const offset = Math.round(childOffset * parentHalf / referenceHalf);
  if (half <= 0 || offset <= half || offset + half >= parentHalf) {
    throw new Error(`scene-layout: sibling squares do not fit: parent=${parentHalf}, half=${half}, offset=${offset}`);
  }
  return { half, offset };
}

/** 固定間隔の格子。大きさ・列数・行数は一切縮めない。 */
export function placeSquareGrid(
  b: SceneBox,
  opts: {
    readonly half: number; readonly step: number; readonly cols: number; readonly rows: number;
    readonly name: string; readonly preferredOrigin?: { readonly x: number; readonly y: number };
  },
): { x: number; y: number } {
  const { half, step, cols, rows, name } = opts;
  const band = worldBand(b);
  const minX = Math.ceil(Math.max(b.x, band.left) + SCENE_MARGIN + half);
  const minY = Math.ceil(Math.max(b.y + SCENE_MARGIN, band.top + verticalMargin(b)) + half);
  const maxX = Math.floor(Math.min(b.x + b.width, band.right) - SCENE_MARGIN - half - (cols - 1) * step);
  const maxY = Math.floor(Math.min(b.y + b.height - SCENE_MARGIN, band.bottom - verticalMargin(b)) - half - (rows - 1) * step);
  if (minX > maxX || minY > maxY) {
    throw new Error(`scene-layout: "${name}" grid does not fit at fixed size (${JSON.stringify(b)})`);
  }
  return {
    x: clamp(Math.round(opts.preferredOrigin?.x ?? minX + 2), minX, maxX),
    y: clamp(Math.round(opts.preferredOrigin?.y ?? minY + 4), minY, maxY),
  };
}
