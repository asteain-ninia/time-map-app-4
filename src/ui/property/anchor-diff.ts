// UI layer (U32 / property panel): 隣り合う 2 本の錨を見比べて「その年に何が変わったか」
// を出す純粋ロジック（設計書 §C.6 の錨表 / §N-15 / 実装計画 増分 2 の中身 4・5）。
//
// 錨表の行に添える差分の文（「1200年 — 名前が変わった: アアウェン州 → 北アアウェン州」）を作る。
// 現物の行は「0年 → 継続中」しか書いておらず、錨が 10 本に育つと同じ行が 10 行並んで
// **その年に何が起きたのか読み取れない**（現状分析 N-45）。
//
// **比べる語彙は「保存の対象」と同じ広さでなければならない**（増分 2 の手直し B1 /
// バグ狩り #1 / GPT#3 / 設計 B4）。旧版は名前・種別ラベル・親・頂点だけを見ていたので、
//   - 見た目だけ・詳細文書（いまの作業メモ）だけを直して作った錨の行の文が「この地物に関する変化は
//     ありません」と **嘘をついた**、
//   - リングの構成だけが変わった錨（穴を開けた・外周を分けた）も「変化なし」と言った。
// いまは保存の対象（名前・種別ラベル・参照名・見た目・作業メモ）＋親＋形の全部を見る。
// 形は頂点の並びと座標に加えて、**地物の種類・リングの種別 / ID / 親リング / 境界**まで
// 見る。
//
// **「前の錨」は 1 か所でしか決めない**（増分 2 の手直し B2 / 設計 B4）。{@link anchorRowsOf} が
// 組（錨とその前の錨）を作り、行の文はその組を使う。
//
// 保存形式には何も足さない（既存データから計算する）。

import type { AnchorEntry } from '../../domain/anchor-series';
import type { AnchorSnapshot } from '../../domain/anchor';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import {
  FEATURE_KIND,
  featureDisplayName,
  referencedVertexIds,
  type Feature,
} from '../../domain/feature';
import { samePointAcrossSeam } from '../../domain/geo/seam';
import type { FeatureId } from '../../domain/ids';

import { formatTimePoint } from '../timeline/time-display';
import { ANCHOR_DIFF_STRINGS } from './messages';

/** 変わったものの種類。分岐識別子は定数を経由する（教訓 5.19）。 */
export const ANCHOR_CHANGE = {
  /** その錨からこの地物が現れた（前の錨には居なかった）。 */
  Appeared: 'appeared',
  /** その錨からこの地物が居なくなった。 */
  Disappeared: 'disappeared',
  Name: 'name',
  KindLabel: 'kindLabel',
  /** 参照名（FR-98）。 */
  ReferenceName: 'referenceName',
  Parent: 'parent',
  Shape: 'shape',
  /**
   * 見た目（塗り色・境界色・不透明度・パレット・自動配色）。**保存の対象の
   * 1 つ**なのに旧版は見ていなかったので、見た目だけを歴史にした錨が子の錨表から消え、
   * 行の文も「変化はありません」と嘘をついた（B1）。
   */
  Style: 'style',
  /** 作業メモ（同上。欄名は詳細文書のまま）。 */
  DetailDocument: 'detailDocument',
} as const;

export type AnchorChangeKind = (typeof ANCHOR_CHANGE)[keyof typeof ANCHOR_CHANGE];

export interface AnchorChange {
  readonly kind: AnchorChangeKind;
  /** 前の値（無いとき null）。画面には「A → B」の形で出す。 */
  readonly before: string | null;
  /** 後の値（無いとき null）。 */
  readonly after: string | null;
}

/**
 * 親の表示名を引く口。**前と後で別の口を渡す**（増分 2 の手直し B4 / GPT#11）。
 * 親が変わったとき、旧親の名前は **前の錨のスナップショット**、新親の名前は **後の錨の
 * スナップショット**にしか居ない。1 つの口で両方を引くと「不明な親 → 不明な親」や
 * 「新しい名前を旧親にも使う」誤表示になる。
 */
export interface ParentNameResolvers {
  readonly before: (id: FeatureId) => string;
  readonly after: (id: FeatureId) => string;
}

/** 名前を引かない（変化の有無だけを見るときは、文字列は要らない）。 */
const NO_PARENT_NAMES: ParentNameResolvers = { before: () => '', after: () => '' };

/** スナップショットからその地物を引く（居なければ null）。 */
export function featureInSnapshot(
  snapshot: AnchorSnapshot,
  featureId: FeatureId,
): Feature | null {
  return snapshot.features.find((f) => f.id === featureId) ?? null;
}

/**
 * 形の骨組み（頂点の座標を除いた構造）が変わったか。**地物の種類・リングの種別・
 * リング ID・親リング・リングの境界（頂点の並び）**を見る（B1 / GPT#3）。
 * 旧版は「参照している頂点 id の平らな並び」しか見ていなかったので、
 * 「同じ頂点で外周を 2 本に分けた」「穴を親リングごと付け替えた」を取りこぼした。
 */
function shapeStructureChanged(before: Feature, after: Feature): boolean {
  if (before.kind !== after.kind) return true;
  if (before.kind === FEATURE_KIND.Leaf && after.kind === FEATURE_KIND.Leaf) {
    const b = before.shape.rings;
    const a = after.shape.rings;
    if (b.length !== a.length) return true;
    for (let i = 0; i < b.length; i += 1) {
      const br = b[i];
      const ar = a[i];
      if (br === undefined || ar === undefined) return true;
      if (br.kind !== ar.kind) return true;
      if (br.id !== ar.id) return true;
      if (br.parentRingId !== ar.parentRingId) return true;
      if (br.vertexIds.length !== ar.vertexIds.length) return true;
      for (let j = 0; j < br.vertexIds.length; j += 1) {
        if (br.vertexIds[j] !== ar.vertexIds[j]) return true;
      }
    }
    return false;
  }
  if (before.kind === FEATURE_KIND.Aggregate && after.kind === FEATURE_KIND.Aggregate) {
    // 集約地物は自分の形を持たない。子の顔ぶれが変われば「形が変わった」と読む。
    if (before.childIds.length !== after.childIds.length) return true;
    for (let i = 0; i < before.childIds.length; i += 1) {
      if (before.childIds[i] !== after.childIds[i]) return true;
    }
    return false;
  }
  return false;
}

/**
 * 形が変わったか。骨組み（上）に加えて、頂点の **並び** と **座標** の両方を見る。
 *
 * id だけを比べると「同じ頂点を動かした」編集を取りこぼす（id は変わらない）。座標だけを
 * 比べると「頂点を足した／消した」を取りこぼしうる。文字列に畳まず、違いが出た時点で
 * 止める（実データには 2,230 頂点の地物があるので、毎回全部を連結するのは高くつく）。
 *
 * 座標は「動いたか」を問うので、同じ点かで比べる（`samePointAcrossSeam`。開発ガイド §5.107）。同じ点の体は
 * 表記が 2 通り（経度 180 と -180）・末尾の桁が 2 通り（目盛りの外と目盛りの上）あり、分割・結合が後ろの錨へ
 * 名前だけを替えて引き継ぐと、動かしていない頂点の体が錨のあいだで書き方だけ違う形になる。
 */
export function shapeChanged(
  before: Feature,
  beforeSnapshot: AnchorSnapshot,
  after: Feature,
  afterSnapshot: AnchorSnapshot,
): boolean {
  if (shapeStructureChanged(before, after)) return true;
  const beforeIds = referencedVertexIds(before);
  const afterIds = referencedVertexIds(after);
  if (beforeIds.length !== afterIds.length) return true;
  for (let i = 0; i < beforeIds.length; i += 1) {
    const bid = beforeIds[i];
    const aid = afterIds[i];
    if (bid !== aid) return true;
    if (bid === undefined || aid === undefined) continue;
    const bv = beforeSnapshot.vertices.byId.get(bid);
    const av = afterSnapshot.vertices.byId.get(aid);
    if (bv === undefined || av === undefined) {
      // 片方だけ引けないのは形の違いとして扱う（黙って「同じ」にしない）。
      if (bv !== av) return true;
      continue;
    }
    if (!samePointAcrossSeam(bv.coordinate, av.coordinate)) return true;
  }
  return false;
}

/** 見た目（色・不透明度・パレット・自動配色）が変わったか。 */
function styleChanged(before: Feature, after: Feature): boolean {
  const b = before.color;
  const a = after.color;
  return (
    b.autoColorEnabled !== a.autoColorEnabled ||
    b.fillColor !== a.fillColor ||
    b.fillOpacity !== a.fillOpacity ||
    b.selectedColor !== a.selectedColor ||
    b.selectedOpacity !== a.selectedOpacity ||
    b.borderColor !== a.borderColor ||
    b.paletteTheme !== a.paletteTheme
  );
}

/**
 * 隣り合う 2 本の錨のあいだで、その地物に起きた変化を全部並べる。`previous` が null なら
 * 「最初の錨」なので、その錨に地物が居れば「現れた」1 件を返す。
 */
export function changesBetween(
  previous: AnchorEntry | null,
  current: AnchorEntry,
  featureId: FeatureId,
  parentNames: ParentNameResolvers = NO_PARENT_NAMES,
): readonly AnchorChange[] {
  const after = featureInSnapshot(current.anchor.snapshot, featureId);
  const before =
    previous === null ? null : featureInSnapshot(previous.anchor.snapshot, featureId);

  if (before === null && after === null) return [];
  if (before === null && after !== null) {
    return [
      { kind: ANCHOR_CHANGE.Appeared, before: null, after: featureDisplayName(after) },
    ];
  }
  if (before !== null && after === null) {
    return [
      { kind: ANCHOR_CHANGE.Disappeared, before: featureDisplayName(before), after: null },
    ];
  }
  if (before === null || after === null) return [];

  const changes: AnchorChange[] = [];
  if (before.attributes.name !== after.attributes.name) {
    changes.push({
      kind: ANCHOR_CHANGE.Name,
      before: featureDisplayName(before),
      after: featureDisplayName(after),
    });
  }
  if ((before.kindLabel ?? '') !== (after.kindLabel ?? '')) {
    changes.push({
      kind: ANCHOR_CHANGE.KindLabel,
      before: before.kindLabel ?? null,
      after: after.kindLabel ?? null,
    });
  }
  if ((before.referenceName ?? '') !== (after.referenceName ?? '')) {
    changes.push({
      kind: ANCHOR_CHANGE.ReferenceName,
      before: before.referenceName ?? null,
      after: after.referenceName ?? null,
    });
  }
  if (before.parentId !== after.parentId) {
    changes.push({
      kind: ANCHOR_CHANGE.Parent,
      // **前の名前は前のスナップショットから、後の名前は後のスナップショットから**（B4）。
      before: before.parentId === undefined ? null : parentNames.before(before.parentId),
      after: after.parentId === undefined ? null : parentNames.after(after.parentId),
    });
  }
  if (styleChanged(before, after)) {
    changes.push({ kind: ANCHOR_CHANGE.Style, before: null, after: null });
  }
  if ((before.detailDocument ?? '') !== (after.detailDocument ?? '')) {
    changes.push({ kind: ANCHOR_CHANGE.DetailDocument, before: null, after: null });
  }
  if (
    previous !== null &&
    shapeChanged(before, previous.anchor.snapshot, after, current.anchor.snapshot)
  ) {
    changes.push({ kind: ANCHOR_CHANGE.Shape, before: null, after: null });
  }
  return changes;
}

/** 画面に出す言葉（1 か所に集める、NFR 5.7）。 */
export { ANCHOR_DIFF_STRINGS };

/** 変化 1 件を日本語にする。 */
export function changeSentence(change: AnchorChange): string {
  switch (change.kind) {
    case ANCHOR_CHANGE.Appeared:
      return ANCHOR_DIFF_STRINGS.appeared(change.after ?? '');
    case ANCHOR_CHANGE.Disappeared:
      return ANCHOR_DIFF_STRINGS.disappeared(change.before ?? '');
    case ANCHOR_CHANGE.Name:
      return ANCHOR_DIFF_STRINGS.name(change.before ?? '', change.after ?? '');
    case ANCHOR_CHANGE.KindLabel:
      return ANCHOR_DIFF_STRINGS.kindLabel(change.before, change.after);
    case ANCHOR_CHANGE.ReferenceName:
      return ANCHOR_DIFF_STRINGS.referenceName(change.before, change.after);
    case ANCHOR_CHANGE.Parent:
      return ANCHOR_DIFF_STRINGS.parent(change.before, change.after);
    case ANCHOR_CHANGE.Shape:
      return ANCHOR_DIFF_STRINGS.shape;
    case ANCHOR_CHANGE.Style:
      return ANCHOR_DIFF_STRINGS.style;
    case ANCHOR_CHANGE.DetailDocument:
      return ANCHOR_DIFF_STRINGS.detailDocument;
  }
}

/**
 * 錨 1 行に添える文。「1200年 — 名前が変わった: A → B」の後半にあたる部分だけを返す
 * （年は行の左側が持っている）。変化が無ければ {@link ANCHOR_DIFF_STRINGS.noChange}。
 */
export function diffSentence(
  previous: AnchorEntry | null,
  current: AnchorEntry,
  featureId: FeatureId,
  parentNames: ParentNameResolvers = NO_PARENT_NAMES,
): string {
  const changes = changesBetween(previous, current, featureId, parentNames);
  if (changes.length === 0) return ANCHOR_DIFF_STRINGS.noChange;
  return changes.map(changeSentence).join(ANCHOR_DIFF_STRINGS.separator);
}

/** 錨表に出す 1 行ぶんの材料。**「前の錨」をここで 1 回だけ決める**（B2）。 */
export interface AnchorRow {
  readonly entry: AnchorEntry;
  /** 元の系列での 1 つ前の錨（先頭なら null）。 */
  readonly previous: AnchorEntry | null;
}

/** 系列を行の並びにする（その地物の歴史の錨を全部、並びのまま）。 */
export function anchorRowsOf(entries: readonly AnchorEntry[]): readonly AnchorRow[] {
  const out: AnchorRow[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry === undefined) continue;
    const previous = i === 0 ? null : (entries[i - 1] ?? null);
    out.push({ entry, previous });
  }
  return out;
}

/** 行の左に出す年（「1200年」「継続中」は行の別の場所が持つ）。 */
export function anchorYearLabel(entry: AnchorEntry): string {
  return formatTimePoint(entry.start);
}

/**
 * その地物が **実際に存在している期間** を、系列から連続した区間の並びとして出す
 * （増分 2 の手直し B3 / 設計 C4 / 反証 F7 / バグ狩り #7）。
 *
 * 旧版の「続く」行は錨表の並びの先頭と末尾だけを見ていたので、途中に存在しない期間（穴）が
 * あっても「0年 → 継続中」と 1 本に見せていた。ここでは系列を歩き、「その錨にこの地物が居るか」と
 * 「前の錨の終わりが次の錨の始まりに繋がっているか」の 2 つで区間を切る。
 */
export interface ExistenceRun {
  readonly start: TimePoint;
  /** 区間の終わり。null は「継続中」。 */
  readonly end: TimePoint | null;
}

export function existenceRunsOf(
  entries: readonly AnchorEntry[],
  featureId: FeatureId,
  calendar: Calendar,
): readonly ExistenceRun[] {
  const runs: ExistenceRun[] = [];
  let current: ExistenceRun | null = null;
  for (const entry of entries) {
    const present = featureInSnapshot(entry.anchor.snapshot, featureId) !== null;
    if (!present) {
      if (current !== null) {
        runs.push(current);
        current = null;
      }
      continue;
    }
    if (current === null) {
      current = { start: entry.start, end: entry.end };
      continue;
    }
    // 前の区間が終わっていて、その終わりが次の始まりと繋がっていなければ穴が開いている。
    // 時刻の比較は U02 の 1 本を通す（粒度の違いで取り違えない、教訓 5.16）。
    const continuous =
      current.end === null || compare(current.end, entry.start, calendar) === 0;
    if (continuous) {
      current = { start: current.start, end: entry.end };
    } else {
      runs.push(current);
      current = { start: entry.start, end: entry.end };
    }
  }
  if (current !== null) runs.push(current);
  return runs;
}
