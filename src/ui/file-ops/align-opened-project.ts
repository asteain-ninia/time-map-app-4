// 開いたプロジェクトを、検査の前に、利用者に確認せずにそろえる。開く処理（`file-commands.ts`）と、
// 往復の検査が使う。

import { alignPoleCorners } from '../../domain/editing/align-pole-corners';
import { withCanonicalWholeWorld } from '../../domain/editing/whole-world-outline';
import { autoRepairOnLoad } from '../../domain/persistence/repair';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';

export interface OpenedProject {
  readonly project: DomainProject;
  /** 輪郭の書き方をそろえたために、ファイルと中身が違う。 */
  readonly rewritten: boolean;
  /** 下位領域ごとの歴史の錨へ移した・まとめた件数。 */
  readonly moved: number;
}

export function alignOpenedProject(loaded: DomainProject, calendar: Calendar): OpenedProject {
  const auto = autoRepairOnLoad(loaded, calendar);
  // 極に触れる輪は、極の点を両隣の頂点の経線の上に置いて記録する（技術方針 §6.27）。
  // そろっていなければ、ここでそろえる。世界の全部を囲む外周の書き方（`whole-world-outline.ts`）も
  // 同じ。
  const outlined = withCanonicalWholeWorld(auto.project);
  const project = alignPoleCorners({ ...outlined, histories: [] }, outlined, calendar);
  return { project, rewritten: project !== auto.project, moved: auto.createdCount + auto.mergedCount };
}
