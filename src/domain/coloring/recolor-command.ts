// U33 の再配色コマンドのアダプターである。構造変更（分割・結合・共有境界の成立と解消）と、
// それに付随する自動再配色を、分割できない 1 つの元に戻す単位に合成する（FR-94、教訓 5.20 / 5.23、
// U33 受け入れ基準1・6）。
//
// U33 に置く理由（仕様書 §依存 行90、教訓 5.33 / 5.34）: 状態全体の具体的なルート（U03 / U08）と、
// 構造変更のコマンド（U26 の分割、U30 の結合）は、それぞれ自身の状態構造を持つ。
// U33 はそれらの内部表現に踏み込まず、`FeatureColorPort<S>` アダプターによる最小限の型境界をここに
// 設ける。構造変更コマンドが新しい状態を返し、このモジュールはポート経由で自動配色の対象地物と変更
// 前後の隣接関係を読み取る。再配色を行うかどうかは、呼び出し経路のフラグではなく結果状態
// （`recolorSignature`）で判定する（教訓 5.6）。その後、`computeColorPlan` で決定的な配色計画を
// 計算し、`applyAutoColors` で書き戻して、両方の手順を U12 の `createStateSwapCommand` 1
// つにまとめる。この境界は、両側の契約テストで固定している。
//
// 単一の元に戻す単位（FR-94）: 返すコマンドは合成コマンドである。
// 構造変更と再配色は、保持する前に基準状態で評価する。元に戻す／やり直すでは、
// 変更前後のルート状態をそのまま復元する。色の変更だけを、その原因となった構造変更から独立して元に
// 戻すことはできない（「配色だけが別アンドゥ単位にならない」、受け入れ基準6）。
// 隣接関係が変わっていない場合、不要な再配色単位を作らないよう、構造変更コマンドだけをそのまま
// 返す。
//
// 純粋性（受け入れ基準6）: 合成されたコマンドは、構築時に不変の変更前後のルート状態を保持する。
// execute・undo・redo ではそれを決定的に再生する。これは、U26・U30 のコマンドが採る「記録してから
// 再生し、ID などを再生成しない」という方針にそろえている。

import {
  type Command,
  type CommandOutcome,
  COMPOSITE_COMMAND_KIND,
  createStateSwapCommand,
  defineCommandKind,
} from '../command/command';
import { createCommandResult, mergeCommandResults, type CommandResult } from '../command/result';
import type { ColorInfo } from '../attributes';
import { applyAutoColors } from './style-permission';
import { asFeatureId, type DomainId, type FeatureId } from '../ids';

import { type AdjacencyGraph, neighborsOf } from './adjacency';
import { canonicalColor, computeColorPlan, type PeriodNeighbor } from './auto-color';
import { samePalette, type Palette } from './palette';

export const RECOLOR_COMMAND_KIND = defineCommandKind('recolor');
/**
 * `Command.label` に設定する内部値（B7）。画面に表示する日本語は `ui/shell/command-result.ts` の
 * 写像表で定義する。
 */
export const RECOLOR_COMMAND_LABEL = 'recolor';

/**
 * 再配色アダプターが必要とする最小限の状態境界である（教訓 5.33）。
 * 呼び出し側がこれらを実際の状態ルートに接続し、両側のテストがこのポートに対して検証を行う。
 *
 * `colorOf` は状態から地物の現在の色情報を読む。`withColor` は、その地物の色を置き換えた新しい
 * 状態を返す純粋な操作である（Immer と相性がよい）。`autoColorEnabledById` は、
 * 自動配色の対象となる地物だけを塗り直すために、対象かどうかを返す（FR-101）。
 * アダプターはこれらの操作を超えて状態にアクセスしない。
 */
export interface FeatureColorPort<S> {
  colorOf(state: S, id: FeatureId): ColorInfo | null;
  withColor(state: S, id: FeatureId, color: ColorInfo): S;
  /**
   * 並びの順に {@link withColor} を適用した場合と同じ状態を、まとめて 1 度で返す任意の操作である。
   * 塗り直しでは数千件を一度に書き込むことがあり、1 件ずつ書き込むと毎回状態全体を作り
   * 直すことになる（4 回目のバグ狩りの 1-2）。この操作を持たないポートでは 1 件ずつ書き込む。
   */
  withColors?(state: S, writes: readonly FeatureColorWrite[]): S;
  autoColorEnabledById(state: S): ReadonlyMap<FeatureId, boolean>;
  /** 色の記録の書き込みに付いて行った地物も、取り消しを含む対称な通知へ加える（B587）。 */
  recoloredIds?(before: S, after: S): readonly FeatureId[];
  /**
   * `ids` の面情報について、{@link withColor} で書き込む色が有効な期間に隣り合う面情報を返す任意の
   * 操作である（FR-101）。`range` が `'arrival'` の場合は、この確定で新しく存在するようになった
   * 期間だけを見る。この操作を持たないポートでは、色を書き込む年の隣り合う面情報だけを避ける。
   */
  periodNeighbors?(
    state: S,
    ids: ReadonlySet<FeatureId>,
    range: PeriodRange,
  ): ReadonlyMap<FeatureId, readonly PeriodNeighbor[]>;
}

/**
 * {@link FeatureColorPort.periodNeighbors} が参照する期間である。
 * `'whole'` は色が有効な期間の全体を指す。
 */
export type PeriodRange = 'whole' | 'arrival';

/** {@link FeatureColorPort.withColors} に渡す 1 件分の色の書き込みである。 */
export interface FeatureColorWrite {
  readonly id: FeatureId;
  readonly color: ColorInfo;
}

/**
 * 再配色を行うかどうかの判定に使う、変更前後の隣接グラフである（教訓 5.6）。
 *
 * `previous` は関数で遅延生成できる（B177）。前のグラフが必要になるのは、ほかの入力（対象集合と
 * パレット）が等しく、グラフ自体が等しいか、手動配色の隣の色が変わったかを調べるときだけである。
 * 関数で渡しておけば、発火が先に確定する確定処理では前のグラフを構築せずに済む。
 * `null`（遅延生成の関数が `null` を返した場合も含む）は、節点や辺の集合が変わったなど、
 * グラフの違いがすでに判明していることを示し、再配色を実行する側として扱う。
 */
export interface AdjacencyTransition {
  readonly previous: AdjacencyGraph | (() => AdjacencyGraph | null) | null;
  readonly current: AdjacencyGraph;
}

/**
 * 変更前後の解決済みパレットである（FR-109）。自動配色が有効な状態でパレットが変更されたときは、
 * すべての自動配色を再計算する必要があるため、パレットも再配色の判定条件に含める。
 * `current` は、再配色で書き込む色の元にもなる。
 */
export interface PaletteTransition {
  readonly previous: Palette;
  readonly current: Palette;
}

/**
 * 再配色する 1 地物について保持した、変更前後の色情報である（元に戻すためのデータ、教訓 5.20）。
 */
interface ColorChange {
  readonly id: FeatureId;
  readonly before: ColorInfo;
  readonly after: ColorInfo;
}

function touchedResult(changes: readonly ColorChange[]): CommandResult {
  const ids: DomainId[] = changes.map((c) => asFeatureId(c.id));
  // 再配色は既存でかつ存続する地物だけを対象とし、地物の作成や削除は行わない。
  // そのため `survived` と `touched` は等しい（教訓 5.23 の対称通知）。
  return createCommandResult({ survived: ids });
}

/**
 * 保持した色変更の集合から、純粋な再配色のサブコマンドを作成する。実行とやり直しでは `after` の
 * 色を、元に戻すでは `before` の色を同じポート経由で書き込むため、再計算や再生成を伴わず、常に同じ
 * 結果で再生できる。対象集合は実行・元に戻す・やり直しで対称になる（教訓 5.23）。
 */
function createColorChangeCommand<S>(
  port: FeatureColorPort<S>,
  changes: readonly ColorChange[],
): Command<S> {
  const result = touchedResult(changes);
  const afterWrites: readonly FeatureColorWrite[] = changes.map((c) => ({ id: c.id, color: c.after }));
  const beforeWrites: readonly FeatureColorWrite[] = changes.map((c) => ({ id: c.id, color: c.before }));
  // 一括書き込みに対応しているポートならまとめて書き込む。
  // 結果は 1 件ずつ書き込んだ場合と同じになるというポートの契約である。
  const writeAll = (state: S, writes: readonly FeatureColorWrite[]): S => {
    if (port.withColors !== undefined) return port.withColors(state, writes);
    let next = state;
    for (const w of writes) next = port.withColor(next, w.id, w.color);
    return next;
  };
  const writeAfter = (state: S): CommandOutcome<S> => ({ state: writeAll(state, afterWrites), result });
  const writeBefore = (state: S): CommandOutcome<S> => ({ state: writeAll(state, beforeWrites), result });
  return {
    kind: RECOLOR_COMMAND_KIND,
    label: RECOLOR_COMMAND_LABEL,
    execute: writeAfter,
    redo: writeAfter,
    undo: writeBefore,
  };
}

/**
 * `arrived` のうち、色が新しく効くようになった期間のどの隣り合う面情報とも塗りの色が異なる面情報を
 * 返す。これらは塗り直しの対象から外し、手動の色と同じく、隣が避けるべき色として扱う。
 * 記録のある色を書き換えると、その年に歴史の錨が増えるため、色が衝突しない限り変更しない。
 * 判定に使う隣は、色を書き込む年の隣と、新しく存在するようになった期間の途中から隣り合う面
 * 情報である。`arrived` 同士が衝突する場合は、先に走査した 1 面だけを残す。
 */
function arrivedWithoutClash<S>(
  port: FeatureColorPort<S>,
  state: S,
  graph: AdjacencyGraph,
  targets: ReadonlySet<FeatureId>,
  arrived: ReadonlySet<FeatureId>,
): ReadonlySet<FeatureId> {
  const kept = new Set<FeatureId>();
  const movable = new Set<FeatureId>();
  for (const id of graph.nodes) if (arrived.has(id) && targets.has(id)) movable.add(id);
  if (movable.size === 0) return kept;
  const fillOf = (id: FeatureId): string | null => {
    const info = port.colorOf(state, id);
    return info === null ? null : canonicalColor(info.fillColor);
  };
  const later = port.periodNeighbors?.(state, movable, 'arrival');
  for (const id of graph.nodes) {
    if (!movable.has(id)) continue;
    const fill = fillOf(id);
    // まだ残すと決まっていない `arrived` の隣は数えない。その隣の処理順で、こちらと衝突するかを
    // 判定する。
    const counts = (n: FeatureId): boolean => !movable.has(n) || kept.has(n);
    const clashes =
      neighborsOf(graph, id).some((n) => counts(n) && fillOf(n) === fill) ||
      (later?.get(id) ?? []).some((n) => (!n.planned || counts(n.neighbor)) && canonicalColor(n.fill) === fill);
    if (!clashes) kept.add(id);
  }
  return kept;
}

/**
 * `stateAfterStructure` と、結果の隣接グラフ `current`、解決済みパレット `palette` から、
 * 自動再配色が行う色変更を計算する。自動配色が有効な地物のうち、塗り色または選択色が実際に
 * 変わるものだけを記録する。すでに計画どおりの色になっている地物は、変更なしとして扱う。
 * 純粋関数であり、ポート経由で状態を読み取るだけで状態を変更しない。
 */
function planColorChanges<S>(
  port: FeatureColorPort<S>,
  stateAfterStructure: S,
  current: AdjacencyGraph,
  palette: Palette,
  keepable: ReadonlySet<FeatureId> | undefined,
  arrived: ReadonlySet<FeatureId>,
  candidates?: ReadonlySet<FeatureId>,
): ColorChange[] {
  const enabled = port.autoColorEnabledById(stateAfterStructure);
  const targets = new Set<FeatureId>();
  for (const [id, on] of enabled) if (on && (candidates === undefined || candidates.has(id))) targets.add(id);
  for (const id of arrivedWithoutClash(port, stateAfterStructure, current, targets, arrived)) targets.delete(id);

  // 手動配色（対象外）の節点は固定色の制約になる（教訓 5.13）。自動配色の対象が、手動配色の隣り合う
  // 節点と同じ塗り色にならないよう、対象外の全節点の現在の塗り色を固定色として渡す。
  // `computeColorPlan` は、対象の実際の隣接節点だけを参照する。この処理がないと、パレットの先頭色が
  // 手動配色の隣り合う地物の色と同じだった場合に、自動配色の地物も隣と同じ色になってしまう（FR-101
  // の自動／手動の衝突回避）。
  const pinnedFillByNode = new Map<FeatureId, string>();
  for (const id of current.nodes) {
    if (targets.has(id)) continue;
    const info = port.colorOf(stateAfterStructure, id);
    if (info !== null) pinnedFillByNode.set(id, info.fillColor);
  }

  // 色を維持してよい面情報（以前から自動配色の面で、パレットが変わっていないもの）には、
  // 現在の色を渡す。
  const keepFillById = new Map<FeatureId, string>();
  if (keepable !== undefined) {
    for (const id of targets) {
      if (!keepable.has(id)) continue;
      const info = port.colorOf(stateAfterStructure, id);
      if (info !== null) keepFillById.set(id, info.fillColor);
    }
  }
  const periodNeighbors = port.periodNeighbors?.bind(port);
  const plan = computeColorPlan(
    current, palette, targets, pinnedFillByNode, keepFillById,
    periodNeighbors === undefined ? undefined : (undecided) => periodNeighbors(stateAfterStructure, undecided, 'whole'),
  );
  const changes: ColorChange[] = [];
  for (const [id, featurePlan] of plan) {
    const before = port.colorOf(stateAfterStructure, id);
    if (before === null) continue; // 対象が状態に存在しないため飛ばす。
    const after = applyAutoColors(before, featurePlan.fillColor, featurePlan.selectedColor);
    if (
      after.fillColor === before.fillColor &&
      after.selectedColor === before.selectedColor &&
      after.autoColorEnabled === before.autoColorEnabled
    ) {
      continue; // すでに計画どおりの色なので変更として扱わない。
    }
    changes.push({ id, before, after });
  }
  return changes;
}

/**
 * 再配色を実行するかどうかを判定するための部品である（教訓 5.6）。
 * 結果が依存するのは、隣接グラフ、自動配色の対象集合、パレット、対象に隣接する手動配色の面の固定
 * 色の 4 つである。どれか 1 つでも異なれば結果が変わりうるため再配色する。
 * すべて等しければ再配色しない（時刻移動や頂点の座標移動では再配色しない、教訓 5.25）。
 *
 * B177: 変更前後で署名文字列を作って比較する代わりに、部品ごとにコストの安い順で比較する。
 * 発火が確定した時点で、前のグラフの比較（遅延されている場合は構築自体）を省く。
 */
function targetSetOf<S>(port: Pick<FeatureColorPort<S>, 'autoColorEnabledById'>, state: S): ReadonlySet<FeatureId> {
  const targets = new Set<FeatureId>();
  for (const [id, on] of port.autoColorEnabledById(state)) if (on) targets.add(id);
  return targets;
}

function sameIdSet(a: ReadonlySet<FeatureId>, b: ReadonlySet<FeatureId>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * 対象に隣接する手動配色の面の固定色を返す。対象から遠い手動配色の面の色替えでは再配色を
 * 実行しない。
 */
function pinnedFillsOf<S>(
  graph: AdjacencyGraph,
  targets: ReadonlySet<FeatureId>,
  port: Pick<FeatureColorPort<S>, 'colorOf'>,
  state: S,
): ReadonlyMap<FeatureId, string> {
  const pinned = new Map<FeatureId, string>();
  for (const id of graph.nodes) {
    if (targets.has(id)) continue;
    let bordersTarget = false;
    for (const neighbor of neighborsOf(graph, id)) {
      if (targets.has(neighbor)) {
        bordersTarget = true;
        break;
      }
    }
    if (!bordersTarget) continue;
    const info = port.colorOf(state, id);
    if (info !== null) pinned.set(id, info.fillColor);
  }
  return pinned;
}

function samePinned(
  a: ReadonlyMap<FeatureId, string>,
  b: ReadonlyMap<FeatureId, string>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [id, fill] of a) if (b.get(id) !== fill) return false;
  return true;
}

/** 再配色の入力のいずれかが変更前後で変わったかどうかを返す。変わった場合は再配色を実行する。 */
export function recolorInputChanged<S>(
  transition: AdjacencyTransition,
  palettes: PaletteTransition,
  port: Pick<FeatureColorPort<S>, 'colorOf' | 'autoColorEnabledById'>,
  baseline: S,
  afterStructure: S,
): boolean {
  // パレットと対象集合は前のグラフなしで比較できる。異なれば発火が確定する（B177）。
  if (!samePalette(palettes.previous, palettes.current)) return true;
  const beforeTargets = targetSetOf(port, baseline);
  const afterTargets = targetSetOf(port, afterStructure);
  if (!sameIdSet(beforeTargets, afterTargets)) return true;
  // 節点集合が変わったなど、グラフが異なることがすでに分かっている場合である。
  if (transition.previous === null) return true;
  const previous =
    typeof transition.previous === 'function' ? transition.previous() : transition.previous;
  if (previous === null || (previous !== transition.current && previous.signature !== transition.current.signature)) {
    return true;
  }
  // グラフが等しいため、残りの確認対象は隣り合う手動配色の面の固定色だけである。前後とも同じ
  // グラフで列挙できる。
  return !samePinned(
    pinnedFillsOf(previous, beforeTargets, port, baseline),
    pinnedFillsOf(transition.current, afterTargets, port, afterStructure),
  );
}

/**
 * 国の隣接が広がっても、今回の変化と関係のない既存の自動色を塗り直さない（B587）。新しい自動配色対象には
 * 色を決める。新しい隣接・手動色を変更した境の色が衝突している場合、まだ色を決め直さない自動対象を 1 件
 * 選ぶ。両国とも自動なら、その年にすでに錨があり今回の構造変更を受けた側を先に、同じ条件なら節点順の後ろを選ぶ。
 * 消えた国・消えた辺や、以前からある色の衝突だけでは無関係な記録を変更しない。パレット変更は全件を対象とする。
 */
export interface CountryColorScope {
  readonly preference: (id: FeatureId) => number;
  /** 従来の末端地物の隣接・自動配色の条件でも塗り直す場合、その対象を従来どおり含める。 */
  readonly legacyCandidates: () => ReadonlySet<FeatureId>;
  /** 新しく存在するようになった直轄領の色を代表する国。今回の新しい期間だけ塗り直せるもの。 */
  readonly arrivedDomainParents?: ReadonlySet<FeatureId>;
}

interface CountryColorCandidates {
  readonly targets: ReadonlySet<FeatureId>;
  readonly reconsider: ReadonlySet<FeatureId>;
}

function countryColorCandidates<S>(
  previous: AdjacencyGraph | null,
  current: AdjacencyGraph,
  port: FeatureColorPort<S>,
  baseline: S,
  after: S,
  preferred: (id: FeatureId) => number,
  legacy: ReadonlySet<FeatureId>,
  arrivedDomainParents: ReadonlySet<FeatureId>,
): CountryColorCandidates {
  const was = targetSetOf(port, baseline);
  const now = targetSetOf(port, after);
  const candidates = new Set([...now].filter((id) => !was.has(id) || legacy.has(id)));
  const reconsider = new Set<FeatureId>();
  const oldNodes = new Set(previous?.nodes ?? []);
  for (const id of now) if (!oldNodes.has(id)) candidates.add(id);

  const colorCache = new Map<FeatureId, string | null>();
  const fill = (id: FeatureId): string | null => {
    const known = colorCache.get(id);
    if (known !== undefined) return known;
    const color = port.colorOf(after, id);
    const result = color === null ? null : canonicalColor(color.fillColor);
    colorCache.set(id, result);
    return result;
  };
  // 辺を二重に見ない。先に選んだ候補との衝突は、その候補の配色で解く（固定色と候補同士の辺も既存の計画が見る）。
  for (const a of current.nodes) {
    const aAuto = now.has(a);
    const oldNeighbors = new Set(previous === null ? [] : neighborsOf(previous, a));
    for (const b of neighborsOf(current, a)) {
      if (a >= b) continue;
      const bAuto = now.has(b);
      if (!aAuto && !bAuto) continue;
      const parentA = aAuto && arrivedDomainParents.has(a);
      const parentB = bAuto && arrivedDomainParents.has(b);
      const arrivedDomainEdge = (parentA || parentB) && !oldNeighbors.has(b);
      if (!arrivedDomainEdge && (candidates.has(a) || candidates.has(b))) continue;
      const currentFill = fill(a);
      if (currentFill === null || currentFill !== fill(b)) continue;
      // 直轄領の最初の期間を延ばしたとき、国の色がその直轄領の色になる（B1000・B587）。
      // その期間だけ書ける国と新しい隣との衝突は、従来の末端の候補が既にあっても国の側で解く。
      // 元から存在する年や手動の色にはこの優先を適用しない。
      if (arrivedDomainEdge) {
        const id = !parentB ? a : !parentA ? b : preferred(a) > preferred(b) ? a : b;
        candidates.add(id);
        reconsider.add(id);
        continue;
      }
      const changedFill = (id: FeatureId): boolean => {
        const old = port.colorOf(baseline, id);
        return old === null || canonicalColor(old.fillColor) !== fill(id);
      };
      const changeA = changedFill(a);
      const changeB = changedFill(b);
      // 錨の削除・色を写す編集で、既存の辺に色の衝突が新たに生じる場合も、その色を変更した側で解く。
      if (oldNeighbors.has(b) && !changeA && !changeB && !(was.has(a) && !aAuto) && !(was.has(b) && !bAuto)) continue;
      candidates.add(!bAuto ? a : !aAuto ? b : changeA !== changeB ? (changeA ? a : b) : preferred(a) > preferred(b) ? a : b);
    }
  }
  return { targets: candidates, reconsider };
}

/**
 * 構造変更コマンドと自動再配色を、1 つの元に戻す単位に合成する（FR-94）。
 *
 * 再配色は、変更前後で再配色の入力が変わった場合にだけ実行する。
 * 入力とは、隣接関係（分割・結合・共有境界）、自動配色の対象集合（FR-100 の OFF→ON による即時再
 * 配色）、パレット（FR-109 の有効中の変更）、手動配色の隣の固定色の 4 つである。
 * 判定は、呼び出し経路ではなく 2 つの状態の {@link recolorSignature} の比較で行う（教訓 5.6、
 * 隣接グラフの署名だけではない）。発火する場合、構造変更コマンドの結果状態に対して決定的に再
 * 配色し、両手順を 1 つの `createCompositeCommand` にまとめる。
 * 元に戻すと、色と構造変更を不可分に巻き戻す。入力が 1 つも変わっていない場合（時刻移動や通常の頂点
 * 移動ではすべて等しい）、構造変更コマンドを包まずにそのまま返し、別個の色の元に戻す単位を作らない
 * （教訓 5.25、範囲を広げない）。
 *
 * @param structural 作成済みの構造変更コマンド（U26 の分割、U30 の結合、共有境界、
 * プロパティのスタイル編集）。
 * @param baseline 構造変更コマンド適用前の状態（元に戻す先）。
 * @param transition 変更前後の隣接グラフ（U10 / U11 から渡される）。
 * @param palettes 変更前後の解決済みパレット（設定、FR-109）。再配色には `current` を使う。
 * @param port 地物の色に関する境界アダプター（教訓 5.33）。
 * @param label 合成コマンドのラベル（任意。省略時は構造変更コマンドのラベルを使う）。
 * @param arrived この確定で、以前から記録のある色がその年に効くようになった面情報。存続期間の編集で
 * その年に存在するようになった面情報と、手動の色から記録済みの自動配色の色へ替わった面情報（錨編集・
 * 歴史の錨の削除・開始年の移動）である。新しい面情報とは異なり、色が新しく効くようになった期間の隣と
 * 衝突しなければ色を維持する。衝突する場合はこちらの色が変わる。
 * @param countryScope 国を含む地図のときだけ渡す。従来の末端の対象と今回の記録に色を書く優先度。
 */
export function composeWithRecolor<S>(
  structural: Command<S>,
  baseline: S,
  transition: AdjacencyTransition,
  palettes: PaletteTransition,
  port: FeatureColorPort<S>,
  label?: string,
  arrived: ReadonlySet<FeatureId> = new Set(),
  countryScope?: CountryColorScope,
): Command<S> {
  // 再配色の計画を立てるため、構造変更後の状態を求める。合成時に変更内容を構築することで、
  // execute・undo・redo を純粋な再生に保てる。構造変更コマンドは純粋なので、
  // 確認のために 1 回実行しても安全である。
  const structuralOutcome = structural.execute(baseline);
  const afterStructure = structuralOutcome.state;

  // 遅延された前のグラフは、発火判定と対象の絞り込みで 2 度作らない。
  let previous: AdjacencyGraph | null | undefined;
  const readPrevious = (): AdjacencyGraph | null => {
    if (previous === undefined) previous = typeof transition.previous === 'function' ? transition.previous() : transition.previous;
    return previous;
  };
  const compared: AdjacencyTransition = countryScope === undefined ? transition : { ...transition, previous: readPrevious };
  const legacy = countryScope?.legacyCandidates() ?? new Set<FeatureId>();
  const keepable = samePalette(palettes.previous, palettes.current) ? targetSetOf(port, baseline) : undefined;
  const country = keepable === undefined || countryScope === undefined ? undefined
    : countryColorCandidates(readPrevious(), transition.current, port, baseline, afterStructure, countryScope.preference, legacy,
      countryScope.arrivedDomainParents ?? new Set<FeatureId>());
  const candidates = country?.targets;

  if (legacy.size === 0 && (candidates === undefined || candidates.size === 0) &&
    !recolorInputChanged(compared, palettes, port, baseline, afterStructure)) {
    // 再配色の入力が変わっていないため、再配色せず余分な元に戻す単位も作らない（教訓 5.6 / 5.25）。
    return structural;
  }

  // バグ狩り 2026-11-08-4 の 1-6: 手動での塗りや削除などで再配色を実行しても、
  // 衝突していない面の色は維持する（すべてを最小番号から詰め直すと、触っていない面の色まで入れ
  // 替わっていた）。維持してよいのは、以前から自動配色の面で、パレットが変わっていない場合である。
  // パレットが変わる場合（FR-109）、新しい面情報、自動配色を有効にした面情報（FR-100）は従来どおり
  // 決め直す。
  // 戻った直轄領のための色を決める国は、隣の地物より id が小さくても元の衝突色を先に確保しない。
  const keep = country === undefined || country.reconsider.size === 0 || keepable === undefined ? keepable
    : new Set([...keepable].filter((id) => !country.reconsider.has(id)));
  const changes = planColorChanges(port, afterStructure, transition.current, palettes.current, keep, arrived, candidates);
  if (changes.length === 0) {
    // 再配色の入力は変わったが、実際に色が変わる自動配色対象はない。
    // 塗り直すものがないため、構造変更の 1 単位のままにする（空の変更を作らない）。
    return structural;
  }
  const recolor = createColorChangeCommand(port, changes);
  // B478: 色の書き込みは、同じ値であっても新しいルート状態を返す。
  // 元に戻す／やり直すでそのルートを作り直すと、ルートをキーにした共有解除のキャッシュが失われる。
  // 検証済みの構造変更と色の結果を確定用に一度だけ保持し、コマンド履歴は同じ不変のルートに戻す。
  const painted = recolor.execute(afterStructure);
  const followed = port.recoloredIds?.(afterStructure, painted.state) ?? [];
  const forward = mergeCommandResults([
    structuralOutcome.result, painted.result, createCommandResult({ survived: followed }),
  ]);
  return createStateSwapCommand(COMPOSITE_COMMAND_KIND, label ?? structural.label, baseline, painted.state, forward);
}
