// 確定を取り消しの 1 回分にする。確定の前後の記録から、増えた・減った・変わった地物を数え、
// 記録を丸ごと入れ替えるコマンドを作る。

import { createStateSwapCommand, defineCommandKind, type Command } from '../domain/command/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import type { DomainId, FeatureId } from '../domain/ids';
import type { AnchorEntry } from '../domain/anchor-series';
import { referencedVertexIds } from '../domain/feature';
import { getVertex } from '../domain/vertex';
import { compare as compareTime } from '../domain/time/normalized';
import { coordinatesEqual } from '../domain/coordinate';
import type { TimeValue } from '../domain/time/time-point';
import { featuresEqual } from '../domain/persistence/serialize';
import { type DomainRoot, calendar } from './consistency-context';

const LIVE_COMMIT_KIND = defineCommandKind('u44-live-commit');

/** 操作名を決めて、`makeCommand` を作る。 */
export function labelledMakeCommand(
  label: string,
): (baseline: DomainRoot, finalState: DomainRoot, touched: readonly FeatureId[]) => Command<DomainRoot> {
  return (baseline, finalState, touched) => makeCommand(baseline, finalState, touched, label);
}

/**
 * どこかの年の歴史の錨にある地物の id。
 *
 * 地物の増減は、系列ではなく地物の id で数える。系列の数と地物の数は同じとは限らず、
 * 系列で数えると、取り消すたびに選択が外れることがある。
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

/** 前後で書き換わった錨から、記録が変わった地物だけを集める。 */
export function changedHistoryFeatureIds(baseline: DomainRoot, finalState: DomainRoot): Set<FeatureId> {
  const changed = new Set<FeatureId>();
  const priorById = new Map(baseline.histories.map((history) => [history.featureId, history]));
  const timesEqual = (a: TimeValue | null, b: TimeValue | null): boolean =>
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
 * 確定の前後の違いを、1 つのコマンドにする。記録は書き換えないので、前と後の記録を
 * 入れ替えるだけでよい。
 *
 * `label` は操作ごとに違う値にする。同じにすると、ステータスバーを見ても何をしたのか分からない。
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
  // 分割でできた地物のように、案に無い増減も拾う。前後に残る地物では、記録が変わったもの
  // （共有頂点の座標だけが変わった隣も含む）と、操作の対象を数える。
  for (const id of finalIds) {
    if (!baselineIds.has(id)) created.add(id);
  }
  for (const id of changedHistoryFeatureIds(baseline, finalState)) {
    if (baselineIds.has(id) && finalIds.has(id)) survived.add(id);
  }
  // 確定で無くなった地物も数える。数えないと、消えた地物が選択に残る。
  for (const id of baselineIds) {
    if (!finalIds.has(id)) deleted.add(id);
  }
  for (const id of touched) {
    if (!created.has(id) && !deleted.has(id) && finalIds.has(id)) survived.add(id);
  }
  // 関わった地物のすべて。
  const touchedSet: ReadonlySet<DomainId> = new Set<DomainId>([
    ...created,
    ...survived,
    ...deleted,
  ]);
  // 取り消しは、確定の逆にする。できた地物は消え、消えた地物は戻るので、選択を直すときに使う
  // （{@link createStateSwapCommand}）。
  const forward: CommandResult = createCommandResult({
    created,
    survived,
    deleted,
    touched: touchedSet,
  });
  return createStateSwapCommand(LIVE_COMMIT_KIND, label, baseline, finalState, forward);
}
