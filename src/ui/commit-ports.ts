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
   * 合体（結合）で 1 つになった対象の地物。「どの年にも存在しなくなった集約地物」の文で
   * 数えない。
   */
  readonly mergedAwayIds?: readonly FeatureId[] | undefined;
}

/**
 * 確定の結果を 1 回の取り消しの単位として記録し、状態行に出す。上位領域がどの年にも
 * 存在しなくなったら、その文を結果の後ろに続け、同じ文を返す（無ければ空文字）。
 * 結果の文を上書きする呼び出し側は、返った文を後ろに続ける。
 */
export type RecordCommit = (
  result: ProcessResult<DomainRoot>,
  preference: NextTargetPreference | undefined,
  anchorTime: TimePoint,
  options?: RecordCommitOptions,
) => string;

/**
 * 追加の確定を記録する。`parentNote` は上位領域を整えられなかったときの文、`gone` は
 * {@link RecordCommit} が返す文、`depthNote` は選択を外すと深さで見えなくなるときの文。
 */
export type RecordAddCommit = (
  result: ProcessResult<DomainRoot>,
  newFeatureId: FeatureId,
  preference: NextTargetPreference | undefined,
  at: TimePoint,
) => { readonly parentNote: string | null; readonly depthNote: string | null; readonly gone: string };
