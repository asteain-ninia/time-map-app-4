// 測量モードの状態と、その移り変わり。関数はどれも新しい状態を返す。
//
// - `lines`: 確定した測量線。モードを切り替えても残り、`clearSurvey` で空になる。画面だけのもので、
//   `.gimoza` には保存しない
// - `draft`: 始点だけを置いた、作成中の線。確定・取りやめ・クリア・モードの切り替えで捨てる

import type { WorldCoordinate } from '../coordinate';
import { clampWorldLat } from '../geo/latitude';

/** 測量の段階。 */
export const SURVEY_PHASE = {
  /** 測量モードは有効だが始点がまだない状態。次のクリックで始点を置く。 */
  Idle: 'idle',
  /** 始点を置いた状態。ホバーでプレビューを表示し、次のクリックで線を確定する。 */
  AwaitingEnd: 'awaitingEnd',
} as const;

export type SurveyPhase = (typeof SURVEY_PHASE)[keyof typeof SURVEY_PHASE];

/**
 * 確定した測量線。押した両端の点を、連続した経度で持つ。距離と大圏の折れ線は、設定が変わっても
 * 古い値が残らないよう、そのつど計算する。`id` は地物の id ではなく、保存しない。
 */
export interface SurveyLine {
  readonly id: number;
  readonly start: WorldCoordinate;
  readonly end: WorldCoordinate;
}

/**
 * 作成中の線。`hover` は仮の線と距離の表示に使うカーソルの位置で、押した直後は始点と同じ点が
 * 入る。
 */
export interface SurveyDraft {
  readonly start: WorldCoordinate;
  /** プレビュー用の現在のホバー位置。最初のホバー移動までは null である。 */
  readonly hover: WorldCoordinate | null;
}

/** 測量モードの状態。`active` はモードのオン・オフ。`phase` は `draft` の有無と必ず一致する。 */
export interface SurveyState {
  /** 測量モードのオン/オフ（補助モードの切り替え）。 */
  readonly active: boolean;
  readonly phase: SurveyPhase;
  /** 作成中の線。無ければ null。 */
  readonly draft: SurveyDraft | null;
  /** 確定済みの線。古い順に並べる。空配列は「線がない」ことを表す有効な値である。 */
  readonly lines: readonly SurveyLine[];
  /** 確定済みの線に割り当てる単調増加の id 採番元（一時的、非永続）。 */
  readonly nextLineId: number;
  /**
   * 直前に右クリックで削除した線（1 本だけ）。状態行の［戻す］と、削除の直後の Ctrl+Z で元の
   * 位置へ戻す。
   *
   * 捨てるのは、点を置く、クリア、別の線の削除、復元のとき。ストアは、地物の編集、
   * 元に戻す・やり直す、ツールや編集モードの切り替え、読み込み・新規作成でも捨てる。
   *
   * 作成中の線の取りやめ（Esc）と、測量モードのオン・オフでは捨てない。捨てると、始点を置いた
   * 途中で線を削除し、Esc でやめてから Ctrl+Z を押したときに、無関係な地物の編集が元に戻る。
   */
  readonly removed: RemovedSurveyLine | null;
}

/** 右クリックで削除した線と、元の位置（{@link SurveyState.removed}）。 */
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

/** 削除した線の記録を捨てる。無ければ同じ参照を返す。地物の編集のたびに測量線を描き直さないため。 */
export function forgetRemovedSurveyLine(state: SurveyState): SurveyState {
  return state.removed === null ? state : { ...state, removed: null };
}

// 作成中の線だけを捨てる。確定した線は残す。

function withDraftDiscarded(state: SurveyState): SurveyState {
  if (state.draft === null && state.phase === SURVEY_PHASE.Idle) {
    return state;
  }
  return { ...state, phase: SURVEY_PHASE.Idle, draft: null };
}

/** 測量モードを始める。作成中の形は空にし、確定済みの線は残す。 */
export function enableSurveyMode(state: SurveyState): SurveyState {
  // 削除した線の記録は残す（`SurveyState.removed`）。
  return { ...withDraftDiscarded(state), active: true };
}

/** 測量モードを終える。作成中の線だけを捨て、確定した線は残す。 */
export function disableSurveyMode(state: SurveyState): SurveyState {
  // 削除した線の記録は残す（`SurveyState.removed`）。
  return { ...withDraftDiscarded(state), active: false };
}

/** クリックで点を置く。1 回目で始点を置き、2 回目で線を確定する。測量モードがオフなら何もしない。 */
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

/** カーソルの位置を更新する。作成中の線が無ければ何もしない。 */
export function updateHover(state: SurveyState, point: WorldCoordinate): SurveyState {
  if (!state.active || state.draft === null) {
    return state;
  }
  return { ...state, draft: { start: state.draft.start, hover: onWorldLatitude(point) } };
}

/**
 * 緯度を ±90 度に収める。地図の北端より上や南端より下も押せるが、保存しない線なので、拒まずに極の
 * 値で測る。カーソルの位置も同じ範囲に収め、仮の線の先と置かれる点をそろえる。
 */
function onWorldLatitude(point: WorldCoordinate): WorldCoordinate {
  const lat = clampWorldLat(point.lat);
  return lat === point.lat ? point : { lon: point.lon, lat };
}

/** 作成中の線を取りやめる（Escape）。確定した線は残す。 */
export function cancelDraft(state: SurveyState): SurveyState {
  // 削除した線の記録は残す。始点を置いた途中は Ctrl+Z が効かないので、Esc でやめてから Ctrl+Z で
  // 線を戻せるようにする。
  return withDraftDiscarded(state);
}

/**
 * 確定した線と作成中の線をすべて消す。`nextLineId` は戻さない。前の id を持つ所が、
 * 新しい線と取り違えるため。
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

/**
 * 確定した線を 1 本だけ削除する。正距円筒の線と大圏の線は同じ `SurveyLine` から描くので、
 * 同時に消える。その id の線が無ければ、同じ参照を返す。
 *
 * - 作成中の線は変えない
 * - `nextLineId` は戻さない。開いたままのメニューが持つ古い id が、別の線を指してしまう
 * - 削除した線は `removed` に置く。前のものは捨てる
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
 * 直前に削除した線を、同じ id で元の位置に戻す。線が減っていれば末尾に入れる。作成中の線は
 * 変えない。記録が無ければ同じ参照を返す。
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
