// 検査専用：実際に確定した前後の記録を、表示用の仮名を通さずに比較する。
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { classify, collectDeltas, formatChanges } from './record-deltas';

export function affiliationRecordChanges(before: DomainProject, after: DomainProject, calendar: Calendar) {
  const deltas = collectDeltas(before, after, calendar);
  return deltas === null ? null : classify(deltas);
}
export function affiliationRecordPreview(before: DomainProject, after: DomainProject, calendar: Calendar): readonly string[] | null {
  const changes = affiliationRecordChanges(before, after, calendar);
  return changes === null ? null : formatChanges(changes, calendar);
}
