// U33 recolor-command adapter: compose a structural change (分割・結合・共有境界
// 成立／解消) and its auto-recolor side-effect into a SINGLE indivisible undo unit
// (FR-94 / 教訓 5.20 / 5.23, U33 受け入れ基準1・6).
//
// WHY THIS LIVES IN U33 (spec §依存 行90 / 教訓 5.33 / 5.34):
//   The concrete full-state root (U03/U08) and the structural commands (U26 分割 /
//   U30 結合) own their own state shapes. Rather than reach into them, U33 cuts a
//   MINIMAL type boundary (a `FeatureColorPort<S>` adapter) here: a structural
//   command produces the new state; this module reads the auto-color-enabled
//   features + the before/after adjacency through the port, decides whether to
//   recolor by RESULT STATE (`recolorSignature`, never a call-path flag — 教訓 5.6),
//   computes the deterministic plan (`computeColorPlan`), writes it back via
//   `applyAutoColors`, and packages BOTH steps as one `createStateSwapCommand`
//   (U12). The boundary is fixed by both-side contract tests.
//
// SINGLE UNDO UNIT (FR-94): the returned command is a composite — structure and
// recolor are evaluated on the baseline before capture; undo/redo restore the exact roots; the
// color change can never be undone independently of the structure that caused it
// ("配色だけが別アンドゥ単位にならない", AC6). When adjacency did NOT change the
// composite degrades to the structural command alone (no spurious recolor unit).
//
// PURITY (受け入れ基準6): the composed command captures the immutable before/after
// roots at build time and replays them deterministically in execute/undo/redo,
// matching the U26/U30 commands' "record then replay, never re-mint" discipline.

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
/** `Command.label` の内部の値（B7。画面の日本語は `ui/shell/command-result.ts` の写像表）。 */
export const RECOLOR_COMMAND_LABEL = 'recolor';

/**
 * The minimal state boundary the recolor adapter needs (教訓 5.33). The host
 * wires these to the real state root; both sides test against this port.
 *
 * `colorOf` reads a feature's current color info from the state; `withColor`
 * returns a NEW state with that feature's color replaced (pure, Immer-friendly).
 * `autoColorEnabledById` reports which features are auto-color targets so only
 * those are recolored (FR-101). The adapter never reaches past these.
 */
export interface FeatureColorPort<S> {
  colorOf(state: S, id: FeatureId): ColorInfo | null;
  withColor(state: S, id: FeatureId, color: ColorInfo): S;
  /**
   * 並びの順に {@link withColor} を重ねたのと **同じ状態**を、まとめて 1 度で返す（任意）。
   * 塗り直しは数千件を一度に書くことがあり、1 件ずつ書くと書くたびに状態全体を引き直す
   * （4 回目のバグ狩りの 1-2）。持たない口では 1 件ずつ書く。
   */
  withColors?(state: S, writes: readonly FeatureColorWrite[]): S;
  autoColorEnabledById(state: S): ReadonlyMap<FeatureId, boolean>;
  /**
   * `ids` の面について、{@link withColor} で書く色が効く期間に隣り合う面（任意。FR-101）。`range` が `'arrival'` なら、
   * この確定で新しく居るようになった期間だけを見る。持たない口では、色を書く年の隣だけを避ける。
   */
  periodNeighbors?(
    state: S,
    ids: ReadonlySet<FeatureId>,
    range: PeriodRange,
  ): ReadonlyMap<FeatureId, readonly PeriodNeighbor[]>;
}

/** {@link FeatureColorPort.periodNeighbors} が見る期間。`'whole'` は色が効く期間の全部。 */
export type PeriodRange = 'whole' | 'arrival';

/** {@link FeatureColorPort.withColors} に渡す 1 件の色の書き込み。 */
export interface FeatureColorWrite {
  readonly id: FeatureId;
  readonly color: ColorInfo;
}

/**
 * The before/after adjacency snapshots the recolor decision turns on (教訓 5.6).
 *
 * `previous` は遅延できる（B177）: 前グラフが要るのは「ほかの入力（対象集合・
 * パレット）が等しく、グラフ自体が等しいか・手動の隣の色が変わったか」を見る
 * ときだけなので、関数で渡せば発火が先に確定する確定では組まずに済む。
 * `null`（遅延する関数が返した場合も）は「グラフが違うことが既に分かっている」（節点や辺の集合が変わった等）
 * という意味で、発火側に倒す。
 */
export interface AdjacencyTransition {
  readonly previous: AdjacencyGraph | (() => AdjacencyGraph | null) | null;
  readonly current: AdjacencyGraph;
}

/**
 * The before/after resolved palette (FR-109). A palette change while auto-color is
 * ON must re-resolve every auto colour, so the palette is part of the recolor
 * trigger; `current` is also the palette the recolor writes from.
 */
export interface PaletteTransition {
  readonly previous: Palette;
  readonly current: Palette;
}

/** A captured before/after color for one recolored feature (undo data, 教訓 5.20). */
interface ColorChange {
  readonly id: FeatureId;
  readonly before: ColorInfo;
  readonly after: ColorInfo;
}

function touchedResult(changes: readonly ColorChange[]): CommandResult {
  const ids: DomainId[] = changes.map((c) => asFeatureId(c.id));
  // A recolor only ever touches features that already existed and still exist —
  // nothing is created or deleted. `survived` == `touched` (教訓 5.23 対称通知).
  return createCommandResult({ survived: ids });
}

/**
 * Build the pure recolor sub-command from a captured set of color changes. It
 * writes the `after` colors on execute/redo and the `before` colors on undo,
 * through the SAME port, so it is a deterministic replay (no re-computation, no
 * re-mint). Touched set is symmetric across execute/undo/redo (教訓 5.23).
 */
function createColorChangeCommand<S>(
  port: FeatureColorPort<S>,
  changes: readonly ColorChange[],
): Command<S> {
  const result = touchedResult(changes);
  const afterWrites: readonly FeatureColorWrite[] = changes.map((c) => ({ id: c.id, color: c.after }));
  const beforeWrites: readonly FeatureColorWrite[] = changes.map((c) => ({ id: c.id, color: c.before }));
  // まとめて書ける口ならまとめて書く（結果は 1 件ずつと同じ。口の約束）。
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
 * `arrived` のうち、新しく居るようになった期間のどの隣とも塗りの色が違う面。塗り直しの対象から外し、手動の色と同じく
 * 隣が避ける色として扱う。記録のある色を書き換えると、その年に歴史の錨が増えるので、ぶつからない限り触らない。
 * 見る隣は、色を書く年の隣と、新しく居るようになった期間の途中から隣り合う面。`arrived` どうしがぶつかるときは、
 * 先の 1 面だけを残す。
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
    // まだ残すと決まっていない `arrived` の隣は数えない（その隣の番で、こちらとぶつかるかを見る）。
    const counts = (n: FeatureId): boolean => !movable.has(n) || kept.has(n);
    const clashes =
      neighborsOf(graph, id).some((n) => counts(n) && fillOf(n) === fill) ||
      (later?.get(id) ?? []).some((n) => (!n.planned || counts(n.neighbor)) && canonicalColor(n.fill) === fill);
    if (!clashes) kept.add(id);
  }
  return kept;
}

/**
 * Compute the color changes the auto-recolor would make on `stateAfterStructure`,
 * given the resulting adjacency `current` and the resolved `palette`. Only
 * auto-color-enabled features whose fill/selected actually change are captured
 * (a feature already at its planned color is not "touched" — no ghost change).
 * Pure: it reads through the port and never mutates the state.
 */
function planColorChanges<S>(
  port: FeatureColorPort<S>,
  stateAfterStructure: S,
  current: AdjacencyGraph,
  palette: Palette,
  keepable: ReadonlySet<FeatureId> | undefined,
  arrived: ReadonlySet<FeatureId>,
): ColorChange[] {
  const enabled = port.autoColorEnabledById(stateAfterStructure);
  const targets = new Set<FeatureId>();
  for (const [id, on] of enabled) if (on) targets.add(id);
  for (const id of arrivedWithoutClash(port, stateAfterStructure, current, targets, arrived)) targets.delete(id);

  // Manual (non-target) nodes are FIXED-COLOUR constraints (教訓 5.13): an auto
  // target must not resolve to a manual neighbour's fill, so pin every non-target
  // node's current fill (computeColorPlan consults only a target's real neighbours).
  // Without this an auto feature whose palette index 0 colour equals a manual
  // neighbour's fill would be coloured identically to it (FR-101 auto/manual回避).
  const pinnedFillByNode = new Map<FeatureId, string>();
  for (const id of current.nodes) {
    if (targets.has(id)) continue;
    const info = port.colorOf(stateAfterStructure, id);
    if (info !== null) pinnedFillByNode.set(id, info.fillColor);
  }

  // 保ってよい面（前から自動配色の面で、パレットが変わっていない）は、いまの色を渡す。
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
    if (before === null) continue; // target not present in the state — skip.
    const after = applyAutoColors(before, featurePlan.fillColor, featurePlan.selectedColor);
    if (
      after.fillColor === before.fillColor &&
      after.selectedColor === before.selectedColor &&
      after.autoColorEnabled === before.autoColorEnabled
    ) {
      continue; // already at the planned color — not a change.
    }
    changes.push({ id, before, after });
  }
  return changes;
}

/**
 * 塗り直しの発火判定の部品（教訓 5.6）。結果が依存するのは、隣り合いのグラフ、
 * 自動配色の対象集合、パレット、対象に隣接する手動面の固定色の 4 つで、どれか
 * 1 つでも違えば結果が変わりうるので塗り直す。逆に全部等しければ塗り直さない
 * （時刻移動・頂点の座標移動で塗り直さない。教訓 5.25）。
 *
 * B177: 署名文字列を前後で作って比べる代わりに部品ごとに安い順に比べ、発火が
 * 確定した時点で前グラフ（遅延されていれば構築そのもの）を省く。
 */
function targetSetOf<S>(port: FeatureColorPort<S>, state: S): ReadonlySet<FeatureId> {
  const targets = new Set<FeatureId>();
  for (const [id, on] of port.autoColorEnabledById(state)) if (on) targets.add(id);
  return targets;
}

function sameIdSet(a: ReadonlySet<FeatureId>, b: ReadonlySet<FeatureId>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/** 対象に隣接する手動面の固定色（対象から遠い手動面の色替えでは発火させない）。 */
function pinnedFillsOf<S>(
  graph: AdjacencyGraph,
  targets: ReadonlySet<FeatureId>,
  port: FeatureColorPort<S>,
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

/** 塗り直しの入力のどれかが前後で変わったか（変われば発火）。 */
function recolorInputChanged<S>(
  transition: AdjacencyTransition,
  palettes: PaletteTransition,
  port: FeatureColorPort<S>,
  baseline: S,
  afterStructure: S,
): boolean {
  // パレット・対象集合は前グラフなしで比べられる。違えば発火確定（B177）。
  if (!samePalette(palettes.previous, palettes.current)) return true;
  const beforeTargets = targetSetOf(port, baseline);
  const afterTargets = targetSetOf(port, afterStructure);
  if (!sameIdSet(beforeTargets, afterTargets)) return true;
  // 節点の集合が変わった等、グラフが違うと既に分かっている形。
  if (transition.previous === null) return true;
  const previous =
    typeof transition.previous === 'function' ? transition.previous() : transition.previous;
  if (previous === null || (previous !== transition.current && previous.signature !== transition.current.signature)) {
    return true;
  }
  // グラフが等しいので、残りは手動の隣の固定色だけ（前後とも同じグラフで列挙できる）。
  return !samePinned(
    pinnedFillsOf(previous, beforeTargets, port, baseline),
    pinnedFillsOf(transition.current, afterTargets, port, afterStructure),
  );
}

/**
 * Compose a structural command with its auto-recolor into ONE undo unit (FR-94).
 *
 * The recolor runs IFF a recolor INPUT changed between before and after — adjacency
 * (分割・結合・共有境界), the auto-color TARGET SET (FR-100 OFF→ON 即再配色), the
 * PALETTE (FR-109 change while ON), or a manual neighbour's FIXED colour — judged by
 * comparing {@link recolorSignature} of the two states (教訓 5.6: result state, not
 * call path; NOT the adjacency signature alone). When it fires, the structural
 * command's resulting state is recolored deterministically and BOTH steps become a
 * single `createCompositeCommand`: undo reverts color then structure atomically.
 * When no recolor input changed (a time-move / plain vertex move keeps every one of
 * them equal) the structural command is returned unwrapped — no separate color unit
 * (教訓 5.25 範囲を広げない).
 *
 * @param structural  the structural command (U26 split / U30 merge / shared-
 *                    boundary / property style edit), already built.
 * @param baseline    the state BEFORE the structural command (its undo target).
 * @param transition  the before/after adjacency snapshots (from U10/U11).
 * @param palettes    the before/after resolved palette (settings / FR-109); the
 *                    `current` one is what the recolor writes from.
 * @param port        the feature-color boundary adapter (教訓 5.33).
 * @param label       optional composite label (defaults to the structural label).
 * @param arrived     この確定でその年に居るようになった、前から記録のある面（存続期間の編集）。新しい面と違い、
 *                    新しく居るようになった期間の隣とぶつからなければ色を保つ。ぶつかれば、こちらの色が変わる。
 */
export function composeWithRecolor<S>(
  structural: Command<S>,
  baseline: S,
  transition: AdjacencyTransition,
  palettes: PaletteTransition,
  port: FeatureColorPort<S>,
  label?: string,
  arrived: ReadonlySet<FeatureId> = new Set(),
): Command<S> {
  // Determine the post-structure state to plan the recolor against. Building the
  // changes here (at compose time) keeps execute/undo/redo a pure replay; the
  // structural command is pure so executing it once to inspect is safe.
  const structuralOutcome = structural.execute(baseline);
  const afterStructure = structuralOutcome.state;

  if (!recolorInputChanged(transition, palettes, port, baseline, afterStructure)) {
    // No recolor input changed → no recolor → no extra undo unit (教訓 5.6 / 5.25).
    return structural;
  }

  // バグ狩り 2026-11-08-4 の 1-6: 手で塗る・消すなどで塗り直しが走っても、**ぶつかっていない面の色は
  // 保つ**（全部を最小の番号から詰め直すと、触っていない面の色が入れ替わった）。保ってよいのは、
  // 前から自動配色の面で、パレットが変わっていないとき。パレットが変わるとき（FR-109）・新しい面・
  // 自動配色を入れた面（FR-100）は従来どおり決め直す。
  const keepable = samePalette(palettes.previous, palettes.current) ? targetSetOf(port, baseline) : undefined;
  const changes = planColorChanges(port, afterStructure, transition.current, palettes.current, keepable, arrived);
  if (changes.length === 0) {
    // A recolor input changed but no auto-color target actually changes color →
    // nothing to recolor; keep it a single structural unit (no ghost change).
    return structural;
  }
  const recolor = createColorChangeCommand(port, changes);
  // B478: 色の書き込みは同じ値でも新しい根を返す。取り消し／やり直しで
  // その根を作り直すと、根を鍵にした共有解除の控えを失う。試した構造と色の
  // 結果を一度だけ確定用に覚え、命令履歴は同じ不変の根に戻す。
  const painted = recolor.execute(afterStructure);
  const forward = mergeCommandResults([structuralOutcome.result, painted.result]);
  return createStateSwapCommand(COMPOSITE_COMMAND_KIND, label ?? structural.label, baseline, painted.state, forward);
}
