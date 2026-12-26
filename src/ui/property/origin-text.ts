// 右サイドバーの、分割・穴あけ・合体（結合）のつながりの 1 行（B731）。記録の読み方は `domain/feature-origin.ts`。純粋。

import type { OriginEvent } from '../../domain/feature-origin';

import { FEATURE_NAME_TEXT } from '../strings';
import { formatTimePoint } from '../timeline/time-display';

import { ORIGIN_STRINGS } from './origin-strings';

/** 「1500年に「A」から分割」「1500年に「A」と「B」を結合」のような 1 行。 */
export function originText(event: OriginEvent): string {
  const names = event.names
    .map((name) => FEATURE_NAME_TEXT.quoted(name))
    .join(event.names.length === 2 ? ORIGIN_STRINGS.joinTwo : ORIGIN_STRINGS.joinMany);
  return ORIGIN_STRINGS.phrase[event.side][event.kind](formatTimePoint(event.at), names);
}
