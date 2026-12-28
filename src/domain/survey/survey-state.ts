// 測量モードの状態機械（U37、FR-14 / FR-15 / FR-16）。React・Canvas・Zustand に依存せず、単体テストできる。UI（U20）は
// セッションストアにこの状態を 1 つ持ち、操作をこれらの関数へ渡す。各関数は新しい状態を返し、入力を変更しない（教訓 5.17）。
//
// 確定済みの線と作成中の形は、捨てるときが違うので分けて持つ（仕様書 §4.2 / 教訓 5.2）。
// - `lines`: 確定済みの測量線。モードを切り替えても残り、`clear` で空になる。画面だけのもので、`.gimoza` には保存しない
//   （FR-15）。
// - `draft`: 作成中の形（始点だけを置いた状態）。確定・取りやめ・クリア・道具やモードの切り替えで、必ず捨てる。
//
// 線が 0 本なら `[]`、作成中の形が無ければ `null` で表す（教訓 5.18）。

import type { WorldCoordinate } from '../coordinate';
import { clampWorldLat } from '../geo/latitude';

// --- 段階の識別子 -----------------------------------------------------------

/** 測量における作成中の形の段階（点を配置する流れ、仕様書 §4.2）。 */
export const SURVEY_PHASE = {
  /** 測量モードは有効だが始点がまだない状態。次のクリックで始点を置く。 */
  Idle: 'idle',
  /** 始点を置いた状態。ホバーでプレビューを表示し、次のクリックで線を確定する。 */
  AwaitingEnd: 'awaitingEnd',
} as const;

export type SurveyPhase = (typeof SURVEY_PHASE)[keyof typeof SURVEY_PHASE];

// --- 確定済みの測量線 -------------------------------------------------------

/**
 * 確定済みの測量線 1 本。押した両端の点を、連続した経度で持つ。距離と大円の折れ線は、設定が変わっても古い値が残らない
 * よう、そのつど計算する（教訓 5.3）。`id` は状態機械が順に付ける番号で、地物の id ではなく、保存もしない。
 */
export interface SurveyLine {
  readonly id: number;
  readonly start: WorldCoordinate;
  readonly end: WorldCoordinate;
}

// --- 作成中の形 -------------------------------------------------------------

/**
 * 作成中の形。`hover` は、プレビューの線・距離・緯度経度に使うカーソルの位置で、押した直後の最初の移動までは `null`。
 */
export interface SurveyDraft {
  readonly start: WorldCoordinate;
  /** プレビュー用の現在のホバー位置。最初のホバー移動までは null である。 */
  readonly hover: WorldCoordinate | null;
}

// --- 測量モード全体の状態 ---------------------------------------------------

/**
 * 測量モード全体の状態。`active` は測量モードのオン・オフで、編集モードとは別である（仕様書 §2.1）。`phase` は常に
 * `draft === null ? Idle : AwaitingEnd` と等しく、テストで確かめている。
 */
export interface SurveyState {
  /** 測量モードのオン/オフ（補助モードの切り替え、FR-14）。 */
  readonly active: boolean;
  readonly phase: SurveyPhase;
  /** 作成中の形。待機中は null である（教訓 5.18: null は有効な値である）。 */
  readonly draft: SurveyDraft | null;
  /** 確定済みの線。古い順に並べる。空配列は「線がない」ことを表す有効な値である（教訓 5.18）。 */
  readonly lines: readonly SurveyLine[];
  /** 確定済みの線に割り当てる単調増加の id 採番元（一時的、非永続）。 */
  readonly nextLineId: number;
  /**
   * 直前に右クリックで削除した線（1 本だけ）。状態行の［戻す］と、削除の直後の Ctrl+Z で、元の位置へ戻すために持つ。
   * 保存しない。
   *
   * 捨てるのは、点を置く、クリア、別の線の削除、復元のとき。ストアは、地物の編集、元に戻す・やり直す、道具や鍵の切り替え、
   * 読み込み・新規作成でも捨てる。
   *
   * カーソルの移動、作成中の形の取りやめ（Esc）、測量モードのオン・オフでは捨てない。どれも線を増減させない。捨てると、
   * 始点を置いた途中で線を削除し、Esc でやめてから Ctrl+Z を押したときに、無関係な地物の編集が取り消される。
   */
  readonly removed: RemovedSurveyLine | null;
}

/** 右クリックで削除した線と、削除前に並んでいた位置（{@link SurveyState.removed}）。 */
export interface RemovedSurveyLine {
  readonly line: SurveyLine;
  /** `lines` 内の位置。復元するときに同じ位置へ戻し、描画順と凡例の並び順を変えない。 */
  readonly index: number;
}

/** 測量モードの初期状態。モードはオフ、作成中の形はなし、確定済みの線は空である。 */
export function initialSurveyState(): SurveyState {
  return {
    active: false,
    phase: SURVEY_PHASE.Idle,
    draft: null,
    lines: [],
    nextLineId: 1,
    removed: null,
  };
}

/**
 * 削除した線の記録を捨てる。無ければ同じ参照を返し、地物の編集のたびに測量レイヤーを描き
 * 直さないようにする。
 */
export function forgetRemovedSurveyLine(state: SurveyState): SurveyState {
  return state.removed === null ? state : { ...state, removed: null };
}

// --- 内部処理: 一時的な作成中の形だけを破棄し、確定済みの線は残す -----------
//
// 「作成中の形を破棄する」すべての経路が通る単一のヘルパーである（教訓 5.2 全経路で破棄 + 単一真実
// 源）。phase を Idle に、draft を null に戻すが、`lines` には触らない（`clear` まで維持される）。

function withDraftDiscarded(state: SurveyState): SurveyState {
  if (state.draft === null && state.phase === SURVEY_PHASE.Idle) {
    return state;
  }
  return { ...state, phase: SURVEY_PHASE.Idle, draft: null };
}

// --- モード切り替え ---------------------------------------------------------

/** 測量モードを始める。作成中の形は空にし、確定済みの線は残す（FR-15）。 */
export function enableSurveyMode(state: SurveyState): SurveyState {
  // 削除した線の記録は破棄しない。線を増減させないためである（`SurveyState.removed`）。
  return { ...withDraftDiscarded(state), active: true };
}

/** 測量モードを終える。作成中の形だけを捨て、確定済みの線は `clear` まで残す（仕様書 §6 / 教訓 5.2）。 */
export function disableSurveyMode(state: SurveyState): SurveyState {
  // 削除した線の記録は破棄しない。線を増減させないためである（`SurveyState.removed`）。
  return { ...withDraftDiscarded(state), active: false };
}

// --- ポインター操作による遷移 -----------------------------------------------

/**
 * クリック（同じ場所で押して離す操作）で点を置く。ドラッグは入力層がパン操作として処理する（教訓 5.8）。Idle なら
 * 始点を置き、AwaitingEnd なら線を確定して Idle に戻る。測量モードがオフなら何もしない。緯度は ±90 度に収める
 * （{@link onWorldLatitude}）。
 */
export function clickPoint(state: SurveyState, pressed: WorldCoordinate): SurveyState {
  if (!state.active) {
    return state;
  }
  const point = onWorldLatitude(pressed);
  // 点を置くと線が増えるので、削除した線の記録を捨てる。
  if (state.draft === null) {
    // 最初のクリック。作成中の形を開始する。
    return {
      ...state,
      phase: SURVEY_PHASE.AwaitingEnd,
      draft: { start: point, hover: point },
      removed: null,
    };
  }
  // 2 回目のクリック。線を確定し、作成中の形を破棄して Idle に戻る。
  const line: SurveyLine = {
    id: state.nextLineId,
    start: state.draft.start,
    end: point,
  };
  return {
    ...state,
    phase: SURVEY_PHASE.Idle,
    draft: null,
    lines: [...state.lines, line],
    nextLineId: state.nextLineId + 1,
    removed: null,
  };
}

/**
 * プレビューに使うカーソルの位置を更新する。作成中の形が無いか、測量モードがオフなら何もしない。何度も呼ばれるので、
 * React の再描画を通さず、Canvas がストアを購読する（仕様書 §4.1 / NFR 5.1）。
 */
export function updateHover(state: SurveyState, point: WorldCoordinate): SurveyState {
  if (!state.active || state.draft === null) {
    return state;
  }
  return { ...state, draft: { start: state.draft.start, hover: onWorldLatitude(point) } };
}

/**
 * 測量線の端点の緯度を ±90 度に収める（B143、所有者の回答）。地図の北端より上や南端より下を押すと、90 度を超える
 * 緯度になる。保存しない線なので、断らずに極で測る。カーソルの位置も同じ範囲に収め、置かれる位置とプレビューの
 * 先端をそろえる。
 */
function onWorldLatitude(point: WorldCoordinate): WorldCoordinate {
  const lat = clampWorldLat(point.lat);
  return lat === point.lat ? point : { lon: point.lon, lat };
}

// --- 取りやめ・ツール切り替え（作成中の形だけを破棄する経路） ---------------

/**
 * 作成中の測量を Escape で取りやめる（仕様書 §4.2）。作成中の形だけを破棄し、確定済みの線は残す。
 * Idle のときは何もしない。
 */
export function cancelDraft(state: SurveyState): SurveyState {
  // 削除した線の記録は捨てない。始点を置いた途中は Ctrl+Z が効かないので、Esc でやめてから Ctrl+Z で線を戻せるようにする。
  return withDraftDiscarded(state);
}

// --- クリア（両方の状態枠を空にする） ---------------------------------------

/**
 * 確定済みの線と作成中の形をすべて消す（FR-15 クリアボタン）。`nextLineId` は戻さない。前の id を持つ購読者が、新しい
 * 線と取り違えないようにする。
 */
export function clearSurvey(state: SurveyState): SurveyState {
  return {
    ...state,
    phase: SURVEY_PHASE.Idle,
    draft: null,
    lines: [],
    removed: null,
  };
}

// --- 確定済みの線を 1 本だけ削除する（設計書 §E.1 V15） -----------

/**
 * 確定済みの線を 1 本だけ削除する（設計書 §E.1 の V15）。1 回の測量の正距円筒の線と大円の線は、同じ `SurveyLine` から描く
 * ので、同時に消える。
 *
 * - `draft` には触らない。始点を置いた途中の測量を続けられる。
 * - `nextLineId` は戻さない。開いたままのメニューが持つ古い id が、別の線を指してしまう。
 * - その id の線が無ければ、同じ参照を返す（教訓 5.24）。
 * - 削除した線は `removed` に置く。前のものは捨てる。
 */
export function removeSurveyLine(state: SurveyState, id: number): SurveyState {
  const index = state.lines.findIndex((line) => line.id === id);
  if (index < 0) {
    return state;
  }
  return {
    ...state,
    lines: [...state.lines.slice(0, index), ...state.lines.slice(index + 1)],
    removed: { line: state.lines[index]!, index },
  };
}

/**
 * 直前に削除した線を戻す（状態行の［戻す］と、削除の直後の Ctrl+Z）。同じ id で元の位置へ入れ、線が減っていれば末尾に入れる。
 * 作成中の始点には触らない。戻したら記録を捨てるので、2 本にはならない。記録が無ければ同じ参照を返す。
 */
export function restoreRemovedSurveyLine(state: SurveyState): SurveyState {
  const removed = state.removed;
  if (removed === null) return state;
  if (state.lines.some((line) => line.id === removed.line.id)) {
    // id は再利用しないため通常は起きないが、重複して追加しないための保険である。
    return { ...state, removed: null };
  }
  const at = Math.min(removed.index, state.lines.length);
  return {
    ...state,
    lines: [...state.lines.slice(0, at), removed.line, ...state.lines.slice(at)],
    removed: null,
  };
}
