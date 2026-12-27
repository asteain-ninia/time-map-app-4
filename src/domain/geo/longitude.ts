// 日付変更線をまたぐ ±360° の経度の処理を、ここだけで定義する（技術方針 R3・FR-07・FR-14）。
//
// U03 の WorldCoordinate は、経度を連続した値のまま持ち、作るときに正規化しない（coordinate.ts）。距離・長さ・面積の
// 関数は、ここの 2 つを使う。
// - wrapLonDeg: 任意の経度を [-180, 180) に収める。
// - shortestLonDeltaDeg: 近い側を通る符号付きの経度差を (-180, 180] で返す。
//
// どれも純粋関数である。

const FULL_TURN = 360;
const HALF_TURN = 180;

/** 任意の連続した経度を [-180, 180) に収める。ちょうど +180 は -180 になる。 */
export function wrapLonDeg(lon: number): number {
  // 負の値も正しく範囲 [-180, 180) に収めるため、正の剰余で ((lon + 180) mod 360) - 180 を
  // 計算する。JavaScript の % 演算子は被除数の符号を保つため、もう一度 360 を足して剰余を取る。
  const shifted = ((lon + HALF_TURN) % FULL_TURN + FULL_TURN) % FULL_TURN;
  return shifted - HALF_TURN;
}

/**
 * 近い側を通る符号付きの経度差 `b - a` を (-180, 180] で返す。+179 と -179 なら、∓358° ではなく ±2° になる。ちょうど
 * 180° 離れているときは、いつも +180 を返す。
 */
export function shortestLonDeltaDeg(lonA: number, lonB: number): number {
  const raw = lonB - lonA;
  // wrapLonDeg で [-180, 180) に収めたあと、-180 を +180 に読み替えて (-180, 180] に収める。
  // これにより日付変更線上の差の符号を一意にする。
  const folded = wrapLonDeg(raw);
  return folded === -HALF_TURN ? HALF_TURN : folded;
}

/**
 * 経度の列を連続した値に直す。各要素を、直前の要素から近い側に置くので、日付変更線をまたぐリングやパスも、折り返さずに
 * 面積や長さを計算できる。±360° の周回を数える処理はここだけにし、`seam.unwrapRing` もこれを使う（技術方針 R3）。先頭の
 * 要素は、渡された値のまま残す。空の入力には空配列を返す（教訓 5.18）。
 *
 * 各要素は、累積した位置ではなく、入力の経度に整数周分を足した `lon + turns * 360` で求める（技術方針 R2）。周回の補正が
 * 要らない要素は、入力とビットまで一致する。差分を足し上げると末尾の桁がずれ（15.253416 → 15.253415999999838）、厳密な
 * `pointInPolygon` が、保存されている頂点を自身のリングの上にあると判定できなくなる（教訓 5.45）。FR-29 で、隣の面情報の
 * 凹んだ角への吸着が「内側にある」と断られる。`seam.stored-lon.test.ts` で固定している。
 *
 * 例外は、ほぼ反対側にある 2 点である。生の差が -179.99999999999997 だと、近い側の差はちょうど +180 になるが、
 * `lon + 1 * 360` は丸めで 180.00000000000003 になり、隣との差が 180 を超える。このときだけ、直前の位置に差を足した値を
 * 使う。その加算も丸められる（[ε, -180, 0] の 3 つ目の頂点）ので、{@link clampGapToStep} で必要な数 ULP だけ戻す。次の
 * 要素は自身の入力経度から計算するので、この誤差は先へ伝わらない。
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
    // 連続した値に直すときの移動量は、shortestLonDeltaDeg が絶対値 180 以下に収めて返す最小の符号
    // 付き経度差とする。
    const step = shortestLonDeltaDeg(prevRaw, lon);
    const running = prevUnwrapped + step;
    // 入力の経度に整数周分を加えた値。周回の補正が不要な場合は入力値そのものになる。
    const exact = lon + Math.round((running - lon) / FULL_TURN) * FULL_TURN;
    // ほぼ反対側にある 2 点向けの代わりの処理。丸め誤差による超過を補正し、実際の隣接差が |step|
    // および 180 を超えないようにする。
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
 * 閉じたリングの経度列を、経度の幅（max − min）が最小になる連続した値に直す。結果は、どの頂点から始めても変わらない。
 *
 * {@link unwrapLonSequence} は先頭の要素を基準にし、末尾から先頭へ閉じる辺を見ない。日付変更線の交差が閉じる辺へ押し
 * 出されると、幅が 1 周分ふくらみ、面積計算・切り抜き・外接矩形が約 360° の幅を読んで形を壊す。ここでは、開始位置を
 * 回して幅が最小になるものを選び、元の頂点の順へ戻す。
 *
 * 単純なリングでは、辺ごとの近い側の経度差の合計がほぼ 0 なので、どこから始めても整数周の平行移動を除いて同じ形になる。
 * 極を取り囲むリングは合計が 360° の倍数になり、どう直しても 180° を超える辺が 1 本残る。この関数は、それを幅が最小の
 * 位置へ移すだけで、消せない。
 *
 * 保存できる座標には上限（`MAX_COORDINATE_MAGNITUDE`、約 9.0072e8）があるので、ふつうの入力は O(n) の探索で足りる。上限を
 * 大きく超える値と有限でない値だけは、全部の開始位置を試す（{@link CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD}）。
 *
 * 要素が 3 未満なら、閉じる辺を開いた列と区別できないので、{@link unwrapLonSequence} の結果を返す。入力は変更しない。
 */
export function unwrapClosedLonSequence(lons: readonly number[]): number[] {
  const n = lons.length;
  if (n < 3) return unwrapLonSequence(lons);

  // 1e18 のように極端に大きな値（1 ULP が 128° になる）では、下の累積和が、実際に直した列の幅と違う開始位置を
  // 選ぶことがある。このような入力だけを、すべての開始位置を試す探索に渡す。`!(|v| <= T)` は NaN と ±Infinity も
  // 対象にする。
  for (const lon of lons) {
    if (!(Math.abs(lon) <= CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD)) {
      return closedUnwrapExhaustiveSearch(lons);
    }
  }

  // 幅が最小になる開始位置を探す。同じ幅なら最初のものを選ぶので、交差が無ければ 0（ふつうの unwrapLonSequence の順）に
  // なる。
  //
  // 開始位置ごとに unwrapLonSequence を掛けると O(n²) で、9,661 頂点のリング 1 つでも約 9,300 万回の計算になる。表示の
  // 座標の解決でリングごとに呼ばれるので、O(n) で求める。2 周分の経度差の累積和を P とすると、開始位置 s の列の k 番目は
  // P[s+k] − P[s] なので、幅は区間 [s, s+n-1] での P の最大値と最小値の差になる。全部の区間の最大値と最小値は、1 回の走査で
  // 求まる。結果の列は、選んだ開始位置だけに unwrapLonSequence を掛けて作る。累積和の丸め誤差は数 ULP で、
  // SPAN_EPSILON = 1e-6 よりずっと小さい。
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

  // 選ばれた開始位置で連続化した値を作り、元の頂点インデックスへ戻す。
  // 単純なリングでは閉路として連続しているため、配列を元の順序へ戻しても元の閉じる辺を含むすべての
  // 辺が最小の符号付き経度差の範囲に収まる。極を取り囲むなど周回が残るリングでは、
  // その固有の周回を持つ辺が幅最小の位置へ移される。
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
 * {@link unwrapClosedLonSequence} が、全部の開始位置を試す探索へ切り替える経度の絶対値（度）。2^31（約 2.147e9）は、保存
 * できる座標の上限（`MAX_COORDINATE_MAGNITUDE`、約 9.0072e8）の 2 倍を超えるので、保存や読み込みのできるリングは切り替わら
 * ない。極端な値を直に渡す呼び出しでも、正しい答えを返すための備えである。
 */
export const CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD = 2 ** 31;

/**
 * すべての開始位置に {@link unwrapLonSequence} を適用し、幅が最小の結果（同じ幅なら最初のもの）を元の順に戻す。O(n
 * ²)。{@link CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD} を超える経度に使う。単体テストで、高速な処理と比べる
 * 基準にもなる。入力は変更しない。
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
 * `arr` の長さ `window` の連続区間ごとに、最大値（`wantMax` が真）か最小値を求め、区間の開始位置の順に返す。長さは
 * `arr.length − window + 1`。添字の両端キューで現在の極値を持つので、全体で O(arr.length)。区間から外れた添字は、
 * `Array.shift` ではなく先頭の位置を進めて除く（`shift` は要素をずらすので O(n²) に戻る）。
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

/**
 * この値（度）より小さい幅の改善は無視する。すでに連続しているリングでは開始位置 0 を保ち、浮動小数点の誤差で並びが
 * 変わるのを防ぐ。日付変更線をまたぐときの幅の差 360° より、ずっと小さい。
 */
const SPAN_EPSILON = 1e-6;

/**
 * `x` から `toward` の方向に隣接する倍精度浮動小数点数、すなわち IEEE-754 における次に表現可能な
 * 値を返す。累積した経度を可能な最小量だけ戻すために使う。
 */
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
 * `unwrapped = prev + step` を、`prev` との差が `maxGap`（`|step|`、180 以下）を超えない、一番近い倍精度の値にする。加算の
 * 丸めで数 ULP 超えることがあるので、`prev` の向きに 1 ULP ずつずらす。ふつうは 1〜2 回で済む。ループの上限は、無限
 * ループを防ぐためだけにある。
 */
function clampGapToStep(prev: number, unwrapped: number, maxGap: number): number {
  let result = unwrapped;
  for (let i = 0; i < 4 && Math.abs(result - prev) > maxGap; i += 1) {
    result = nextToward(result, prev);
  }
  return result;
}
