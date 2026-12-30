// 編集と、それに伴う自動の再配色を、1 回で元に戻せる操作にまとめる。
//
// 再配色をするかどうかは、編集の前後の隣接・自動配色の面・パレット・隣の手動の色を比べて決める。
// どれも変わっていなければ、渡された編集をそのまま返す。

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
/** 内部の名前。画面の文は `ui/shell/command-result.ts` が決める。 */
export const RECOLOR_COMMAND_LABEL = 'recolor';

/** 再配色が、状態から色を読み書きするための口。 */
export interface FeatureColorPort<S> {
  colorOf(state: S, id: FeatureId): ColorInfo | null;
  withColor(state: S, id: FeatureId, color: ColorInfo): S;
  /**
   * 色をまとめて書く。1 件ずつ書いた場合と同じ結果になる。数千件を 1 件ずつ書くと、
   * そのたびに状態全体を作り直すことになる。無ければ 1 件ずつ書く。
   */
  withColors?(state: S, writes: readonly FeatureColorWrite[]): S;
  autoColorEnabledById(state: S): ReadonlyMap<FeatureId, boolean>;
  /** 色の記録の書き込みに付いて行った地物も、取り消しを含む対称な通知へ加える。 */
  recoloredIds?(before: S, after: S): readonly FeatureId[];
  /**
   * `ids` の面について、書き込む色が有効な間に隣接する面を返す。`range` が `'arrival'` なら、この
   * 確定で新しく存在するようになった期間だけを見る。
   */
  periodNeighbors?(
    state: S,
    ids: ReadonlySet<FeatureId>,
    range: PeriodRange,
  ): ReadonlyMap<FeatureId, readonly PeriodNeighbor[]>;
}

/** {@link FeatureColorPort.periodNeighbors} が見る期間。`'whole'` は、色が有効な期間の全体。 */
export type PeriodRange = 'whole' | 'arrival';

/** {@link FeatureColorPort.withColors} に渡す、色の書き込み 1 件。 */
export interface FeatureColorWrite {
  readonly id: FeatureId;
  readonly color: ColorInfo;
}

/**
 * 編集の前後の隣接グラフ。`previous` を関数で渡すと、必要なときだけ作る。`null` は、編集前と
 * 違うことがすでに分かっていることを示す。
 */
export interface AdjacencyTransition {
  readonly previous: AdjacencyGraph | (() => AdjacencyGraph | null) | null;
  readonly current: AdjacencyGraph;
}

/** 編集の前後のパレット。パレットが変わったら、自動の色を全部決め直す。 */
export interface PaletteTransition {
  readonly previous: Palette;
  readonly current: Palette;
}

/** 1 つの地物の、変更の前後の色。 */
interface ColorChange {
  readonly id: FeatureId;
  readonly before: ColorInfo;
  readonly after: ColorInfo;
}

function touchedResult(changes: readonly ColorChange[]): CommandResult {
  const ids: DomainId[] = changes.map((c) => asFeatureId(c.id));
  return createCommandResult({ survived: ids });
}

/** 色の変更を行うコマンド。実行とやり直しは `after` を、元に戻すは `before` を書く。 */
function createColorChangeCommand<S>(
  port: FeatureColorPort<S>,
  changes: readonly ColorChange[],
): Command<S> {
  const result = touchedResult(changes);
  const afterWrites: readonly FeatureColorWrite[] = changes.map((c) => ({ id: c.id, color: c.after }));
  const beforeWrites: readonly FeatureColorWrite[] = changes.map((c) => ({ id: c.id, color: c.before }));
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
 * `arrived` のうち、色が新しく有効になる期間のどの隣接面とも色が違う面を返す。これらの色は変えず、
 * 隣接面が避ける色として扱う。色を書き換えると、その年に歴史の錨が増えるからである。`arrived`
 * どうしが同じ色なら、先に調べた 1 つだけを残す。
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
    // まだ残すと決まっていない `arrived` の隣は数えない。その隣を調べるときに比べる。
    const counts = (n: FeatureId): boolean => !movable.has(n) || kept.has(n);
    const clashes =
      neighborsOf(graph, id).some((n) => counts(n) && fillOf(n) === fill) ||
      (later?.get(id) ?? []).some((n) => (!n.planned || counts(n.neighbor)) && canonicalColor(n.fill) === fill);
    if (!clashes) kept.add(id);
  }
  return kept;
}

/** 再配色で変わる色を求める。もう計画どおりの色の面は入れない。 */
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

  // 手動の色の面の塗り。隣の自動配色の面が、同じ色を避ける。
  const pinnedFillByNode = new Map<FeatureId, string>();
  for (const id of current.nodes) {
    if (targets.has(id)) continue;
    const info = port.colorOf(stateAfterStructure, id);
    if (info !== null) pinnedFillByNode.set(id, info.fillColor);
  }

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

/** 自動配色が有効な地物。 */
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

/** 自動配色の面の隣にある、手動の色の面の塗り。離れた所の手動の色が変わっても、再配色はしない。 */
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
  // パレットと対象集合は前のグラフなしで比較できる。異なれば発火が確定する。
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
  // 隣接が同じなので、残りは隣の手動の色だけを比べればよい。
  return !samePinned(
    pinnedFillsOf(previous, beforeTargets, port, baseline),
    pinnedFillsOf(transition.current, afterTargets, port, afterStructure),
  );
}

/**
 * 国を含む地図で、どの面の色を決め直すかを判定する。今回の編集で新しく衝突した所と、新しい
 * 自動配色の面だけを決め直す。消えた国や、前からある衝突では、関係のない面の色を変えない。両側とも
 * 自動配色なら、その年に歴史の錨があり今回の編集を受けた側を選び、同じ条件なら並びの後ろの側を
 * 選ぶ。パレットの変更では全部を決め直す。
 */
export interface CountryColorScope {
  readonly preference: (id: FeatureId) => number;
  /** 末端地物の隣接だけで見ても塗り直すときの、その対象。 */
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
  // 同じ辺を 2 回見ない。先に選んだ面との衝突は、その面の色を決めるときに解く。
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
      // 直轄領の最初の期間を延ばすと、国の色がその直轄領に付く。その期間に新しい隣と衝突したら、
      // 国の側の色を変える。前からあった年と手動の色では、国を優先しない。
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
      // 歴史の錨の削除や、色を写す編集で、既存の隣接面と新しく同じ色になったときも、色が変わった
      // 側で衝突を解消する。
      if (oldNeighbors.has(b) && !changeA && !changeB && !(was.has(a) && !aAuto) && !(was.has(b) && !bAuto)) continue;
      candidates.add(!bAuto ? a : !aAuto ? b : changeA !== changeB ? (changeA ? a : b) : preferred(a) > preferred(b) ? a : b);
    }
  }
  return { targets: candidates, reconsider };
}

/**
 * 編集と自動の再配色を、1 回で元に戻せる 1 つのコマンドにまとめる。
 *
 * 再配色をするのは、隣接、自動配色の面、パレット、隣の手動の色のどれかが変わったときだけである。
 * どれも変わっていなければ、`structural` をそのまま返す。
 *
 * @param structural 編集のコマンド
 *
 * @param baseline 編集の前の状態
 *
 * @param transition 編集の前後の隣接グラフ
 *
 * @param palettes 編集の前後のパレット
 *
 * @param port 色を読み書きする口
 *
 * @param label コマンドの名前。省略すると `structural` の名前
 *
 * @param arrived この確定で、記録済みの色がその年に効くようになった面。新しい面と違い、
 * 隣と同じ色にならなければ色を保つ
 *
 * @param countryScope 国を含む地図のときだけ渡す。どの面に色を書くかの優先順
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
    // 再配色の入力が変わっていないため、再配色せず余分な元に戻す単位も作らない。
    return structural;
  }

  // 手動の色の変更や削除で塗り直すときも、隣と同じ色でない面の色は保つ。全部を小さい番号から詰め
  // 直すと、触っていない面の色まで変わる。保てるのは、前から自動配色で、パレットが変わっていない
  // 面だけである。直轄領のために色を決め直す国は、先に元の色を取らない。
  const keep = country === undefined || country.reconsider.size === 0 || keepable === undefined ? keepable
    : new Set([...keepable].filter((id) => !country.reconsider.has(id)));
  const changes = planColorChanges(port, afterStructure, transition.current, palettes.current, keep, arrived, candidates);
  if (changes.length === 0) {
    // 実際に変わる色は無い。
    return structural;
  }
  const recolor = createColorChangeCommand(port, changes);
  // 同じ値を書き込んでも新しい状態が作られ、状態ごとに保持した共有解除の結果が使えなくなる。色を
  // 付けた状態を 1 度だけ作って保持し、履歴では同じ状態へ戻す。
  const painted = recolor.execute(afterStructure);
  const followed = port.recoloredIds?.(afterStructure, painted.state) ?? [];
  const forward = mergeCommandResults([
    structuralOutcome.result, painted.result, createCommandResult({ survived: followed }),
  ]);
  return createStateSwapCommand(COMPOSITE_COMMAND_KIND, label ?? structural.label, baseline, painted.state, forward);
}
