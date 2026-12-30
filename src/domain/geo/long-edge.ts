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
import { LONGITUDE_PERIOD, unwrapRingClosed } from './seam';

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

/** 格子の整数で表した経度の差が、1 辺で渡れない長さか。長い辺の判定はここだけに置く。 */
function isLongSpan(cells: number): boolean {
  return Math.abs(cells) >= MAX_EDGE_LON_SPAN_CELLS;
}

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
 * 分割ツール・合体・穴あけ・リング編集の確定時の検査は、すべてこの 1 本を呼ぶ。
 * 「確定は拒否されるのに赤くならない」といった食い違いが構造的に起きない。頂点や面の移動・辺からの頂点の追加・
 * 頂点の削除は、操作の前後の並びを比べる {@link introducedLongEdgeStartIndexes} を呼ぶ（長さの判定は同じ
 * {@link isLongSpan}）。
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
    if (isLongSpan(toCell(b.lon) - toCell(a.lon))) out.push(i);
  }
  return out;
}

/**
 * 半周以上の辺 a → b（連続した経度）を、短い経路でつなぐ頂点列で表せるように分割する点。a から b への順に返す。
 * 分割点は最小限にする（1 周未満の辺なら 1 点、1 周の辺なら 2 点）。位置は辺の等分点で、西の端から数えて目盛りに
 * 丸めるため、辺の向き・輪の始点・周によらず同じになる。
 */
export function longEdgeSplitPoints(a: WorldCoordinate, b: WorldCoordinate): WorldCoordinate[] {
  const [west, east] = a.lon < b.lon ? [a, b] : [b, a];
  // 1 を足すのは、1 周に 1 目盛り足りない辺の等分点が、丸めでちょうど 180 度の辺を作らないようにするため。
  const parts = Math.floor((2 * (toCell(east.lon) - toCell(west.lon) + 1)) / TURN_CELLS) + 1;
  const out = Array.from({ length: parts - 1 }, (_, k) => {
    const share = (from: number, to: number): number => from + Math.round(((to - from) * (k + 1)) / parts);
    return createCoordinate(
      share(toCell(west.lon), toCell(east.lon)) / QUANTIZE_SCALE,
      share(toCell(west.lat), toCell(east.lat)) / QUANTIZE_SCALE,
    );
  });
  return west === a ? out : out.reverse();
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

/**
 * 連続した経度の輪が、最後の頂点から先頭の頂点へ閉じるときに世界を一周する（閉じる辺の経度差が 180 度を超える）
 * かを判定する。FR-07 の「世界を一周する輪郭」である。作成中の形は、点を置くたびに短い経路でつないだ連続の
 * 列なので（{@link placedShortWay}）、180 度を超えうるのは閉じる辺だけになる。ちょうど 180 度の辺はどちら回りか
 * 決まらないので、一周とは判定しない（{@link longEdgeStartIndexes} が長い辺として拒否する）。差は座標の格子上の
 * 整数で測る。
 */
export function closingEdgeCirclesWorld(continuous: readonly WorldCoordinate[]): boolean {
  const first = continuous[0];
  const last = continuous[continuous.length - 1];
  if (continuous.length < 3 || first === undefined || last === undefined) return false;
  return Math.abs(toCell(first.lon) - toCell(last.lon)) > MAX_EDGE_LON_SPAN_CELLS;
}

/**
 * 保存されている輪が、極を囲んで世界を一周するか。隣り合う頂点を短いほうでつなぐと（保存形式の読み方。技術方針
 * §6.8）、輪を一周して戻ったときに経度が 360 度の倍数だけずれる輪である。作図中の形なら
 * {@link closingEdgeCirclesWorld} で見分ける。
 *
 * ちょうど 180 度の辺はどちら回りか決まらない。どちらかの回り方でずれが 0 になるなら、一周とは答えない
 * （幅がちょうど 180 度の四角は、上下の辺を同じ向きに数えると 360 度ずれて見える）。差は座標の格子上の整数で測る。
 */
export function ringCirclesWorld(stored: readonly WorldCoordinate[]): boolean {
  const n = stored.length;
  if (n < 3) return false;
  let total = 0;
  let halfTurns = 0;
  for (let i = 0; i < n; i += 1) {
    const cells = shortWayCells(toCell(stored[(i + 1) % n]!.lon) - toCell(stored[i]!.lon));
    if (Math.abs(cells) === MAX_EDGE_LON_SPAN_CELLS) halfTurns += 1;
    else total += cells;
  }
  for (let east = 0; east <= halfTurns; east += 1) {
    if (total + MAX_EDGE_LON_SPAN_CELLS * (2 * east - halfTurns) === 0) return false;
  }
  return true;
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
 * 保存されている 2 つの経度の差（格子の整数）を、読み込み時と同じ規則で短い側の差に直す。180
 * 度以下ならそのまま返し（ちょうど 180 度は向きが決まらないので保存時の向きのまま）、超えていれば 360 度の
 * 倍数だけ戻す。
 */
function shortWayCells(cells: number): number {
  if (Math.abs(cells) <= MAX_EDGE_LON_SPAN_CELLS) return cells;
  return cells - TURN_CELLS * Math.round(cells / TURN_CELLS);
}

/** 輪を短い側の経路でつないで 1 周したときの経度のずれ（目盛りの整数）。普通の輪は 0、世界を一周する輪は ±1 周。 */
function turnCells(coordinates: readonly WorldCoordinate[]): number {
  const n = coordinates.length;
  return coordinates.reduce((sum, c, i) => sum + shortWayCells(toCell(coordinates[(i + 1) % n]!.lon) - toCell(c.lon)), 0);
}

/** 輪 1 本（線情報は 1 本の列）の頂点の並び。`coordinates` は保存されている座標（経度は畳んだ値でよい）。 */
export interface VertexRun<Id> {
  readonly ids: readonly Id[];
  readonly coordinates: readonly WorldCoordinate[];
}

/**
 * `before` を短いほうでつないだ連続の経度を、`after` の辺を測る枠に使えるか。輪の始点を替えるだけなら、残った頂点の
 * 経度はどれも同じ周数だけずれる。ずれが途中で変わるのは、前の輪の切れ目をまたいでつなぎ直したときで、枠に載らない。
 * 残った頂点が 2 つ未満なら見分けられないので、使えないと答える。利用者が動かして番号の替わった頂点は、
 * {@link previousIdIn} の前の番号と、動かした経度の量（`hints`）で突き合わせる。
 */
export function keepsLongitudeFrame<Id>(
  before: VertexRun<Id>,
  after: VertexRun<Id>,
  hints: Pick<IntroducedLongEdgeHints<Id>, 'previousIdOf' | 'movedLonDeg' | 'snapped'> = {},
): boolean {
  const original = unwrapRingClosed(before.coordinates);
  const lons = new Map(before.ids.map((id, i) => [id, original[i]!.lon]));
  const turns = unwrapRingClosed(after.coordinates).flatMap(({ lon }, i) => {
    const id = after.ids[i]!;
    // 吸着先の面では、掴んだ頂点の前の番号が輪に無い。前からある番号のまま、動いていない頂点として突き合わせる。
    const dragged = previousIdIn(after, i, hints);
    const previousId = dragged !== undefined && lons.has(dragged) ? dragged : undefined;
    const was = lons.get(previousId ?? id);
    const moved = previousId === undefined ? 0 : hints.movedLonDeg ?? 0;
    return was === undefined ? [] : [Math.round((lon - was - moved) / LONGITUDE_PERIOD)];
  });
  return turns.length >= 2 && turns.every((turn) => turn === turns[0]);
}

/** {@link IntroducedLongEdgeHints.snapped} の中身。 */
export interface SnappedVertexHint<Id> {
  /** 吸着先の番号（後の並びでの番号）。 */
  readonly id: Id;
  /** 掴んだ頂点の、前の並びでの番号。 */
  readonly previousId: Id;
  /** 離した座標（吸着先の位置）。経度の表記は 1 周ずれていてよい。 */
  readonly landing: WorldCoordinate;
}

/** {@link introducedLongEdgeStartIndexes} が、番号の変わった頂点と半周以上の移動を読むための手がかり。 */
export interface IntroducedLongEdgeHints<Id> {
  /** 操作の後の番号 → 前の番号（動いた頂点の番号の付け替え）。ここに載る頂点は、利用者が動かした頂点である。 */
  readonly previousIdOf?: ReadonlyMap<Id, Id>;
  /**
   * 利用者が画面で動かした経度の量（度）。移動した頂点の移動方向を、この値に近い周として解釈する。指定がなければ
   * 短い側として解釈する（半周未満の移動ならそれで一致する）。
   */
  readonly movedLonDeg?: number;
  /**
   * 吸着により吸着先の番号になった頂点。操作後の並びで、吸着先が離した座標と同じ点にあるときだけ、番号の付け替えと
   * 同じように「掴んだ頂点が元の位置から動いた」と解釈する。違う位置にある並びでは使わない。吸着した頂点は、
   * 吸着先が動く年からは吸着先と一緒に、利用者が動かした量とは無関係な位置へ移るためである。元の位置からの移動量で
   * 計算すると、半周近く移ったときに向きを読み違え、保存可能な形を拒否してしまう。吸着先を前から持っている並び
   * （吸着先の地物の輪）にも使わない。
   */
  readonly snapped?: SnappedVertexHint<Id>;
  /**
   * 世界を一周する輪か。一周の輪は、1 点と 2 点のときに半周以上の辺を持つ（1 点は円、2 点は片方の辺が残りの全部。
   * 技術方針 §6.27）。操作前か操作後が 2 点以下なら、短い側でつなぐ解釈が当てはまらないため、辺の長さでは
   * 拒否しない。正しく一周するかは、確定時の検査で輪の形を確認する。
   */
  readonly circling?: boolean;
}

/** 2 つの座標が、量子化の目盛りの上で同じ点か。経度は 1 周の違いを同じと読む（180 度と -180 度は同じ点）。 */
function samePointOnGrid(a: WorldCoordinate, b: WorldCoordinate): boolean {
  return toCell(a.lat) === toCell(b.lat) && (toCell(a.lon) - toCell(b.lon)) % TURN_CELLS === 0;
}

/** 後の並びの `i` 番目の頂点の、利用者が動かす前の番号（番号の付け替えか、離した座標にある吸着先）。無ければ undefined。 */
function previousIdIn<Id>(
  after: VertexRun<Id>,
  i: number,
  { previousIdOf, snapped }: Pick<IntroducedLongEdgeHints<Id>, 'previousIdOf' | 'snapped'>,
): Id | undefined {
  const id = after.ids[i]!;
  const renamed = previousIdOf?.get(id);
  if (renamed !== undefined) return renamed;
  if (snapped === undefined || id !== snapped.id) return undefined;
  return samePointOnGrid(after.coordinates[i]!, snapped.landing) ? snapped.previousId : undefined;
}

/**
 * 操作の前の並び `before` と後の並び `after` を比べ、**この操作で新しく長くなった辺**の、後の並びでの始点の添字を返す。
 *
 * 保存されている座標は畳んであり、読み込みは隣り合う頂点を短いほうでつなぐので、後の並びだけを見ても長い辺は
 * 分からない（185 度の辺は反対回りの 175 度の辺に見える）。そこで前の並びを短いほうでつないだ連続の経度を枠にし、
 * 後の頂点を枠の上に置いてから辺を測る:
 *   - 前にもあった頂点は、前の位置に、動いた量を足した所に置く。吸着で吸着先の番号になった頂点も、吸着先が離した
 *     座標にあれば、掴んだ頂点の前の位置から動いたものとして置く（{@link IntroducedLongEdgeHints.snapped}）。
 *   - 前に無かった頂点（辺に追加した頂点、吸着先が離した座標と違う位置にある並びの、吸着で置き換わった頂点）は、
 *     1 つ前の頂点から短いほうでつながる所に置く。次の前からある頂点までの辺が、枠の上の残りの長さになる。
 *   - 頂点が削除されて隣り合うようになった 2 つの頂点の辺は、削除された頂点を通る道のりの長さになる。
 *
 * 前から長さの変わっていない辺（前も隣り合っていて、両端が動いていないか、同じだけ動いた辺）は、長くても数えない。
 * もともと長い辺を持つ記録の、関係のない編集と、その辺ごと動かす移動を断らないためである。前の並びと共通の頂点が
 * 1 つも無ければ、比べる枠が無いので空を返す。1 つの並びに同じ番号が 2 度出る形（壊れた記録だけで起きる）は
 * 対象外で、答えを保証しない。
 *
 * 長さの判定は {@link longEdgeStartIndexes} と同じ {@link isLongSpan}。純粋。
 */
export function introducedLongEdgeStartIndexes<Id>(
  before: VertexRun<Id>,
  after: VertexRun<Id>,
  closed: boolean,
  hints: IntroducedLongEdgeHints<Id> = {},
): readonly number[] {
  const n = before.ids.length;
  const m = after.ids.length;
  if (n === 0 || m < 2) return [];
  if (hints.circling === true) {
    if (Math.min(n, m) <= 2) return [];
    // 土地の計算は一周の輪をいつも同じ向きに並べるので、逆向きに描かれた輪を削ると、頂点は同じでも並びの向きが替わる。
    // 向きをそろえてから比べる。頂点の移動（`movedLonDeg`）は並びを替えない。
    if (hints.movedLonDeg === undefined && turnCells(before.coordinates) * turnCells(after.coordinates) < 0) {
      const reversed = { ids: [...before.ids].reverse(), coordinates: [...before.coordinates].reverse() };
      return introducedLongEdgeStartIndexes(reversed, after, closed, hints);
    }
  }

  const beforeIndex = new Map<Id, number>();
  before.ids.forEach((id, i) => beforeIndex.set(id, i));
  const beforeLon = before.coordinates.map((c) => toCell(c.lon));
  // 前の並びを短いほうでつないだ連続の経度（枠）。輪を一周して戻ったときのずれが `winding`（ふつうは 0）。
  const frame: number[] = [beforeLon[0]!];
  for (let i = 1; i < n; i += 1) frame.push(frame[i - 1]! + shortWayCells(beforeLon[i]! - beforeLon[i - 1]!));
  const winding = closed ? frame[n - 1]! + shortWayCells(beforeLon[0]! - beforeLon[n - 1]!) - frame[0]! : 0;

  const afterLon = after.coordinates.map((c) => toCell(c.lon));
  const movedHint = hints.movedLonDeg === undefined ? undefined : hints.movedLonDeg * QUANTIZE_SCALE;
  /** 後の頂点ごとの、前の並びでの添字（前に無ければ -1）と、動いた量。 */
  const matched: number[] = [];
  const moved: number[] = [];
  const anchors: number[] = [];
  after.ids.forEach((id, j) => {
    const previousId = previousIdIn(after, j, hints);
    const from = previousId === undefined ? undefined : beforeIndex.get(previousId);
    const i = from ?? beforeIndex.get(id) ?? -1;
    matched.push(i);
    if (i < 0) {
      moved.push(0);
      return;
    }
    anchors.push(j);
    let delta = shortWayCells(afterLon[j]! - beforeLon[i]!);
    // 移動量の周として解釈するのは、動いた頂点だけである（前の番号から対応付けられた頂点と、同じ番号のまま経度が
    // 変わった頂点）。前の番号から対応付けられた頂点は、畳んだ経度が同じでも（緯度だけの移動、またはちょうど 1 周の
    // 移動）、移動量から周を決める。
    if (movedHint !== undefined && (from !== undefined || delta !== 0)) {
      delta += TURN_CELLS * Math.round((movedHint - delta) / TURN_CELLS);
    }
    moved.push(delta);
  });
  if (anchors.length === 0) return [];

  const edgeCount = closed ? m : m - 1;
  const span = new Array<number>(edgeCount).fill(0);
  const unchanged = new Array<boolean>(edgeCount).fill(false);
  const stepFrom = (j: number): number => shortWayCells(afterLon[(j + 1) % m]! - afterLon[j]!);
  const adjacentBefore = (i: number, k: number): boolean =>
    Math.abs(i - k) === 1 || (closed && Math.abs(i - k) === n - 1);
  /** 前からある頂点 `p` から、次の前からある頂点 `q` までの `count` 本の辺を測る。 */
  const measure = (p: number, q: number, count: number): void => {
    const ip = matched[p]!;
    const iq = matched[q]!;
    // 前の並びを p から q へ進む道のり。輪の終わりをまたぐ分は一周のずれを足す。
    const path = frame[iq]! - frame[ip]! + (closed && iq <= ip ? winding : 0);
    const expected = path + moved[q]! - moved[p]!;
    let walked = 0;
    for (let e = 0; e < count - 1; e += 1) {
      const j = (p + e) % m;
      span[j] = stepFrom(j);
      walked += span[j]!;
    }
    const last = (p + count - 1) % m;
    span[last] = expected - walked;
    unchanged[last] = count === 1 && moved[p] === moved[q] && adjacentBefore(ip, iq);
  };
  if (closed) {
    anchors.forEach((p, k) => {
      const q = anchors[(k + 1) % anchors.length]!;
      measure(p, q, (q - p + m) % m || m);
    });
  } else {
    // 線情報の端の、前に無かった頂点は、隣から短いほうでつなぐ。
    for (let j = 0; j < anchors[0]!; j += 1) span[j] = stepFrom(j);
    for (let k = 0; k + 1 < anchors.length; k += 1) measure(anchors[k]!, anchors[k + 1]!, anchors[k + 1]! - anchors[k]!);
    for (let j = anchors[anchors.length - 1]!; j < edgeCount; j += 1) span[j] = stepFrom(j);
  }

  const out: number[] = [];
  for (let j = 0; j < edgeCount; j += 1) {
    if (isLongSpan(span[j]!) && !unchanged[j]) out.push(j);
  }
  return out;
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
   * 辺からこの数（座標格子の単位）以内の点も戻す。省略または 0 のときは、ちょうど辺の上に乗る
   * 点だけを対象にする。
   */
  readonly toleranceCells?: number;
  /**
   * 候補を、渡された経度のままの位置にだけ戻す。+180 度と -180 度を別の点とみなすので、東西の端が重なる輪の両端に
   * 別々の頂点があれば、両方とも戻す。候補と結果が同じ連続した経度の枠にあることが前提。
   */
  readonly sameTurn?: boolean;
  /**
   * どの結果にも無い候補だけを戻す（{@link restoreDroppedPointsAcross} 専用）。従来の分割処理では、
   * いずれかの片に残っている元の頂点をほかの片へ戻さない（B277）。
   */
  readonly onlyCandidatesMissingFromAllResults?: boolean;
}

export function restoreDroppedPoints(
  mp: GeoMultiPolygon,
  candidates: readonly WorldCoordinate[],
  options?: RestoreDroppedPointsOptions,
): GeoMultiPolygon {
  const toleranceCells = options?.toleranceCells ?? 0;
  const sameTurn = options?.sameTurn === true || toleranceCells > 0;
  const wrap = (lon: number): number => ((lon % TURN_CELLS) + TURN_CELLS) % TURN_CELLS;
  // 連続した経度の枠のまま比べるときは、+180 と -180 を同じキーにしない。
  const keyOf = (lon: number, lat: number): string =>
    sameTurn ? `${String(lon)},${String(lat)}` : `${String(wrap(lon))},${String(lat)}`;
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
  // すべての候補を周回ごとに並べる。あるリングに残っている点も、別のリングの辺の上では
  // 消えていることがある。そのため点の有無はリングごとに調べる（下の `ringHas`）。全リングで共通に
  // 判定すると、消えた側のリングへ挿し直されなくなる。
  const seen = new Set<string>();
  const points: CellPoint[] = [];
  for (const c of candidates) {
    const lat = toCell(c.lat);
    const stored = toCell(c.lon);
    const key = keyOf(stored, lat);
    if (seen.has(key)) continue; // 同じ座標を 2 度数えない（+180 と -180 も同じ点として扱う）。
    seen.add(key);
    if (sameTurn) {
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
