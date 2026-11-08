// UI layer (property): 地物の「続く」行の文を、錨の並びから 1 本で作る（バグ狩り 2026-11-08-4 の 1-7）。
//
// 右の欄（`PropertyPanel` の「続く」）と詳細のパネルが **同じ文** を出すための 1 本。以前は右の欄が
// 自分で組み、パネルは飾りの属性（開始年・終了年）を出していたので、終わらせた地物でもパネルだけ
// 「終了年 9999年」と言った（教訓 5.44）。

import type { AnchorEntry } from '../../domain/anchor-series';
import type { FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';

import { formatTimePoint } from '../timeline/time-display';

import { existenceRunsOf } from './anchor-diff';
import { PROPERTY_STRINGS } from './messages';

/**
 * 「0年 → 2000年、3000年 → 継続中」のように穴を隠さず 1 行にする。地物がどの錨にも居なければ
 * `undefined`（行ごと出さない）。
 */
export function existenceLabelOf(
  entries: readonly AnchorEntry[],
  featureId: FeatureId,
  calendar: Calendar,
): string | undefined {
  const runs = existenceRunsOf(entries, featureId, calendar);
  if (runs.length === 0) return undefined;
  return runs
    .map((run) => {
      const end = run.end === null ? PROPERTY_STRINGS.existenceOpenEnd : formatTimePoint(run.end);
      return `${formatTimePoint(run.start)} → ${end}`;
    })
    .join(PROPERTY_STRINGS.existenceRunSeparator);
}
