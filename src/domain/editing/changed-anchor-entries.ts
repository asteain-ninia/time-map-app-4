// 確定の前後で変わった歴史の錨を数える 1 本。確定の前の関門と、極に触れる角をそろえる段が使う。
//
// 純粋（I/O・時計・乱数なし）。

import type { AnchorEntry } from '../anchor-series';
import type { FeatureId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';

/** 参照が変わった歴史の錨 `entry` と、その系列 `history`、同じ地物の編集の前の系列（編集で生まれた系列なら undefined）。 */
export interface ChangedAnchorEntry {
  readonly history: FeatureHistory;
  readonly priorHistory: FeatureHistory | undefined;
  readonly entry: AnchorEntry;
}

/**
 * `before` から `after` で **参照が変わった系列の、参照が変わった歴史の錨** を、`after` の系列の順・錨の順に返す。
 * ドメインは不変なので、変更していない系列・錨は同じ参照のまま残る。確定前の検証（入れ子・輪の傷）、集約地物を
 * 動かしたときの削られた下位領域の集計、極に触れる角をそろえる処理が、確定後の状態のどこを対象にするかをこの関数で
 * 決める。
 */
export function changedAnchorEntries(
  before: Pick<DomainProject, 'histories'>,
  after: Pick<DomainProject, 'histories'>,
): ChangedAnchorEntry[] {
  if (before === after) return [];
  const beforeById = new Map<FeatureId, FeatureHistory>();
  for (const h of before.histories) beforeById.set(h.featureId, h);
  const out: ChangedAnchorEntry[] = [];
  for (const history of after.histories) {
    const priorHistory = beforeById.get(history.featureId);
    if (priorHistory === history) continue;
    const priorAnchors = new Set(priorHistory?.series.entries.map((e) => e.anchor) ?? []);
    for (const entry of history.series.entries) {
      if (!priorAnchors.has(entry.anchor)) out.push({ history, priorHistory, entry });
    }
  }
  return out;
}
