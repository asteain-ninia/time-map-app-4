// U33 の自動配色処理（FR-100 / FR-101）。隣接グラフ、パレット、自動配色を有効にした面情報の
// 集合から、決定的な色計画（地物 ID から `{fill, selected}` への対応）を作成する。
//
// 対象への色の割り当て手順（グラフの安定した ID 順で貪欲法による彩色を行う。
// 同じグラフ・対象・パレットからは常に同じ結果が得られる。教訓 5.19 決定性）:
// 1. 現在の色を維持してよい対象は、その色がパレットの色であり、すでに維持が決まった隣接対象および
//    隣接する手動配色の地物（`keepFillById`）のどちらにも使われていなければ維持する。
// 2. それ以外の対象には、解決後の色（`palette.colorAtIndex` で得られる色。
//    基準色を先に使い、不足時は決定的な派生色を使う。FR-101 不足時の決定的派生色）が、
//    すでに彩色された隣接対象および隣接する手動配色の地物（`pinnedFillByNode`）のどちらにも
//    使われていない最小のパレット番号を割り当てる。比較は番号ではなく色そのものに対して行う。
//    パレット内に同じ色が重複することがあり、手動配色の塗り色はそもそもパレット番号を
//    持たないためである。
//   色が有効な期間（色を書き込む年の歴史の錨から、その地物の次の歴史の錨まで）のほかの年に隣接する
//   面情報（`periodNeighborsOf`）の色も避ける。期間中の隣接面を避けるために進んでよい派生色の段は、
//   色を書き込む年の隣接面を避けるのに必要な段の 1 つ先まで（`PERIOD_EXTRA_STEPS`）とする。
//   色の数が際限なく増えるのを防ぐためである。その範囲に空きがなければ、色を書き込む年の隣接面と
//   異なる色のうち、同じ色で隣接する期間が最も短い色を選ぶ。
//   比較は終了のない期間の件数、日数の順で行い、同じなら番号の小さい色にする。
// 3. 選択時の色は、塗り色から単一の選択色規則（`color-math.deriveSelectedColor`。
//    通常色より明るく鮮やかにする。FR-101 / 教訓 5.30）で算出する。
//
// 配色の範囲（FR-101）:
// - 自動配色を有効にした地物だけに色を付ける。手動配色の地物は元の色を維持し、
//   計画には含めない（呼び出し側で変更しない）。
// - 飛び地（複数領域からなる面情報）には 1 色だけを割り当てる。
//   計画はリング単位ではなく地物 ID 単位で作るため、同一地物の全領域が同じ色になる（FR-101 /
//   FR-21）。
// - 穴には塗りを施さない。この計画は地物の塗り色と選択時の色のみを保持し、描画側は領土リングにだけ
//   適用して穴は透過のままにする（spec §やらないこと。契約で U19 と整合）。
//
// 純粋性（受け入れ基準6 / NFR 5.8）: 純粋関数で決定的に動作し、入力を変更しない。

import type { FeatureId } from '../ids';
import { type AdjacencyGraph, neighborsOf } from './adjacency';
import { deriveSelectedColor, parseHex, rgbToHex } from './color-math';
import { baseColorCount, colorAtIndex, type Palette } from './palette';

/**
 * 大文字・3 桁などの表記ゆれをそろえた比較用の色文字列を返す。解釈できない文字列はそのまま返す。
 */
export function canonicalColor(color: string): string {
  const rgb = parseHex(color);
  return rgb === null ? color : rgbToHex(rgb.r, rgb.g, rgb.b);
}

/**
 * 維持する色を探すとき、基準色 1 色あたり何段の派生色まで調べるかを定める。
 * 探索番号の上限は、基準色の数にこの値を掛けた値になる。
 */
const KEEP_SEARCH_STEPS = 32;

/** 空の固定色マップ。既定値であり、避けるべき手動配色の隣接面がないことを表す。 */
const NO_PINS: ReadonlyMap<FeatureId, string> = new Map();

/**
 * 期間中の隣接面との同色を避けるため、色を書き込む年の隣接面を避けるのに必要な段から、
 * さらに何段先まで派生色を探してよいかを定める。基準色が 6 色なら、期間中の隣接面のために増える色は
 * 多くても 6 色になる。
 */
const PERIOD_EXTRA_STEPS = 1;

/** {@link computeColorPlan} で期間中の隣接面を取得する関数の既定値。期間中の隣接面を参照しない。 */
const NO_PERIOD_NEIGHBORS: ReadonlyMap<FeatureId, readonly PeriodNeighbor[]> = new Map();

/**
 * 色が有効な期間（色を書き込む年の歴史の錨から、その地物の次の歴史の錨まで）に、
 * 対象の面情報と隣接する面情報の記録 1 件。色を書き込む年の隣接面（グラフ上の隣接面）と異なり、
 * 避けきれない場合は同じ色を許す。
 */
export interface PeriodNeighbor {
  /** 隣接する面情報。 */
  readonly neighbor: FeatureId;
  /** 隣接する記録の塗り色。 */
  readonly fill: string;
  /**
   * この再配色で隣接する面の色も書き込む記録かどうか。真なら `fill` ではなく、
   * 隣接する面に決まった色と比較する。まだ決まっていなければ比較しない。
   * 後から決まる隣接面側でこの色を避ける。
   */
  readonly planned: boolean;
  /** 終了のない区間で隣接するかどうか。 */
  readonly forever: boolean;
  /** 終了のある区間で隣接する長さの合計。単位は日数。 */
  readonly days: number;
}

/** 同じ色で隣接する期間の長さ。終了のない期間の件数を先に比較し、同じなら日数で比較する。 */
interface ClashCost {
  forever: number;
  days: number;
}

function costLess(a: ClashCost, b: ClashCost): boolean {
  return a.forever !== b.forever ? a.forever < b.forever : a.days < b.days;
}

/** 自動配色された 1 つの地物に対して解決された色情報。 */
export interface FeatureColorPlan {
  /** 貪欲法で割り当てられたパレットの論理番号。0 以上。 */
  readonly colorIndex: number;
  /** 塗り色。基準色または決定的に生成された派生色。 */
  readonly fillColor: string;
  /** 選択時の色。単一の規則で塗り色を明るく鮮やかにした色。 */
  readonly selectedColor: string;
}

/** 自動配色の結果全体。対象地物の ID から色計画へのマップ。 */
export type ColorPlan = ReadonlyMap<FeatureId, FeatureColorPlan>;

/**
 * `graph` 内の自動配色対象について、決定的な色計画を算出する。
 *
 * @param graph 選択中の歴上点における正規化された隣接グラフ。
 * @param palette 解決済みのパレット（基準色と決定的な拡張）。
 * @param autoColorTargets 自動配色が有効な地物 ID の集合。
 * ここに含まれる地物だけが着色され、手動配色や非存在の地物は除外される（FR-101）。
 * @param pinnedFillByNode 手動配色（非対象）の各ノードに固定された塗り色。
 * 自動配色と手動配色の境界でも同色を避けるために使う（FR-101 規約）。既定は空。
 * @param keepFillById 現在の色を維持してよい自動配色の面情報の、現在の塗り色（バグ狩り 2026-11-08-4
 * の 1-6）。ここにある面情報は、その色がパレットの色で、すでに決まった隣接面や手動配色の隣接面と
 * 衝突しない限り維持する。維持できる面を先に決め、残りを下の貪欲法で割り当てるため、
 * 衝突する面だけが変更される。渡さなければ既定どおり全対象を最小番号から割り当て直す（パレット変更
 * 時、新しい面の追加時、自動配色を有効化した面などに使う）。
 * @param periodNeighborsOf 色を維持せず決め直す面情報（`undecided`）について、
 * 色が有効な期間に隣接する面情報を返す関数。維持する面を決めた後に、決め直す面がある場合だけ 1 回
 * 呼ばれる。渡さなければ色を書き込む年の隣接面だけを参照する。
 * @returns 各対象地物の ID から `{colorIndex, fillColor, selectedColor}` へのマップ。
 */
export function computeColorPlan(
  graph: AdjacencyGraph,
  palette: Palette,
  autoColorTargets: ReadonlySet<FeatureId>,
  pinnedFillByNode: ReadonlyMap<FeatureId, string> = NO_PINS,
  keepFillById: ReadonlyMap<FeatureId, string> = NO_PINS,
  periodNeighborsOf?: (undecided: ReadonlySet<FeatureId>) => ReadonlyMap<FeatureId, readonly PeriodNeighbor[]>,
): ColorPlan {
  const plan = new Map<FeatureId, FeatureColorPlan>();
  // 色の比較はすべて表記をそろえた形で行う。`parseHex` による正規化は色の文字列ごとに 1
  // 回だけにし、パレット番号ごとの色と選択時の色も 1 回だけ計算する。
  // 面情報ごとに隣接色とパレット候補を毎回正規化していたときは、5,000 面の格子で計画作成だけで 10〜
  // 16 ms かかった（B177）。
  const canonicalCache = new Map<string, string>();
  const canonical = (color: string): string => {
    const hit = canonicalCache.get(color);
    if (hit !== undefined) return hit;
    const made = canonicalColor(color);
    canonicalCache.set(color, made);
    return made;
  };
  const selectedCache = new Map<string, string>();
  const selectedOf = (fill: string): string => {
    const hit = selectedCache.get(fill);
    if (hit !== undefined) return hit;
    const made = deriveSelectedColor(fill);
    selectedCache.set(fill, made);
    return made;
  };
  const byIndex: Array<{ fill: string; canonical: string }> = [];
  const atIndex = (index: number): { fill: string; canonical: string } => {
    const hit = byIndex[index];
    if (hit !== undefined) return hit;
    const fill = colorAtIndex(palette, index);
    const made = { fill, canonical: canonical(fill) };
    byIndex[index] = made;
    return made;
  };
  // すでに着色された自動配色対象の、正規化済みの塗り色。後から処理する隣接対象が番号ではなく実際の
  // 色を避けられるように保持する。パレット内の複数番号が同じ色になる場合にも正しく動作する。
  const chosenCanonical = new Map<FeatureId, string>();
  // 1 回目として、現在の色を維持できる面を先に決める。新しい面が先に空き色を使って、
  // 維持できたはずの面を押し出さないようにするためである。
  if (keepFillById.size > 0) {
    let keepIndexByFill: Map<string, number> | undefined;
    for (const id of graph.nodes) {
      if (!autoColorTargets.has(id)) continue;
      const keep = keepFillById.get(id);
      if (keep === undefined) continue;
      const keepCanonical = canonical(keep);
      let blocked = false;
      for (const neighbor of neighborsOf(graph, id)) {
        const chosen = chosenCanonical.get(neighbor);
        const pinned = pinnedFillByNode.get(neighbor);
        if (
          chosen === keepCanonical ||
          (pinned !== undefined && canonical(pinned) === keepCanonical)
        ) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      // 維持する色が現在のパレットから決定的に作れる色（基準色または派生色）のいずれかに該当するか
      // 調べる。前の再配色で大きい番号の派生色が割り当てられていることがあるため、
      // 探索上限は現在の面の数に制限しない（GPT の審査）。
      if (keepIndexByFill === undefined) {
        keepIndexByFill = new Map();
        const limit = Math.max(baseColorCount(palette) * KEEP_SEARCH_STEPS, graph.nodes.length + 1);
        for (let i = 0; i < limit; i += 1) {
          const c = atIndex(i).canonical;
          if (!keepIndexByFill.has(c)) keepIndexByFill.set(c, i);
        }
      }
      const index = keepIndexByFill.get(keepCanonical);
      if (index === undefined) continue; // パレットの色でない（手動配色の色など）ため、割り当て直す側へ回す。
      plan.set(id, { colorIndex: index, fillColor: keep, selectedColor: selectedOf(keep) });
      chosenCanonical.set(id, keepCanonical);
    }
  }
  // 決め直す面情報について、色が有効な期間の隣接面を、決め直す面がある場合だけ取得する。
  const undecided = new Set<FeatureId>();
  for (const id of graph.nodes) if (autoColorTargets.has(id) && !plan.has(id)) undecided.add(id);
  const periodNeighbors =
    periodNeighborsOf !== undefined && undecided.size > 0 ? periodNeighborsOf(undecided) : NO_PERIOD_NEIGHBORS;
  const baseCount = Math.max(1, baseColorCount(palette));
  // グラフの安定したノード順で処理する（教訓 5.19 決定性）。
  // 各自動配色対象には、すでに着色された隣接対象および隣接する手動配色（固定色）ノードのいずれにも
  // 使われていない最小のパレット番号を割り当てる。
  for (const id of graph.nodes) {
    if (!undecided.has(id)) continue; // 対象外の面、および 1 回目で色の維持を決めた面。
    const forbidden = new Set<string>();
    for (const neighbor of neighborsOf(graph, id)) {
      const assigned = chosenCanonical.get(neighbor);
      if (assigned !== undefined) {
        forbidden.add(assigned);
        continue;
      }
      const pinned = pinnedFillByNode.get(neighbor);
      if (pinned !== undefined) forbidden.add(canonical(pinned));
    }
    // 解決後の色が空いている最小の番号を探す。派生色は `baseCount` 個のブロックごとに 1 段進む。
    // 設定画面で枠を追加すると `'#000000'` が追加されるように、パレットには同じ基準色が重複して
    // 含まれる場合がある。そのため探索上限は `|forbidden| + baseCount` ではなく、
    // `|forbidden| + 1` 段分にする必要がある。そうしないと、重複色のあるパレットでは空きの派生
    // 色があるのに探索範囲が尽き、隣接面が同じ色になってしまう。
    const cap = (forbidden.size + 1) * baseCount;
    let index = 0;
    while (index < cap && forbidden.has(atIndex(index).canonical)) index += 1;
    // 期間中の隣接面の色ごとに、同じ色で隣接する長さを求める。
    // 色を書き込む年の隣接面と異なる色のうち、この長さが最も短い色へ切り替える。
    const costs = clashCosts(periodNeighbors.get(id), chosenCanonical, canonical);
    let cost = costs?.get(atIndex(index).canonical);
    if (costs !== undefined && cost !== undefined) {
      // 探索範囲は、色を書き込む年の隣接面を避けるのに必要だった段の 1 つ先の段の終わりまでにする。
      const end = (Math.floor(index / baseCount) + 1 + PERIOD_EXTRA_STEPS) * baseCount;
      for (let i = index + 1; i < end && cost !== undefined; i += 1) {
        const candidate = atIndex(i).canonical;
        if (forbidden.has(candidate)) continue;
        const other = costs.get(candidate);
        if (other !== undefined && !costLess(other, cost)) continue;
        index = i;
        cost = other;
      }
    }
    const { fill: fillColor, canonical: fillCanonical } = atIndex(index);
    plan.set(id, { colorIndex: index, fillColor, selectedColor: selectedOf(fillColor) });
    chosenCanonical.set(id, fillCanonical);
  }
  return plan;
}

/**
 * 期間中の隣接面 `neighbors` の色ごとに、同じ色で隣接する長さを返す。
 * 比較対象の色が 1 つもなければ `undefined` を返す。この再配色で色も書き込む記録（`planned`）は、
 * 隣接面に決まった色で数え、まだ決まっていない隣接面は数えない。
 * 後から決まる隣接面側でこちらの色を避ける。
 */
function clashCosts(
  neighbors: readonly PeriodNeighbor[] | undefined,
  chosenCanonical: ReadonlyMap<FeatureId, string>,
  canonical: (color: string) => string,
): ReadonlyMap<string, ClashCost> | undefined {
  if (neighbors === undefined || neighbors.length === 0) return undefined;
  const costs = new Map<string, ClashCost>();
  for (const n of neighbors) {
    const color = n.planned ? chosenCanonical.get(n.neighbor) : canonical(n.fill);
    if (color === undefined) continue;
    let cost = costs.get(color);
    if (cost === undefined) {
      cost = { forever: 0, days: 0 };
      costs.set(color, cost);
    }
    if (n.forever) cost.forever += 1;
    cost.days += n.days;
  }
  return costs.size === 0 ? undefined : costs;
}

/**
 * 地物と自動配色フラグの対応から対象集合を作り、色計画を算出する補助関数。
 * 自動配色が有効な地物だけを着色するという規則の定義を 1 か所にまとめる（FR-101）。
 */
export function computeColorPlanFor(
  graph: AdjacencyGraph,
  palette: Palette,
  autoColorEnabledById: ReadonlyMap<FeatureId, boolean>,
): ColorPlan {
  const targets = new Set<FeatureId>();
  for (const [id, enabled] of autoColorEnabledById) {
    if (enabled) targets.add(id);
  }
  return computeColorPlan(graph, palette, targets);
}
