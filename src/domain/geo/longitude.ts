// 日付変更線をまたぐ経度の扱い。座標の経度は連続した値のまま持ち、作るときには収めない。
// - wrapLonDeg: 経度を [-180, 180) に収める。
// - shortestLonDeltaDeg: 近い側を通る経度差を (-180, 180] で返す。

const FULL_TURN = 360;
const HALF_TURN = 180;

/** 経度を [-180, 180) に収める。ちょうど +180 は -180 になる。 */
export function wrapLonDeg(lon: number): number {
  // JavaScript の % は負の値で負になるので、360 を足してもう一度取る。
  const shifted = ((lon + HALF_TURN) % FULL_TURN + FULL_TURN) % FULL_TURN;
  return shifted - HALF_TURN;
}

/** 近い側を通る経度差 `b - a`。+179 と -179 なら ±2° になる。ちょうど 180° なら、いつも +180。 */
export function shortestLonDeltaDeg(lonA: number, lonB: number): number {
  const raw = lonB - lonA;
  // -180 は +180 にして、符号を 1 つに決める。
  const folded = wrapLonDeg(raw);
  return folded === -HALF_TURN ? HALF_TURN : folded;
}

/**
 * 経度の列を、連続した値に直す。各要素を、直前の要素から近い側に置く。先頭はそのまま。
 *
 * 各要素は、差を足し上げず、元の経度に `turns * 360` を足して求める。足し上げると末尾の
 * 桁がずれ、保存した頂点が、自分の輪の上にあると判定されなくなる（`seam.stored-lon.test.ts`）。
 *
 * 例外は、ほぼ 180 度離れた 2 点。丸めで差が 180 を超えることがあるので、直前の位置に差を足し、
 * {@link clampGapToStep} で戻す。次の要素は自分の経度から計算するので、誤差は伝わらない。
 */
export function unwrapLonSequence(lons: readonly number[]): number[] {
  const out: number[] = [];
  let prevRaw: number | undefined;
  let prevUnwrapped = 0;
  for (const lon of lons) {
    if (prevRaw === undefined) {
      out.push(lon);
      prevRaw = lon;
      prevUnwrapped = lon;
      continue;
    }
    // 差は 180 以下に収まる。
    const step = shortestLonDeltaDeg(prevRaw, lon);
    const running = prevUnwrapped + step;
    // 入力の経度に整数周分を加えた値。周回の補正が不要な場合は入力値そのものになる。
    const exact = lon + Math.round((running - lon) / FULL_TURN) * FULL_TURN;
    // ほぼ 180 度離れた 2 点では、丸めで 180 を超えないようにする。
    const unwrapped =
      Math.abs(exact - prevUnwrapped) <= HALF_TURN
        ? exact
        : clampGapToStep(prevUnwrapped, running, Math.abs(step));
    out.push(unwrapped);
    prevRaw = lon;
    prevUnwrapped = unwrapped;
  }
  return out;
}

/**
 * 閉じた輪の経度を、幅（max − min）がいちばん狭くなる連続した値に直す。どの頂点から始めても、
 * 同じ形になる。
 *
 * {@link unwrapLonSequence} は、最後から先頭へ閉じる辺を見ない。日付変更線をまたぐ所が閉じる辺に
 * 来ると、幅が 1 周分広がり、面積や切り抜きが壊れる。ここでは、始める位置を変えて、幅がいちばん
 * 狭いものを選ぶ。
 *
 * 極を囲む輪では、どう直しても 180° を超える辺が 1 本残る。
 *
 * ふつうは O(n) で求め、極端に大きい値と有限でない値だけ、全部の位置を試す
 * （{@link CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD}）。要素が 3 つ未満なら
 * {@link unwrapLonSequence} と同じ。
 */
export function unwrapClosedLonSequence(lons: readonly number[]): number[] {
  const n = lons.length;
  if (n < 3) return unwrapLonSequence(lons);

  // 極端に大きい値では、下の累積和が誤った位置を選ぶことがある。`!(|v| <= T)` は、NaN と
  // ±Infinity にも当てはまる。
  for (const lon of lons) {
    if (!(Math.abs(lon) <= CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD)) {
      return closedUnwrapExhaustiveSearch(lons);
    }
  }

  // 幅がいちばん狭くなる位置を探す。同じ幅なら最初のもの。
  //
  // 位置ごとに計算すると O(n²) で、頂点が 1 万近い輪では遅い。2 周分の経度差の累積和 P を作ると、
  // 位置 s から始めた幅は、区間 [s, s+n-1] での P の最大と最小の差になるので、1 回の走査で求まる。
  const steps = 2 * n - 1;
  const prefix = new Array<number>(steps);
  prefix[0] = 0;
  for (let m = 1; m < steps; m += 1) {
    const i = (m - 1) % n;
    prefix[m] = prefix[m - 1]! + shortestLonDeltaDeg(lons[i]!, lons[(i + 1) % n]!);
  }
  const winMax = slidingWindowExtrema(prefix, n, true);
  const winMin = slidingWindowExtrema(prefix, n, false);

  let bestStart = 0;
  let bestSpan = winMax[0]! - winMin[0]!;
  for (let s = 1; s < n; s += 1) {
    const span = winMax[s]! - winMin[s]!;
    if (span < bestSpan - SPAN_EPSILON) {
      bestSpan = span;
      bestStart = s;
    }
  }

  // 選んだ位置から直し、元の頂点の順に戻す。
  const rotated = new Array<number>(n);
  for (let k = 0; k < n; k += 1) rotated[k] = lons[(bestStart + k) % n]!;
  const bestRun = unwrapLonSequence(rotated);
  const out = new Array<number>(n);
  for (let k = 0; k < n; k += 1) {
    out[(bestStart + k) % n] = bestRun[k]!;
  }
  return out;
}

/**
 * 全部の位置を試す探索に切り替える、経度の絶対値（度）。保存できる座標の
 * 上限（`MAX_COORDINATE_MAGNITUDE`）の 2 倍を超えるので、ふつうの輪では切り替わらない。
 */
export const CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD = 2 ** 31;

/**
 * 全部の位置を試し、幅がいちばん狭いものを返す。O(n²)。単体テストで、速いほうの答え合わせにも
 * 使う。
 */
function closedUnwrapExhaustiveSearch(lons: readonly number[]): number[] {
  const n = lons.length;
  let bestStart = 0;
  let bestSpan = Number.POSITIVE_INFINITY;
  let bestRun: number[] | undefined;
  for (let start = 0; start < n; start += 1) {
    const rotated: number[] = [];
    for (let k = 0; k < n; k += 1) rotated.push(lons[(start + k) % n]!);
    const run = unwrapLonSequence(rotated);
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const v of run) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const span = max - min;
    if (span < bestSpan - SPAN_EPSILON) {
      bestSpan = span;
      bestStart = start;
      bestRun = run;
    }
  }
  if (bestRun === undefined) return unwrapLonSequence(lons);
  const out: number[] = new Array<number>(n);
  for (let k = 0; k < n; k += 1) {
    out[(bestStart + k) % n] = bestRun[k]!;
  }
  return out;
}

/**
 * 長さ `window` の区間ごとの最大値（`wantMax` が真）または最小値。全体で O(arr.length)。
 * `Array.shift` を使うと O(n²) になるため、先頭の位置を進める。
 */
function slidingWindowExtrema(
  arr: readonly number[],
  window: number,
  wantMax: boolean,
): number[] {
  const out: number[] = [];
  const dq: number[] = []; // `arr` のインデックスを対応する値が単調に並ぶように保持する両端キューであり、先頭が極値を指す。
  let head = 0;
  for (let i = 0; i < arr.length; i += 1) {
    const v = arr[i]!;
    while (dq.length > head) {
      const back = arr[dq[dq.length - 1]!]!;
      if (wantMax ? back <= v : back >= v) dq.pop();
      else break;
    }
    dq.push(i);
    if (dq[head]! <= i - window) head += 1;
    if (i >= window - 1) out.push(arr[dq[head]!]!);
  }
  return out;
}

/** これより小さい幅の違いは無視する（度）。丸め誤差で並びが変わらないように。 */
const SPAN_EPSILON = 1e-6;

/** `x` から `toward` の方向に、すぐ隣の倍精度の値。 */
function nextToward(x: number, toward: number): number {
  if (x === toward || Number.isNaN(x) || Number.isNaN(toward)) {
    return x;
  }
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  let bits = view.getBigUint64(0);
  if (x === 0) {
    // ±0 の場合は、`toward` 側で最小の非正規化数へ進める。
    bits = toward > 0 ? 1n : (1n << 63n) | 1n;
  } else if (x > 0 === toward > x) {
    // `toward` が同じ符号で絶対値が大きい側にあるため、0 から離れる向きに移動する。
    bits += 1n;
  } else {
    // 0 に近づく向きに移動する。
    bits -= 1n;
  }
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
}

/**
 * `prev` との差が `maxGap` を超えない、いちばん近い値にする。ふつうは 1〜2 回で済む。
 * 回数の上限は、無限ループを防ぐため。
 */
function clampGapToStep(prev: number, unwrapped: number, maxGap: number): number {
  let result = unwrapped;
  for (let i = 0; i < 4 && Math.abs(result - prev) > maxGap; i += 1) {
    result = nextToward(result, prev);
  }
  return result;
}
