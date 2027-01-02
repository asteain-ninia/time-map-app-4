// 確定の前後で変わった歴史の錨を集める。

import type { AnchorEntry } from '../anchor-series';
import type { FeatureId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';

/**
 * 変更された歴史の錨 `entry` と、その系列 `history`、同じ地物の編集前の系列（編集で新たに作られた
 * 場合は undefined）。
 */
export interface ChangedAnchorEntry {
  readonly history: FeatureHistory;
  readonly priorHistory: FeatureHistory | undefined;
  readonly entry: AnchorEntry;
}

/**
 * 参照が変わった錨を、`after` の系列の順・錨の順に返す。値は書き換えられないので、変えていない
 * 系列と錨は参照が同じままになる。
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
