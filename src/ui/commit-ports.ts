// 確定を取り消しの履歴へ記録する関数の型。App から分けた hook が受け取るときに使う。

import type { Command } from '../domain/command/index';
import type { ProcessResult } from '../domain/consistency/index';
import type { FeatureId } from '../domain/ids';
import type { NextTargetPreference } from '../domain/selection';
import type { TimePoint } from '../domain/time/time-point';
import type { DomainRoot } from './consistency-context';

/** 命令を 1 手として記録する（記録したら真）。 */
export type RecordCommand = (
  command: Command<DomainRoot>,
  preference: NextTargetPreference | undefined,
  anchorTime: TimePoint,
  undoLabelTime?: TimePoint,
  preparedCommand?: Command<DomainRoot>,
) => boolean;

export interface RecordCommitOptions {
  /** コマンドがすでに自動配色を含むか。真なら配色し直さない。 */
  readonly recolored?: boolean | undefined;
  /**
   * 合体（結合）で 1 つになった対象の地物。「どの年にも存在しなくなった集約地物」の文面では
   * 数えない。
   */
  readonly mergedAwayIds?: readonly FeatureId[] | undefined;
  /** 存続期間の編集で編集した地物。どの年にも存在しなくなったときの文面で、理由を示さない。 */
  readonly editedFeatureId?: FeatureId | undefined;
}

/**
 * 確定の結果を 1 回の取り消し単位として記録し、ステータスバーに表示する。上位領域がどの年にも
 * 存在しなくなった場合は、そのメッセージを結果の後ろに追加し、同じメッセージを返す（該当しなければ
 * 空文字）。結果メッセージを上書きする呼び出し側は、返されたメッセージを後ろに追加する。
 */
export type RecordCommit = (
  result: ProcessResult<DomainRoot>,
  preference: NextTargetPreference | undefined,
  anchorTime: TimePoint,
  options?: RecordCommitOptions,
) => string;

/**
 * 追加の確定を記録する。`parentNote` は上位領域を整えられなかったときのメッセージ、`gone` は
 * {@link RecordCommit} が返すメッセージ、`depthNote` は選択を外すと深さによって見えなくなるときの
 * メッセージ。
 */
export type RecordAddCommit = (
  result: ProcessResult<DomainRoot>,
  newFeatureId: FeatureId,
  preference: NextTargetPreference | undefined,
  at: TimePoint,
) => { readonly parentNote: string | null; readonly depthNote: string | null; readonly gone: string };
