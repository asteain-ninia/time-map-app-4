// 確定を取り消しの履歴へ記録する入口（`state/useEditHistory.ts` の recordCommand・recordCommit と、`useToolHost.ts` の
// recordAddCommit）の関数の型。組み立て（App.tsx）から分けた hook が、これらを受け取るときに使う。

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

/** {@link RecordCommit} の任意の入力。 */
export interface RecordCommitOptions {
  /** 命令がもう自動配色を含むか（真なら合わせ直さない）。 */
  readonly recolored?: boolean | undefined;
  /** 合体（結合）の対象に選ばれて 1 つになった地物。どの年にも存在しなくなった集約地物の文で数えない。 */
  readonly mergedAwayIds?: readonly FeatureId[] | undefined;
}

/**
 * 確定の手続きの結果を 1 手として記録し、画面下の結果欄に表示する。確定で上位領域がどの年にも存在しなくなったら、
 * その文（`goneAggregatesStatus`）を結果の後ろに続け、同じ文を返す（無ければ空文字）。結果の文を自分の文で
 * 上書きする呼び出し側は、返った文を後ろに続ける。
 */
export type RecordCommit = (
  result: ProcessResult<DomainRoot>,
  preference: NextTargetPreference | undefined,
  anchorTime: TimePoint,
  options?: RecordCommitOptions,
) => string;

/**
 * 追加の確定を記録し、上位領域が末端のまま残ったときの添え書き `parentNote` と、{@link RecordCommit} の返す文 `gone` を
 * 返す。選択を外すと深さで見えなくなるときの添え書きは `depthNote`。
 */
export type RecordAddCommit = (
  result: ProcessResult<DomainRoot>,
  newFeatureId: FeatureId,
  preference: NextTargetPreference | undefined,
  at: TimePoint,
) => { readonly parentNote: string | null; readonly depthNote: string | null; readonly gone: string };
