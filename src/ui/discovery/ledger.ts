// 地物一覧の行を組み立てる純関数。
//
// 同名の地物は 3 段で見分ける。親の名前 → 階層のみち → 代表点の座標の順に、区別できるまで上げる。
// 同名のまとまりごとに決めるので、親で区別できるものに座標は出ない。

import { FEATURE_KIND, type FeatureKind } from '../../domain/feature';
import { walkToRoot, type Forest } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';

import { FILTER_STRINGS, LEDGER_STRINGS } from './strings';
import type { HiddenReason } from './visibility';
import { LEDGER_MATCH, ledgerSearch, matchLedgerSearch } from './search';
export { foldForFilter } from './search';

/** 台帳の 1 行が要る、地物 1 件ぶんの材料。呼び出し側（ホスト）が組み立てる。 */
export interface LedgerFeature {
  readonly id: FeatureId;
  /** 表示名。名前が空なら id。 */
  readonly name: string;
  readonly kind: FeatureKind;
  /** 種別ラベル（FR-40）。付いていなければ空文字。 */
  readonly kindLabel: string;
  /** 検索する作業メモ。選択用の一覧など、材料に無い場合は空扱い。 */
  readonly workingMemo?: string;
  /** 親（上位領域）。無ければ null。 */
  readonly parentId: FeatureId | null;
  /** 行頭の色ドット（塗り色）。 */
  readonly color: string;
  /** 錨の本数（自分の歴史の錨の本数）。 */
  readonly anchorCount: number;
  /** 表示条件で隠れているか。真でも行は出す。 */
  readonly hidden: boolean;
  /** 隠れている理由（見えていれば null）。🚫 の説明と「戻す」ボタンの行き先を決める。 */
  readonly hiddenReason: HiddenReason | null;
  /** 代表点。同名の見分けにだけ使う。 */
  readonly point: { readonly lon: number; readonly lat: number } | null;
}

/** 台帳の 1 行。 */
export interface LedgerRow {
  readonly featureId: FeatureId;
  /** 木のインデント段数（最上位 = 0）。平のときは常に 0。 */
  readonly indent: number;
  readonly name: string;
  /** 同名があるときだけ付ける見分け。無ければ null。 */
  readonly qualifier: string | null;
  /** 種別ラベル（FR-40）。空文字なら列は空。 */
  readonly kindLabel: string;
  readonly kind: FeatureKind;
  readonly color: string;
  readonly anchorCount: number;
  readonly hidden: boolean;
  /** 隠れている理由（見えていれば null）。 */
  readonly hiddenReason: HiddenReason | null;
  /** 子を持つか（展開の三角を出すか）。平らな表示では開閉が無いので常に false。 */
  readonly hasChildren: boolean;
  /** いま展開しているか（子を持たない行は常に false）。 */
  readonly expanded: boolean;
  /**
   * 絞り込みに一致しないが、選択中の地物かその祖先なので残した行。件数や「表示中の全部に印」には
   * 含めない。
   */
  readonly keptForSelection: boolean;
  /** 行自身が絞り込み条件に一致するか。先祖として残る行と区別する。 */
  readonly matchesFilter: boolean;
  /** 名前・種別ではなく作業メモだけが一致するか。 */
  readonly memoMatch: boolean;
}

/** 行の高さ（px）。折り返さない。 */
export const LEDGER_ROW_HEIGHT = 28;

/** 見えている範囲の前後に余分に描く行数。増やすと DOM の要素が増える。 */
export const LEDGER_OVERSCAN = 2;

/** 仮想スクロールの窓（描く行の範囲と、上に空ける高さ）。 */
export interface LedgerWindow {
  /** 描き始める行の添字（含む）。 */
  readonly startIndex: number;
  /** 描き終わる行の添字（含まない）。 */
  readonly endIndex: number;
  /** 描く前に空ける高さ（px）。 */
  readonly offsetY: number;
  /** 全行を並べたときの高さ（px）。スクロール条を出すために要る。 */
  readonly totalHeight: number;
}

/**
 * スクロール位置と窓の高さから、描く行の範囲を出す。
 *
 * 高さが 0（レイアウトの前や jsdom）なら、先頭の `LEDGER_OVERSCAN * 2 + 1` 行を返す。0 行だと、
 * 一覧が空の場合と区別できない。
 */
export function ledgerWindow(
  rowCount: number,
  scrollTop: number,
  viewportHeight: number,
): LedgerWindow {
  const totalHeight = rowCount * LEDGER_ROW_HEIGHT;
  if (rowCount === 0) return { startIndex: 0, endIndex: 0, offsetY: 0, totalHeight: 0 };
  const usableHeight =
    viewportHeight > 0 ? viewportHeight : LEDGER_ROW_HEIGHT * (LEDGER_OVERSCAN * 2 + 1);
  const safeScroll = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0;
  const firstVisible = Math.floor(safeScroll / LEDGER_ROW_HEIGHT);
  const visibleCount = Math.ceil(usableHeight / LEDGER_ROW_HEIGHT) + 1;
  const startIndex = Math.max(0, firstVisible - LEDGER_OVERSCAN);
  const endIndex = Math.min(rowCount, firstVisible + visibleCount + LEDGER_OVERSCAN);
  return {
    startIndex,
    endIndex,
    offsetY: startIndex * LEDGER_ROW_HEIGHT,
    totalHeight,
  };
}

/**
 * 描く行の添字を、上から順に返す。`pinned` は範囲の外でも描く行（編集中の行。無ければ負）。
 * 順がずれると DOM が付け替わり、入力欄のフォーカスが外れる。
 */
export function renderedRowIndexes(win: LedgerWindow, pinned: number): readonly number[] {
  const inside = Array.from({ length: win.endIndex - win.startIndex }, (_, i) => win.startIndex + i);
  if (pinned < 0 || (pinned >= win.startIndex && pinned < win.endIndex)) return inside;
  return pinned < win.startIndex ? [pinned, ...inside] : [...inside, pinned];
}

/** 行を画面に入れるためのスクロール位置（行の上端が表示領域に入る最小の移動量）。 */
export function scrollTopForRow(
  index: number,
  scrollTop: number,
  viewportHeight: number,
): number {
  const top = index * LEDGER_ROW_HEIGHT;
  const bottom = top + LEDGER_ROW_HEIGHT;
  if (top < scrollTop) return top;
  if (viewportHeight > 0 && bottom > scrollTop + viewportHeight) {
    return bottom - viewportHeight;
  }
  return scrollTop;
}

/** 「選んだ行を窓に入れたか」の印と、入れるなら新しいスクロール位置。 */
export interface RevealDecision {
  /** どの地物のために入れたかの印（次に渡し直す）。 */
  readonly revealedFor: FeatureId | null;
  /** 新しいスクロール位置。動かさないなら null。 */
  readonly scrollTop: number | null;
}

/**
 * 選んだ行を窓に入れるか決める。入れるのは選んでいる地物が変わったときだけ。
 *
 * `rowIndex` が負（行がまだ無い）なら印を進めない。閉じた親が開いて行が現れたときに入れるため。
 */
export function revealSelectedRow(input: {
  /** いま選んでいる地物（無ければ null）。 */
  readonly activeFeature: FeatureId | null;
  /** 前回の結果の `revealedFor`。 */
  readonly revealedFor: FeatureId | null;
  /** 行の位置。まだ無ければ負。 */
  readonly rowIndex: number;
  /** いまのスクロール位置。 */
  readonly scrollTop: number;
  /** 窓の高さ（レイアウトを持たない環境なら 0）。 */
  readonly viewportHeight: number;
}): RevealDecision {
  const { activeFeature, revealedFor, rowIndex, scrollTop, viewportHeight } = input;
  // 選択が外れたら印も外す（選び直したときにまた付けられるように）。
  if (activeFeature === null) return { revealedFor: null, scrollTop: null };
  // 選択が変わっていない ＝ 行の組み直しなので、視点を動かさない。
  if (revealedFor === activeFeature) return { revealedFor, scrollTop: null };
  if (rowIndex < 0) return { revealedFor, scrollTop: null };
  const next = scrollTopForRow(rowIndex, scrollTop, viewportHeight);
  return { revealedFor: activeFeature, scrollTop: next === scrollTop ? null : next };
}

/** 座標を 1 桁の短い形にする（行が 28px なので 6 桁は入らない）。 */
export function compactCoordinate(point: {
  readonly lon: number;
  readonly lat: number;
}): string {
  return LEDGER_STRINGS.coordinate(
    formatCompactLat(point.lat),
    formatCompactLon(point.lon),
  );
}

function formatCompactLat(lat: number): string {
  if (!Number.isFinite(lat)) return LEDGER_STRINGS.unknownCoordinate;
  const word = lat < 0 ? LEDGER_STRINGS.south : LEDGER_STRINGS.north;
  return `${word}${Math.abs(lat).toFixed(1)}°`;
}

function formatCompactLon(lon: number): string {
  if (!Number.isFinite(lon)) return LEDGER_STRINGS.unknownCoordinate;
  // 経度を -180 以上 180 未満にそろえる。
  const norm = ((((lon + 180) % 360) + 360) % 360) - 180;
  const word = norm < 0 ? LEDGER_STRINGS.west : LEDGER_STRINGS.east;
  return `${word}${Math.abs(norm).toFixed(1)}°`;
}

export interface LedgerBuildInput {
  /** 一覧に出しうる地物の全件（母集団は呼び出し側が絞ってから渡す）。 */
  readonly features: readonly LedgerFeature[];
  /** 親子関係。`buildForest` の結果を受け取る。 */
  readonly forest: Forest;
  /** 展開している地物（木のとき）。 */
  readonly expanded: ReadonlySet<FeatureId>;
  /** 利用者が閉じた地物。絞り込み中でも閉じる。 */
  readonly collapsed?: ReadonlySet<FeatureId>;
  /**
   * 選んだ地物を見せるために開いた親（`LedgerState.revealed`）。絞り込み中は、一致しない子を
   * 出さない。
   */
  readonly revealed?: ReadonlySet<FeatureId>;
  /** 絞り込み語（名前・種別ラベル・作業メモの部分一致）。空なら絞らない。 */
  readonly query: string;
  /** 選択中の地物（無ければ null）。絞り込みに一致しなくても行を残す。 */
  readonly selected?: FeatureId | null;
  /** true = 木、false = 平（絞り込み結果を平らに見る）。 */
  readonly tree: boolean;
}

/** 行の組み立て結果（行の配列と、母集団の件数）。 */
export interface LedgerBuildResult {
  readonly rows: readonly LedgerRow[];
  /** 絞り込む前の母集団の件数（「775 件中 30 件」の右側）。 */
  readonly totalCount: number;
  /** 絞り込みに一致した地物の件数（畳んだ親を含まない）。 */
  readonly matchCount: number;
  /** 絞り込みに一致した地物の集合。文脈の行や、ツリーを折りたたんだかどうかに左右されない。 */
  readonly matchedIds: ReadonlySet<FeatureId>;
}

/** 一覧の行を組み立てる。木の絞り込みでは、一致した地物とその祖先を残し、祖先は自動で開く。 */
export function buildLedgerRows(input: LedgerBuildInput): LedgerBuildResult {
  const {
    features,
    forest,
    expanded,
    collapsed = EMPTY_IDS,
    revealed = EMPTY_IDS,
    selected = null,
    query,
    tree,
  } = input;

  const byId = new Map<FeatureId, LedgerFeature>();
  for (const f of features) byId.set(f.id, f);

  const qualifiers = buildQualifiers(features, byId, forest);

  const search = ledgerSearch(query);
  const filtering = !search.empty;

  const matched = new Set<FeatureId>();
  const matchedMemo = new Set<FeatureId>();
  let selectionOutsideFilter = false;
  for (const f of features) {
    const match = matchLedgerSearch(search, f.name, f.kindLabel, f.workingMemo ?? '', f);
    if (match !== LEDGER_MATCH.None) matched.add(f.id);
    else if (f.id === selected) selectionOutsideFilter = true;
    if (match === LEDGER_MATCH.Memo) matchedMemo.add(f.id);
  }

  const totalCount = features.length;

  const autoExpanded = new Set<FeatureId>();
  // 一致した地物の祖先を残す（ツリー表示のときだけ。フラット表示では一致したものだけを並べる）。
  const keep = new Set<FeatureId>(matched);
  const keepAncestorsOf = (id: FeatureId, onKeep: (ancestor: FeatureId) => void): void => {
    const walk = walkToRoot(forest, id);
    const chain = walk.cyclic ? walk.cycle : walk.chain;
    for (const ancestor of chain) {
      if (ancestor === id) continue;
      onKeep(ancestor);
      keep.add(ancestor);
      autoExpanded.add(ancestor);
    }
  };
  if (tree && filtering) {
    for (const id of matched) keepAncestorsOf(id, () => undefined);
  }
  const keptForSelection = new Set<FeatureId>();
  if (selected !== null && selectionOutsideFilter) {
    // 一致した地物の祖先を残した後に足す。既に残っている行は「絞り込みの結果」のままにする。
    const onKeep = (id: FeatureId): void => {
      if (!keep.has(id)) keptForSelection.add(id);
    };
    onKeep(selected);
    keep.add(selected);
    if (tree) keepAncestorsOf(selected, onKeep);
  }

  const rows: LedgerRow[] = [];
  const isExpanded = (id: FeatureId): boolean =>
    !collapsed.has(id) && (expanded.has(id) || revealed.has(id) || autoExpanded.has(id));

  if (!tree) {
    for (const id of treeOrder(forest)) {
      const f = byId.get(id);
      if (f === undefined || !keep.has(id)) continue;
      rows.push(
        toRow(f, 0, forest, qualifiers, false, keptForSelection.has(id), matched.has(id), matchedMemo.has(id), false),
      );
    }
    return { rows, totalCount, matchCount: matched.size, matchedIds: matched };
  }

  // 循環していても止まるように、通った id を覚える。
  const visited = new Set<FeatureId>();
  /** `allowed` は、親の側でこの行を出すと決めたか。 */
  const walkDown = (id: FeatureId, indent: number, allowed: boolean): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const f = byId.get(id);
    if (f === undefined) return;
    if (!allowed && !keep.has(id)) return;
    // 利用者が開いた親は、絞り込みに一致しない子も出す。出さないと、三角を押しても何も起きない。
    const openedByUser = expanded.has(id) && !collapsed.has(id);
    const children = (forest.childrenOf.get(id) ?? []).filter(
      (c) => (openedByUser && byId.has(c)) || keep.has(c),
    );
    const open = children.length > 0 && isExpanded(id);
    rows.push(
      toRow(f, indent, forest, qualifiers, open, keptForSelection.has(id), matched.has(id), matchedMemo.has(id)),
    );
    if (!open) return;
    for (const child of children) walkDown(child, indent + 1, true);
  };
  for (const rootId of forest.rootIds) walkDown(rootId, 0, false);

  return { rows, totalCount, matchCount: matched.size, matchedIds: matched };
}

/**
 * ［一覧］の並びは、木を深さ優先でたどった順。記録の並びは開き方で変わるので使わない。
 * 循環していて最上位から届かない地物は、最後に足す。
 */
function treeOrder(forest: Forest): readonly FeatureId[] {
  const order = new Set<FeatureId>();
  const stack: FeatureId[] = [...forest.rootIds].reverse();
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    if (order.has(id)) continue;
    order.add(id);
    const children = forest.childrenOf.get(id) ?? [];
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]!);
  }
  for (const id of forest.orderedIds) order.add(id);
  return [...order];
}

function toRow(
  f: LedgerFeature,
  indent: number,
  forest: Forest,
  qualifiers: ReadonlyMap<FeatureId, string>,
  expanded: boolean,
  keptForSelection: boolean,
  matchesFilter: boolean,
  memoMatch: boolean,
  showChildren = true,
): LedgerRow {
  const children = forest.childrenOf.get(f.id) ?? [];
  return {
    featureId: f.id,
    indent,
    name: f.name,
    qualifier: qualifiers.get(f.id) ?? null,
    kindLabel: f.kindLabel,
    kind: f.kind,
    color: f.color,
    anchorCount: f.anchorCount,
    hidden: f.hidden,
    hiddenReason: f.hiddenReason,
    hasChildren: showChildren && children.length > 0,
    expanded,
    keptForSelection,
    matchesFilter,
    memoMatch,
  };
}

/** 同名の見分けを作る。まとまりの中で全部が違う段まで上げる。座標でも同じなら、それ以上は上げない。 */
export function buildQualifiers(
  features: readonly LedgerFeature[],
  byId: ReadonlyMap<FeatureId, LedgerFeature>,
  forest: Forest,
): ReadonlyMap<FeatureId, string> {
  const groups = new Map<string, LedgerFeature[]>();
  for (const f of features) {
    const bucket = groups.get(f.name);
    if (bucket === undefined) groups.set(f.name, [f]);
    else bucket.push(f);
  }

  const out = new Map<FeatureId, string>();
  for (const bucket of groups.values()) {
    if (bucket.length < 2) continue;

    // 点情報・線情報は上位領域を持たないので、種類の名前で見分ける。
    const parentNames = bucket.map((f) =>
      f.kind === FEATURE_KIND.Point
        ? FILTER_STRINGS.kindPointLabel
        : f.kind === FEATURE_KIND.Line
          ? FILTER_STRINGS.kindLineLabel
          : f.parentId === null
            ? LEDGER_STRINGS.noParent
            : (byId.get(f.parentId)?.name ?? LEDGER_STRINGS.noParent),
    );
    if (allDistinct(parentNames)) {
      bucket.forEach((f, i) => out.set(f.id, LEDGER_STRINGS.qualifierParent(parentNames[i] ?? '')));
      continue;
    }

    const paths = bucket.map((f) => pathOf(f.id, byId, forest));
    if (allDistinct(paths)) {
      bucket.forEach((f, i) => out.set(f.id, paths[i] ?? ''));
      continue;
    }

    bucket.forEach((f) => {
      out.set(f.id, f.point === null ? '' : compactCoordinate(f.point));
    });
  }
  return out;
}

const EMPTY_IDS: ReadonlySet<FeatureId> = new Set();

/** そのかたまりの中で、その段の文字列が全部違うか。 */
function allDistinct(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

/** 根からその地物までの道（`デーレ共和国 › ???州`）。循環しても止まる。 */
function pathOf(
  id: FeatureId,
  byId: ReadonlyMap<FeatureId, LedgerFeature>,
  forest: Forest,
): string {
  const walk = walkToRoot(forest, id);
  const chain = walk.cyclic ? walk.cycle : walk.chain;
  const names: string[] = [];
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    const at = chain[i];
    if (at === undefined) continue;
    names.push(byId.get(at)?.name ?? '');
  }
  return names.join(LEDGER_STRINGS.pathSeparator);
}
