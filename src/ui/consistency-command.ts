// 確定の取り消し単位（U12）: 前後の根から地物の増減と記録の変わった地物を数え、根を丸ごと入れ替える
// 1 つのコマンドにする。確定の束ね（`consistency-binding.ts`）と全部の年の削除が使う。

import { createStateSwapCommand, defineCommandKind, type Command } from '../domain/command/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import type { DomainId, FeatureId } from '../domain/ids';
import type { AnchorEntry } from '../domain/anchor-series';
import { referencedVertexIds } from '../domain/feature';
import { getVertex } from '../domain/vertex';
import { compare as compareTime } from '../domain/time/normalized';
import { coordinatesEqual } from '../domain/coordinate';
import type { TimePoint } from '../domain/time/time-point';
import { featuresEqual } from '../domain/persistence/serialize';
import { type DomainRoot, calendar } from './consistency-context';

const LIVE_COMMIT_KIND = defineCommandKind('u44-live-commit');

/**
 * 自動の配色が、この確定でできた地物の後の年の歴史の錨にも色を付ける確定の印（`coloring/recolor-binding.ts` が読む）。
 * 命令の `kind` は合成の命令に包まれて外から読めないので、命令に印を持たせる。
 */
export interface LaterAnchorColoring {
  readonly colorsBornFeaturesIntoLaterAnchors: true;
}

export const COLORS_BORN_FEATURES_INTO_LATER_ANCHORS: LaterAnchorColoring = { colorsBornFeaturesIntoLaterAnchors: true };

/** `command` が {@link LaterAnchorColoring} の印を持つか。 */
export function colorsBornFeaturesIntoLaterAnchors(command: Command<DomainRoot>): boolean {
  return 'colorsBornFeaturesIntoLaterAnchors' in command && command.colorsBornFeaturesIntoLaterAnchors === true;
}

/**
 * 確定経路ごとの `makeCommand` を作る。ポートの形（baseline / finalState / touched）は
 * U13 の契約なので変えず、label と印（{@link LaterAnchorColoring}）だけを束ねの側で固定する。
 */
export function labelledMakeCommand(
  label: string,
  mark?: LaterAnchorColoring,
): (baseline: DomainRoot, finalState: DomainRoot, touched: readonly FeatureId[]) => Command<DomainRoot> {
  return (baseline, finalState, touched) => {
    const command = makeCommand(baseline, finalState, touched, label);
    return mark === undefined ? command : { ...command, ...mark };
  };
}

/**
 * どこかの年の錨に居る地物の id（系列の持ち主と、錨に載っている地物）。
 *
 * **地物の増減は地物の id で数える**（増分 7 の手直し 2 回目 / 設計適合 指摘 2）。旧版は系列の id の差で数えて
 * いたので、系列の数と地物の数がずれる形（下位領域の記録が上位領域の錨の中にあった頃の、所属変更で系列が 1 本
 * 増える形）で、取り消しのたびに選択が外れていた。母集合は `App` の `liveFeatureIds`（決定 (10)）と同じ
 * 「どこかの年に居る地物」。
 */
function featureIdsInHistories(root: DomainRoot): Set<FeatureId> {
  const ids = new Set<FeatureId>();
  for (const history of root.histories) {
    ids.add(history.featureId);
    for (const entry of history.series.entries) {
      for (const f of entry.anchor.snapshot.features) ids.add(f.id);
    }
  }
  return ids;
}

/** 前後で書き換わった錨から、記録が変わった地物だけを集める（B387）。 */
export function changedHistoryFeatureIds(baseline: DomainRoot, finalState: DomainRoot): Set<FeatureId> {
  const changed = new Set<FeatureId>();
  const priorById = new Map(baseline.histories.map((history) => [history.featureId, history]));
  const timesEqual = (a: TimePoint | null, b: TimePoint | null): boolean =>
    a === b || (a !== null && b !== null && compareTime(a, b, calendar) === 0);
  const compareEntry = (owner: FeatureId, a: AnchorEntry | undefined, b: AnchorEntry | undefined): void => {
    if (a === b) return;
    const before = a?.anchor.snapshot;
    const after = b?.anchor.snapshot;
    if (a === undefined || b === undefined || !timesEqual(a.start, b.start) || !timesEqual(a.end, b.end)) {
      // 空の錨も系列の持ち主の存続期間を変える記録になる。
      if (before?.features.length === 0 || after?.features.length === 0) changed.add(owner);
      for (const feature of before?.features ?? []) changed.add(feature.id);
      for (const feature of after?.features ?? []) changed.add(feature.id);
      return;
    }
    if (before === after || before === undefined || after === undefined) return;
    const prior = new Map(before.features.map((feature) => [feature.id, feature]));
    for (const feature of after.features) {
      const old = prior.get(feature.id);
      prior.delete(feature.id);
      if (
        (old !== feature && (old === undefined || !featuresEqual(old, feature))) ||
        (before.vertices !== after.vertices && referencedVertexIds(feature).some((id) => {
          const av = getVertex(before.vertices, id);
          const bv = getVertex(after.vertices, id);
          return av !== bv && (av === undefined || bv === undefined || !coordinatesEqual(av.coordinate, bv.coordinate));
        }))
      ) {
        changed.add(feature.id);
      }
    }
    for (const id of prior.keys()) changed.add(id);
  };
  for (const history of finalState.histories) {
    const before = priorById.get(history.featureId);
    priorById.delete(history.featureId);
    if (before?.series === history.series) continue;
    const prior = new Map(before?.series.entries.map((entry) => [entry.anchor.id, entry]));
    for (const entry of history.series.entries) {
      compareEntry(history.featureId, prior.get(entry.anchor.id), entry);
      prior.delete(entry.anchor.id);
    }
    for (const entry of prior.values()) compareEntry(history.featureId, entry, undefined);
  }
  for (const history of priorById.values()) {
    for (const entry of history.series.entries) compareEntry(history.featureId, entry, undefined);
  }
  return changed;
}

/**
 * U12 — wrap the net change (baseline → finalState) as ONE indivisible command
 * (single undo unit, FR-73 / FR-94). The orchestrator hands the baseline and
 * final state plus the touched feature ids; the command is a whole-state swap
 * (the domain root is immutable, so execute returns the captured final and undo
 * restores the captured baseline — a deterministic replay, 教訓 5.20).
 *
 * `label` は **確定経路ごとに違う**（{@link labelledMakeCommand}）。以前はこの関数を
 * 共有する 6 つの束ね（追加・素性の変更・分割・穴あけ・結合・所属変更）が揃って
 * `'edit'` を入れていたため、面を 1 つ追加しただけで状態行に「素性の変更を行いました」と
 * 出て、**何をしたのかが読み取れなかった**（実データで確認）。値は
 * `shell/command-result.ts` の {@link UI_COMMAND_LABEL} が唯一の定義箇所で、同じ
 * module の写像表が画面へ出す日本語を決める（教訓 5.51 出口 1 か所で写像する）。
 */
function makeCommand(
  baseline: DomainRoot,
  finalState: DomainRoot,
  touched: readonly FeatureId[],
  label: string,
): Command<DomainRoot> {
  const baselineIds = featureIdsInHistories(baseline);
  const finalIds = featureIdsInHistories(finalState);
  const created = new Set<DomainId>();
  const survived = new Set<DomainId>();
  const deleted = new Set<DomainId>();
  // 分割で生まれる非継承側など、提案にない増減も履歴の地物 id の差から拾う。
  // 前後に残る地物では、記録が変わったもの（共有頂点の座標だけが変わる隣も含む）と、
  // 明示された操作対象（提案の地物・記録が変わらない競合解決の参加者も含む）を数える。
  for (const id of finalIds) {
    if (!baselineIds.has(id)) created.add(id);
  }
  for (const id of changedHistoryFeatureIds(baseline, finalState)) {
    if (baselineIds.has(id) && finalIds.has(id)) survived.add(id);
  }
  // ring-edit deletion-ghost fix (整合レビュー): report ids that were in the baseline
  // histories but are GONE from the final histories as `deleted`, symmetric to the
  // created delta above. This shared command path is also the ring-edit confirm path,
  // where a last-territory delete removes the leaf's history wholesale; without a
  // `deleted` set reresolveAfterStructureChange Step 1 could not drop the removed leaf
  // from the selection and it lingered as a ghost activeFeature (createDeleteFeature
  // CommandForRoot already warned about exactly this omission). merge (N→1 folds the
  // N targets away) / split / reparent see the SAME derivation: an id gone from the
  // final histories is genuinely deleted, so reporting it is correct for every path —
  // merge still promotes its resultFeatureId via the caller's `preference` (Step 2),
  // which runs AFTER the deleted-prune (Step 1), so the merged result stays selected.
  for (const id of baselineIds) {
    if (!finalIds.has(id)) deleted.add(id);
  }
  for (const id of touched) {
    if (!created.has(id) && !deleted.has(id) && finalIds.has(id)) survived.add(id);
  }
  // The full touched set = every id that participated (created ∪ survived ∪ deleted).
  const touchedSet: ReadonlySet<DomainId> = new Set<DomainId>([
    ...created,
    ...survived,
    ...deleted,
  ]);
  // 取り消しは対称（教訓 5.23）: 生まれたものは消え、消えたものは戻るので、選択の洗い直しが消えた id を外し、
  // 戻った id を選び直せる（{@link createStateSwapCommand}）。
  const forward: CommandResult = createCommandResult({
    created,
    survived,
    deleted,
    touched: touchedSet,
  });
  return createStateSwapCommand(LIVE_COMMIT_KIND, label, baseline, finalState, forward);
}
