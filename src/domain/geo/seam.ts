// 日付変更線（±360°）をまたぐリングの連続化、逆方向の正規化、周回ごとの複製を扱うモジュールである
// （U05、技術方針 R3、FR-07 / FR-12）。
//
// リング（閉じた頂点列）を日付変更線をまたいで扱う処理は、ドメイン層の中でここだけで定義する。
// これにより、幾何述語、集合演算、排他チェック、空間インデックスなどの利用側は、
// ±360° の処理を独自に書き直さずに連続した座標を扱える（開発ガイド §4 単一真実源 / §5.30 過少共有の
// 戒め）。
//
// このモジュールは `./longitude` のスカラー関数の上に構築する。
// 具体的には、U04 の `wrapLonDeg`（経度を範囲 [-180, 180) に収める関数）と `shortestLonDeltaDeg`
// （最短方向の経度差を返す関数）を利用する。日付変更線の検出や ±360° の折り返しはここには再
// 実装せず、1 つだけの実装を再利用して仕様の乖離を防ぐ。
//
// 緯度は周期的に折り返さない（過剰共有の戒め）。正距円筒図法（FR-05）では緯度を非周期の座標として
// 扱い、値をそのまま通す。
//
// すべての関数は純粋関数である。入力を変更せず新しい値を返し（教訓 5.17）、
// 同じ入力に対して常に同じ出力を返す。

import { coordinatesEqual, createCoordinate, type WorldCoordinate } from '../coordinate';
import { ringStrictlyContains } from '../geometry/ring-relation';
import { quantizeCoordinate, quantizeScalar } from '../geometry/quantize';
import { unwrapClosedLonSequence, unwrapLonSequence, wrapLonDeg } from './longitude';
import { planarRingSignedAreaX2 } from './planar-area';

/** 経度の 1 周分の幅（度）。 */
export const LONGITUDE_PERIOD = 360;

/**
 * 単一の座標の経度を、代表的な半開区間 [-180, +180) に収める。
 * 緯度には周期性がないため（FR-05）、そのまま返す。折り返し処理は U04 の `wrapLonDeg` に委譲し、
 * 境界の規約（+180 は -180 に、-180 は -180 のまま）を 1 か所で定義する。
 *
 * 新しい座標を返し、入力は変更しない。
 */
export function normalizeCoordinate(coord: WorldCoordinate): WorldCoordinate {
  // 不正な座標に対しては、剰余計算で NaN や Infinity を後続の幾何処理へ伝播させず、
  // ここで明確に例外を送出する（病的入力の落とし穴）。
  if (!Number.isFinite(coord.lon)) {
    throw new RangeError(
      `normalizeCoordinate: longitude must be finite, got ${coord.lon}`,
    );
  }
  return createCoordinate(wrapLonDeg(coord.lon), coord.lat);
}

/**
 * 保存する頂点の実体の座標を返す（B80・B113・B148）。経度を範囲 [-180, 180) に収め、
 * 量子化の座標の格子に揃える。新しい頂点の実体を作る経路はすべてこの関数を通す。
 * ただし、元の頂点と同じ点に新しい id を作るときは {@link storedCoordinateOnBranchOf} を通す
 * （B344）。
 *
 * 経度を範囲 [-180, 180) に収めてから座標の格子に揃える。
 * 範囲に収める際の加減算は、格子上の値の末尾の桁をずらす（190.1234567 を収めると
 * -169.87654329999998 になる）ため、揃える処理を後にする。
 * すでに範囲内にある座標は折り返しの計算を通さない。加減算すると小数の端数が変わるためである。
 * 座標の格子に揃えた結果、179.99999996 は 180 に丸められるので、そのときだけ算術計算を使わずに -180
 * へ置き換える。すでに範囲内で座標の格子上にある座標は同じ値をそのまま返し、
 * 吸着先の実体とビット単位で一致させる。
 *
 * 理由（B148）: 座標の格子から外れた角と格子上の点が 1 つの面情報に混在すると、
 * 格子のちょうど中間の点（辺の中点）が、重なりの検出で断片ごとに異なる向きへ丸められる。
 * リングを連続した経度に直す際に前の頂点からの差を足し直すため、末尾の桁がリング内の並び順によって
 * 変わるからである。その結果、隣り合う 2 つの断片の間に幅 1 格子分の重なりが生じた。
 *
 * 範囲 [-180, 180) に収めて座標の格子に揃えるのは保存する実体だけであり、幾何判定には連続した座標を
 * 使う（教訓 5.107）。
 */
export function storedCoordinate(coord: WorldCoordinate): WorldCoordinate {
  const snapped = quantizeCoordinate(foldedCoordinate(coord));
  if (snapped.lon === 180) return createCoordinate(-180, snapped.lat);
  return snapped.lon === coord.lon && snapped.lat === coord.lat ? coord : snapped;
}

/**
 * 元の頂点と同じ点に新しい id を作るときの実体の座標を返す（B344）。
 * {@link storedCoordinate} で経度を範囲 [-180, 180) に収めて座標の格子に揃えた後、
 * 経度だけを元の頂点 `original` の表記（360° の整数倍の選び方）に合わせる。
 * 合わせた経度が [-180, 180] の外に出るときは合わせない。
 * 元の頂点が範囲の外で記録されていた場合がこれに当たる。
 *
 * 分割や結合では、より新しい年の歴史の錨に現れる元の頂点を再利用せず、同じ点に新しい id を作る
 * （`vertex-reuse.ts`）。読み込み時は経度を範囲 [-180, 180) に収めないため、
 * 読み込んだ記録には経度 180 ちょうどの頂点が存在する。これを範囲 [-180, 180) に収めると -180
 * になる。より新しい年の歴史の錨へ名前だけを変えて引き継ぐ経路では、その錨に記録された実体（経度
 * 180）を残す。そのため、確定した年の新しい実体が -180 になると、より新しい年の歴史の錨を持つ地物と
 * 持たない地物との間で、同じ id の実体の表記が年によって不一致になる。
 * 元の表記に合わせればこの不一致を防げる。より新しい年の歴史の錨で座標が動いていないかを
 * 比較するときは、表記にかかわらず {@link samePointAcrossSeam} で同じ点と判定する。
 * より新しい年において面情報を動かして元に戻した場合のように、元の表記と異なる歴史の錨が
 * 存在しうるためである。
 */
export function storedCoordinateOnBranchOf(
  coord: WorldCoordinate,
  original: WorldCoordinate,
): WorldCoordinate {
  const stored = storedCoordinate(coord);
  const lon = anchorLonToRef(stored.lon, original.lon);
  return lon === stored.lon || Math.abs(lon) > 180 ? stored : createCoordinate(lon, stored.lat);
}

/**
 * 2 つの座標が同じ点を表すかを判定する（B344）。{@link storedCoordinate} を用いて
 * 日付変更線をまたいで経度を範囲 [-180, 180) に収め、量子化の座標の格子に揃えてから比較する。
 * 経度 180 と -180、190 と -170 は同じ点とみなす。
 *
 * 記録内の同じ点は、経度 180 と -180 の 2 通りの表記を持ちうる。
 * 読み込んだ記録は折り返さないが、移動した頂点の実体は範囲 [-180, 180) に収め、
 * 作り直した頂点は元の表記を保つためである。座標が動いていないか、または同じ点かを判定する
 * 比較にはこの関数を使う。折り返さずに比較する `quantizedEqual` は、同じ id の実体の記録が表記まで
 * 一致しているかを調べる箇所に残す。具体的には、より新しい年の歴史の錨へ実体をコピーする処理や、
 * データ整合性チェックで同じ id の実体の不一致を検出する処理である。
 * 辺への挿入・付け替え・削除を行う処理は、書き込み前に同じ点の表記をすべて揃えるため、
 * この関数で同じ点として扱う（B357）。
 *
 * ビット単位で一致する座標は、折り返し処理を行わずに true を返す。
 * 頂点数の多い面情報を歴史の錨ごとに比較する場面では、ほとんどの組がこの条件に当てはまる。
 */
export function samePointAcrossSeam(a: WorldCoordinate, b: WorldCoordinate): boolean {
  if (a.lon === b.lon && a.lat === b.lat) return true;
  const p = storedCoordinate(a);
  const q = storedCoordinate(b);
  return p.lon === q.lon && p.lat === q.lat;
}

/**
 * 同じ点であれば同じ文字列になるキーを返す。内部で同じ {@link storedCoordinate} を通すため、
 * 2 つの座標のキーが一致することと {@link samePointAcrossSeam} が真を返すことは同値である。
 * 座標を文字列化して比較する場合や集合に格納する場合に、同じ点かどうかを判定するために使う。
 */
export function samePointKey(coord: WorldCoordinate): string {
  const p = storedCoordinate(coord);
  return `${String(p.lon)},${String(p.lat)}`;
}

/**
 * 経度を範囲 [-180, 180) に収めるだけで、座標の格子には揃えない（{@link storedCoordinate} の前半
 * 処理）。すでに範囲内にある座標は折り返しの計算を通さず、同じ値を返す。
 *
 * 保存処理でこの関数を使うのは、座標の格子に揃えると形状が崩れる場合に限る（B148 の審査）。
 * 具体的には、修正前に保存されたファイルの座標の格子外の頂点を複数まとめて移動する場合や、
 * 座標の格子外の吸着先へ移動する場合である。格子に揃えると頂点ごとに丸めの向きが変わり、
 * 同時に移動する頂点同士の間隔が変わって、主の頂点だけが吸着先の実体に一致してしまう。
 */
export function foldedCoordinate(coord: WorldCoordinate): WorldCoordinate {
  return coord.lon >= -180 && coord.lon < 180 ? coord : normalizeCoordinate(coord);
}

/** すべての座標の経度がすでに範囲 [-180, +180) にある場合にのみ true を返す。 */
export function isRepresentativeRing(ring: readonly WorldCoordinate[]): boolean {
  for (const c of ring) {
    if (!(c.lon >= -180 && c.lon < 180)) {
      return false;
    }
  }
  return true;
}

/**
 * リング（閉じた頂点列）の経度を連続した値に直す。
 *
 * 2 番目以降の各頂点に ±360° の整数倍を加え、直前の頂点からの差が最短の符号付き
 * 差分になるようにする。この処理の後、隣接する経度の差の絶対値はすべて 180° 以下になる。
 * 2 頂点がちょうど対蹠点である場合を除き、差の絶対値は 180° より厳密に小さい（基準 2: リングが
 * 分割されない単一の連続パスになる）。対蹠点の組（たとえば 0° の直後に ±180° が続く場合）は、
 * どちらの向きに展開しても 180° 離れており、周回の調整では 180° 未満に縮められない。
 * したがって、これは日付変更線の横断ではなく不変条件の避けられない境界である。
 * 緯度は値をそのままコピーする。
 *
 * ±360° の周回数を数えるアルゴリズムはここでは再実装せず、1 か所で定義する（技術方針 R3 / 単一真実
 * 源 §4 / §5.30）。この関数は経度を連続した値に直す処理を U04 の `unwrapLonSequence`（唯一の正規
 * 実装）に委譲し、結果の経度を元の緯度と組み合わせ直すだけにする。
 * これにより、対蹠点での浮動小数点誤差の補正など、ルールに対する修正が 1 か所に集約され、
 * リング用と配列用で挙動がずれるのを防ぐ。
 *
 * 浮動小数点誤差の扱い（技術方針 R2 / spec §量子化との整合）は `unwrapLonSequence` の内部で行う。
 * 各頂点は保存された経度に周回分の整数倍を加えた値（`lon + turns * 360`）となる。
 * そのため、周回不要な頂点は保存された値がビット単位で保たれ、厳密な述語でも自身のリング上の
 * 点として認識される（教訓 5.45、`seam.stored-lon.test.ts`）。
 * ただし、その値が直前の頂点から 180° を超えて離れる場合がある。
 * たとえばほぼ対蹠点の組では、-179.99999999999997 + 360 = 180.00000000000003 のように丸め誤差が再び
 * 加わる。この場合に限り、頂点を `previousUnwrapped + step` に配置して実際の差を上限内に抑え、
 * すべての隣接差を 180° 以下に保つ。
 *
 * つぶれたリング（頂点数が 0、1、または 2）も同様に経度を連続した値にして返す。
 * 空かどうかの判定には length を使い、falsy 値による短絡評価は使わない（教訓 5.18）。
 * 入力配列は変更しない。
 */
export function unwrapRing(ring: readonly WorldCoordinate[]): WorldCoordinate[] {
  // ±360° の展開処理を単一のスカラー実装に委譲し、連続した経度を元の緯度（折り返さない）と
  // 組み合わせ直す。
  //
  // この関数は開いた列としての展開を行う。最初の頂点を基準とし、保存された並びで隣り合う頂点の
  // 差が、変換後はすべて 180° 以下になる。各頂点の出力値と最初の頂点が変わらないことは、
  // 空間インデックスの外接矩形、当たり判定の範囲、往復の折り返しなど多くの利用側が依存する
  // 契約である。暗黙の終端→始点の辺も含めて連続化する閉じたリング向けの処理（監査の根本原因 B）は、
  // 実際にリングを閉じる集合演算や面積計算が使う {@link unwrapRingClosed} の役割である。
  // `unwrapRing` の開いた列としての意味を変えてはならない。
  const unwrappedLons = unwrapLonSequence(ring.map((c) => c.lon));
  return ring.map((c, i) => createCoordinate(unwrappedLons[i]!, c.lat));
}

/**
 * 閉じたリングの経度を連続した値に直す。内部の各辺だけでなく、暗黙の閉じる辺（末尾→先頭）も
 * 連続になるようにする（監査の根本原因 B）。{@link unwrapRing} と異なり、先頭頂点の保存値や
 * 「保存された隣接差がすべて 180° 以下」という開いた列の形は保持しない。
 * 連続させたときの経度幅が最小になる巡回シフトを選ぶことで、開始頂点の位置が悪いときに閉じる辺へ
 * 生じる約 360° の不自然な飛びを取り除く。一方、リング本来の正味の巻き数（極を囲むリングの 360° を
 * 超える幅）は保持する。その後、列全体に ±360° の整数倍を加えて、先頭頂点が通常の展開と同じ周回枝に
 * 乗るようにし、後続の量子化で保存値に近い位置に収まるようにする。
 *
 * 靴紐公式による面積計算やポリゴンのクリッピングへリングを渡す場合は、{@link unwrapRing}
 * ではなくこの関数を使う。これにより、先頭頂点が日付変更線の横断位置にない代表的なリング（例: [0,
 * 120, -120]）で、閉じる辺に誤った幅が生じるのを防ぐ。±360° の周回数の計算自体はここでは再
 * 実装せず、`unwrapClosedLonSequence` に 1 か所で定義する。入力は変更しない。
 */
export function unwrapRingClosed(ring: readonly WorldCoordinate[]): WorldCoordinate[] {
  const continuous = unwrapClosedLonSequence(ring.map((c) => c.lon));
  const first = ring[0];
  const c0 = continuous[0];
  const turns =
    first === undefined || c0 === undefined
      ? 0
      : Math.round((anchorLonToRef(c0, first.lon) - c0) / LONGITUDE_PERIOD);
  return shiftWholeTurns(ring, continuous, turns);
}

/**
 * 連続した経度列 `continuous`（`stored` の各頂点に対応する値）全体を、`turns` 周分の ±360° だけ平行
 * 移動して連続性を保つ。
 *
 * 各値は `continuous` の値に足し込むのではなく、保存された経度から
 * `stored + (その頂点の周回数 + turns) * 360` として作り直す。
 * すでに周回分を含む値に再び足し込むと丸めが再度かかり、同じ保存頂点から単独で計算した値（当たり
 * 判定の ±360° 探索が求める `lon ± 360`）と一致しなくなるためである。
 * 周回不要な頂点は、保存された値をビット単位でそのまま保つ（`seam.stored-lon.test.ts`、
 * 教訓 5.45）。
 *
 * この作り直しにより、{@link unwrapLonSequence} が行うほぼ対蹠点のクランプは外れる。
 * そのため、両端が 1 ULP 以内で 180° 離れている辺は、180° より 1 ULP 長くなることがある。
 * 閉じたリングの利用側（集合演算、面積、包含判定）は整数周回の範囲で連続であればよく、
 * この性質は保たれる。厳密な 180° 以下の制約は開いた列を扱う {@link unwrapRing} の契約であり、
 * そちらはこの関数を通らない。
 */
function shiftWholeTurns(
  stored: readonly WorldCoordinate[],
  continuous: readonly number[],
  turns: number,
): WorldCoordinate[] {
  return stored.map((c, i) => {
    const own = Math.round((continuous[i]! - c.lon) / LONGITUDE_PERIOD);
    const total = own + turns;
    return total === 0 ? c : createCoordinate(c.lon + total * LONGITUDE_PERIOD, c.lat);
  });
}

/**
 * {@link unwrapRing} の逆処理として、各頂点の連続した経度を範囲 [-180, +180) に収め直す。
 * 緯度はそのまま返す。
 *
 * 往復の不変条件（基準 3）: すでに範囲 [-180, +180) にあるリングに対して、
 * `rewrapRing(unwrapRing(ring))` の結果は座標値の等価性のうえで入力と全頂点一致する。
 * 経度を連続した値に直す処理は ±360° の整数倍を加えるだけであり、収め直す処理はその周回分をそのまま
 * 取り除くためである。この 2 処理の間に恒等な幾何操作を挟んでも同じことが成り立つ。
 *
 * 入力配列は変更しない。
 */
export function rewrapRing(ring: readonly WorldCoordinate[]): WorldCoordinate[] {
  return ring.map((c) => normalizeCoordinate(c));
}

/**
 * リング内の隣接する頂点間の経度差の絶対値のうち、最大値を返す。
 * 先頭と末尾を閉じず、与えられた頂点列として扱う。テストで、経度を連続した値に直したリングが
 * 連続していること（すべての差が 180° 未満であること）を検証するために使う。
 * 頂点数が 2 未満のリングには隣接する組がないため 0 を返す。
 */
export function maxAdjacentLonGap(ring: readonly WorldCoordinate[]): number {
  let max = 0;
  for (let i = 1; i < ring.length; i++) {
    // `noUncheckedIndexedAccess` が有効なため、添字は [0, length) の範囲内だがコンパイラ上は
    // undefined の可能性が残る。そのためここでガードする。
    const prev = ring[i - 1];
    const cur = ring[i];
    if (prev === undefined || cur === undefined) {
      continue;
    }
    const gap = Math.abs(cur.lon - prev.lon);
    if (gap > max) {
      max = gap;
    }
  }
  return max;
}

/**
 * 周回ごとの複製を表す型。リングの全経度を ±360° の整数倍だけずらし、後処理で範囲 [-180, 180) に
 * 収め直せるようにその周回数を付けたものである。`turns === 0` は元の位置の複製であり、
 * 削除せずに保持する（教訓 5.18: 0 のオフセットも有効な値である）。
 */
export interface WrapReplica {
  /** この複製の全経度に加えた 360° 単位の周回数（±360° の整数倍）。 */
  readonly turns: number;
  /** 各経度に `turns * 360` を加えたリング。 */
  readonly ring: readonly WorldCoordinate[];
}

/** リングの全経度を `turns * 360` だけずらす。緯度は変更しない。 */
function shiftRing(ring: readonly WorldCoordinate[], turns: number): WorldCoordinate[] {
  if (turns === 0) {
    return ring.map((c) => createCoordinate(c.lon, c.lat));
  }
  const delta = turns * LONGITUDE_PERIOD;
  return ring.map((c) => createCoordinate(c.lon + delta, c.lat));
}

/**
 * 集合演算、排他チェック、空間的な重なり判定の前処理用に、リングの ±360° の複製を生成する（基準 4 /
 * 5）。`turns`（既定値は [-1, 0, 1]、つまり西・元の位置・東）の各周回数について複製を 1 つ作る。
 * これにより、日付変更線をまたいで重なる 2 つのリング集合を 1 つの連続した座標系に揃えられる。
 *
 * この複製は一時的な座標系のアライメントである。呼び出し側はすべての複製を後処理まで保持して範囲
 * [-180, 180) に収め直す必要があり、最初の複製だけを残してはならない（教訓 5.1: 集合演算は複数の
 * 断片を生むため、断片を捨てない）。空の `turns` 配列は複製を 0 件返すが、エラーではなく正常な
 * 結果である（教訓 5.18）。
 *
 * 入力のリングは変更しない。
 */
export function worldWrapReplicas(
  ring: readonly WorldCoordinate[],
  turns: readonly number[] = [-1, 0, 1],
): WrapReplica[] {
  return turns.map((t) => ({ turns: t, ring: shiftRing(ring, t) }));
}

/**
 * {@link worldWrapReplicas} と対になる後処理。すべての複製のリングを範囲 [-180, 180) に収め直す。
 * 断片を捨てずにすべての複製を処理し（教訓 5.1）、入力順のまま複製ごとに 1 つのリングを返す。
 */
export function rewrapReplicas(replicas: readonly WrapReplica[]): WorldCoordinate[][] {
  return replicas.map((r) => rewrapRing(r.ring));
}

/**
 * ±360° の複製を使って共通の連続した座標系に揃えたとき、2 つのリングが頂点を共有するかを判定する。
 * 日付変更線をまたいで重なるかを調べる最小構成の処理であり、契約テスト（基準 5）で外部の日付変更線
 * 処理を使わずこのモジュールの関数だけで判定できることを確認するために使う。
 *
 * 座標の整列を連続した空間で行うことが、周回処理の要点である（技術方針 R3）。
 * まず各リングの経度をそれぞれ連続した値に直す。次に `a` を固定し、連続化した `b` の各 ±360° 複製
 * （指定した `turns` ごと）と突き合わせる。`a` の頂点と複製の頂点は、連続した座標が等しいときに
 * 一致とみなす。たとえば +179 付近と -181 付近に保存された頂点（1 周分だけ離れた同じ点）は、
 * +1 の複製を介して同じ頂点として認識される。
 *
 * 重要な点として、複製を範囲 [-180, 180) に収め直してから比較してはならない。
 * 折り返しは 360° 周期のため、すべての k について `rewrap(shift(x, k·360)) === rewrap(x)` が
 * 成り立ち、すべての複製が 1 つのリングに潰れて ±360° のオフセットが無効（デッド
 * コード）になるからである。ずらした後の連続した座標どうしを比較することでオフセットが意味を持ち、
 * 日付変更線をまたぐ入力では `turns` を変えると結果も変わる。
 *
 * 最初に一致する連続座標の頂点が見つかった時点で true を返す。
 */
export function ringsShareVertexAcrossSeam(
  a: readonly WorldCoordinate[],
  b: readonly WorldCoordinate[],
  turns: readonly number[] = [-1, 0, 1],
): boolean {
  const baseA = unwrapRing(a);
  const baseB = unwrapRing(b);
  // 連続化した `b` の ±360° 複製を作る。折り返さず連続した空間のまま比較することで、
  // 周回オフセットが実際に座標をずらすようにする。
  for (const replica of worldWrapReplicas(baseB, turns)) {
    for (const ca of baseA) {
      for (const cb of replica.ring) {
        if (coordinatesEqual(ca, cb)) {
          return true;
        }
      }
    }
  }
  return false;
}

// リングをまたぐ周回の整列は、ここだけで定義する（監査の根本原因 A）。
// リングごとの `unwrapRing` は各リングを先頭の頂点に合わせる。
// そのため、別々に経度を連続した値に直した 2 つのリング（穴と親、集約地物の 2 つの下位領域、
// 外周と飛び地）が同じ周回に乗るとは限らない。頂点配列の先頭が日付変更線の反対側にあるリングは、
// 幾何学的には一致していても約 360° 離れる（`ring-hierarchy.ts` が修正した潜在的な R3 の不具合）。
// 日付変更線をまたいでリングを比較または結合する処理（`ring-hierarchy`、穴あけ、集約地物の和集合、
// 表示用に経度を連続した値に直す処理）は、独自に ±360° の折り返しを実装せず、
// まずこれらの補助関数で整列させなければならない（§4 / §5.30）。

/**
 * `lon` を `ref` と同じ周回に収まるよう 360° の整数倍だけ移動させる。
 * 戻り値は `ref` に最も近い表現であり、範囲は (ref-180, ref+180] である。純粋関数である。
 * 以下のすべてのリング整列およびマルチポリゴン整列は、このスカラー関数を基盤にしている。
 */
export function anchorLonToRef(lon: number, ref: number): number {
  if (!Number.isFinite(lon) || !Number.isFinite(ref)) return lon;
  const turns = Math.round((ref - lon) / LONGITUDE_PERIOD);
  return lon + turns * LONGITUDE_PERIOD;
}

/**
 * 経度の範囲 [`lonMin`, `lonMax`] の形状を 360° の倍数でどれだけ移動させれば、
 * 範囲 [`spanMin`, `spanMax`] に重なるかを返す。端で接するだけの場合も重なるとみなす。
 * 画面の経度は何周でも移動できるため（FR-07）、周回数は固定せず 2 つの範囲から算出する。
 * 移動量 0 に近い順（0, -360, 360, …）で返す。重なる周回がない場合や、範囲が有限でない場合は空の
 * 配列を返す。
 */
export function wholeTurnsOver(lonMin: number, lonMax: number, spanMin: number, spanMax: number): number[] {
  const first = Math.ceil((spanMin - lonMax) / LONGITUDE_PERIOD);
  const last = Math.floor((spanMax - lonMin) / LONGITUDE_PERIOD);
  const out: number[] = [];
  if (!Number.isFinite(first) || !Number.isFinite(last)) return out;
  for (let turn = first; turn <= last; turn += 1) out.push(turn * LONGITUDE_PERIOD);
  return out.sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
}

/**
 * 経度を連続した値に直したリングの経度範囲の中央を返す。
 * これがリングの周回を決める基準の経度である。空のリングでは 0 を返す（教訓 5.18）。
 *
 * 先頭の頂点を基準にすると、幅が 180° を超えるリングが 1 つの頂点に引かれて 1 周ずれる（Codex
 * review #2）。頂点の平均でも十分ではない（B106 の調査）。
 * 平均は頂点が密集している側へ偏るため、幅の広いリングの内側にある穴や飛び地が平均から 180° 以上
 * 離れ、別の周回へ移動してしまう。経度範囲の中央であれば、リングの範囲内にある要素は必ず 180°
 * 以内に収まる（リングの幅は 360° 以下）。
 */
export function ringLonExtentCenter(ring: readonly WorldCoordinate[]): number {
  if (ring.length === 0) return 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const c of ring) {
    if (c.lon < min) min = c.lon;
    if (c.lon > max) max = c.lon;
  }
  return (min + max) / 2;
}

/**
 * リングを閉じた状態で連続した値に直し（{@link unwrapRingClosed}）、経度範囲の中央が `ref` と同じ
 * 周回に乗るようにリング全体を 360° の整数倍だけ移動させる。
 * 1 つのリングを基準に合わせるときに使う。形状を構成するリング群を整列するときは、
 * 穴を外周と同じ周回に保つ {@link alignMultiPolygon} を使う。
 *
 * 先頭の頂点や頂点の平均ではなく経度範囲の中央で合わせる仕様（{@link ringLonExtentCenter}）は、
 * 幅が 180° を超えるリングにとって重要である。たとえば、0..240 に広がる外周の内側にある経度
 * 220..230 の領域は、先頭頂点（約 220、保存時は −140）を基準 0 に合わせると −140 へ移動し、
 * 0..240 に残る外周との包含関係が崩れる。すでに単一の周回上にある入力（日付変更線をまたがない一般
 * 的な場合）では、連続化は元の値を保ち、移動量も 0 になるため動作は変わらない。入力は変更しない。
 */
export function unwrapRingAnchored(
  ring: readonly WorldCoordinate[],
  ref: number,
): WorldCoordinate[] {
  // 閉じたリングとして経度を連続した値に直す（根本原因 B）。
  // これらの整列補助関数は、集合演算、靴ひも公式による面積計算、穴と飛び地の包含判定に渡される。
  // これらはいずれもリングを閉じたものとして扱うため、先頭頂点が日付変更線の交差位置にない
  // リングでも、内側の辺だけでなく閉じる辺についても連続していなければならない。
  const continuous = unwrapRingClosed(ring);
  if (continuous.length === 0) return continuous;
  const center = ringLonExtentCenter(continuous);
  const turns = Math.round((anchorLonToRef(center, ref) - center) / LONGITUDE_PERIOD);
  if (turns === 0) return continuous;
  return shiftWholeTurns(
    ring,
    continuous.map((c) => c.lon),
    turns,
  );
}

/**
 * マルチポリゴン全体を整列させる基準経度を返す。最初の片の外周を経度を連続した値に直したときの、
 * 経度範囲の中央である（{@link ringLonExtentCenter}）。空のマルチポリゴンでは 0 を返す（教訓 5.18。
 * 配列の長さで判定し、falsy な値の既定値は使わない。結果は元の位置と変わらない）。
 */
export function referenceLonForMultiPolygon(
  mp: readonly (readonly (readonly WorldCoordinate[])[])[],
): number {
  const outer = mp[0]?.[0];
  if (outer === undefined || outer.length === 0) return 0;
  return ringLonExtentCenter(unwrapRingClosed(outer));
}

/**
 * 2 つの面を同じ周回へ揃えるときの基準経度を返す。`a` の基準（{@link referenceLonForMultiPolygon}）
 * を使い、`a` が空なら `b` の基準を使う。和集合を 1 回計算する処理（`hierarchy/resolve-shape.ts` の
 * `unionPairAcrossSeam`）と、2 つの面が等しいか比較する処理（`hierarchy/fixtures-area-equality.ts` の
 * `areasEqualWithinTolerance`）で使用する。
 */
export function referenceLonForPair(
  a: readonly (readonly (readonly WorldCoordinate[])[])[],
  b: readonly (readonly (readonly WorldCoordinate[])[])[],
): number {
  return a.length > 0 ? referenceLonForMultiPolygon(a) : referenceLonForMultiPolygon(b);
}

/**
 * 片（外周とその穴）を 1 つの経度枠へ揃える。片の周回は外周だけで決め、穴は整列した外周の範囲内へ
 * 配置する。
 *
 * リングを 1 本ずつ `ref` へ寄せてはいけない（B106）。`ref` から 180° 前後にある片では、
 * 外周と穴の平均が境界の両側に分かれ、外周は +180° 側、穴は -180° 側の別の周回へ移動してしまう。
 * すると集合演算では穴が外周の外側のリングとして扱われ、エラーを出さずに破棄される。
 *
 * 穴は外周の範囲内にあるため、外周の経度範囲の中央（{@link ringLonExtentCenter}）へ寄せれば必ず
 * 外周と同じ周回に収まる。
 */
function alignPiece(
  poly: readonly (readonly WorldCoordinate[])[],
  ref: number,
): WorldCoordinate[][] {
  const [outer, ...holes] = poly;
  if (outer === undefined) return [];
  const alignedOuter = unwrapRingAnchored(outer, ref);
  if (holes.length === 0) return [alignedOuter];
  const center = ringLonExtentCenter(alignedOuter);
  return [alignedOuter, ...holes.map((hole) => unwrapRingAnchored(hole, center))];
}

/**
 * 穴の中の飛び地を、その穴と同じ周回へ配置し直す（B108 (b)）。
 *
 * 飛び地は保存データ上では穴の子だが、`resolveLeafShape` では独立した片になる。
 * 片を 1 つずつ基準へ寄せると、窓（基準 ±180°）の外まで広がる片の穴にある飛び地が反対側の周回へ
 * 移動し、穴と 1 周離れる。するとリングのネストが構築できなくなり、最上位の領土が重なったまま
 * 確定してしまう。
 *
 * 判定は「移動後の外周が穴のリングの中に入るか」で行う。
 * 経度範囲だけで判定すると、幅の広い片の南北の外側にある飛び地や、穴のない片の経度範囲に入るだけの
 * 片まで移動させてしまい、分割ツール・穴あけ・結合が壊れる。
 * 外周の面積が大きい片から順に配置を決めるため、ネストが何段あっても外側の穴の配置はすでに
 * 確定している。穴を持つ片がすべて窓の中に収まっている場合、窓の中の片を移動させる先はないため
 * 何もしない。
 *
 * 比較の前に座標の格子へ丸める。経度を連続した値に直す計算や ±360° の加算で格子の
 * 値からわずかにずれ、穴の縁に接する飛び地が外側と判定されるのを防ぐ（厳密な述語に計算で生成した
 * 座標を渡さない。教訓 5.45）。
 */
function placeEnclavesInsideHoles(pieces: WorldCoordinate[][][], ref: number): WorldCoordinate[][][] {
  const exits = pieces.some(
    (piece) =>
      piece.length > 1 && (piece[0] ?? []).some((c) => c.lon < ref - 180 || c.lon > ref + 180),
  );
  if (!exits) return pieces;

  const out = [...pieces];
  // 外周の面積が大きい順に並べる。ネストの外側から先に位置を決める。
  // 穴の中の片は必ず外側の片より小さい。
  const largestFirst = pieces
    .map((piece, i) => ({ i, area: Math.abs(planarRingSignedAreaX2(piece[0] ?? [])) / 2 }))
    .sort((a, b) => b.area - a.area);
  const placedHoles: WorldCoordinate[][] = [];
  for (const { i } of largestFirst) {
    const piece = out[i]!;
    const outer = piece[0] ?? [];
    const inHole = (delta: number): boolean => {
      const moved = outer.map((c) => quantizeCoordinate(createCoordinate(c.lon + delta, c.lat)));
      return placedHoles.some((hole) => ringStrictlyContains(hole, moved));
    };
    if (placedHoles.length > 0 && !inHole(0)) {
      const delta = [-LONGITUDE_PERIOD, LONGITUDE_PERIOD].find(inHole);
      if (delta !== undefined) out[i] = shiftPiece(piece, delta);
    }
    for (const hole of out[i]!.slice(1)) placedHoles.push(hole.map(quantizeCoordinate));
  }
  return out;
}

function shiftPiece(piece: readonly (readonly WorldCoordinate[])[], delta: number): WorldCoordinate[][] {
  return piece.map((ring) => ring.map((c) => createCoordinate(c.lon + delta, c.lat)));
}

/**
 * マルチポリゴンを共通の基準 `ref`（省略時はそのマルチポリゴン自身の外周の基準経度）へ、
 * 片ごとに整列させる。各片の外周を `ref` に合わせ、その穴は外周と同じ周回へ配置する
 * （{@link alignPiece}）。別の片の穴の中にある片は、その穴の周回へ配置する
 * （{@link placeEnclavesInsideHoles}）。穴あけ、集約地物の和集合、表示用に経度を連続した値に直す
 * 処理はすべてこの関数を通る。これにより、日付変更線をまたぐ外周とその穴が 1 周ずれることはない
 * （監査の根本原因 A / B106）。すべての片をそのまま保持し（教訓 5.1）、リングの結合や削除は
 * 行わない。入力は変更しない。
 */
export function alignMultiPolygon(
  mp: readonly (readonly (readonly WorldCoordinate[])[])[],
  ref: number = referenceLonForMultiPolygon(mp),
): WorldCoordinate[][][] {
  return placeEnclavesInsideHoles(
    mp.map((poly) => alignPiece(poly, ref)),
    ref,
  );
}

/**
 * 引く形を、`subject` のすべての周回で差演算できるように ±360° ずらした複製を作る（B108）。
 * 整列処理は基準 ±180° の窓の片側にしか配置しないため、窓の外へ出ている `subject` の片と重なる
 * 部分は 1 周ずれている。`subject` の経度範囲にかからない複製は作らない。
 * 日付変更線から遠い形では入力のままになり、演算結果も変わらない。
 * 2 つの形の中央の差は 360° 未満に揃っているため、複製は前後 1 周ずつで足りる。
 * `subject` を省略するとすべての複製を作る。穴は外周と同じだけ移動させる。
 * どの片も削除しない（教訓 5.1）。
 */
export function replicateAcrossSeam(
  clip: readonly (readonly (readonly WorldCoordinate[])[])[],
  subject?: readonly (readonly (readonly WorldCoordinate[])[])[],
): WorldCoordinate[][][] {
  let minLon = Number.NEGATIVE_INFINITY;
  let maxLon = Number.POSITIVE_INFINITY;
  if (subject !== undefined) {
    minLon = Number.POSITIVE_INFINITY;
    maxLon = Number.NEGATIVE_INFINITY;
    for (const poly of subject) {
      for (const c of poly[0] ?? []) {
        if (c.lon < minLon) minLon = c.lon;
        if (c.lon > maxLon) maxLon = c.lon;
      }
    }
  }
  const out: WorldCoordinate[][][] = [];
  for (const poly of clip) {
    const outer = poly[0];
    if (outer === undefined) continue;
    let west = Number.POSITIVE_INFINITY;
    let east = Number.NEGATIVE_INFINITY;
    for (const c of outer) {
      if (c.lon < west) west = c.lon;
      if (c.lon > east) east = c.lon;
    }
    for (const rep of worldWrapReplicas(outer)) {
      const delta = rep.turns * LONGITUDE_PERIOD;
      if (west + delta > maxLon || east + delta < minLon) continue;
      out.push(shiftPiece(poly, delta));
    }
  }
  return out;
}

/**
 * 複数の面を 1 つの連続した経度の枠へ載せるための基準（{@link commonLonFrame}）。
 *
 * - `wraps` が偽: どの面も覆わない経度区間がある。すべての面を {@link alignMultiPolygon} で `ref`
 *   へ揃えると、どの片も `ref` ±180° の窓に収まる。
 * - `wraps` が真: 面全体が経度を一周している。1 つの窓には収まらないため、`ref` へ揃えた面と、
 *   その ±360° の複製（{@link replicateAcrossSeam}）を並べて扱う。
 */
export interface LonFrame {
  readonly ref: number;
  readonly wraps: boolean;
}

/**
 * 面の集まりに共通する経度の基準を、面の並び順に依存せず 1 つに決める（B231）。
 *
 * 2 つの面を演算のたびに片方の外周の中央へ揃える方式（`referenceLonForMultiPolygon` を演算ごとに
 * 求める方式）では、和集合が大きくなるにつれて基準が動いた。
 * 全体が半周を大きく超える集まりでは、途中の和集合の片が相手と 1 周ずれて結合されず、
 * 足す順序によって結果が変わった。ここでは集まり全体から先に基準を決める。
 *
 * 決め方は次の通りである。片（外周）ごとに、経度を連続した値に直した範囲を円周上の区間とする。
 * どの区間も覆わない最も広い区間（同じ幅なら経度が小さいほう）の中央の真裏を基準とする。
 * その区間をまたぐ片は存在しないため、整列後の片はすべて基準 ±180° の窓に収まり、
 * 窓内の位置関係は球面上と同じになる。覆わない区間がない場合（座標の格子の刻みで幅 0 になる場合。
 * 幅 360° の片が 1 つあるときも含む）は一周とみなし、基準を 0 に固定する。
 *
 * 区間は頂点の経度配列からではなく片ごとに取る。頂点が疎な広い片の内側を「覆っていない」と
 * 誤認しないためである。区間の端は座標の格子へ丸めてから比較する。
 * ±360° の加減算の誤差によって、接する片の間に偽の区間が生じるのを防ぐためである。
 * 空の集まりには基準 0 の窓を返す。
 */
export function commonLonFrame(
  areas: readonly (readonly (readonly (readonly WorldCoordinate[])[])[])[],
): LonFrame {
  const intervals: { start: number; end: number }[] = [];
  for (const area of areas) {
    for (const piece of area) {
      const outer = piece[0];
      if (outer === undefined || outer.length === 0) continue;
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (const c of unwrapRingClosed(outer)) {
        if (c.lon < min) min = c.lon;
        if (c.lon > max) max = c.lon;
      }
      // 両端をそれぞれ座標の格子へ丸めてから幅を求める。開始位置と幅を別々に丸めると、
      // 格子上にない座標（B148 より前に保存されたファイルの頂点）で接する片について、
      // 終端と開始位置が 1 格子分ずれる。
      const qMin = quantizeScalar(min);
      const width = quantizeScalar(quantizeScalar(max) - qMin);
      if (width >= LONGITUDE_PERIOD) return { ref: 0, wraps: true };
      const start = quantizeScalar(wrapLonDeg(qMin));
      intervals.push({ start, end: quantizeScalar(start + width) });
    }
  }
  return frameFromIntervals(intervals, quantizeScalar);
}

/**
 * 既に連続した経度の区間から、覆わない最も広い空白の真裏を選ぶ。
 * 視点合わせは集合演算とは違って座標を目盛りへ丸めず、点（幅0）と開いた線の範囲も扱う。
 * 区間の中身は覆われているので、区間の両端だけを点として扱ってはならない。
 */
export function commonLonFrameForSpans(
  spans: readonly { readonly minLon: number; readonly maxLon: number }[],
): LonFrame {
  const intervals: { start: number; end: number }[] = [];
  for (const span of spans) {
    const width = span.maxLon - span.minLon;
    if (width >= LONGITUDE_PERIOD) return { ref: 0, wraps: true };
    const start = wrapLonDeg(span.minLon);
    intervals.push({ start, end: start + width });
  }
  return frameFromIntervals(intervals, (value) => value);
}

/** 同じ円周上の区間の走査。集合演算の格子丸めとカメラの座標そのものを混ぜない。 */
function frameFromIntervals(
  intervals: { start: number; end: number }[],
  round: (value: number) => number,
): LonFrame {
  if (intervals.length === 0) return { ref: 0, wraps: false };
  intervals.sort((a, b) => a.start - b.start || a.end - b.end);

  // 区間を 3 周分並べて走査し、開始位置が 2 周目に入る隙間（覆わない区間）だけを拾う。
  // 1 周目は、日付変更線をまたいで次の周回の先頭を覆う区間を先に反映させるためのものである。
  const first = intervals[0]!.start;
  let reach = first;
  let bestWidth = 0;
  let bestStart = 0;
  for (let turn = 0; turn < 3; turn += 1) {
    const offset = turn * LONGITUDE_PERIOD;
    for (const interval of intervals) {
      const start = interval.start + offset;
      if (
        start > reach &&
        reach >= first + LONGITUDE_PERIOD &&
        reach < first + 2 * LONGITUDE_PERIOD
      ) {
        const width = round(start - reach);
        const at = round(wrapLonDeg(reach));
        if (width > bestWidth || (width === bestWidth && width > 0 && at < bestStart)) {
          bestWidth = width;
          bestStart = at;
        }
      }
      if (interval.end + offset > reach) reach = interval.end + offset;
    }
  }
  if (bestWidth <= 0) return { ref: 0, wraps: true };
  return { ref: wrapLonDeg(bestStart + bestWidth / 2 + LONGITUDE_PERIOD / 2), wraps: false };
}

/**
 * 面の集まりを {@link commonLonFrame} の枠へ載せる。面ごとに {@link alignMultiPolygon} で
 * `frame.ref` へ揃える。一周する枠では、片ごとに ±360° の複製（{@link replicateAcrossSeam}）を同じ
 * 面の片として並べる。このとき穴も外周と同じだけ移動させる。
 * 戻り値は、枠の中でそのまま集合演算に渡せる面の配列であり、順序は入力と同じである。
 *
 * 載せた後は、演算のたびに整列し直さない。基準が 1 つであるため、和集合の結果は足す順序に
 * 依存しない。
 */
export function placeInLonFrame(
  areas: readonly (readonly (readonly (readonly WorldCoordinate[])[])[])[],
  frame: LonFrame,
): WorldCoordinate[][][][] {
  return areas.map((area) => {
    const aligned = alignMultiPolygon(area, frame.ref);
    return frame.wraps ? replicateAcrossSeam(aligned) : aligned;
  });
}
