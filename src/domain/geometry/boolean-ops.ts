// U06 の集合演算ラッパーであり、`polygon-clipping` に対する唯一の窓口である（spec §目的 / 注意点
// 「ラッパが唯一の窓口」）。上位のモジュールはここにある union / difference / intersection を必ず
// 使い、`polygon-clipping` を直接インポートしてはならない。ライブラリは手を入れた写しを使う
// （./polygon-clipping/polygon-clipping.js。理由は docs/技術方針.md §2.8）。
// `polygon-clipping` をインポートするモジュールはこのコードベース内でここだけであり、
// レイヤー方向のリントと上位のテストでこの制約を維持する。
//
// すべての演算は必須の防御パイプライン（R2）を通る。迂回経路はない。
// 1. すべての入力を共通の座標の格子へ量子化する（./quantize）。
// 2. 計算ライブラリを呼び出す。
// 3. 結果をドメインの不変条件で再検査する（./invariants）。
// 4. 違反があれば結果の代わりに、判別された拒否を返す。
//
// 教訓 5.1（集合演算は複数片を返す前提）に従い、結果は常に計算ライブラリが返した全片を保持する
// GeoMultiPolygon である。最初のポリゴンやリングだけを取り出すことはしない。
// 空の結果（差で消滅した場合や、重なりのない共通部分など）は正常な空のマルチポリゴンであり、
// 拒否ではない（教訓 5.18）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import {
  checkMultiPolygonInvariants,
  type InvariantViolation,
} from './invariants';
import polygonClipping from './polygon-clipping/polygon-clipping.js';
import {
  locatePointInMultiPolygon,
  POINT_LOCATION,
  ringHasZeroLengthEdge,
  ringIsCollinear,
  SEGMENT_RELATION,
  segmentsIntersect,
} from './predicates';
import { QUANTIZE_SCALE, quantizeMultiPolygon, toCell } from './quantize';
import { restoreCutBoundary } from './restore-cut-boundary';
import { ringLiesWithinRing } from './ring-relation';
import { isSliverPolygon } from './sliver';
import {
  EMPTY_MULTI_POLYGON,
  type GeoMultiPolygon,
  type GeoRing,
} from './types';

export const BOOLEAN_OP = {
  Union: 'union',
  Difference: 'difference',
  Intersection: 'intersection',
} as const;

export type BooleanOp = (typeof BOOLEAN_OP)[keyof typeof BOOLEAN_OP];

export const BOOLEAN_OP_STATUS = {
  Ok: 'ok',
  Rejected: 'rejected',
} as const;

/**
 * 集合演算の判別可能な結果型である（spec §実装方針「判別共用体」）。
 * 全片を保持するマルチポリゴン結果（`ok`、空の場合もある）か、防御層が検出した不変条件違反を持つ
 * `rejected` のいずれかになる。禁止条件の経路では例外を投げない。
 * 呼び出し側は型によって拒否を処理する（FR-32 / FR-25 / 教訓 5.26）。
 */
export type BooleanOpResult =
  | { readonly status: typeof BOOLEAN_OP_STATUS.Ok; readonly result: GeoMultiPolygon }
  | {
      readonly status: typeof BOOLEAN_OP_STATUS.Rejected;
      readonly op: BooleanOp;
      readonly violations: readonly InvariantViolation[];
    };

/** 演算が成功した場合に真を返す。`result` フィールドへ型を絞り込むために使う。 */
export function isOk(
  r: BooleanOpResult,
): r is { status: typeof BOOLEAN_OP_STATUS.Ok; result: GeoMultiPolygon } {
  return r.status === BOOLEAN_OP_STATUS.Ok;
}

// --- ライブラリアダプター（ライブラリのタプル形式が現れる唯一の場所） -------

type LibPair = [number, number];
type LibRing = LibPair[];
type LibPolygon = LibRing[];
type LibMultiPolygon = LibPolygon[];

function multiPolygonToLib(mp: readonly WorldCoordinate[][][]): LibMultiPolygon {
  return mp.map((poly) => poly.map((ring) => ring.map((c) => [c.lon, c.lat] as LibPair)));
}

function libRingToRing(ring: LibRing): WorldCoordinate[] {
  const out: WorldCoordinate[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const pair = ring[i];
    if (pair === undefined) continue;
    const coord = createCoordinate(pair[0], pair[1]);
    // `polygon-clipping` が返す末尾の重複する閉じ頂点（先頭と同じ座標）を取り除く。
    const first = out[0];
    const isClosingDup =
      i === ring.length - 1 &&
      first !== undefined &&
      first.lon === coord.lon &&
      first.lat === coord.lat;
    if (isClosingDup) continue;
    out.push(coord);
  }
  return out;
}

function libMultiPolygonToGeo(mp: LibMultiPolygon): GeoMultiPolygon {
  // 片落としを禁止し、すべての片とすべてのリングを変換する（教訓 5.1）。
  return mp.map((poly) => poly.map((ring) => libRingToRing(ring)));
}

// --- パイプライン -----------------------------------------------------------

interface LibBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** 外接矩形。頂点の無いリングがあれば undefined。 */
function boxOf(mp: LibMultiPolygon): LibBox | undefined {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const poly of mp) {
    for (const ring of poly) {
      if (ring.length === 0) return undefined;
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

/**
 * 外接矩形が離れているか判定する。計算ライブラリは同じ条件で空の共通部分を返すが、その前に全部の辺を
 * 並べるので、頂点の多い面では先に判定したほうが速い。頂点の無いリングがあれば、計算ライブラリに
 * 拒否させるために偽を返す。
 */
function boxesApart(a: LibMultiPolygon, b: LibMultiPolygon): boolean {
  const [p, q] = [boxOf(a), boxOf(b)];
  if (p === undefined || q === undefined) return false;
  return p.maxX < q.minX || q.maxX < p.minX || p.maxY < q.minY || q.maxY < p.minY;
}

/**
 * 計算ライブラリが終わらずに打ち切った、最近の面の組（B510）。頂点が相手の辺にほぼ乗る形では、ライブラリの走査が終わらず、
 * 見張り（./polygon-clipping/polygon-clipping.js）が例外を投げる。そこへ進むまでに、頂点の多い面では 0.1 秒ほどかかる。
 * 重なりの検出・削り・確かめは同じ組を何度も計算するので、2 回目からは計算せずに断る。
 *
 * 走査は和・差・共通部分のどれでも同じで（違うのは、走査の後で残す辺の選び方だけ）、入力だけで決まる。そのため、
 * 座標と並びが全部同じ組なら、演算の種類によらず同じ例外になる。ただし外接矩形が離れた組は、差だけが引く側を外して
 * 走査するので覚えない。引かれる側と引く側を入れ替えた組は、走査の順が変わりうるので別の組とみなす。
 */
const endlessPairs: (readonly [LibMultiPolygon, LibMultiPolygon])[] = [];
/** 覚える組の数。1 組の解決で、向きと原点を替えて試す組が入る数にする。 */
const ENDLESS_PAIRS = 8;

const sameLib = (a: LibMultiPolygon, b: LibMultiPolygon): boolean =>
  a.length === b.length && a.every((poly, p) =>
    poly.length === b[p]!.length && poly.every((ring, r) => {
      const other = b[p]![r]!;
      return ring.length === other.length && ring.every(([x, y], i) => x === other[i]![0] && y === other[i]![1]);
    }));

function runKernel(op: BooleanOp, subjectLib: LibMultiPolygon, clipLib: LibMultiPolygon): LibMultiPolygon {
  if (endlessPairs.some(([a, b]) => sameLib(a, subjectLib) && sameLib(b, clipLib))) {
    throw new Error('polygon-clipping does not finish on this pair');
  }
  try {
    return callKernel(op, subjectLib, clipLib);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Infinite loop') && !boxesApart(subjectLib, clipLib)) {
      endlessPairs.unshift([subjectLib, clipLib]);
      endlessPairs.length = Math.min(endlessPairs.length, ENDLESS_PAIRS);
    }
    throw error;
  }
}

function callKernel(
  op: BooleanOp,
  subjectLib: LibMultiPolygon,
  clipLib: LibMultiPolygon,
): LibMultiPolygon {
  if (op === BOOLEAN_OP.Intersection) {
    if (boxesApart(subjectLib, clipLib)) return [];
  } else if (clipLib.length === 0) {
    // 引数が 1 つでも結果は同じ。空の引数を渡すと、ライブラリの中で例外が 1 度起き、その分だけ遅い。
    return polygonClipping.union(subjectLib);
  }
  switch (op) {
    case BOOLEAN_OP.Union:
      return polygonClipping.union(subjectLib, clipLib);
    case BOOLEAN_OP.Difference:
      return polygonClipping.difference(subjectLib, clipLib);
    case BOOLEAN_OP.Intersection:
      return polygonClipping.intersection(subjectLib, clipLib);
    default: {
      // 通常経路に assertNever の例外経路を持ち込まずに網羅性を確保する。
      // 未知の演算はプログラミングエラーである。
      const never: never = op;
      throw new Error(`Unknown boolean op: ${String(never)}`);
    }
  }
}

/**
 * 1 つの集合演算を完全な防御パイプラインに通して実行する。内部関数であり、下の 3 つの名前付き
 * エクスポートが公開窓口である。量子化は無条件に行われ、計算ライブラリへ直接至る経路はない（受け
 * 入れ条件 2: 量子化を迂回する経路が存在しない）。
 */
function runBooleanOp(
  op: BooleanOp,
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  keepCutBoundary = false,
  clipBoundaryPoints?: readonly WorldCoordinate[],
  allowCollapsedTrimTriangle = false,
): BooleanOpResult {
  // 入力の量子化、計算ライブラリの呼び出し、出力の変換を含むパイプライン全体を、
  // 1 つの R2 の try/catch の中で実行する。入力の量子化をその外で実行してはならない。
  // `quantizeCoordinate` は各座標を `createCoordinate` で生成し直すため、不正なスカラー値（たとえば
  // 永続化スキーマの `.finite()` を通過した破損データの lon = 1e302）に対して有限性と大きさの検査が
  // 例外を投げる。その例外がここから外へ漏れると、「例外を投げず常に判別された拒否を返す」という R2
  // の契約が壊れる。そのため、他のつぶれた入力や不正な入力と同じく捕捉して拒否へ変換する（病的
  // 入力の落とし穴 / 教訓 5.26）。
  return runKernelAndConvert(op, () => {
    // 1. 量子化（R2 防御の前半）。受け入れ条件 2 のとおり、量子化を迂回して計算ライブラリへ至る
    //    経路は存在しない。
    const qSubject = quantizeMultiPolygon(subject);
    const qClip = quantizeMultiPolygon(clip);

    // 計算ライブラリは空のリング配列を持つポリゴンを拒否する。
    // subject が空なら、和は clip、差と共通部分は空と結果が決まるため、計算ライブラリに渡さずに
    // 処理を打ち切る。
    const subjectLib = multiPolygonToLib(qSubject).filter(
      (poly) => poly.length > 0 && poly[0]!.length > 0,
    );
    const clipLib = multiPolygonToLib(qClip).filter(
      (poly) => poly.length > 0 && poly[0]!.length > 0,
    );

    if (subjectLib.length === 0) {
      // subject が空の場合、和は clip に等しく、差と共通部分は空になる。
      if (op === BOOLEAN_OP.Union) {
        // 正規化の呼び出し（normalizeUnion）とライブラリ形式からドメイン形式への変換は、
        // どちらもつぶれた入力や不正な入力で例外を投げうる。
        // 計算ライブラリ自体が一部のつぶれたリング配列で例外を投げることがあり、
        // 変換処理は計算ライブラリが非有限の頂点を返した場合に `createCoordinate` の有限性検査で
        // RangeError を投げる。
        return libMultiPolygonToGeo(normalizeUnion(clipLib));
      }
      return EMPTY_MULTI_POLYGON;
    }

    // 2. 計算ライブラリの実行、および 3/4 の変換。つぶれた入力で計算ライブラリが例外を投げる
    //    場合がある。また、計算ライブラリが非有限の頂点を返した場合、ドメイン形式への変換が
    //    RangeError を投げる場合がある。
    const raw = libMultiPolygonToGeo(runKernel(op, subjectLib, clipLib));
    if (keepCutBoundary) return restoreCutBoundary(raw, qSubject, qClip);
    if (clipBoundaryPoints !== undefined && clipBoundaryPoints.length > 0) {
      // 引く側の境界の元頂点のうち、呼び出し側が共有を許可したものだけを戻す。
      // 連続した経度へ移した複製も、座標の格子上で 360° を法とする同じキーで照合する。
      const turn = 360 * QUANTIZE_SCALE;
      const key = (p: WorldCoordinate): string =>
        `${String(((toCell(p.lon) % turn) + turn) % turn)},${String(toCell(p.lat))}`;
      const allowed = new Set(clipBoundaryPoints.map(key));
      return restoreCutBoundary(raw, qClip, qSubject, (p) => allowed.has(key(p)));
    }
    return raw;
  }, allowCollapsedTrimTriangle);
}

/**
 * 計算ライブラリの呼び出しと結果の変換を行う処理を R2 の try/catch の中で実行し、最終化する。
 *
 * `polygon-clipping` の呼び出しと、そのタプル出力をドメインの `GeoMultiPolygon` へ戻す変換の
 * 全体が、1 つの try/catch の中で実行される。計算ライブラリはつぶれた入力（空の穴リストを持つ
 * 外周など）で例外を投げることがある。また、つぶれた幾何に対して計算ライブラリが NaN や ±Infinity
 * の頂点を返すと、変換時に `createCoordinate` の有限性検査が `RangeError` を投げる。
 * どちらの例外も判別された拒否へ変換し、防御層から呼び出し側へ例外を伝播させない。
 */
function runKernelAndConvert(
  op: BooleanOp,
  produce: () => GeoMultiPolygon,
  allowCollapsedTrimTriangle = false,
): BooleanOpResult {
  let geo: GeoMultiPolygon;
  try {
    geo = produce();
  } catch {
    // 計算ライブラリの例外や、非有限の頂点による `createCoordinate` の有限性検査の例外は拒否として
    // 扱う。空の成功として扱ったり、例外を外へ漏らしたりしてはならない。防御層は必ずこれを
    // 表面化させる（R2）。
    return {
      status: BOOLEAN_OP_STATUS.Rejected,
      op,
      violations: [],
    };
  }
  return finalizeOk(op, geo, allowCollapsedTrimTriangle);
}

/**
 * subject が空である和集合の分岐で、単一のマルチポリゴン（clip）を計算ライブラリに通して正規
 * 化する。1 引数の `union(clip)` は計算ライブラリのべき等な正規化経路である。
 * 同じポリゴンを 2 回渡す `union(clip, clip)` は動作上の利点がなく、走査線のイベント数とメモリ
 * 消費を増やすだけであるため、1 引数で呼び出す（Codex perf指摘）。
 * 空の clip では計算ライブラリを呼ぶ必要はない。
 */
function normalizeUnion(clip: LibMultiPolygon): LibMultiPolygon {
  if (clip.length === 0) return [];
  return polygonClipping.union(clip);
}

/**
 * 計算ライブラリの結果から、座標の格子上で一直線になるリングを取り除く（B409）。
 * このようなリングは面積を持たない。たとえば、入力にもともと面積のない片が含まれている場合や、
 * 計算ライブラリの出力を再量子化して格子間隔より細い断片が一直線につぶれた場合に生じる。
 * 残したままにすると、面積のない片や穴が確定済みの形状に混入する。
 *
 * 拒否ではなく除去を行うのは、この出口が中間計算、面積の検算、重なり検出、および下位領域から上位
 * 領域の形状を組み立てる処理にも使われるためである。面積のないリングが 1 つ出ただけで演算全体を
 * 拒否すると、実質的には正しい結果を持つ操作まで拒否されることになる。
 * 実際に、親の形状を組み立てられずに無関係な所属変更が止まったり、共通部分が「重なりなし」と
 * 解釈されて実際の重なりが見逃されたりした。一直線上のリングは領土ではないため、
 * 除去しても面積は変わらず上記の各判断も変わらない一方、確定済みの結果に面積のない片や穴が
 * 残ることは防げる。
 *
 * 別の不具合を隠さないように、除去の条件は厳密に限定する。
 * - 頂点が 3 個未満のリングや長さ 0 の辺を持つリングは残し、不変条件検査で TooFewVertices または
 *   ZeroLengthEdge として報告させる。
 * - 外周が一直線上の片は、すべての穴も面積を持たない場合に限って片ごと除去する。
 *   つぶれた外周の中に面積のある穴がある場合は壊れた片として残し、検査で拒否させる。
 * - 一直線上の穴は、その外周の内部にある場合（ringLiesWithinRing）に限って除去する。
 *   外周の外にある不正な穴は残し、除去で隠さずに検査で拒否させる。
 */
function dropCollinearRings(mp: GeoMultiPolygon): GeoMultiPolygon {
  const out: GeoMultiPolygon[number][] = [];
  for (const poly of mp) {
    const outer = poly[0];
    if (outer === undefined) {
      out.push(poly); // MissingOuterRing は不変条件検査で報告させる。
      continue;
    }
    if (isDroppableCollinearRing(outer)) {
      if (poly.slice(1).every(isDroppableCollinearRing)) continue; // 面積のない片を除去する。
      out.push(poly);
      continue;
    }
    out.push(
      poly.filter(
        (ring, index) =>
          index === 0 || !isDroppableCollinearRing(ring) || !ringLiesWithinRing(outer, ring),
      ),
    );
  }
  return out;
}

/**
 * 出口で除去してよいリングかどうかを返す。座標の格子上で一直線にあり、かつ報告すべき他の欠陥を
 * 持たないものに限る。
 */
function isDroppableCollinearRing(ring: GeoRing): boolean {
  return ring.length >= 3 && !ringHasZeroLengthEdge(ring) && ringIsCollinear(ring);
}

/**
 * 座標の格子 1 つ分以下の折り返し（突起）の先端を、すべてのリングから除去する（B408）。
 * 削る側の辺が優先する側の辺にほぼ重なると、計算ライブラリの結果はその辺に沿って出たあと、
 * 格子間隔の半分ほどの幅で戻ってくることがある。このような折り返しは実質的な面積を持たず、
 * 不変条件検査（隣り合う辺がちょうど一直線上で重なる場合のみ検出する）にも確定時の検査にも
 * 現れないが、後でそこを横切る分断線が入ると実際の自己交差になる。
 * 出口で先端を除去すると面積は最大でも「重なる長さ × 格子間隔 ÷ 2」だけ変わるが、
 * これは呼び出し側の面積検算がすでに許容している丸め誤差の範囲に収まる。
 * 集合演算を通る削減処理（競合解決・合体（結合）・開始年の変更）はすべて対象になる。
 * 集合演算を通らない折り返し（頂点のドラッグ）は対象外である。
 *
 * 両隣の頂点 p・q を持つ頂点 v が除去可能な先端になるのは、次の条件をすべて満たす場合である。
 * 両隣が v の同じ側にあること（dot(p−v, q−v) > 0。一直線を通過するだけの頂点は dot < 0 で残るため、
 * cutWithBoundary が戻した境界の頂点は保持される）。2 辺がほぼ同じ向きであること（v における角の
 * sin が 0.01 以下。折り返しは自分の線に沿って戻るが、共有頂点から座標の格子 1 つ分だけ内側に置いた
 * 点のような実際の角ははるかに鋭く曲がるため残す必要がある。下の幅判定だけでは区別できない。
 * v から座標の格子 1 つ分以内の点は、v を通るどの直線からも格子間隔以内にあるためである）。
 * 短い辺が長い辺の直線から座標の格子 1 つ分以内にあり、その遠い端が長い辺の範囲へ射影されること。
 * 重なりが 100 格子分ほどの折り返しはこの上限より曲がって残ることがあるが、
 * 実際の角を誤って除去する危険と比べれば、面積への影響も後の分断線での危険も無視できるほど短い。
 * 頂点が 3 個のリングには触れない。先端を除去すると 2 頂点になり、格子間隔以下の断片のために演算
 * 全体を拒否することになり、上記の「除去し、拒否しない」方針に反するためである。
 *
 * ただし、除去によって境界が格子間隔以下ずれると、細長いリングで向きが反転したり、
 * 解決相手ではない面との新しい重なりが生じたりして、競合解決が収束しない形状があった（先読み審査の
 * 範囲4・止める指摘2、材料C・E）。そのため、次の条件をすべて満たす場合に限って除去する。
 * - （ア）土地の増減の向きが演算に合致すること。和では土地が増える向き、差と共通部分では土地が減る
 *   向きとする。除去後のリングの向き（符号付き面積の符号）が変わる場合や 0 になる場合も除去しない。
 * - （イ）先端と両隣が作る三角形の内部および辺上に、同じリングの他の頂点がないこと。
 * - （ウ）新しくできる辺が、隣り合わない辺と交差しない、かつ重ならないこと（除去後のリングが検査を
 *   通ることの局所判定）。
 * - （エ）除去後のリングの平均幅（面積 × 2 ÷ 最長辺）が格子間隔より大きいこと。
 *   片全体が格子間隔以下の幅のリングでは、先端だけを削らない。
 *
 * 条件を満たさない先端はそのまま残す。出口の検査に落ちた場合は除去前の結果で再検査し、
 * 通ればそちらを返す（finalizeOk）。そのため、この処理によって本来通っていた演算が拒否へ
 * 変わることはない。
 *
 * 探索には候補の待ち行列を使う（同・軽い指摘3）。先端を除去したら両隣と、条件で見送った候補だけを
 * 待ち行列へ戻す。1 つ除去するたびに先頭から探し直すと、折り返しの数に比例して遅くなるためである。
 */
function dropSubGridFoldBacks(op: BooleanOp, mp: GeoMultiPolygon): GeoMultiPolygon {
  return mp.map((poly) =>
    poly.map((ring, index) => dropFoldBacksFromRing(op, ring, index === 0)),
  );
}

interface FoldNode {
  readonly coord: WorldCoordinate;
  /** 座標の格子上の整数座標。 */
  readonly x: number;
  readonly y: number;
  prev: number;
  next: number;
  alive: boolean;
}

function dropFoldBacksFromRing(op: BooleanOp, ring: GeoRing, isOuter: boolean): GeoRing {
  if (ring.length <= 3) return ring;
  const nodes: FoldNode[] = ring.map((coord, i) => ({
    coord,
    x: toCell(coord.lon),
    y: toCell(coord.lat),
    prev: (i + ring.length - 1) % ring.length,
    next: (i + 1) % ring.length,
    alive: true,
  }));
  // 符号付き面積 × 2（格子の面積単位）。除去するたびに先端と両隣が作る三角形の分だけ更新する。
  let area2 = 0n;
  for (const node of nodes) {
    const next = nodes[node.next]!;
    area2 += BigInt(node.x) * BigInt(next.y) - BigInt(next.x) * BigInt(node.y);
  }
  let count = nodes.length;
  const queue: number[] = nodes.map((_, i) => i);
  const queued = new Set(queue);
  // 見送った候補と、その先端・両隣が作る三角形の外接矩形。
  // 除去で変化した辺がその外接矩形に掛かる候補だけを待ち行列へ戻す。
  // すべて戻すと、見送りと除去が多いリングで計算量が急増する。
  const withheld = new Map<number, { minX: number; maxX: number; minY: number; maxY: number }>();
  let dropsSinceWithheldRetry = 0;
  const enqueue = (i: number): void => {
    if (nodes[i]!.alive && !queued.has(i)) {
      queue.push(i);
      queued.add(i);
    }
  };
  while (queue.length > 0) {
    const i = queue.pop()!;
    queued.delete(i);
    const v = nodes[i]!;
    if (!v.alive || count <= 3) continue;
    const p = nodes[v.prev]!;
    const q = nodes[v.next]!;
    if (!isSubGridFoldTip(p, v, q)) continue;
    // 同じ経路を往復する形（両隣が同じ座標）では、重複する頂点もあわせて除去する。
    const dropDuplicate = p.x === q.x && p.y === q.y;
    const dropCount = dropDuplicate ? 2 : 1;
    if (count - dropCount < 3 || !foldTipDropIsSafe(op, isOuter, nodes, v, p, q, area2)) {
      withheld.set(i, {
        minX: Math.min(p.x, v.x, q.x),
        maxX: Math.max(p.x, v.x, q.x),
        minY: Math.min(p.y, v.y, q.y),
        maxY: Math.max(p.y, v.y, q.y),
      });
      continue;
    }
    // 頂点を除去する。符号付き面積 × 2 の変化量は cross(p−v, q−v) であり、重複頂点の除去分は 0
    // である。
    area2 +=
      BigInt(p.x - v.x) * BigInt(q.y - v.y) - BigInt(p.y - v.y) * BigInt(q.x - v.x);
    v.alive = false;
    count -= 1;
    if (dropDuplicate) {
      q.alive = false;
      count -= 1;
      p.next = q.next;
      nodes[q.next]!.prev = v.prev;
    } else {
      p.next = v.next;
      q.prev = v.prev;
    }
    withheld.delete(i);
    enqueue(v.prev);
    enqueue(dropDuplicate ? q.next : v.next);
    // 見送った候補は、変化した辺（p と新しい隣の間）がその候補の三角形の外接矩形に掛かる場合のみ
    // 待ち行列へ戻す。平均幅（エ）のようにリング全体で決まる条件の変化は、除去が 64 回たまるごとに
    // 全候補を戻して再確認する。
    dropsSinceWithheldRetry += 1;
    const end = nodes[dropDuplicate ? q.next : v.next]!;
    const changed = {
      minX: Math.min(p.x, end.x, v.x),
      maxX: Math.max(p.x, end.x, v.x),
      minY: Math.min(p.y, end.y, v.y),
      maxY: Math.max(p.y, end.y, v.y),
    };
    for (const [w, ear] of withheld) {
      if (
        dropsSinceWithheldRetry >= 64 ||
        (ear.minX <= changed.maxX && changed.minX <= ear.maxX &&
          ear.minY <= changed.maxY && changed.minY <= ear.maxY)
      ) {
        enqueue(w);
        withheld.delete(w);
      }
    }
    if (dropsSinceWithheldRetry >= 64) dropsSinceWithheldRetry = 0;
  }
  if (count === nodes.length) return ring;
  return nodes.filter((node) => node.alive).map((node) => node.coord);
}

/** 上記の（ア）〜（エ）を判定する。除去してよい場合にのみ真を返す。 */
function foldTipDropIsSafe(
  op: BooleanOp,
  isOuter: boolean,
  nodes: readonly FoldNode[],
  v: FoldNode,
  p: FoldNode,
  q: FoldNode,
  area2: bigint,
): boolean {
  const dropDuplicate = p.x === q.x && p.y === q.y;
  const end = dropDuplicate ? nodes[q.next]! : q;
  // 新しくできる辺の長さが 0 になる場合は除去しない。
  if (p.x === end.x && p.y === end.y) return false;
  // （ア）土地の増減の向きとリングの向きが変わらないこと。
  // 面積の変化が 0 の形（同じ経路を往復する形や一直線上の折り返し）は面積が変わらず
  // 三角形もつぶれているため、（ア）（イ）（エ）は検査せず、下の（ウ）だけを検査する。
  // 除去しないと隣り合う辺が一直線上に重なったまま残り、出口の検査で演算全体が拒否される。
  const delta =
    BigInt(p.x - v.x) * BigInt(q.y - v.y) - BigInt(p.y - v.y) * BigInt(q.x - v.x);
  if (area2 === 0n) return false;
  if (delta !== 0n) {
    const after = area2 + delta;
    if (after === 0n || (after > 0n) !== (area2 > 0n)) return false;
    const landSign =
      (isOuter ? 1 : -1) * (area2 > 0n ? 1 : -1) * (delta > 0n ? 1 : -1);
    if (landSign !== (op === BOOLEAN_OP.Union ? 1 : -1)) return false;
    // （エ）除去後のリングの平均幅が格子間隔以下なら除去しない。
    let longest = 0;
    for (const node of nodes) {
      if (!node.alive || node === v || (dropDuplicate && node === q)) continue;
      const next = node === p ? end : nodes[node.next]!;
      longest = Math.max(longest, Math.hypot(next.x - node.x, next.y - node.y));
    }
    if (Math.abs(Number(after)) <= longest) return false;
    // （イ）先端と両隣が作る三角形の内部および辺上に、同じリングの他の頂点がないこと。
    const minX = Math.min(p.x, v.x, q.x);
    const maxX = Math.max(p.x, v.x, q.x);
    const minY = Math.min(p.y, v.y, q.y);
    const maxY = Math.max(p.y, v.y, q.y);
    const orient = (a: FoldNode, b: FoldNode, r: FoldNode): bigint =>
      BigInt(b.x - a.x) * BigInt(r.y - a.y) - BigInt(b.y - a.y) * BigInt(r.x - a.x);
    for (const node of nodes) {
      if (!node.alive || node === v || node === p || node === q) continue;
      if (node.x < minX || node.x > maxX || node.y < minY || node.y > maxY) continue;
      const o1 = orient(p, v, node);
      const o2 = orient(v, q, node);
      const o3 = orient(q, p, node);
      if ((o1 >= 0n && o2 >= 0n && o3 >= 0n) || (o1 <= 0n && o2 <= 0n && o3 <= 0n)) {
        return false;
      }
    }
  }
  // （ウ）新しくできる辺が、隣り合わない辺と交差しない、かつ重ならないこと。
  for (const node of nodes) {
    if (!node.alive || node === v || (dropDuplicate && node === q)) continue;
    const next = nodes[node.next]!;
    if (!next.alive || node === p || next === p || node === end || next === end) continue;
    // 外接矩形で先に候補を絞る。
    if (
      Math.max(Math.min(p.x, end.x), Math.min(node.x, next.x)) >
        Math.min(Math.max(p.x, end.x), Math.max(node.x, next.x)) ||
      Math.max(Math.min(p.y, end.y), Math.min(node.y, next.y)) >
        Math.min(Math.max(p.y, end.y), Math.max(node.y, next.y))
    ) {
      continue;
    }
    const relation = segmentsIntersect(p.coord, end.coord, node.coord, next.coord).relation;
    if (relation === SEGMENT_RELATION.Proper || relation === SEGMENT_RELATION.Collinear) {
      return false;
    }
  }
  return true;
}

function isSubGridFoldTip(p: FoldNode, v: FoldNode, q: FoldNode): boolean {
  // 座標の格子上の整数座標である。差は最大で約 7.2e9 格子分に達し、外積が倍精度浮動小数点で正確に
  // 表せる範囲を超える。そのため境界付近は BigInt で判定し、明らかな場合は浮動小数点の事前
  // 判定だけで決める。
  const px = p.x - v.x;
  const py = p.y - v.y;
  const qx = q.x - v.x;
  const qy = q.y - v.y;
  if (px * qx + py * qy <= 0) return false; // 両隣が反対側にあるため通過点である。
  // 角ではなく、ほぼ同じ向きであることを確認する（上記参照）。
  // 比だけが問題であり、境界付近でのどちらの判定も格子間隔以下の断片を残すか除去するかの
  // 違いにとどまるため、浮動小数点計算で問題ない。
  const sinAngle =
    Math.abs(px * qy - py * qx) / (Math.hypot(px, py) * Math.hypot(qx, qy));
  if (!(sinAngle <= 0.01)) return false;
  // 短い辺の遠い端が長い辺の直線から座標の格子 1 つ分以内にあり、その辺の範囲へ射影されるかを
  // 判定する。両方の向きを試す。2 辺の長さがほぼ等しい場合を除き、範囲内に射影されるのは
  // 片方だけである。
  return (
    endWithinOneCellOfEdge(px, py, qx, qy) || endWithinOneCellOfEdge(qx, qy, px, py)
  );
}

/** 辺 (ex, ey) の端点が、辺 (ax, ay) の範囲上でその直線から座標の格子 1 つ分以内にあるかを返す。 */
function endWithinOneCellOfEdge(ax: number, ay: number, ex: number, ey: number): boolean {
  const along = ax * ex + ay * ey; // 辺への端点の射影 × |edge|。
  const edgeLenSq = ax * ax + ay * ay;
  if (along <= 0 || along > edgeLenSq) return false;
  const cross = ax * ey - ay * ex; // 垂線の長さ × |edge|（格子単位）。
  // |cross| <= |edge| と「距離 <= 座標の格子 1 つ分」は同値である。
  // 境界から離れた範囲は浮動小数点で十分な精度があるが、境界付近では BigInt で再計算する。
  const ratio = Math.abs(cross) / Math.sqrt(edgeLenSq);
  if (ratio < 0.5) return true;
  if (ratio > 2) return false;
  const bCross = BigInt(ax) * BigInt(ey) - BigInt(ay) * BigInt(ex);
  return bCross * bCross <= BigInt(ax) * BigInt(ax) + BigInt(ay) * BigInt(ay);
}

/**
 * 3 + 4: 計算ライブラリの出力を共通の座標の格子へ再量子化し、格子間隔以下の折り返しと面積のない一直
 * 線上のリングを除去したうえで不変条件を再検査し、成功または拒否を返す。
 *
 * 再量子化（Codex指摘）は単一の真実源の欠陥をふさぐ。計算ライブラリは格子外の座標（たとえば斜めの
 * 交点 0.8888888…）を返すことがある。再量子化しないと保存される形状が格子から外れ、
 * 後の演算（`union(result, EMPTY)` ですら）で共有頂点の一致判定や結果が演算履歴の順序に依存して
 * 変わってしまう。出力を格子へ戻すことで、パイプラインは格子上でべき等になる。
 * 再量子化後に頂点数が 3 未満へつぶれたリングは実際の不正形状であり、黙って除去せず不変条件検査で
 * 拒否（TooFewVertices）として表面化させる。例外は、`allowCollapsedTrimTriangle` を真にした差での
 * 限定した救済だけである。
 */
function finalizeOk(op: BooleanOp, raw: GeoMultiPolygon, allowCollapsedTrimTriangle = false): BooleanOpResult {
  const quantized = quantizeMultiPolygon(raw);
  const result: GeoMultiPolygon = dropCollinearRings(dropSubGridFoldBacks(op, quantized));
  const violations = checkMultiPolygonInvariants(result);
  if (violations.length > 0) {
    // 折り返し除去が本来成功していた演算を拒否へ変えないための安全策である（先読み審査の範囲4・
    // 止める指摘2）。除去前の結果が検査を通るならそちらを返す。
    const before = dropCollinearRings(quantized);
    if (checkMultiPolygonInvariants(before).length === 0) {
      return { status: BOOLEAN_OP_STATUS.Ok, result: before };
    }
    // B463: 差分と面積を照合する削減処理の入口だけに限定した救済である。
    // もとは 3 頂点で、丸めによって 2 頂点が一致し 2 頂点になった独立片だけを候補にする。
    // 格子上に実在する既存の三角形、穴、自己交差、複数片の重なり、全片消失は救済しない。
    if (allowCollapsedTrimTriangle && op === BOOLEAN_OP.Difference) {
      const candidate = removeOneCollapsedTrimTriangle(raw, quantized);
      if (candidate !== undefined) return { status: BOOLEAN_OP_STATUS.Ok, result: candidate };
    }
    return { status: BOOLEAN_OP_STATUS.Rejected, op, violations };
  }
  return { status: BOOLEAN_OP_STATUS.Ok, result };
}

/**
 * 生の 3 頂点のうち 2 頂点が同じ格子点へ丸まった独立片だけを除去候補にする（B463）。
 * 短い辺と倍面積の 2 条件は、2 頂点が同じ格子点へ丸まれば面積の式から自動的に成り立つため
 * 絞り込みにはなっていない。実際に効いているのは、丸め後の頂点数（2 頂点になった独立片がちょうど 1
 * つ）、残りの形状の検査、呼び出し側での差分全体の面積検算の 3 つである。
 */
function removeOneCollapsedTrimTriangle(
  raw: GeoMultiPolygon,
  quantized: GeoMultiPolygon,
): GeoMultiPolygon | undefined {
  const collapsed = quantized.map((poly, index) => ({ poly, index })).filter(({ poly, index }) =>
    poly.length === 1 && poly[0]!.length === 2 &&
    raw[index]?.length === 1 && raw[index]![0]!.length === 3,
  );
  if (collapsed.length !== 1 || quantized.length < 2) return undefined;
  const { index } = collapsed[0]!;
  const r = raw[index]![0]!;
  const pair = r.flatMap((p, i) => r.slice(i + 1).map(q => [p,q] as const)).find(([p,q]) =>
    toCell(p.lon) === toCell(q.lon) && toCell(p.lat) === toCell(q.lat),
  );
  if (pair === undefined) return undefined;
  const [a,b] = pair;
  const c = r.find(p => p !== a && p !== b)!;
  const short = Math.hypot(b.lon-a.lon,b.lat-a.lat);
  const long = Math.hypot(c.lon-a.lon,c.lat-a.lat);
  const area2 = Math.abs((b.lon-a.lon)*(c.lat-a.lat)-(b.lat-a.lat)*(c.lon-a.lon));
  if (!(short > 0 && short <= Math.SQRT2 / QUANTIZE_SCALE && area2 > 0 &&
    area2 <= Math.SQRT2 / QUANTIZE_SCALE * long)) return undefined;
  const remaining = dropCollinearRings(dropSubGridFoldBacks(
    BOOLEAN_OP.Difference, quantized.filter((_, i) => i !== index),
  ));
  return remaining.length > 0 && checkMultiPolygonInvariants(remaining).length === 0
    ? remaining : undefined;
}

// --- 公開窓口 ---------------------------------------------------------------

/** 和集合（A ∪ B）を求める。すべての片を返す（教訓 5.1）。 */
export function union(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Union, a, b);
}

/** 差集合（A \ B）を求める。複数片に分かれることがあり、すべての片を返す。 */
export function difference(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b);
}

/** 面積の検算を必ず行う削減処理専用。通常の difference がつぶれた形状で拒否した後だけ呼び出す。 */
export function differenceWithCollapsedTrimTriangle(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b, false, undefined, true);
}

/** 削減で生じる境界に、引く側の元の一直線上の頂点を未丸めの交点をもとに照合して戻す（B311）。 */
export function differenceWithClipBoundary(
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
  allowed: readonly WorldCoordinate[],
): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Difference, a, b, false, allowed);
}

/** 共通部分（A ∩ B）を求める。互いに離れた複数片になることがあり、すべての片を返す。 */
export function intersection(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return runBooleanOp(BOOLEAN_OP.Intersection, a, b);
}

/**
 * {@link settle} における再構成の上限回数。乱数テストではほぼすべてが 3 回以内に収まる。
 * 共通部分で上限の半分まで再構成しても収まらない場合にのみ、全体が格子間隔より細い片を除去する
 * （{@link dropThinPieces}）。上限の 4 分の 3 まで再構成しても収まらない場合は、
 * 最も小さい片も除去する（{@link dropSmallestPiece}）。
 */
const SETTLE_LIMIT = 16;

/**
 * {@link intersection} が拒否する形状であっても共通部分（A ∩ B）を求める。
 * 重なり検出のように「共通部分があるか・どこか」を必ず返す必要がある呼び出し側が使う（B457）。
 * `intersection` が成功した形状では、その結果をそのまま返す。
 *
 * `intersection` が拒否するのは共通部分がないからではなく、交点を座標の格子へ丸めた後の形状が検査に
 * 落ちるためである。
 * - 大きな共通部分の横に出た格子間隔以下の細い片が、丸めで 2 頂点につぶれる（面積がないため
 *   除去する）。
 * - 細く尖った先端で、丸めた辺どうしが交差する（丸めた形状を再び計算ライブラリへ通し、
 *   交差しないリングに組み直す。その前に辺を近くの頂点へ通す。{@link bendThroughNearVertices}）。
 * - 計算ライブラリが、桁の大きい度単位の座標でほぼ同じ位置を通る辺を追えずに例外を投げる（重なる
 *   範囲付近を原点にした格子上の整数で計算する。差と積の丸め誤差が小さくなり、同じ形状が解ける。
 *   それでも例外が出たら原点を変更する）。
 *
 * `intersection` より境界が動くのは、再構成時に格子間隔の半分以内の頂点へ辺を寄せる分と、
 * 収束しない形状で片を除去する分だけである。除去対象は、全体が格子間隔より細い片と、
 * それでも収まらないときの小さい片に限られる。大きな共通部分が残っているのに「ない」と
 * 答えることはない。
 *
 * 再構成は丸めた辺の交点に新しい頂点を作る。面を作成する演算（分割・穴あけ）で使うと、
 * 対になる差分側にない頂点ができてしまうため、`intersection` の出口には組み込まない。
 */
export function settledIntersection(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  const direct = intersection(a, b);
  return isOk(direct) ? direct : settle(BOOLEAN_OP.Intersection, a, b);
}

/**
 * 差集合（A − B）を座標の格子上の整数で計算し直す。{@link difference} が拒否した場合か、結果が
 * 面積の検算に合わない場合に、重なりを削る演算だけが使う。{@link settledIntersection} が見つけた
 * 重なりは、同じ丸め誤差で差も失敗しやすい。計算ライブラリは拒否せずに「何も引かない」結果を
 * 返すこともある（B457）。呼び出し側は結果の面積を必ず検算する。
 */
export function settledDifference(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  return settle(BOOLEAN_OP.Difference, a, b);
}

/**
 * {@link union} が拒否する形状であっても和集合（A ∪ B）を求める。下位領域を合わせて上位領域の形状を作る演算だけが
 * 使う（B641）。`union` が成功した形状では、その結果をそのまま返す。
 *
 * 片方の角がもう片方の斜めの辺に触れる所では、辺を途中で分けた計算の誤差で、2 つの面がその角でつながった
 * 1 本のリングになり、同じ頂点を 2 度通るために拒否される。座標の格子上の整数で計算し直すと、角で触れる別々の片になる。
 *
 * 入力の面がもともと不変条件を満たさないときは、拒否のまま返す。壊れた形状を直した和で隠さない。
 * 結果の面積が、2 つの面積の和から共通部分を引いた値と合わないときも拒否する。
 */
export function settledUnion(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  const direct = union(a, b);
  if (isOk(direct)) return direct;
  let operands: readonly GeoMultiPolygon[];
  try {
    operands = [a, b].map(quantizeMultiPolygon);
  } catch {
    return direct; // 非数の座標またはオーバーフロー。
  }
  if (operands.some((mp) => checkMultiPolygonInvariants(mp).length > 0)) return direct;
  // 度単位のままの共通部分は試さない。`union` が拒否した形状では、同じ走査が例外になることがある。
  const common = settle(BOOLEAN_OP.Intersection, a, b);
  if (!isOk(common)) return direct;
  const parts = operands.flat();
  const before = landAndPerimeter(parts);
  const expected = before.land - landAndPerimeter(common.result).land;
  // 頂点を 1 格子動かしても、面積の変化は「周の長さ × 格子間隔」を超えない。
  const accepts = (result: GeoMultiPolygon): boolean =>
    Math.abs(expected - landAndPerimeter(result).land) <= before.perimeter / QUANTIZE_SCALE && coversVertices(result, parts);
  // 幅が格子間隔の半分に満たない針は、辺を近くの頂点へ寄せるとつぶれて消える。消えたら、寄せずに組み直す。
  for (const rejoin of [bendThroughNearVertices, (rounded: LibMultiPolygon) => rounded]) {
    const settled = settle(BOOLEAN_OP.Union, a, b, { accepts, rejoin });
    if (isOk(settled)) return settled;
  }
  return direct;
}

/**
 * `area` が、`parts` のすべての頂点を内部か境界の近く（座標の格子 2 つ分以内）に含むか。組み直した和と
 * 共通部分は、計算ライブラリの同じ誤りで同じ片をそろって見落とすことがあり、面積の比較だけでは気付けない。
 */
function coversVertices(area: GeoMultiPolygon, parts: GeoMultiPolygon): boolean {
  const key = (p: WorldCoordinate): string => `${String(toCell(p.lon))},${String(toCell(p.lat))}`;
  const kept = new Set(area.flat(2).map(key));
  const nearBoundary = (p: WorldCoordinate): boolean =>
    area.some((poly) => poly.some((ring) => ring.some((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const [dx, dy, x, y] = [b.lon - a.lon, b.lat - a.lat, p.lon - a.lon, p.lat - a.lat];
      const at = Math.min(1, Math.max(0, (x * dx + y * dy) / (dx * dx + dy * dy)));
      return Math.hypot(x - at * dx, y - at * dy) <= 2 / QUANTIZE_SCALE;
    })));
  return parts.flat(2).every((p) =>
    kept.has(key(p)) || locatePointInMultiPolygon(p, area) !== POINT_LOCATION.Outside || nearBoundary(p));
}

/** 面の土地の面積（外周から穴を引く。度の 2 乗）と、リングの長さの合計（度）。片どうしの重なりは重ねて数える。 */
function landAndPerimeter(mp: GeoMultiPolygon): { readonly land: number; readonly perimeter: number } {
  let land = 0;
  let perimeter = 0;
  for (const poly of mp) {
    poly.forEach((ring, index) => {
      land += (Math.abs(planarRingSignedAreaX2(ring)) / 2) * (index === 0 ? 1 : -1);
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length]!;
        perimeter += Math.hypot(q.lon - p.lon, q.lat - p.lat);
      });
    });
  }
  return { land, perimeter };
}

/** {@link settle} の組み直し方。 */
interface Rebuild {
  /**
   * 検査を通った形状を結果として採用してよいか判定する。面に 1 点だけでつながった針は、折り返しとして
   * 除去しても検査を通るが、針の土地が消える。そのような形状を不採用にすると、除去する前の形状から組み直し、
   * 針は別の片になる。
   */
  readonly accepts: (result: GeoMultiPolygon) => boolean;
  /** 丸めた形状を計算ライブラリへ通す前に、辺を直す。 */
  readonly rejoin: (rounded: LibMultiPolygon) => LibMultiPolygon;
}

/**
 * {@link settledIntersection}・{@link settledDifference}・{@link settledUnion} の本体である。
 * 座標の格子上の整数で計算し、丸めた形状が検査を通るまで組み直す。
 *
 * 計算ライブラリは原点の置き方によって辺の追跡の仕方が変わり、同じ形状でも例外を投げる場合と
 * 投げない場合がある。例外が出たら、原点を {@link settleOrigins} の次の候補に変更して
 * 最初からやり直す（B457 の乱数テストで、重なる範囲の中央では例外が出て、面の角では解ける針状の
 * 形状が見つかった）。再構成の上限回数まで収まらなかった場合は、原点を変更せずに拒否を返す。
 */
function settle(
  op: BooleanOp,
  a: GeoMultiPolygon,
  b: GeoMultiPolygon,
  rebuild: Rebuild = { accepts: () => true, rejoin: bendThroughNearVertices },
): BooleanOpResult {
  const rejected: BooleanOpResult = { status: BOOLEAN_OP_STATUS.Rejected, op, violations: [] };
  let subject: GeoMultiPolygon;
  let clip: GeoMultiPolygon;
  try {
    subject = quantizeMultiPolygon(a).filter((poly) => (poly[0]?.length ?? 0) > 0);
    clip = quantizeMultiPolygon(b).filter((poly) => (poly[0]?.length ?? 0) > 0);
  } catch {
    return rejected; // 非数の座標またはオーバーフロー。
  }
  for (const origin of settleOrigins(subject, clip)) {
    try {
      return settleAround(op, subject, clip, origin, rebuild);
    } catch {
      // 計算ライブラリの例外が出たため、次の原点でやり直す。
    }
  }
  return rejected;
}

/**
 * {@link settle} の 1 回分の処理。`origin` を原点にした座標の格子上の整数で計算する。
 * 計算ライブラリの例外はそのまま投げる。
 */
function settleAround(
  op: BooleanOp,
  subject: GeoMultiPolygon,
  clip: GeoMultiPolygon,
  origin: Cell,
  { accepts, rejoin }: Rebuild,
): BooleanOpResult {
  let violations: readonly InvariantViolation[] = [];
  let raw = runKernel(op, toCells(subject, origin), toCells(clip, origin));
  for (let i = 0; i < SETTLE_LIMIT; i += 1) {
    const rounded = dropCollinearRings(dropCollapsedRings(quantizeMultiPolygon(fromCells(raw, origin))));
    // 折り返し除去は、検査を通る形状を通らない形状へ変えることがある（finalizeOk と同じ）。
    // 除去前の形状も検査し、次の反復もそちらから組み直す。
    const trimmed = dropCollinearRings(dropSubGridFoldBacks(op, rounded));
    for (const result of [trimmed, rounded]) {
      violations = checkMultiPolygonInvariants(result);
      if (violations.length === 0 && accepts(result)) return { status: BOOLEAN_OP_STATUS.Ok, result };
    }
    // 組み直しの元になる形状が検査を通っても退けられたなら、組み直しても土地は戻らない。
    if (violations.length === 0) break;
    raw = normalizeUnion(rejoin(toCells(rounded, origin)));
    if (op === BOOLEAN_OP.Intersection && i >= SETTLE_LIMIT / 2) raw = dropThinPieces(raw);
    if (op === BOOLEAN_OP.Intersection && i >= (SETTLE_LIMIT * 3) / 4) raw = dropSmallestPiece(raw);
  }
  return { status: BOOLEAN_OP_STATUS.Rejected, op, violations };
}

/** 座標の格子上の整数点。 */
interface Cell {
  readonly x: number;
  readonly y: number;
}

/**
 * {@link settle} が順に試す原点。重なる範囲の中央（差と積の丸め誤差が最も小さい）、
 * 引く側の最初の角、引かれる側の最初の角。
 */
function settleOrigins(subject: GeoMultiPolygon, clip: GeoMultiPolygon): Cell[] {
  const corners = [clip, subject].flatMap((mp) => {
    const corner = mp[0]?.[0]?.[0];
    return corner === undefined ? [] : [{ x: toCell(corner.lon), y: toCell(corner.lat) }];
  });
  return [centerOfSharedBox(subject, clip), ...corners];
}

/** 2 つの形状の外接矩形が重なる範囲の中央（座標の格子上の整数）。 */
function centerOfSharedBox(a: GeoMultiPolygon, b: GeoMultiPolygon): Cell {
  const boxes = [a, b].map((mp) => {
    const box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const poly of mp) {
      for (const c of poly[0] ?? []) {
        const x = toCell(c.lon);
        const y = toCell(c.lat);
        box.minX = Math.min(box.minX, x);
        box.minY = Math.min(box.minY, y);
        box.maxX = Math.max(box.maxX, x);
        box.maxY = Math.max(box.maxY, y);
      }
    }
    return box;
  });
  const [p, q] = boxes as [(typeof boxes)[number], (typeof boxes)[number]];
  return {
    x: Math.round((Math.max(p.minX, q.minX) + Math.min(p.maxX, q.maxX)) / 2),
    y: Math.round((Math.max(p.minY, q.minY) + Math.min(p.maxY, q.maxY)) / 2),
  };
}

/** 度単位の座標を、`origin` からの座標の格子の整数値へ変換する。 */
function toCells(mp: GeoMultiPolygon, origin: Cell): LibMultiPolygon {
  return mp.map((poly) =>
    poly.map((ring) => ring.map((c) => [toCell(c.lon) - origin.x, toCell(c.lat) - origin.y] as LibPair)),
  );
}

/** {@link toCells} の逆変換。格子点の間にある交点は、ここで座標の格子へ丸める。 */
function fromCells(mp: LibMultiPolygon, origin: Cell): GeoMultiPolygon {
  return libMultiPolygonToGeo(
    mp.map((poly) =>
      poly.map((ring) =>
        ring.map(([x, y]) => [
          (Math.round(x) + origin.x) / QUANTIZE_SCALE,
          (Math.round(y) + origin.y) / QUANTIZE_SCALE,
        ] as LibPair),
      ),
    ),
  );
}

/**
 * 辺が自身の端点でない頂点の座標の格子（格子間隔の半分以内）を通る場合、その頂点を通るように折る。
 * 丸めによって交差した辺を組み直す前に通す。これを省いて組み直すと、ほぼ平行な 2 辺の交点が毎回 1
 * 格子分だけ隣へ丸まり、交差位置が辺に沿って 1 格子分ずつ進んで収束しない形状がある。
 * {@link dropThinPieces} でも終了するが、移動した跡の頂点が残り、削減処理がそれを境界に持ち込んで
 * 重なりの解決が収束しなくなる例があった。
 */
function bendThroughNearVertices(mp: LibMultiPolygon): LibMultiPolygon {
  const vertices = mp.flat(2).sort((p, q) => p[0] - q[0]);
  const firstFrom = (x: number): number => {
    let lo = 0;
    let hi = vertices.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (vertices[mid]![0] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return mp.map((poly) =>
    poly.map((ring) =>
      ring.flatMap((a, i) => {
        const b = ring[(i + 1) % ring.length]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const main = Math.abs(dx) >= Math.abs(dy) ? 0 : 1; // 変化量の大きい軸。ずれはもう一方の軸で測る。
        const run = main === 0 ? dx : dy;
        const slope = (main === 0 ? dy : dx) / run;
        const maxX = Math.max(a[0], b[0]);
        const through = new Map<number, LibPair>();
        for (let k = firstFrom(Math.min(a[0], b[0])); k < vertices.length && vertices[k]![0] <= maxX; k += 1) {
          const v = vertices[k]!;
          const along = v[main] - a[main];
          if (along / run <= 0 || along / run >= 1) continue;
          if (Math.abs(a[1 - main]! + slope * along - v[1 - main]!) <= 0.5) through.set(along, v);
        }
        return [a, ...[...through].sort(([p], [q]) => (p - q) * Math.sign(run)).map(([, v]) => v)];
      }),
    ),
  );
}

/**
 * 座標の格子より細い片の幅の上限。単位は座標の格子で、測り方は {@link isSliverPolygon} に従う。
 * 帯状なら幅 0.5 単位、細長い三角形なら高さ 1 単位までとなる。
 * 座標は格子より細かく表現できないため、この細さの領域は差し引いても丸めによって元の形へ戻る。
 */
const BELOW_GRID_WIDTH = 0.5;

/**
 * 頂点を座標の格子へ丸めた形状を判定するときの幅の上限。
 * 丸めによって頂点が動くため、丸める前は {@link BELOW_GRID_WIDTH} に収まる片が、
 * 途中の頂点付近でわずかに太くなる。丸めた形状を切った台形は高さが 1 単位以上ある。
 * この上限値であれば、頂点が密に並んでいても、横に 3 単位より広い箇所を必ず検出できる。
 * 1 にすると見落とす。
 */
const BELOW_GRID_WIDTH_ROUNDED = 0.75;

/**
 * 全体が座標の格子より細い片を除外する。しきい値は {@link BELOW_GRID_WIDTH_ROUNDED} とする。
 * 計算ライブラリがほぼ平行な細片同士を交わったまま返し続けて組み直しが止まる場合に、
 * 残りの大きな領域まで結果を返せなくなるのを防ぐ。B457 の乱数では 60 万組に 1 件発生する。
 *
 * 組み直しで収まる形状には使わない。面積の検算に渡す結果を変えないためである。
 * 差の演算にも使わない。除外されるのが、差し引いた後に残る領域になるおそれがあり、
 * 面積の検算は細い片が消えたことを検出できないためである。
 */
function dropThinPieces(mp: LibMultiPolygon): LibMultiPolygon {
  return mp.filter((poly) => !isSliverPolygon(poly, BELOW_GRID_WIDTH_ROUNDED));
}

/**
 * 片が 2 つ以上あるとき、最も小さい片を除外する。小さな領域が付いた細片が、
 * 大きな片と交わったまま組み直しが止まる場合に使う。ここで拒否すると、重なりの検出処理が大きな
 * 重なりまで「無い」と判定してしまう。除外した領域は、大きな片を差し引いた後の検出で見つかる。
 */
function dropSmallestPiece(mp: LibMultiPolygon): LibMultiPolygon {
  if (mp.length < 2) return mp;
  const areas = mp.map((poly) => Math.abs(planarRingSignedAreaX2(poly[0]!.map(([lon, lat]) => ({ lon, lat })))));
  const smallest = areas.indexOf(Math.min(...areas));
  return mp.filter((_, i) => i !== smallest);
}

/**
 * 共通部分 `overlap` が、座標の格子より細い片だけで構成されているかを判定する。
 * `overlap` は A ∩ B を座標の格子へ丸めた結果である。B457 の残件への対応として、
 * 重なりの検出処理が見つけた重なりに印を付けるために使う。
 * 座標の格子より細い共通部分は、どちらの面情報から差し引いても丸めで残るため、
 * 重なりの解決が終わらない。
 *
 * 丸めた結果と、丸める前の計算ライブラリの結果の両方で、すべての片の全体が座標の格子より
 * 細いときだけ真を返す。判定には {@link isSliverPolygon} を使う。
 * 長い細片の端に付いた小さな領域も、重なりとして数える。
 * 丸めた結果だけで判定すると、丸める前は高さ 2 単位ほどある細片が丸めで細く見えるだけで、
 * 座標の格子より細いと誤判定する。丸める前の結果を計算できなければ偽を返し、重なりとして数える。
 */
export function overlapIsBelowGrid(a: GeoMultiPolygon, b: GeoMultiPolygon, overlap: GeoMultiPolygon): boolean {
  if (!toCells(overlap, { x: 0, y: 0 }).every((poly) => isSliverPolygon(poly, BELOW_GRID_WIDTH_ROUNDED))) return false;
  let subject: GeoMultiPolygon;
  let clip: GeoMultiPolygon;
  try {
    subject = quantizeMultiPolygon(a).filter((poly) => (poly[0]?.length ?? 0) > 0);
    clip = quantizeMultiPolygon(b).filter((poly) => (poly[0]?.length ?? 0) > 0);
  } catch {
    return false;
  }
  for (const origin of settleOrigins(subject, clip)) {
    try {
      const raw = runKernel(BOOLEAN_OP.Intersection, toCells(subject, origin), toCells(clip, origin));
      return raw.every((poly) => isSliverPolygon(poly, BELOW_GRID_WIDTH));
    } catch {
      // 計算ライブラリの例外。次の原点で計算する。
    }
  }
  return false;
}

/** 丸めで 3 点に満たなくなり面積が無くなったリングを除外する。外周がつぶれた片は片ごと除外する。 */
function dropCollapsedRings(mp: GeoMultiPolygon): GeoMultiPolygon {
  return mp
    .filter((poly) => (poly[0]?.length ?? 0) >= 3)
    .map((poly) => poly.filter((ring) => ring.length >= 3));
}

/** 閉じた分断線で使う 2 片を返す。境界の元の頂点を戻してから、通常の量子化と検査を通す。 */
export function cutWithBoundary(
  subject: GeoMultiPolygon, clip: GeoMultiPolygon,
): readonly [BooleanOpResult, BooleanOpResult] {
  return [
    runBooleanOp(BOOLEAN_OP.Intersection, subject, clip, true),
    runBooleanOp(BOOLEAN_OP.Difference, subject, clip, true),
  ];
}

/**
 * 穴の無い単一の外周リングをマルチポリゴンに変換する補助関数。
 * 呼び出し側が配列を手作業で入れ子にせず、この関数を通して演算入力を作成できるようにする
 * （教訓 5.39）。
 */
export function multiPolygonFromRing(ring: GeoRing): GeoMultiPolygon {
  return [[ring]];
}

