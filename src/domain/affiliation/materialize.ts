// 地物の記録を、ほかの地物の系列から取り出して、自分の系列を作る。
//
// 記録は自分の系列（FeatureHistory）だけに置く。取り込みの道具が作った、上位領域の歴史の錨に
// 下位領域をまとめて書いた形などは、開くとき（`own-series.ts` の `liftRecordsToOwnSeries`）か、
// 読み込みの修復で、この関数を使って直す。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { effectiveEnd, endTime, type AnchorEntry } from '../anchor-series';
import { pruneVertexStore, type Feature } from '../feature';
import { deriveAnchorId } from '../anchor-id';
import { asAnchorId, idToString, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { compare } from '../time/normalized';
import { seriesCarriesAnyFeature } from '../editing/ownerless-history';

/** 結果: 起こした後の histories と、実際に系列を起こした地物の並び。 */
export interface MaterializeOwnSeriesResult {
  readonly histories: readonly FeatureHistory[];
  /** 新しく自分の系列を得た地物（もともと持っていたものは含まない）。 */
  readonly materializedIds: readonly FeatureId[];
}

/** `featureId` が自分の系列を持っているか。 */
function hasOwnSeries(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
): boolean {
  return histories.some((h) => h.featureId === featureId);
}

interface Occurrence {
  readonly historyIndex: number;
  readonly entryIndex: number;
  readonly feature: Feature;
  readonly start: TimePoint;
  readonly end: TimePoint | null;
  /** 元の系列で、この歴史の錨が実際に終わる年（自分の終わりか、次の開始のうち早いほう）。 */
  readonly effectiveEnd: TimePoint | null;
}

/**
 * 作成した系列での、歴史の錨の終了年。元の系列では、次の歴史の錨（この地物が載っていないもの）の
 * 開始年で地物が消えていることがある。元の終了年をそのまま写すと存在しない年まで続くため、次の
 * 写しがより新しい年に始まるなら、実際に終了する年を書く。続いているなら、元の終了年を使う。
 */
function endOfCopy(hit: Occurrence, next: Occurrence | undefined, calendar: Calendar): TimePoint | null {
  const eff = hit.effectiveEnd;
  if (eff === null) return hit.end;
  if (next !== undefined && compare(next.start, eff, calendar) <= 0) return hit.end;
  return eff;
}

/**
 * `featureIds` のうち自分の系列を持たないものについて、ほかの地物の系列から全部の年の記録を
 * 取り出して自分の系列を作り、元の系列からは外す。
 *
 * - 頂点は、その地物が使う分だけを持っていく。共有頂点は、元にも残る。
 * - 元の歴史の錨で使われなくなった頂点は除く。
 * - 全部の歴史の錨が空になった系列は消す。
 */
export function materializeOwnSeries(
  histories: readonly FeatureHistory[],
  featureIds: Iterable<FeatureId>,
  calendar: Calendar,
): MaterializeOwnSeriesResult {
  const wanted: FeatureId[] = [];
  const seen = new Set<FeatureId>();
  for (const id of featureIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    if (hasOwnSeries(histories, id)) continue;
    wanted.push(id);
  }
  if (wanted.length === 0) return { histories, materializedIds: [] };

  // 1 回の走査で、全部の対象の元の記録を集める。
  const occurrences = new Map<FeatureId, Occurrence[]>();
  for (const id of wanted) occurrences.set(id, []);
  histories.forEach((history, historyIndex) => {
    history.series.entries.forEach((entry, entryIndex) => {
      for (const f of entry.anchor.snapshot.features) {
        const slot = occurrences.get(f.id);
        if (slot === undefined) continue;
        if (f.id === history.featureId) continue; // 持ち主自身は写す対象ではない
        slot.push({
          historyIndex,
          entryIndex,
          feature: f,
          start: entry.start,
          end: endTime(entry.end),
          effectiveEnd: effectiveEnd(history.series.entries, entryIndex, calendar),
        });
      }
    });
  });

  // 写し元から外す予定の (歴史, 錨) → 外す id の集合。
  const removals = new Map<string, Set<FeatureId>>();
  const materializedIds: FeatureId[] = [];
  const created: FeatureHistory[] = [];
  /** 起こした系列を置く位置: 写し元のうち最も前にある歴史の番号（直後に置く）。 */
  const placeAfter: number[] = [];

  for (const id of wanted) {
    const hits = occurrences.get(id) ?? [];
    if (hits.length === 0) continue; // どこにも記録が無い（既に消えている）
    const ordered = [...hits].sort((a, b) => compare(a.start, b.start, calendar));
    const entries: AnchorEntry[] = [];
    const usedAnchorIds = new Set<string>();
    for (let k = 0; k < ordered.length; k += 1) {
      const hit = ordered[k]!;
      const source = histories[hit.historyIndex]?.series.entries[hit.entryIndex];
      if (source === undefined) continue;
      const store = pruneVertexStore(source.anchor.snapshot.vertices, [hit.feature]);
      let anchorKey = idToString(deriveAnchorId(id, hit.start));
      // 同じ年に写し元が複数あるのは異常だが、id の重複だけは避ける（INV-6）。
      let dedupe = 1;
      while (usedAnchorIds.has(anchorKey)) {
        dedupe += 1;
        anchorKey = `${idToString(deriveAnchorId(id, hit.start))}#${dedupe}`;
      }
      usedAnchorIds.add(anchorKey);
      entries.push({
        anchor: createAnchor(
          asAnchorId(anchorKey),
          createAnchorSnapshot([hit.feature], store),
        ),
        start: hit.start,
        end: endOfCopy(hit, ordered[k + 1], calendar),
      });
      const key = `${hit.historyIndex}/${hit.entryIndex}`;
      const set = removals.get(key);
      if (set === undefined) removals.set(key, new Set([id]));
      else set.add(id);
    }
    if (entries.length === 0) continue;
    created.push({ featureId: id, series: { entries } });
    placeAfter.push(Math.min(...hits.map((h) => h.historyIndex)));
    materializedIds.push(id);
  }

  if (created.length === 0) return { histories, materializedIds: [] };

  // 作成した系列は、元の系列のすぐ後ろに置く。同じ id の頂点は後ろの系列が優先され、修復では同じ
  // 古さなら先のものを正とするので、並び順に意味がある。末尾へ足すと優先順位が入れ替わり、取り
  // 出しただけで見える形が変わる。修復で隠れた重なりが再び現れ、いつまでも直し終わらない。
  const createdAfter = new Map<number, FeatureHistory[]>();
  created.forEach((history, i) => {
    const at = placeAfter[i] ?? histories.length - 1;
    const slot = createdAfter.get(at);
    if (slot === undefined) createdAfter.set(at, [history]);
    else slot.push(history);
  });

  const rebuilt: FeatureHistory[] = [];
  const pushCreatedAfter = (historyIndex: number): void => {
    for (const h of createdAfter.get(historyIndex) ?? []) rebuilt.push(h);
  };
  histories.forEach((history, historyIndex) => {
    let changed = false;
    const entries = history.series.entries.map((entry, entryIndex) => {
      const drop = removals.get(`${historyIndex}/${entryIndex}`);
      if (drop === undefined) return entry;
      const features = entry.anchor.snapshot.features.filter((f) => !drop.has(f.id));
      if (features.length === entry.anchor.snapshot.features.length) return entry;
      changed = true;
      const store = pruneVertexStore(entry.anchor.snapshot.vertices, features);
      return {
        anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, store)),
        start: entry.start,
        end: entry.end,
      };
    });
    if (!changed) {
      rebuilt.push(history);
    } else if (seriesCarriesAnyFeature({ entries })) {
      rebuilt.push({ featureId: history.featureId, series: { entries } });
    }
    // 全部の歴史の錨が空になった系列は消す。持ち主が載っていないだけでは消さない。まだ移していない
    // 地物が載っていることがある。消しても、取り出した系列はその位置に入る。
    pushCreatedAfter(historyIndex);
  });

  return { histories: rebuilt, materializedIds };
}
