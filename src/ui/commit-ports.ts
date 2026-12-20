// 確定を取り消しの履歴へ記録する入口（組み立て App.tsx が持つ recordCommand・recordCommit・recordAddCommit）の
// 関数の型。App から分けた hook がこれらを受け取るときに使う。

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

/** 確定の手続きの結果を 1 手として記録する。 */
export type RecordCommit = (
  result: ProcessResult<DomainRoot>,
  preference: NextTargetPreference | undefined,
  anchorTime: TimePoint,
) => void;

/** 追加の確定を記録し、上位領域が末端のまま残ったときの添え書きを返す。 */
export type RecordAddCommit = (
  result: ProcessResult<DomainRoot>,
  newFeatureId: FeatureId,
  preference: NextTargetPreference | undefined,
  at: TimePoint,
) => string | null;
