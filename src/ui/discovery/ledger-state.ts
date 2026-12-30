// 地物一覧のセッション状態。保存しない。
//
// 一覧・検索して移動・所属変更・地図の右クリックが同じ状態を読み書きするので、ストアに置く。

import type { FeatureId } from '../../domain/ids';

/** 一覧の母集団。 */
export const LEDGER_MODE = {
  /** 現在の年に存在する地物。 */
  Current: 'current',
  /** 全時刻の錨（通史）。 */
  History: 'history',
} as const;

export type LedgerMode = (typeof LEDGER_MODE)[keyof typeof LEDGER_MODE];

export interface LedgerState {
  readonly mode: LedgerMode;
  /** true = 木（階層をたどる）、false = 平。 */
  readonly tree: boolean;
  /** 絞り込みの語（名前・種別）。 */
  readonly query: string;
  /** 展開している地物（木のとき）。 */
  readonly expanded: ReadonlySet<FeatureId>;
  /** 利用者が閉じた地物。絞り込みで自動に開く親より強い。 */
  readonly collapsed: ReadonlySet<FeatureId>;
  /**
   * 選んだ地物を見せるために開いた親。
   *
   * `expanded`（利用者が開いた親）とは分ける。利用者が開いた親は絞り込みに一致しない子も出すので、
   * 同じ集合に入れると、絞り込みの結果に一致しない兄弟が並ぶ。
   */
  readonly revealed: ReadonlySet<FeatureId>;
  /** 印を付けた地物。まとめて操作する相手の集合で、選択（0 か 1 件）とは別。 */
  readonly marked: ReadonlySet<FeatureId>;
}

/** 既定。木で、絞り込みなし。 */
export const DEFAULT_LEDGER_STATE: LedgerState = {
  mode: LEDGER_MODE.Current,
  tree: true,
  query: '',
  expanded: new Set(),
  collapsed: new Set(),
  revealed: new Set(),
  marked: new Set(),
};

/**
 * 開閉を 1 件切り替える。絞り込み中は自動で開くので、いま開いているかは呼び出し側が画面のとおり
 * に渡す。
 */
export function toggleExpanded(
  state: LedgerState,
  featureId: FeatureId,
  expandedNow: boolean,
): LedgerState {
  const expanded = new Set(state.expanded);
  const collapsed = new Set(state.collapsed);
  const revealed = new Set(state.revealed);
  // 利用者が押したので、どちらの向きでも「見せるために開いた」印は外す（以後は利用者の判断）。
  revealed.delete(featureId);
  if (expandedNow) {
    expanded.delete(featureId);
    collapsed.add(featureId);
  } else {
    expanded.add(featureId);
    collapsed.delete(featureId);
  }
  return { ...state, expanded, collapsed, revealed };
}

/** 選んだ地物の行を出すために、その祖先を開く。 */
export function withRevealed(
  state: LedgerState,
  featureIds: Iterable<FeatureId>,
): LedgerState {
  const revealed = new Set(state.revealed);
  const collapsed = new Set(state.collapsed);
  let changed = false;
  for (const id of featureIds) {
    if (!revealed.has(id) && !state.expanded.has(id)) {
      revealed.add(id);
      changed = true;
    }
    // 利用者が閉じた印も外す。外さないと行が出てこない。
    if (collapsed.delete(id)) changed = true;
  }
  return changed ? { ...state, revealed, collapsed } : state;
}

/** 印を 1 件切り替える。変化が無ければ同じ参照を返す。 */
export function toggleMarked(state: LedgerState, featureId: FeatureId): LedgerState {
  const marked = new Set(state.marked);
  if (!marked.delete(featureId)) marked.add(featureId);
  return { ...state, marked };
}

/** 印を明示的に置き換える（右クリックの「その全下位領域を対象にする」など）。 */
export function withMarked(
  state: LedgerState,
  featureIds: Iterable<FeatureId>,
): LedgerState {
  const marked = new Set(featureIds);
  if (marked.size === state.marked.size && [...marked].every((id) => state.marked.has(id))) {
    return state;
  }
  return { ...state, marked };
}

/** 印を全部外す。 */
export function clearMarked(state: LedgerState): LedgerState {
  if (state.marked.size === 0) return state;
  return { ...state, marked: new Set() };
}

/**
 * 存在しない地物の id を取り除く。残すと、取り消しで同じ id が戻ったときに古い状態が付く。変化が
 * 無ければ同じ参照を返す。
 */
export function reconcileLedgerToLive(
  state: LedgerState,
  liveFeatureIds: ReadonlySet<FeatureId>,
): LedgerState {
  let changed = false;
  const expanded = new Set<FeatureId>();
  for (const id of state.expanded) {
    if (liveFeatureIds.has(id)) expanded.add(id);
    else changed = true;
  }
  const collapsed = new Set<FeatureId>();
  for (const id of state.collapsed) {
    if (liveFeatureIds.has(id)) collapsed.add(id);
    else changed = true;
  }
  const revealed = new Set<FeatureId>();
  for (const id of state.revealed) {
    if (liveFeatureIds.has(id)) revealed.add(id);
    else changed = true;
  }
  const marked = new Set<FeatureId>();
  for (const id of state.marked) {
    if (liveFeatureIds.has(id)) marked.add(id);
    else changed = true;
  }
  return changed ? { ...state, expanded, collapsed, revealed, marked } : state;
}
