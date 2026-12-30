// 状態行の「元に戻せます」に出す言葉。取り消した後では対象の名前を引けないことがあるので、
// 確定のときにコマンドごとに記録する。名前は、すべての確定が通る 1 か所で結果の `touched` から引く
// （経路ごとに渡すと、渡し忘れた経路だけ名前が出なくなる）。

import type { Command, History } from '../../domain/command/index';
import { visibleFeatureName } from '../../domain/feature';
import type { DomainId, FeatureId } from '../../domain/ids';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/serialize';
import type { TimePoint } from '../../domain/time/time-point';

import { featuresAt } from '../live-lookup';
import { commandLabelJa, RESULT_STRINGS } from '../shell/command-result';

/**
 * この確定で変わった地物の名前。1 つに決まらないときと、名前が空のときは null。消えた地物の
 * 名前は確定前のルート状態から引く。
 */
export function soleTouchedFeatureName(
  touched: ReadonlySet<DomainId>,
  before: DomainProject,
  after: DomainProject,
  at: TimePoint,
): string | null {
  // `touched` には頂点の id も入り、200 個近くになることがある。id ごとに探さず、断面を 1 回だけ
  // 走査する。
  const found = new Map<FeatureId, string | null>();
  const collect = (root: DomainProject): void => {
    for (const feature of featuresAt(root, at)) {
      if (touched.has(feature.id) && !found.has(feature.id)) {
        found.set(feature.id, visibleFeatureName(feature));
        if (found.size > 1) return;
      }
    }
  };
  collect(after);
  // 消えた地物を拾うため、確定前も見る。確定後だけで 2 つ見つかれば見ない。
  if (found.size <= 1 && before !== after) collect(before);
  if (found.size !== 1) return null;
  const [namedId, name] = [...found.entries()][0]!;
  if (name === null) return null;
  if (touched.size > 1) {
    // 編集した地物が、確定の前後どちらの状態にも存在しないことがある。ほかにも id があるときだけ
    // 確かめる。
    const others = new Set([...touched].filter((id) => id !== namedId));
    if (before.histories.some((history) => hasOtherTouchedFeature(history, others))) return null;
    if (before.histories !== after.histories && after.histories.some((history, index) =>
      // 同じ位置に残った同じ系列は確定前に調べた。位置が変わったものは飛ばさない。
      history !== before.histories[index] && hasOtherTouchedFeature(history, others),
    )) return null;
  }
  return name;
}

/** 歴史ごとの地物の id のキャッシュ。歴史は書き換えずに作り直すので、参照が同じなら中身も同じ。 */
const featureIdsByHistory = new WeakMap<FeatureHistory, ReadonlySet<FeatureId>>();

function featureIdsOf(history: FeatureHistory): ReadonlySet<FeatureId> {
  const remembered = featureIdsByHistory.get(history);
  if (remembered !== undefined) return remembered;
  const ids = new Set<FeatureId>();
  for (const { anchor } of history.series.entries) {
    for (const feature of anchor.snapshot.features) ids.add(feature.id);
  }
  featureIdsByHistory.set(history, ids);
  return ids;
}

function hasOtherTouchedFeature(
  history: FeatureHistory,
  others: ReadonlySet<DomainId>,
): boolean {
  const ids = featureIdsOf(history);
  // 要素数の少ないほうを回す。ふつうの系列が持つ地物 id は 1 つだけである。
  if (ids.size <= others.size) {
    for (const id of ids) if (others.has(id)) return true;
    return false;
  }
  for (const id of others) if (ids.has(id as FeatureId)) return true;
  return false;
}

export interface UndoFrameLabels<S> {
  /** 確定したコマンドを、対象の名前（無ければ null）と一緒に覚える。 */
  remember(command: Command<S>, targetName: string | null): void;
  /** 操作名の代わりに出す文言を決める。 */
  rename(command: Command<S>, text: string): void;
  /** このコマンドを言う言葉。覚えが無ければ操作名だけ。 */
  labelOf(command: Command<S> | undefined): string;
  /**
   * 枠に出す言葉。戻せるものが履歴に無ければ null。
   *
   * `nextUndoIsElsewhere` が真のとき、次の Ctrl+Z は履歴ではなく別のもの（消した測量の線・道具の
   * 打った点）を戻す。履歴の先頭の名前を言うと嘘になるので null を返し、枠は可否だけを言う。
   */
  frameLabel(history: History<S>, nextUndoIsElsewhere: boolean): string | null;
}

export function createUndoFrameLabels<S>(): UndoFrameLabels<S> {
  const byCommand = new WeakMap<Command<S>, string>();
  const labelOf = (command: Command<S> | undefined): string => {
    if (command === undefined) return commandLabelJa(undefined);
    return byCommand.get(command) ?? commandLabelJa(command.label);
  };
  return {
    remember(command, targetName): void {
      byCommand.set(command, RESULT_STRINGS.undoTarget(commandLabelJa(command.label), targetName));
    },
    rename(command, text): void {
      byCommand.set(command, text);
    },
    labelOf,
    frameLabel(history, nextUndoIsElsewhere): string | null {
      if (nextUndoIsElsewhere) return null;
      const top = history.undoStack.at(-1);
      return top === undefined ? null : labelOf(top);
    },
  };
}
