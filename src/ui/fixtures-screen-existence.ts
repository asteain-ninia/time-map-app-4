// 単体の確かめ: 画面が「その地物がどの年に存在するか」を答える所は、地図・一覧（その年の断面 `featuresAt`）と同じ年を
// 答える（問 2 の段 Q2-2）。確定を重ねる性質テストが、全部の確定の後に呼ぶ。
//
// 見る読み手: 右の欄と時間軸の見出しの状態（`existenceStatusAt`）・［○年に終わったことにする］を押せるか
// （`endHereTargetOf`）・選んでいる印（`featureExistsInAnyYear`）・「続く」の行（`detailLifetimeLabel`。右の欄と同じ文）。
// 時間軸の存在の帯は、「続く」の行と同じ区間から描く。
//
// 今の確定は自動の消滅を記録へ書く（記録を切る）ので、断面から落ちる地物（データ整合性チェックが言う形。
// `domain/hierarchy/fixtures-existence.ts` の `unexplainedSliceDifferences` が説明する）を除けば、「続く」の行は記録の
// 区間から作った文と同じになる。

import { featurePresence } from '../domain/affiliation/interval-edit';
import { featuresDroppedSomewhere } from '../domain/hierarchy/fixtures-existence';
import type { FeatureId } from '../domain/ids';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import type { DomainProject } from '../domain/persistence/serialize';
import type { Calendar } from '../domain/time/calendar';

import { createLiveExistenceResolver } from './live-existence';
import { featureByIdAt, liveExistenceIndex } from './live-lookup';
import { detailLifetimeLabel } from './property/detail-lifetime';
import { existenceLabelOf } from './property/existence-label';
import { existenceStatusAt } from './property/existence-status';
import { endHereTargetOf } from './property/interval-edit';

/** 画面の読み手の答えが、地図・一覧（と、落ちない地物では記録の区間）と食い違う所（文字列。無ければ空）。 */
export function screenReaderMismatches(root: DomainProject, calendar: Calendar): string[] {
  const out: string[] = [];
  const index = liveExistenceIndex(root, calendar);
  const ids = new Set<FeatureId>();
  for (const h of root.histories) {
    for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) ids.add(f.id);
  }
  const shownSomewhere = new Set<FeatureId>();
  for (const t of distinctAnchorTimes(root.histories, calendar)) {
    for (const id of ids) {
      const shown = featureByIdAt(root, t, id) !== undefined;
      if (shown) shownSomewhere.add(id);
      const key = `${JSON.stringify(t)} ${String(id)}`;
      const status = existenceStatusAt(index, id, t).kind;
      if ((status === 'present') !== shown) out.push(`${key} 見出し ${status} 地図 ${String(shown)}`);
      const target = endHereTargetOf(root, id, t, calendar).kind;
      if ((target === 'present') !== shown) out.push(`${key} 終わらせる ${target} 地図 ${String(shown)}`);
    }
  }
  const resolver = createLiveExistenceResolver(() => root);
  const dropped = featuresDroppedSomewhere(root.histories, calendar);
  for (const id of ids) {
    const anyYear = resolver.featureExistsInAnyYear?.(id);
    if (anyYear !== shownSomewhere.has(id)) out.push(`${String(id)} 選んでいる印 ${String(anyYear)} 地図 ${String(shownSomewhere.has(id))}`);
    if (dropped.has(id)) continue;
    const label = detailLifetimeLabel(root, id, calendar);
    const recorded = existenceLabelOf(featurePresence(root.histories, id, calendar));
    if (label !== recorded) out.push(`${String(id)} 続く ${String(label)} 記録 ${String(recorded)}`);
  }
  return out;
}
