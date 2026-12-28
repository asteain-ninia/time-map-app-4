// 地物一覧（台帳）のセッション状態（増分 4 / 設計書 §C.5）。純粋・イミュータブル。
//
// **なぜストアに置くか**: 一覧・検索して移動（Ctrl+P）・所属変更の確定・地図の右クリックが
// 同じ 1 つの状態を読み書きするので、一覧の React state に閉じ込めると真実源が割れる（教訓 5.29）。
//
// **保存形式には何も足さない**（K-9）。`filter` / `survey` と同じ「セッション限りの表示
// 状態」で、プロジェクトを開き直したら捨てる（教訓 5.2）。

import type { FeatureId } from '../../domain/ids';

/** 一覧の母集団（U-18 の裁定どおり 2 つのまま。§N-14 の (A)）。 */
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
  /** 絞り込み語（名前・種別）。**「地物を検索」はこの 1 本に統合した**（E-6）。 */
  readonly query: string;
  /** 展開している地物（木のとき）。 */
  readonly expanded: ReadonlySet<FeatureId>;
  /**
   * **利用者が自分で畳んだ地物**（手直し B3）。絞り込みが自動で開く先祖より強い。
   * これが無いと「絞り込み中は親の三角を押しても畳めない」になる。
   */
  readonly collapsed: ReadonlySet<FeatureId>;
  /**
   * **選んだ地物を見せるために開いた親**（バグ狩り 2026-11-08 の 2 回目 1-6）。
   *
   * `expanded`（利用者が三角を押して開いた親）とは分ける。利用者が自分で開いた親は、絞り込みに
   * 当たらない子も出す（押しても何も起きないボタンを作らないため）が、選んだ地物のために
   * こちらで開いた親は、そうではない ―― 絞り込みの結果を、当たらない兄弟で埋めてはいけない。
   * 同じ集合に入れると、一覧で 1 つ選んだあとの絞り込みで、親の下の兄弟が全部並んだ。
   */
  readonly revealed: ReadonlySet<FeatureId>;
  /**
   * **手で印を付けた地物**（`markedFeatures`。増分 7 / 設計書 §D.5）。
   *
   * **選択（`activeFeature`）とは別の概念**である。選択は 0 か 1 件（FR-79）で「いま
   * 素性欄が映しているもの」だが、印は「まとめて片付ける相手」の集合で、2 件以上に
   * なりうる ―― 結ぶ・連邦化・一括の種別付与がこれを読む。設計書 §D.5 が
   * 「`activeFeature` と別概念に立てる」と定めているのはこの理由による。
   *
   * **保存形式には入れない**（K-9）。展開状態と同じセッション限りの表示状態で、
   * 生きていない地物は {@link reconcileLedgerToLive} が掃除する。
   */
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
 * 展開を 1 件切り替える。
 *
 * **いま開いているかは呼び出し側が渡す**（手直し B3）。絞り込み中は「一致した子の
 * 先祖を自動で開く」が効いていて、開いているかどうかは `expanded` だけでは決まらない。
 * 画面が見ている状態（行の三角の向き）をそのまま渡してもらい、
 *   - 開いている → `collapsed` へ入れて `expanded` から外す（自動の開きより強い）
 *   - 閉じている → `expanded` へ入れて `collapsed` から外す
 * とする。変化が無ければ同じ参照を返す（描画の世代を進めない）。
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

/**
 * 選択した地物を表示するために、その先祖を展開する（Ctrl+P・絞り込みで消えた選択）。利用者が自分で
 * 展開したもの（`expanded`）には含めない（`LedgerState.revealed`）。
 */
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
    // **自分で畳んだ印も外す**。外さないと「Ctrl+P で子を選んだのに親が畳まれたまま」
    // になり、選んだ行が一覧に出てこない。
    if (collapsed.delete(id)) changed = true;
  }
  return changed ? { ...state, revealed, collapsed } : state;
}

/**
 * 印を 1 件切り替える（増分 7 / 設計書 §D.5）。変化が無ければ同じ参照を返す。
 */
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
 * 存在する地物だけを展開集合・印の集合に残す（教訓 5.5 / 5.11）。id をキーとする集合なので、削除・
 * 取り消しで消えた id を取り除かないと、取り消しで同じ id が戻ったときに古い状態が別の地物へ付く。
 * 変化が無ければ同じ参照を返す。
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
  // **印も同じ理由で掃除する**（増分 7）。所属変更・削除で消えた id を残すと、
  // 「3 件をまとめて」の件数が実物と食い違う。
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
