// 地物の記録を、ほかの地物の系列の錨から選り分けて自分の系列を起こす純関数（B58 の揃える処理の部品）。
//
// 記録の置き場は自分の系列（FeatureHistory）だけである（`docs/技術方針.md` §6.15）。ほかの地物の系列の錨に
// 記録が載っている形（取り込みの道具が作った、上位領域の錨の中に下位領域をまとめて書いた形など）は、開くときに
// 揃える関数（`own-series.ts` の `liftRecordsToOwnSeries`）か、読み込みの修復が、この関数で起こして揃える。
//
// 純粋: 入力を変更せず新しい histories を返す。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import type { AnchorEntry } from '../anchor-series';
import { pruneVertexStore, type Feature } from '../feature';
import { deriveAnchorId } from '../anchor-id';
import { asAnchorId, idToString, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { compare } from '../time/normalized';

/** 結果: 起こした後の histories と、実際に系列を起こした地物の並び。 */
export interface MaterializeOwnSeriesResult {
  readonly histories: readonly FeatureHistory[];
  /** 新しく自分の系列を得た地物（もともと持っていたものは含まない）。 */
  readonly materializedIds: readonly FeatureId[];
}

/**
 * `featureId` が自分の系列（その id を持ち主とする歴史）を持っているか。
 * 持っていれば記録は既に自分の場所にあり、起こす必要はない。
 */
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
  /** 写し元の系列で、この錨が実際に効く終わり（自分の終わりか、写し元の次の錨の始まりの早いほう）。 */
  readonly effectiveEnd: TimePoint | null;
}

/** 錨 `i` が写し元の系列で実際に効く終わり。 */
function effectiveEndIn(entries: readonly AnchorEntry[], i: number, calendar: Calendar): TimePoint | null {
  const entry = entries[i];
  if (entry === undefined) return null;
  const next = entries[i + 1];
  if (entry.end === null) return next?.start ?? null;
  if (next === undefined) return entry.end;
  return compare(entry.end, next.start, calendar) <= 0 ? entry.end : next.start;
}

/**
 * 起こした系列の錨の終わり。写し元では、この錨の次の錨（地物が居ない錨）の始まりで地物が居なくなって
 * いても、起こした系列では次の写しが後の年に来るので、元の終わり（多くは「無し」）を写すと居ない年まで
 * 続いてしまう（B160 の審査: 途切れて再び現れる地物が、途切れなく続く記録に見えた）。写し元で効く終わりの
 * 後に次の写しが始まるなら、その終わりを明示の終わりとして打つ（＝途切れを残す）。続いているなら元の終わり。
 */
function endOfCopy(hit: Occurrence, next: Occurrence | undefined, calendar: Calendar): TimePoint | null {
  const eff = hit.effectiveEnd;
  if (eff === null) return hit.end;
  if (next !== undefined && compare(next.start, eff, calendar) <= 0) return hit.end;
  return eff;
}

/**
 * `featureIds` のうち自分の系列を持たないものについて、記録が載っているほかの地物の錨から全部の年の
 * 記録を選り分けて自分の系列を起こし、写し元の錨からは外す（FR-54〜FR-59 の
 * carry-forward の意味が保たれるよう、年の区切りは写し元をそのまま写す）。
 *
 * - 頂点は写し元の錨から「その地物が参照する分だけ」を持って行く（単一真実源の剪定）。
 *   共有頂点は写し元にも残るので、兄弟の参照は切れない。
 * - 写し元の錨は当該地物を除いた地物集合で作り直し、参照されなくなった頂点を剪定する。
 * - 全部の錨が空になった歴史は落とす（持ち主の居ない空の系列を残さない）。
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

  // 1 度の走査で全対象の写し元を集める（歴史 × 錨 × 地物の三重走査を 1 回で済ませる）。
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
          end: entry.end,
          effectiveEnd: effectiveEndIn(history.series.entries, entryIndex, calendar),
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

  // **起こした系列は写し元の歴史のすぐ後ろに置く**（末尾へ足さない）。歴史の並び順は
  // 意味を持つ: 時刻ごとに全系列の頂点を束ねるとき同じ id の頂点は後に来た方が勝ち、
  // 読み込みの修復で食い違う頂点を揃えるときは、同じ古さなら先に見えた方を正とする。末尾へ足すと
  // この勝ち負けが入れ替わり、起こしただけで「見える形」が変わる（重なりが隠れ、次の
  // 修復でまた現れて「新しい不整合」と読まれる ―― 性質検査 seed 36002 / 36004 が
  // 修復の不動点へ収束しなかった実際の仕組み）。写し元の位置に置けば、起こす前と後で
  // 束の見え方は変わらない。正常なデータでは頂点は食い違わないので、この並びは結果を
  // 変えない。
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
    } else if (entries.some((e) => e.anchor.snapshot.features.length > 0)) {
      rebuilt.push({ featureId: history.featureId, series: { entries } });
    }
    // （全部の錨が空になった歴史は落とす ―― 持ち主の居ない空の系列を残さない。
    // 落としても、そこから起こした系列はその位置に入る。）
    pushCreatedAfter(historyIndex);
  });

  return { histories: rebuilt, materializedIds };
}
