// 確定処理のバインディング（`consistency-binding.ts` ほか）が共通に使う、根の型・根の読み取り
// 口・暦。循環を作らないよう、ここからバインディングのファイルは読み込まない。

import type { RingId, VertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar, type Calendar } from '../domain/time/calendar';

export type DomainRoot = DomainProject;

/**
 * 根の読み取りと ID の採番の口。根は処理を始めるときに読み、ここからは書き戻さない。書き込むのは
 * `onCommitted` だけ。
 */
export interface DomainRootAccess {
  readonly getRoot: () => DomainRoot;
  /** 重なりの解決の書き戻しで使う。 */
  readonly nextVertexId?: () => VertexId;
  /** 重なりの解決の書き戻しで使う。 */
  readonly nextRingId?: () => RingId;
}

export const calendar: Calendar = getCalendar('gregorian');
