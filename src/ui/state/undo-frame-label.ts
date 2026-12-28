// 状態行の元に戻す枠に出す「何が戻るのか」（設計書 §C.8「元に戻せます: 南ケナ州の改名（Ctrl+Z）」。B10）。
//
// `Command` は操作の種類（label）しか持たない。対象の名前は確定の瞬間にしか分からない（取り消した
// あとは今の根からは引けないことがある）ので、`redo-preference.ts` と同じく **コマンドをキーに
// 覚える**。純粋な Command には載せない（表示のための値を中核へ持ち込まない）。WeakMap なので、
// 履歴から落ちたコマンドの覚えは一緒に消える。
//
// 確定の経路ごとに名前を渡す形にはしない。全部の確定が通る 1 か所で、結果の `touched` から引く
// （経路ごとに渡すと、渡し忘れた経路だけ黙って名前が出なくなる）。

import type { Command, History } from '../../domain/command/index';
import { visibleFeatureName } from '../../domain/feature';
import type { DomainId, FeatureId } from '../../domain/ids';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/serialize';
import type { TimePoint } from '../../domain/time/time-point';

import { featuresAt } from '../live-lookup';
import { commandLabelJa, RESULT_STRINGS } from '../shell/command-result';

/**
 * この確定の対象の名前。変更した地物が **1 つに定まるときだけ** 返す。2 つ以上（分割の片方・結合・
 * 自動配色で色が変わった隣など）や、名前が空なら null で、表示枠には操作名だけを出す。消えた地物は
 * 確定前のルートから取得する。
 */
export function soleTouchedFeatureName(
  touched: ReadonlySet<DomainId>,
  before: DomainProject,
  after: DomainProject,
  at: TimePoint,
): string | null {
  // `touched` は頂点などの id も含みうる（「共有を外す」では 200 個近くになる）。
  // id ごとに断面を探すと触った数×地物数になるので、断面を 1 回ずつ走査して
  // 触った地物だけを拾う。同じ id が断面に複数あれば先のものを採る（先頭一致）。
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
  // 消えた地物を拾うため確定前の根も見る。確定後だけで 2 つ見つかれば、確定前は見ない。
  if (found.size <= 1 && before !== after) collect(before);
  if (found.size !== 1) return null;
  const [namedId, name] = [...found.entries()][0]!;
  if (name === null) return null;
  if (touched.size > 1) {
    // 境の年では、編集対象の地物でも確定前後のどちらにも存在しないことがある（B392）。名前を
    // 取得できそうで、他にも id があるときだけ確認する。別の年から名前は取得しない。
    const others = new Set([...touched].filter((id) => id !== namedId));
    if (before.histories.some((history) => hasOtherTouchedFeature(history, others))) return null;
    if (before.histories !== after.histories && after.histories.some((history, index) =>
      // 同じ位置に残った同じ系列は確定前に調べた。位置が変わったものは飛ばさない。
      history !== before.histories[index] && hasOtherTouchedFeature(history, others),
    )) return null;
  }
  return name;
}

/**
 * 系列の全部の錨に載っている地物 id の覚え。歴史の錨から地物の id までは
 * 書き換えずに作り替える前提なので、同じ参照なら中身は変わらない。覚えが無いと、
 * 名前を言えそうな確定のたびに全部の歴史の全部の錨を見て回ることになる。
 */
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

/** コマンドごとの「枠に出す言葉」の覚え。 */
export interface UndoFrameLabels<S> {
  /** 確定したコマンドを、対象の名前（無ければ null）と一緒に覚える。 */
  remember(command: Command<S>, targetName: string | null): void;
  /** 操作名の代わりに表示する文言を決める（重なりの解消のように、利用者が最後に答えた内容を表示するとき）。 */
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
