// 直轄領の名前を、上位領域のその年の名前に揃える（B303。所有者の答え 2026-12-11「上位領域の改名に付いて行く。利用者が
// 自分で付けた直轄領の名前は守る」）。
//
// 直轄領の名前の決まりは 1 つ: **利用者が名前を付けた印（`directDomainNamedByUser`）の無い直轄領の記録の名前は、
// 「<上位領域のその年の名前> 直轄領」**（既定の名前 `defaultDirectDomainName`）。上位領域が記録の途中の年に改名して
// いれば、直轄領の記録をその年で割る。印のある記録は書き換えない。
//
// 直す前は作り方で違った: 所属変更・合体でできた直轄領は作った年の名前のまま続き、面情報を描いてできた直轄領と読み込みの
// 修復でできた直轄領は、作るときだけ区間ごとにその年の上位領域の名前から作った。直轄領ができた後で上位領域を改名しても、
// どの作り方の直轄領も付いて行かなかった。この 1 本を、直轄領を作る確定（`materialize-over-time.ts`）と、上位領域の名前を
// 変える確定（右の欄の保存。`editing/apply-proposal.ts` の `applyEditProposal`）が、結果の記録に当てる（教訓 §5.44）。
//
// 色は揃えない（裁定は名前だけ）。純粋。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { deriveAnchorId } from '../anchor-id';
import {
  normalizeSeries,
  resolveAt,
  withEntrySnapshot,
  withUniqueAnchorId,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { withName } from '../attributes';
import { isDirectDomainLeaf, withAttributes, withDirectDomainNamedByUser, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { defaultDirectDomainName } from './direct-domain';
import { entryEffectiveEnd } from './materialize-over-time';

/** 上位領域 `parent` の、年 `at` の名前（その年に居なければ undefined）。 */
function parentNameAt(parent: AnchorSeries, parentId: FeatureId, at: TimePoint, calendar: Calendar): string | undefined {
  const r = resolveAt(parent, at, calendar);
  if (r.kind !== 'present') return undefined;
  return r.entry.anchor.snapshot.features.find((f) => f.id === parentId)?.attributes.name;
}

/** 名前を揃える直轄領の記録か（上位領域 `parentId` の直轄領で、利用者が名前を付けた印が無い）。 */
function followsParentName(feature: Feature | undefined, parentId: FeatureId): feature is Feature {
  return (
    feature !== undefined &&
    isDirectDomainLeaf(feature) &&
    feature.parentId === parentId &&
    feature.directDomainNamedByUser !== true
  );
}

/** 揃えた後の 1 本の記録の片: 始まりと、その片の名前（上位領域がその年に居なければ undefined ＝ 今の名前のまま）。 */
interface Piece {
  readonly start: TimePoint;
  readonly name: string | undefined;
}

/**
 * 直轄領の系列 `series`（持ち主 `ddId`）の、上位領域 `parentId` の直轄領として名前を揃える記録を、上位領域の名前に揃える。
 * 変わらなければ同じ値を返す。
 */
function syncSeries(
  series: AnchorSeries,
  ddId: FeatureId,
  parentId: FeatureId,
  parent: AnchorSeries,
  calendar: Calendar,
): AnchorSeries {
  const entries = series.entries;
  const out: AnchorEntry[] = [];
  let changed = false;
  let split = false;
  entries.forEach((entry, i) => {
    const own = entry.anchor.snapshot.features.find((f) => f.id === ddId);
    if (!followsParentName(own, parentId)) {
      out.push(entry);
      return;
    }
    const end = entryEffectiveEnd(entries, i, calendar);
    const pieces: Piece[] = [{ start: entry.start, name: parentNameAt(parent, parentId, entry.start, calendar) }];
    for (const p of parent.entries) {
      if (compare(p.start, entry.start, calendar) <= 0) continue;
      if (end !== null && compare(p.start, end, calendar) >= 0) break;
      const name = parentNameAt(parent, parentId, p.start, calendar);
      if (name !== pieces[pieces.length - 1]!.name) pieces.push({ start: p.start, name });
    }
    pieces.forEach((piece, k) => {
      const wanted = piece.name === undefined ? own.attributes.name : defaultDirectDomainName(piece.name);
      const renamed = wanted === own.attributes.name ? own : withAttributes(own, withName(own.attributes, wanted));
      // 書かれた終わりは最後の片が持つ（前の片は次の片の始まりで区切られる）。
      const pieceEnd = k === pieces.length - 1 ? entry.end : null;
      if (k === 0 && renamed === own && pieceEnd === entry.end) {
        out.push(entry);
        return;
      }
      changed = true;
      const snapshot = createAnchorSnapshot(
        entry.anchor.snapshot.features.map((f) => (f.id === ddId ? renamed : f)),
        entry.anchor.snapshot.vertices,
      );
      if (k === 0) {
        out.push({ anchor: createAnchor(entry.anchor.id, snapshot), start: entry.start, end: pieceEnd });
        return;
      }
      split = true;
      const anchor = withUniqueAnchorId([...entries, ...out], createAnchor(deriveAnchorId(ddId, piece.start), snapshot));
      out.push({ anchor, start: piece.start, end: pieceEnd });
    });
  });
  if (!changed) return series;
  return split ? normalizeSeries(out, calendar) : { entries: out };
}

/**
 * 上位領域 `parentIds` の直轄領の名前を、上位領域のその年の名前に揃えた記録（このモジュールの頭の注記）。変わらなければ
 * 同じ値を返す。純粋。
 */
export function syncDirectDomainNames(
  histories: readonly FeatureHistory[],
  parentIds: Iterable<FeatureId>,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const parentId of parentIds) {
    const parent = out.find((h) => h.featureId === parentId)?.series;
    if (parent === undefined) continue;
    let changedAny = false;
    const next = out.map((h) => {
      if (h.featureId === parentId) return h;
      const series = syncSeries(h.series, h.featureId, parentId, parent, calendar);
      if (series === h.series) return h;
      changedAny = true;
      return { featureId: h.featureId, series };
    });
    if (changedAny) out = next;
  }
  return out;
}

/**
 * 右の欄で直轄領 `ddId` の名前を変えて保存した後の系列 `after` に、利用者が名前を付けた印を立てる・外す（B303）。年 `from`
 * から後ろの記録のうち、保存の前の系列 `before` の同じ年の名前から変わった記録（保存した年の記録と、名前を後ろへ
 * 引き継いだ記録）だけを見る。名前が「<上位領域のその年の名前> 直轄領」と違えば印を立て、同じなら外す（既定の名前に戻すと、
 * また上位領域の改名に付いて行く）。上位領域の名前は `histories`（保存の前の記録）から引く。直轄領でなければ `after` のまま。
 * 純粋。
 */
export function markDirectDomainRenames(
  before: AnchorSeries,
  after: AnchorSeries,
  ddId: FeatureId,
  histories: readonly FeatureHistory[],
  from: TimePoint,
  calendar: Calendar,
): AnchorSeries {
  let changed = false;
  const entries = after.entries.map((entry) => {
    if (compare(entry.start, from, calendar) < 0) return entry;
    const own = entry.anchor.snapshot.features.find((f) => f.id === ddId);
    if (own === undefined || !isDirectDomainLeaf(own) || own.parentId === undefined) return entry;
    const previous = resolveAt(before, entry.start, calendar);
    const previousName =
      previous.kind === 'present'
        ? previous.entry.anchor.snapshot.features.find((f) => f.id === ddId)?.attributes.name
        : undefined;
    if (previousName === own.attributes.name) return entry;
    const parentId = own.parentId;
    const parent = histories.find((h) => h.featureId === parentId)?.series;
    const parentName = parent === undefined ? undefined : parentNameAt(parent, parentId, entry.start, calendar);
    const named = parentName === undefined || own.attributes.name !== defaultDirectDomainName(parentName);
    const marked = withDirectDomainNamedByUser(own, named);
    if (marked === own) return entry;
    changed = true;
    return withEntrySnapshot(
      entry,
      createAnchorSnapshot(
        entry.anchor.snapshot.features.map((f) => (f.id === ddId ? marked : f)),
        entry.anchor.snapshot.vertices,
      ),
    );
  });
  return changed ? { entries } : after;
}
