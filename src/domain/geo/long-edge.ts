// Domain 層（U05 / geo）。1 辺で経度 180 度以上を渡る辺を検出する（N-51 / 技術方針 §6.8）。
//
// 1 か所に置く理由は次のとおり（増分 3 の手直し A5 / 反証 #4 / GPT #7）。
// 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続した値に直す。
// そのため、1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる。
// これは不具合ではなく保存形式の恒久的な表現限界であり、保存する側で拒否するか、
// 点を打ち直すしかない（技術方針 §6.8）。
//
// しかし増分 3 の時点で、この検査は追加のツールにしか無かった。
// 編集で頂点を大きく移動する操作、分割ツールでの分割、合体、穴あけ、リングの追加では検査を通らず
// 素通りしていた。その結果、「追加では拒否される形が、編集では作れてしまう」という食い違いが
// 残っていた。そこで述語をここへ移し、追加も編集も同じ関数を呼ぶようにした（教訓 5.29、
// 1 か所で定義する）。
//
// 入力は連続した経度の列である。範囲 [-180, 180) に収めた値の列には渡してはいけない。
// 日付変更線をまたぐ正しい形（179° → −179°）は、収めた値では 358° の差に見える。
// しかし読み込み側が最短方向で繋ぐので往復は正しく戻る。
// これを拒否すると、日付変更線をまたぐ地物が 1 つも編集できなくなる。
// 拒否すべきなのは利用者が意図した差が 180 度以上のときである。
// その差が表れるのは、描いている枠または画面の枠に置き直した連続した経度の列である。
//
// 純粋関数である（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { insertBoundaryVertices } from '../geometry/insert-boundary-vertices';
import { isOnQuantizeGrid, QUANTIZE_SCALE, quantizeCoordinate, quantizeScalar, toCell } from '../geometry/quantize';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { gridInteriorParameter, type CellPoint } from './grid-edge';

/**
 * 1 辺で許される経度差の上限（度）。技術方針 §6.8 では「読み込み側は隣り合う頂点の経度差が 180 度を
 * 超えたら ±360 度ずらす」と定めている。ちょうど 180 度はどちら回りか決まらないので、
 * 180 度以上を「渡れない」とみなして安全側に倒す。
 */
export const MAX_EDGE_LON_SPAN_DEG = 180;

/**
 * {@link MAX_EDGE_LON_SPAN_DEG} を量子化の座標の格子上の整数で表した値。比較はこの格子の上で行う。
 */
const MAX_EDGE_LON_SPAN_CELLS = MAX_EDGE_LON_SPAN_DEG * QUANTIZE_SCALE;

/** 量子化の座標の格子での 1 周（整数）。 */
const TURN_CELLS = 360 * QUANTIZE_SCALE;

/**
 * 経度差が {@link MAX_EDGE_LON_SPAN_DEG} 以上の辺について、始点の添字を返す。
 *
 * `closed` が真（面情報のリング）のときは、最後の頂点から先頭へ戻る「閉じる辺」も調べる。
 * その添字は `coordinates.length - 1` である。線情報・点情報は開いた列として扱う。
 *
 * 経度差は量子化の座標の格子上の整数で比べる。保存されるのは格子の上の値なので、
 * 度の差を浮動小数で比べると、格子の上ではちょうど 180 度の辺（89.9° → 269.9°）が
 * 179.99999999999997 となり、検査を通ってしまう（GPT の審査）。
 *
 * この関数だけで判定を定義する（教訓 5.29）。追加の確定時の検査、作図中に辺を赤くする描画、
 * 編集・分割ツール・合体・穴あけ・リング編集の確定時の検査は、すべてこの 1 本を呼ぶ。
 * 「確定は拒否されるのに赤くならない」といった食い違いが構造的に起きない。
 */
export function longEdgeStartIndexes(
  coordinates: readonly WorldCoordinate[],
  closed: boolean,
): readonly number[] {
  const out: number[] = [];
  const n = coordinates.length;
  if (n < 2) return out;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i += 1) {
    const a = coordinates[i]!;
    const b = coordinates[(i + 1) % n]!;
    if (Math.abs(toCell(b.lon) - toCell(a.lon)) >= MAX_EDGE_LON_SPAN_CELLS) out.push(i);
  }
  return out;
}

/**
 * 打った点を、直前の点から短いほうでつながる周回へ置く。
 * 経度の差が 180 度を超えていれば 360 度の倍数だけずらし、180 度以下なら `point` をそのまま返す。
 * ちょうど 180 度は短いほうが決まらないので動かさず、{@link longEdgeStartIndexes} が拒否する。
 * 差は同じ座標の格子上の整数で測る。
 *
 * 点を打つツールは、作成中の形へ点を入れるときも、カーソルを追う点を描くときも、
 * どちらもこの関数を通す。作成中の形が連続した経度の列になるので、プレビューの線と確定の計算が同じ
 * 列を読む。［0度中心］で地図の左右の端に分けて打っても、端の外へ続けて打ったときと同じ列になる。
 * 閉じる辺は置き直せる点が無いので、長ければ確定が拒否する（リングが世界を 1 周する形）。
 */
export function placedShortWay(previous: WorldCoordinate | undefined, point: WorldCoordinate): WorldCoordinate {
  if (previous === undefined) return point;
  const cells = toCell(point.lon) - toCell(previous.lon);
  if (Math.abs(cells) <= MAX_EDGE_LON_SPAN_CELLS) return point;
  const placed = createCoordinate(point.lon - 360 * Math.round(cells / TURN_CELLS), point.lat);
  return isOnQuantizeGrid(point) ? quantizeCoordinate(placed) : placed;
}

/** 列に長すぎる辺が 1 本でもあるかを返す。本数が不要な呼び出し側のための薄いラッパー。 */
export function hasLongEdge(coordinates: readonly WorldCoordinate[], closed: boolean): boolean {
  return longEdgeStartIndexes(coordinates, closed).length > 0;
}

/**
 * 多角形の集まり（集合演算の出力など）の中で、長すぎる辺の本数を数える。
 * リングは外周も穴も飛び地も同じ規則で、必ず閉じているものとして数える。
 *
 * 渡す多角形は連続した経度でなければならない（`alignMultiPolygon` を通した後の値）。
 * 分割ツール・合体・穴あけの出力は、範囲 [-180, 180) に収める前がその形なので、
 * 確定の直前にそのまま渡せる。
 */
export function countLongEdgesInMultiPolygon(mp: GeoMultiPolygon): number {
  let count = 0;
  for (const polygon of mp) {
    for (const ring of polygon) {
      count += longEdgeStartIndexes(ring, true).length;
    }
  }
  return count;
}

/**
 * 長い辺を分割するときの、1 辺の経度差の上限（度）。{@link MAX_EDGE_LON_SPAN_DEG} より十分小さい
 * 値にする。
 */
export const LONG_EDGE_FILL_STEP_DEG = 90;

/**
 * 長い辺を {@link LONG_EDGE_FILL_STEP_DEG} 度以下に分割する。リングを閉じる辺も対象に含む。
 * 長い辺が無ければ入力をそのまま返す。渡す多角形は連続した経度でなければならない。
 *
 * 集合演算は一直線上の点を消すため、幅の広い面情報の和や差の結果には長い辺ができる。
 * その座標は 1 度でも整列（`alignMultiPolygon`）を通すと最短方向へ繋ぎ直され、別の形になる。
 * そのため次の演算や画面へ渡す前にこの関数を通す（B105）。
 */
export function subdivideLongEdges(mp: GeoMultiPolygon): GeoMultiPolygon {
  if (countLongEdgesInMultiPolygon(mp) === 0) return mp;
  return mp.map((polygon) =>
    polygon.map((ring) => {
      const starts = new Set(longEdgeStartIndexes(ring, true));
      if (starts.size === 0) return ring;
      const out: WorldCoordinate[] = [];
      ring.forEach((a, i) => {
        out.push(a);
        if (!starts.has(i)) return;
        const b = ring[(i + 1) % ring.length]!;
        const parts = Math.ceil(Math.abs(b.lon - a.lon) / LONG_EDGE_FILL_STEP_DEG);
        for (let k = 1; k < parts; k += 1) {
          const t = k / parts;
          out.push(
            createCoordinate(
              quantizeScalar(a.lon + (b.lon - a.lon) * t),
              quantizeScalar(a.lat + (b.lat - a.lat) * t),
            ),
          );
        }
      });
      return out;
    }),
  );
}

/**
 * 点と線分の距離の二乗と、線分に沿った位置（0〜1 に丸めた値）を返す。
 * 許容値を指定する呼び出しだけが使う。
 */
function pointSegmentDistance2(
  p: WorldCoordinate,
  a: WorldCoordinate,
  b: WorldCoordinate,
): { readonly d2: number; readonly t: number } {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.lon - a.lon) * dx + (p.lat - a.lat) * dy) / length2));
  const x = a.lon + dx * t - p.lon;
  const y = a.lat + dy * t - p.lat;
  return { d2: x * x + y * y, t };
}

/**
 * 集合演算が消した `candidates` の点のうち、結果の辺の上にちょうど乗るものを、
 * 元の座標のまま辺へ挿し直す。経度は結果の枠の周回へ置く。形状は 1 格子も変わらない。
 *
 * 直轄領など、集合演算の結果の辺へ消えた点を挿し直す理由は 2 つある。
 * (1) 頂点が消えると 1 本の長い辺になり保存できない（B105）。
 * (2) 消えた頂点を隣の面情報も参照していると、隣との共有頂点が切れる。
 * 元の座標へ戻せば、組み立て時の座標照合で同じ id に一致する。
 *
 * 「辺の上に乗る」の判定は、座標の格子の整数の外積が 0 のときだけ行う（§5.45）。
 * 実在の頂点と、同じ格子の結果の辺を比べるため許容値を持たない。
 * 整数は最大で 3.6e9 なので、積は BigInt で計算する。渡す多角形は連続した経度で、
 * 量子化された座標であること。
 *
 * ただし分割の従来経路だけは、切り口の点が格子の外の交点を丸めた点で終わる。
 * そのため元の頂点が片の辺にちょうど乗らないことがある（B277）。
 * その呼び出し側は `toleranceCells` を渡し、辺からその幅以内で、かつ両端からはその幅より離れた点も
 * 戻す。両端を除外するのは、正規化処理が 1 格子ぶんの近さで重ねた点を短い辺として
 * 復活させないためである。許容値を渡す場合は、候補と結果が同じ連続した経度の枠にある前提で、
 * 経度を周回ごとに置き直さない。
 */
export interface RestoreDroppedPointsOptions {
  /**
   * 辺からこの座標の格子数以内の点も戻す。省略または 0 のときは、ちょうど乗る点だけを対象にする。
   */
  readonly toleranceCells?: number;
  /**
   * すべての結果のどれにも無い候補だけを戻す（{@link restoreDroppedPointsAcross} 専用）。
   * 分割の従来経路では、片のどれかに残っている元の頂点をほかの片へ戻さない（B277）。
   */
  readonly onlyCandidatesMissingFromAllResults?: boolean;
}

export function restoreDroppedPoints(
  mp: GeoMultiPolygon,
  candidates: readonly WorldCoordinate[],
  options?: RestoreDroppedPointsOptions,
): GeoMultiPolygon {
  const toleranceCells = options?.toleranceCells ?? 0;
  const wrap = (lon: number): number => ((lon % TURN_CELLS) + TURN_CELLS) % TURN_CELLS;
  // 許容値を指定する場合は連続した経度の枠のまま比べるため、+180 と -180 を同じキーにしない。
  const keyOf = (lon: number, lat: number): string =>
    toleranceCells > 0 ? `${String(lon)},${String(lat)}` : `${String(wrap(lon))},${String(lat)}`;
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  for (const polygon of mp) {
    for (const ring of polygon) {
      for (const c of ring) {
        const lon = toCell(c.lon);
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
    }
  }
  // 候補のすべてを周回ごとに並べる。あるリングに残っている点も、別のリングの辺の上で
  // 消えていることがある。そのため点の有無はリングごとに調べる（下の `ringHas`）。
  // 全リングで共通に見ると、そのリングへ挿し直されなくなる。
  const seen = new Set<string>();
  const points: CellPoint[] = [];
  for (const c of candidates) {
    const lat = toCell(c.lat);
    const stored = toCell(c.lon);
    const key = keyOf(stored, lat);
    if (seen.has(key)) continue; // 同じ座標を 2 度数えない（+180 と -180 も同じ点として扱う）。
    seen.add(key);
    if (toleranceCells > 0) {
      // 結果の経度の範囲から許容値より外にある候補は、どの辺にも当たらないため除外する。
      if (stored < minLon - toleranceCells || stored > maxLon + toleranceCells) continue;
      points.push({ lon: stored, lat });
      continue;
    }
    const first = Math.ceil((minLon - stored) / TURN_CELLS);
    const last = Math.floor((maxLon - stored) / TURN_CELLS);
    for (let turn = first; turn <= last; turn += 1) {
      points.push({ lon: stored + turn * TURN_CELLS, lat });
    }
  }
  if (points.length === 0) return mp;
  points.sort((p, q) => p.lon - q.lon);

  const firstAtOrAbove = (lon: number): number => {
    let lo = 0;
    let hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid]!.lon < lon) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const restoreOnRing = (ring: GeoRing): GeoRing => {
    // このリングが持っている点の集合。1 つのリングが同じ点を 2 度参照しないようにする（FR-32）。
    // 辺に当たったときだけ生成する。
    let own: Set<string> | undefined;
    const ringHas = (p: CellPoint): boolean => {
      own ??= new Set(ring.map((c) => keyOf(toCell(c.lon), toCell(c.lat))));
      return own.has(keyOf(p.lon, p.lat));
    };
    // 辺ごとに、その辺の上に乗る候補を集める。辺に沿った順に並べて挿入するのは
    // `insertBoundaryVertices` が行う。
    return insertBoundaryVertices(ring, (a, b) => {
      const ax = toCell(a.lon);
      const ay = toCell(a.lat);
      const bx = toCell(b.lon);
      const by = toCell(b.lat);
      const loX = Math.min(ax, bx);
      const hiX = Math.max(ax, bx);
      const loY = Math.min(ay, by);
      const hiY = Math.max(ay, by);
      const hits: { coordinate: WorldCoordinate; parameter: number }[] = [];
      const start = { lon: ax, lat: ay };
      const end = { lon: bx, lat: by };
      if (toleranceCells > 0) {
        // 度のまま比べる。座標の格子の整数のままでは、辺の長さの積で距離の二乗に丸め誤差が
        // 出るため。
        const tol = toleranceCells / QUANTIZE_SCALE;
        const tol2 = tol * tol;
        for (let j = firstAtOrAbove(loX - toleranceCells); j < points.length; j += 1) {
          const p = points[j]!;
          if (p.lon > hiX + toleranceCells) break;
          if (p.lat < loY - toleranceCells || p.lat > hiY + toleranceCells) continue;
          if (ringHas(p)) continue;
          const coordinate = createCoordinate(p.lon / QUANTIZE_SCALE, p.lat / QUANTIZE_SCALE);
          const { d2, t } = pointSegmentDistance2(coordinate, a, b);
          if (t <= 0 || t >= 1 || d2 > tol2) continue;
          const dist2 = (q: WorldCoordinate): number =>
            (coordinate.lon - q.lon) * (coordinate.lon - q.lon) +
            (coordinate.lat - q.lat) * (coordinate.lat - q.lat);
          if (dist2(a) <= tol2 || dist2(b) <= tol2) continue;
          hits.push({ coordinate, parameter: t });
        }
        return hits;
      }
      for (let j = firstAtOrAbove(loX); j < points.length; j += 1) {
        const p = points[j]!;
        if (p.lon > hiX) break;
        if (p.lat < loY || p.lat > hiY) continue;
        const parameter = gridInteriorParameter(start, end, p);
        if (parameter === undefined || ringHas(p)) continue;
        own!.add(keyOf(p.lon, p.lat));
        // 始点からの格子の距離は最大でも約 5.4e9 なので、数値型に変換しても誤差が無い。
        // 並び順は bigint で比べたときと同じになる。
        hits.push({
          coordinate: createCoordinate(p.lon / QUANTIZE_SCALE, p.lat / QUANTIZE_SCALE),
          parameter: Number(parameter),
        });
      }
      return hits;
    });
  };

  return mp.map((polygon) => polygon.map(restoreOnRing));
}

/**
 * 1 回の集合演算の結果のすべてへ、{@link restoreDroppedPoints} で `keepPoints` を挿し直す。
 * 対象は合体の和、分割後のすべての片、穴あけ後の面と新しい面のすべてである。
 * 長い辺の有無によらず戻す。
 *
 * 集合演算は、操作と関係のない箇所でも一直線上の途中の頂点を消す。戻す理由は 2 つある。
 * (1) 消えた頂点を隣の面情報も参照していると、隣にだけ残って結果の辺の途中に乗る T 字形になる。
 * 後でその頂点を動かすと結果が追従せず、隙間ができる。該当するのは合体の B279、穴あけの B280、
 * 分割の分断線が共有頂点のすぐ横を通る形である。(2) 南極点の行で世界を 1 周する面では、
 * 頂点が消えると 1 本の長い辺になり保存できない（B265・B272・B273）。
 * 挿し直しても残る長い辺は、呼び出し側が拒否する。
 *
 * すべての結果へ同じ点を渡すのは、結果どうしが辺を共有するためである。
 * 分割の 2 つの片は分断線を、穴あけの 2 つの面は穴の縁を共有する。
 * 片方にだけ戻すと、共有する辺の座標と頂点の並びが食い違う。
 * `keepPoints` には、演算に渡した面の頂点をすべて（分断線や穴あけの範囲の点も含む）、
 * 座標の格子の上の値で渡す。元の頂点と同じ座標へ戻すので、提案の組み立て処理が座標で元の id を
 * 当てる。ここで揃えるのは座標と並びであり、id は提案の組み立て処理が、結果どうしで共有する 1 つの
 * 頂点表から当てる（`piece-vertices.ts`。分割の 2 つの片も、穴あけの 2 つの面も同じ）。
 */
export function restoreDroppedPointsAcross(
  results: readonly GeoMultiPolygon[],
  keepPoints: readonly WorldCoordinate[],
  options?: RestoreDroppedPointsOptions,
): GeoMultiPolygon[] {
  let candidates = keepPoints;
  if (options?.onlyCandidatesMissingFromAllResults === true) {
    const present = new Set<string>();
    for (const mp of results) {
      for (const polygon of mp) {
        for (const ring of polygon) {
          for (const c of ring) present.add(`${String(toCell(c.lon))},${String(toCell(c.lat))}`);
        }
      }
    }
    candidates = keepPoints.filter(
      (c) => !present.has(`${String(toCell(c.lon))},${String(toCell(c.lat))}`),
    );
  }
  return results.map((mp) => restoreDroppedPoints(mp, candidates, options));
}
