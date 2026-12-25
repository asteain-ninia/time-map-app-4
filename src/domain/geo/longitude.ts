// 日付変更線をまたぐ ±360° の経度処理は、U04 ではここだけで定義する。
// 技術方針 R3・FR-07・FR-14 により、横方向の無限スクロールや経度の移動によって、
// 日付変更線をまたぐ計測が分断されないようにする。
//
// U03 の WorldCoordinate は、意図的に経度を連続した値として保持し、生成時には正規化しない。
// 詳細は coordinate.ts を参照する。また、U03 には日付変更線の周期的な正規化を行う補助関数がない。
// ソースコードを確認したところ、coordinate.ts には 360 に触れる注釈があるだけで関数はなかった。
// このため、仕様 §3・§4.4 に従い、ここで正規化を実装してテストで固定し、以下の距離・長さ・面積の各
// 関数から共通して使う。
//
// ここでは 2 つの処理を区別して提供する。
// - wrapLonDeg: 任意の経度を基準の範囲 [-180, 180) に収める。
//   何周分を含んでいても入力をそろえるために使う。例えば +540 は +180 と同じ位置へ折り返される。
// - shortestLonDeltaDeg: (-180, 180] の範囲で符号付きの最小の経度差を返す。
//   2 点間や線分の距離計算で使い、東端と西端の組み合わせでも単純な 359° の遠回りをせず、
//   近い方を通るようにする。
//
// いずれも純粋関数であり、副作用やグローバル状態への依存はなく、Math.random や時刻も参照しない。

const FULL_TURN = 360;
const HALF_TURN = 180;

/**
 * 任意の連続した経度を基準の範囲 [-180, 180) に収める。境界の扱いはここだけで決める。
 * ちょうど +180 は -180 になり、-180 は -180 のままとなる。
 * これにより、すべての呼び出し側で半開区間 [-180, 180) の扱いが一致する。
 */
export function wrapLonDeg(lon: number): number {
  // 負の値も正しく範囲 [-180, 180) に収めるため、正の剰余で ((lon + 180) mod 360) - 180 を
  // 計算する。JavaScript の % 演算子は被除数の符号を保つため、もう一度 360 を足して剰余を取る。
  const shifted = ((lon + HALF_TURN) % FULL_TURN + FULL_TURN) % FULL_TURN;
  return shifted - HALF_TURN;
}

/**
 * (-180, 180] に正規化した符号付きの最小の経度差 `b - a` を返す。
 *
 * これは近い方の回り方で求めた差である。日付変更線の両側にある 2 点、例えば +179 と -179 なら ∓358°
 * ではなく ±2° になる。負の端を含まない半開区間にしているため、ちょうど 180° 離れている場合は ±180
 * のどちらになるか揺れず、常に +180 を返す。
 */
export function shortestLonDeltaDeg(lonA: number, lonB: number): number {
  const raw = lonB - lonA;
  // wrapLonDeg で [-180, 180) に収めたあと、-180 を +180 に読み替えて (-180, 180] に収める。
  // これにより日付変更線上の差の符号を一意にする。
  const folded = wrapLonDeg(raw);
  return folded === -HALF_TURN ? HALF_TURN : folded;
}

/**
 * 経度の列を連続した値に直す。各要素は、直前の要素との差が最小の符号付き経度差になる位置へ
 * 配置する。これにより、日付変更線をまたぐリングやパスが ±180° を越えても折り返さず、
 * 靴紐の公式による面積計算や長さ計算で 1 つの連続した面情報や線情報として扱える。
 *
 * ドメイン内で ±360° の周回数を数えて経度を連続した値に直す処理は、ここだけで定義する。
 * 技術方針 R3 に従い、リング単位の変換 `seam.unwrapRing` も規則を重複して実装せずここへ
 * 委譲することで、修正箇所を 1 か所に保つ。
 *
 * 先頭要素は渡された値をそのまま残す。形状の面積や長さは差だけに依存するため、
 * 基準となる絶対値は影響しない。教訓 5.18 に従い、空の入力は有効な値として扱い、
 * 代わりの値に置き換えず空配列をそのまま返す。
 *
 * 浮動小数点の扱いとして、技術方針 R2 に従い、各要素は入力の経度に整数周分を足す
 * `lon + turns * 360` で計算する。周回の補正が不要な要素は、入力値とビット単位で完全に一致する。
 * 周回数は累積位置 `previousUnwrapped + shortestLonDeltaDeg(prev, lon)` から求める。
 * 差分を足し上げた累積位置に要素をそのまま置くと、末尾の桁がずれる。
 * 実際に、日付変更線に近づかない小数第 6 位の経度を持つ 34 頂点のリングでは、
 * 32 個の値が約 1e-13 ずれた（15.253416 → 15.253415999999838）。
 * その結果、連続した値に直したリングに対して厳密な `pointInPolygon` を実行する呼び出し側が、
 * 保存されている頂点を自身のリング上にあると判定できなくなった。
 * FR-29 では隣接する面情報の凹角へのスナップが「内側にある」として拒否された。
 * 教訓 5.45 のとおり、厳密な判定関数に計算で求めた点を渡してはならない。
 * この性質は `src/domain/geo/seam.stored-lon.test.ts` のテストで固定している。
 *
 * 唯一の例外は、ほぼ反対側にある 2 点の組み合わせである。
 * 例えば生の差が -179.99999999999997 の場合、日付変更線で -180 を +180 とする符号規則により、
 * 最小の符号付き経度差はちょうど +180 になる。しかし `lon + 1 * 360` を計算すると浮動小数点の誤差が
 * 残り、-179.99999999999997 + 360 = 180.00000000000003 となって隣接する差が 180 を超え、
 * 連続性の条件が崩れる。`lon + turns * 360` に置くと直前の要素との差が 180 を超える場合に限り、
 * 累積位置を採用し、実際の差が |step| ≤ 180 を満たすように制限する。`prevUnwrapped + step` の加算自体も
 * 丸められるためである。例えばリング [ε, -180, 0] では、3 つ目の頂点が 179.99999999999997 + 180
 * から 360 に切り上げられ、差が 180.00000000000003 になる。
 * そこで {@link clampGapToStep} で必要な数 ULP だけ `prevUnwrapped` 側へ戻す。
 * 次の要素は再び自身の入力経度から計算するため、この代わりの処理による誤差は以降へ伝播しない。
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
    // ほぼ反対側にある 2 点向けの代わりの処理。丸め誤差のはみ出しを補正し、実際の隣接差が |step|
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
 * 閉じたリングの経度列を、経度の幅（max − min）が最小になる連続した値に直す。
 * これにより、暗黙に閉じる辺（末尾から先頭）も含めて入力の接続関係が許す範囲で連続させる。
 * {@link unwrapLonSequence} 単体では得られない開始頂点への非依存性を実現する（監査の根本原因 B）。
 *
 * 閉じたリング専用の関数を用意する理由（技術方針 R3、単一真実源）: {@link unwrapLonSequence} は先頭
 * 要素を基準にし、閉じる辺を参照しない。周回数が合計 0 の単純なリングで開始頂点が日付変更線の交差
 * 位置にない場合、開いた列向けの変換では交差が閉じる辺へ押し出され、幅が 1 周分膨らむことがある。
 * その結果、靴紐の公式による面積計算、面情報の切り抜き、外接矩形の算出のようにリングを閉じて扱う
 * 呼び出し側が、誤った約 360° の横幅を読んで形状を壊す。
 * この関数は ±360° の移動規則を再実装せず、`shortestLonDeltaDeg` に任せる。
 * 循環する頂点列の開始位置を回転させながら、順方向に連続化したときの幅が最小になる位置（交差が
 * 閉じる辺に入らない位置）を選び、その値を元の頂点順へ戻す。
 *
 * 範囲と限界（Codex 根本原因レビュー #1）: 単純なリングでは各辺の最小の符号付き経度差の合計がほぼ 0
 * になるため、どの開始位置を選んでも整数周の平行移動を除いて同じ平面ポリゴンになる。
 * したがって幅最小の開始位置は、閉路全体として連続になる。
 * 一方、極を実際に取り囲むリングのように周回数の合計が 0 でない場合、各辺の最小の符号付き経度差の
 * 合計は 360° の非零の倍数になる。このときはどの変換をしてもすべての辺を 180° 以下にできない。
 * 周回は形状に固有のものであり、いずれかの辺に必ず現れる。
 * この関数はその避けられない周回を幅最小の位置へ移すだけであり、消すことはできない。
 * 極を取り囲むリングはエディタの対象外（面情報は有界な単純ポリゴン）であるため、
 * ジオメトリ処理が実際に生成するすべての入力に対して、幅最小の選択は正しく安定した結果になる。
 *
 * 有効な入力範囲（契約、Codex 敵対的レビュー）: ドメインから正規に渡される経度は、
 * 永続化座標の契約で上限が決まっている。`coordinateSchema` と `createCoordinate`
 * （domain/coordinate.ts）はともに |scalar| > MAX_COORDINATE_MAGNITUDE（約 9.0072e8°）を
 * 拒否するため、契約内の入力は常に {@link CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD} を大きく下回る。
 * この範囲では、下記の O(n) の累積和による幅の計測と従来の回転ごとの計測の差は、
 * 従来実装自身の累積丸め誤差（9e8 以下で数 ULP であり、SPAN_EPSILON より何桁も小さい）に限られる。
 * しかも、小さな有界の差分を足す累積和の方が、大きな絶対値で累積する従来の方法より数値的に
 * 安定している。仮にほぼ同率の比較で別の開始位置が選ばれたとしても、単純なリングの幅最小の
 * 候補どうしは整数周の違いで等価であり、呼び出し側の `seam.unwrapRingClosed` が整数周で基準位置を
 * 合わせ直すため、最終的な形状には影響しない。契約外の入力（|lon| がしきい値を超える値、
 * または非有限値）では、正確性を優先して全探索の代わりの処理へ切り替える。
 * これにより最適化前と完全に同じ出力を保つ。詳細は {@link CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD} を
 * 参照する。
 *
 * 要素数が 3 未満のつぶれたリングには開いた列と区別できる閉じる辺がないため、
 * そのまま {@link unwrapLonSequence} へ委譲する。純粋関数であり、入力配列は変更しない。
 */
export function unwrapClosedLonSequence(lons: readonly number[]): number[] {
  const n = lons.length;
  if (n < 3) return unwrapLonSequence(lons);

  // 防御的な代わりの処理（Codex HIGH 指摘）。1e18 のように極端に大きな値（倍精度浮動小数点の 1 ULP
  // が 128° になる）では、大きな絶対値のまま連続化と clampGapToStep を適用した後に幅を測っていた
  // 従来の探索と、下記の小さな累積和とで異なる開始位置が選ばれ、出力が変わることがある。
  // このような入力は永続化契約（±MAX_COORDINATE_MAGNITUDE 約 9.0072e8）を大きく外れている。
  // 契約内の入力の性能に影響させないため、こうした入力だけを最適化前の O(n²) 全探索へそのまま流す。
  // `!(|v| <= T)` は NaN や ±Infinity も捕捉するため、異常値を含むリングもすべて従来コードと完全に
  // 同じ出力になる。
  for (const lon of lons) {
    if (!(Math.abs(lon) <= CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD)) {
      return closedUnwrapExhaustiveSearch(lons);
    }
  }

  // 連続した値に直したときの幅（max − min）が最小になる開始位置を探す。
  // 単純なリングでは、幅最小の開始位置は閉じる辺で日付変更線をまたがない回転である。
  // 内側の辺に交差がある場合は最小の符号付き経度差の規則で抑えられるが、閉じる辺に交差が入ると幅が
  // 1 周分膨らむ。すでに連続しているリングなどで同率になった場合は最初の位置を保つため、
  // 交差がなければ開始位置 0（通常の unwrapLonSequence の順序）が選ばれる。
  //
  // 性能改善（O(n²) → O(n)、derle の 99,000 頂点ワールド）。
  // 従来の実装は n 通りすべての開始位置に対して `unwrapLonSequence` と最小・最大値の走査を毎回
  // 実行していたため、1 リングあたり O(n²) かかっていた。
  // この処理は表示時の座標解決（`alignMultiPolygon` 経由の `geo/seam.unwrapRingClosed`）で
  // リングごとに呼ばれるため、初期表示の所要時間の大半を占めていた。
  // 9,661 頂点のリング 1 つだけでも約 9,300 万回の操作になる。
  // ここでは、開始位置 `s` から始まる連続した列が、循環する最小差分列の累積和であることを利用する。
  // 2 周分の差分列に対する累積和を `P` とすると、位置 k の値は `P[s+k] − P[s]` となる。
  // `−P[s]` は差を取ると消えるため、span(s) = max_{m∈[s, s+n-1]} P[m] − min_{m∈[s, s+n-1]} P[m] と
  // 書ける。全 n 個の区間の最大値と最小値は、単調デックを用いたスライド最小・最大値の 1 回の走査
  // （合計 O(n)）で求まる。その後、選んだ開始位置だけに対して従来と同じ `unwrapLonSequence` を
  // 実行して結果を生成する。変更したのは幅の探索部分だけであるため、戻り値は従来の実装とバイト
  // 単位で一致する。契約で制限された入力範囲（関数の冒頭の注釈と上の代わりの処理を参照）では、
  // 生の差分累積和から求めた幅と従来の回転ごとの `unwrapLonSequence` による幅との差は、
  // 高々累積の丸め誤差の数 ULP にすぎない。これは SPAN_EPSILON = 1e-6 よりはるかに小さく、
  // SPAN_EPSILON も日付変更線をまたぐ際の約 360° の幅の差よりはるかに小さいため、
  // 同じ開始位置が選ばれる。仮にほぼ同率になる場合でも、対象とする単純なリングでは整数周の違いで
  // 等価であり、呼び出し側で同じように基準位置が合わせ直される。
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
 * {@link unwrapClosedLonSequence} が O(n) の累積和による回転探索をやめ、最適化前の O(n²) 全探索へ
 * 切り替える経度の絶対値のしきい値（度）。Codex 敵対的レビューの HIGH 指摘により、
 * 1e18 などの契約外の入力で両方の幅計測が異なる開始位置を選ぶ可能性があるため、
 * 従来と完全に同じ出力を再現する目的で設けている。
 *
 * 2^31（約 2.147e9°）は、`createCoordinate` と `coordinateSchema` がともに検証する永続化座標の契約
 * 上限（`MAX_COORDINATE_MAGNITUDE` 約 9.0072e8°）の 2 倍を超える。
 * そのため、ドメインが実際に保存・読み込みできるリングはこの代わりの処理を通らない。
 * 契約内の入力の性能は変わらず、O(n²) の経路は異常値を直接渡す呼び出し側に対する正しさの
 * 保険としてのみ存在する。
 */
export const CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD = 2 ** 31;

/**
 * 最適化前の閉じたリング向けの変換処理。循環する頂点列のすべての開始位置に対して
 * {@link unwrapLonSequence} を実行し、SPAN_EPSILON に基づいて幅が最小になる結果（同率の場合は最初の
 * 位置）を保持して元の順序へ戻す。計算量は O(n²)。{@link unwrapClosedLonSequence} において
 * {@link CLOSED_UNWRAP_EXACT_SEARCH_THRESHOLD} を超える極端な経度が渡されたときの代わりの
 * 処理として、そのまま残している。そのような範囲では大きな絶対値での幅計測が契約上の
 * 振る舞いとなるため、バイト単位で同じ結果を再現する必要がある。
 * 単体テストで高速な経路と比較するための総当たりの基準実装も兼ねる。
 * 純粋関数であり、入力配列は変更しない。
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
 * `arr` の長さ `window` のすべての連続区間について、`wantMax` が真なら最大値、
 * 偽なら最小値を計算する。戻り値は区間の開始位置の順で、長さは `arr.length − window + 1` である。
 * 単調なインデックスの両端キューで現在の極値を 1 要素あたり償却 O(1) で保持するため、
 * 全体の走査は O(arr.length) になる。これにより、閉じたリングの経度を連続した値に直すときの回転
 * 位置の探索が O(n²) から O(n) になる。区間から外れたインデックスは `Array.shift` ではなく先頭
 * ポインタを進めて除く。削除ごとに配列の要素をずらす処理が入り、計算量が O(n²) に戻るのを
 * 防ぐためである。純粋関数である。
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
 * この値未満の経度幅の改善は無視し、明確に狭くなる場合だけ回転位置を置き換える。単位は度である。
 * これにより、すでに連続しているリングでは最初の配置である回転 0 を維持し、
 * 1 度未満の浮動小数点の誤差による並び替えを防ぐ。ただし、入力の微小な誤差に対して結果が
 * 不変になるわけではない。わずかに変わった入力がこのしきい値を超える可能性はある。
 * 同じ IEEE の入力であれば、選択結果は決定論的になる。1e-6 は、日付変更線をまたぐときの 1 周
 * 分である 360° の幅の差より十分に小さい。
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
 * 累積値 `unwrapped = prev + step` と `prev` の意図した差を `maxGap` とする。
 * `maxGap` は `|step|` に等しく、180 以下である。実際の差 `|result - prev|` が `maxGap` を超えない
 * 範囲で、`unwrapped` に最も近い倍精度浮動小数点数を返す。
 * 加算時の丸め誤差によって、実際の差が `maxGap` を数 ULP 超えることがある。
 * そのため、条件を満たすまで `result` を `prev` の向きに 1 ULP ずつずらす。
 * 2 つの倍精度浮動小数点数の和の誤差は大きくても 1 ULP 程度であるため、通常は 1〜2 回で収束する。
 * ループの上限は安全策であり、条件未達のまま処理を打ち切るためのものではない。
 * 仮に上限に達しても、その値は上限を満たす最も近い表現可能な値になっている。
 */
function clampGapToStep(prev: number, unwrapped: number, maxGap: number): number {
  let result = unwrapped;
  for (let i = 0; i < 4 && Math.abs(result - prev) > maxGap; i += 1) {
    result = nextToward(result, prev);
  }
  return result;
}
