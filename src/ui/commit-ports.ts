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

/** 確定の手続きの結果を 1 手として記録する。`recolored` は、命令がもう自動配色を含むか（真なら合わせ直さない）。 */
export type RecordCommit = (
  result: ProcessResult<DomainRoot>,
  preference: NextTargetPreference | undefined,
  anchorTime: TimePoint,
  recolored?: boolean,
) => void;

/** 追加の確定を記録し、上位領域が末端のまま残ったときの添え書きを返す。 */
export type RecordAddCommit = (
  result: ProcessResult<DomainRoot>,
  newFeatureId: FeatureId,
  preference: NextTargetPreference | undefined,
  at: TimePoint,
) => string | null;
