// 測量モードの状態機械（U37、FR-14 / FR-15 / FR-16、教訓 5.2 / 5.7 / 5.8）。
//
// フレームワークに依存しない純粋なドメインロジックである。
// 測量の操作を明示的な状態機械として表すことで、すべての状態遷移と一時状態の破棄経路を React /
// Canvas / Zustand なしで Node 上でテストできるようにしている（仕様書 §4.1 / §4.2）。
// この状態を所有する UI（U20）はセッションストアにこの状態のインスタンスを 1 つ保持し、
// ポインターやボタンのイベントをこれらの純粋関数へ渡す。
// 各遷移関数は新しい状態を返し（不変、教訓 5.17）、入力を変更しない。
//
// 以下の 2 つの状態枠を意図的に分離している（仕様書 §4.2 / 教訓 5.2）。
//
// - `lines`: 確定済みの測量線とマーカーである。モードを切り替えても維持され、
//   `clear` を呼んだときだけ空になる。一時的で永続化されない UI 表示であり（FR-15）、
//   `.gimoza` スキーマには書き出さない。
// - `draft`: 作成中の形である（始点をクリックしたあと、終点をまだクリックしていない状態）。
//   確定、取りやめ、クリア、ツールの切り替え、モードの切り替え・終了のすべての経路で破棄する。
//
// この 2 つを混同することが仕様書 §6 の「落とし穴」に挙げられている。
// モード終了時は `draft` だけを破棄して `lines` を残し、`clear` では両方を空にする。
//
// 教訓 5.18（空は正しい値である）に従い、「確定済みの線が 0 本」と「作成中の形がない」をそれぞれ
// `[]` と `null` で明示的に表す。falsy な値の短絡評価で混同してはならない。
// 呼び出し側は `draft !== null` や `lines.length` で判定する。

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
 * 確定済みの測量線 1 本のデータ。クリックされた両端点を連続した経度で保持する。
 * 距離と描画する大円の折れ線は、これらの端点から都度算出する。
 * geoParams や設定が変わっても古いキャッシュ値が残らないようにするためである（教訓 5.3: 保存された
 * データから表示を導出し、計算済みの値を状態に重複させない）。
 *
 * `id` は状態機械が採番する単調増加の数値である。一時的な UI 上の id であり、
 * ドメインの地物 id ではなく、永続化もしない（FR-15 / 仕様書 §4.5）。
 */
export interface SurveyLine {
  readonly id: number;
  readonly start: WorldCoordinate;
  readonly end: WorldCoordinate;
}

// --- 作成中の形 -------------------------------------------------------------

/**
 * 最初のクリック後の作成中の形。`hover` はプレビュー線、プレビュー距離、プレビューの緯度経度に使う
 * 現在のカーソル位置の世界座標である。クリック直後の最初のホバーまでは `null` になる。
 * 作成中の形は一時的な状態であり、すべての経路で破棄する（教訓 5.2）。
 */
export interface SurveyDraft {
  readonly start: WorldCoordinate;
  /** プレビュー用の現在のホバー位置。最初のホバー移動までは null である。 */
  readonly hover: WorldCoordinate | null;
}

// --- 測量モード全体の状態 ---------------------------------------------------

/**
 * 測量モード全体の状態。`active` は測量モードのオン/オフであり、編集モード（追加/編集/表示）とは
 * 別の軸である（仕様書 §2.1）。`phase` は本来導出値だが、状態機械を明示するために保持している。
 * 常に `draft === null ? Idle : AwaitingEnd` と等しく、ずれないことをテストで検証している。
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
   * 直前に右クリックで削除した 1 本の記録（増分 8C の手直し / 反証 #2）。
   * 状態行の［戻す］と、削除直後の Ctrl+Z で元の位置へ戻すために使う。
   * 保持するのは最後の 1 本（2 本の線の組）だけである。
   *
   * 破棄する契機は、線を増減させる測量操作（点を置く、クリア）、別の線の削除（その線に
   * 置き換わる）、および復元である。ストア側では、地物の編集、元に戻す／やり直す、
   * ツールの切り替え、鍵の切り替え、読み込み／新規作成でも破棄する。
   *
   * 破棄しない操作は、カーソルの移動（`updateHover`）、作成中の形の取りやめ（Esc）、
   * 測量モードのオン/オフ（`U`、レールの「📏 測る」）である（増分 8C の再手直し / 再検証 #1・#2）。
   * これらはいずれも線を増減させないため、新しく測った線と復元する線を取り違えることがない。
   * もし破棄してしまうと、始点を置いた途中で線を削除し、Ctrl+Z が作成中のため効かないので
   * 案内に従って Esc を押し、もう一度 Ctrl+Z を押すという流れで、無関係な地物の編集が取り
   * 消されてしまう。
   *
   * この記録は線そのものと同じく一時的な表示用であり、保存しない。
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
 * 削除した線の記録を破棄する（増分 8C の手直し）。記録がなければ同じ参照を返す。
 * 測量の描画は `survey` の参照変化で動くため、地物の編集のたびに測量の層を再
 * 描画しないようにするためである。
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

/**
 * 測量モードを有効にする。開始時は作成中の形を空（Idle）にするが、以前に確定した線は維持する
 * （モードを切り替えても残る、FR-15）。冪等である。
 */
export function enableSurveyMode(state: SurveyState): SurveyState {
  // 削除した線の記録は破棄しない。線を増減させないためである（`SurveyState.removed`）。
  return { ...withDraftDiscarded(state), active: true };
}

/**
 * 測量モードを無効にして終了する。仕様書 §6 の「落とし穴」および教訓 5.2 に従い、
 * 終了時は作成中の形だけを破棄し、確定済みの線は残す。確定済みの線は明示的な `clear` まで表示され
 * 続ける。両方を空にする `clear` とは異なる。冪等である。
 */
export function disableSurveyMode(state: SurveyState): SurveyState {
  // 削除した線の記録は破棄しない。線を増減させないためである（`SurveyState.removed`）。
  return { ...withDraftDiscarded(state), active: false };
}

// --- ポインター操作による遷移 -----------------------------------------------

/**
 * `pressed` での確定クリックを処理する。ここでのクリックは同じ場所での押下と解放を指し、
 * ドラッグは入力層がパンへ振り分けるため、この関数は本来のクリックでのみ呼ばれる（教訓 5.8）。
 * 確定トリガー（教訓 5.7）は次のとおりである。
 *
 * - Idle -> AwaitingEnd: クリックで始点を設定する。
 * - AwaitingEnd -> 新しい確定済みの線を追加し、作成中の形を破棄して Idle に戻り、
 *   次の測量に備える（仕様書 §4.2）。
 *
 * 測量モードがオフのときのクリックは何もしない。配置する点の緯度は ±90 度に収める
 * （{@link onWorldLatitude}）。
 */
export function clickPoint(state: SurveyState, pressed: WorldCoordinate): SurveyState {
  if (!state.active) {
    return state;
  }
  const point = onWorldLatitude(pressed);
  // 点の配置は測量操作であるため、削除した線の記録を破棄する（増分 8C の手直し）。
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
 * プレビュー（プレビュー線、距離、緯度経度）に使う現在のホバー位置を更新する。
 * 作成中の形がある間だけ意味を持つ。作成中の形がないときや測量モードがオフのときは無視する。
 * ホバー更新は高頻度で発生するため、React の再描画経路に通してはならない（仕様書 §4.1 / NFR 5.1）。
 * 状態を所有する側はこれを Zustand のセッションストアに保持し、Canvas が購読する。
 */
export function updateHover(state: SurveyState, point: WorldCoordinate): SurveyState {
  if (!state.active || state.draft === null) {
    return state;
  }
  return { ...state, draft: { start: state.draft.start, hover: onWorldLatitude(point) } };
}

/**
 * 測量線の端点を緯度 ±90 度の範囲に収める（B143、所有者の回答 2026-12-11 の問 16）。
 * 地図の北端より上や南端より下をクリックすると、画面座標から世界座標への逆変換が 90 度を超える
 * 緯度を返す。エラーで拒否せず ±90 度に収める。測量線は保存されない一時的な表示なので、
 * クリックした位置の真上または真下の極で測れば足りる。ホバー位置も同じ範囲に収め、
 * クリック時に置かれる位置と作成中の形の線の先端を一致させる。経度は変更しない。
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
  // 削除した線の記録は破棄しない（増分 8C の再手直し / 再検証 #1）。
  // 始点を置いた途中は Ctrl+Z が効かないため、案内に従って Esc で作成中の形をやめてから Ctrl+Z で
  // 線を戻す操作を残す。
  return withDraftDiscarded(state);
}

/**
 * 測量モード内のツールやサブツール切り替え時のリセット処理を行う（教訓 5.2）。
 * 取りやめと同様に作成中の形だけを破棄し、確定済みの線は残す。
 * ツールの切り替えであるため、削除した線の記録も破棄する（増分 8C の手直し）。
 */
export function discardOnToolSwitch(state: SurveyState): SurveyState {
  return forgetRemovedSurveyLine(withDraftDiscarded(state));
}

// --- クリア（両方の状態枠を空にする） ---------------------------------------

/**
 * 確定済みのすべての線、マーカー、作成中の形をすべてクリアする（FR-15 クリアボタン）。
 * `lines` を空にする唯一の経路である。クリアの確定トリガーは UI のクリアボタンから接続する
 * 必要がある（教訓 5.7）。id の採番カウンタはリセットしない。
 * クリア後も一時的な id をセッション内で一意に保ち、処理中の購読者が id の再利用で混乱するのを
 * 防ぐためである。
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

// --- 確定済みの線を 1 本だけ削除する（増分 8C / 設計書 §E.1 V15） -----------

/**
 * 確定済みの線を 1 本だけ削除する（増分 8C の中身 1 / 設計書 §E.1 の V15）。
 *
 * 1 回の測量は正距円筒の線と大円の線の 2 本を描くが、どちらも同じ `SurveyLine`（同じ id）から
 * 描画している。そのため、ここで 1 件削除すると 2 本が同時に削除される。
 *
 * - 削除するのは `lines` の中の 1 件だけである。作成中の形 `draft` には触らない。
 *   そのため、右クリックで線を削除しても、始点を置いた途中の測量を続けられる。
 * - `nextLineId` は戻さない。理由は `clearSurvey` と同じで、使用済みの id を再利用すると、
 *   開いたままのメニューが保持している古い id が別の線を指してしまうためである。
 * - 指定した id の線がなければ、同じ参照をそのまま返す（教訓 5.24: 何も変わらない確定は
 *   何もしない）。メニューを開いてから［測量結果をクリア］を押した場合など、
 *   保持していた id が押下時に存在しないときに該当する。
 * - 削除した線は `removed` に保存する（増分 8C の手直し / 反証 #2）。前に保存していた線は破棄する。
 *   復元できるのは直前に削除した 1 本だけである。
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
 * 直前に削除した線を元の位置へ戻す（増分 8C の手直し / 反証 #2。
 * 状態行の［戻す］と、削除直後の Ctrl+Z）。保存された記録がなければ同じ参照を返す。
 *
 * - 復元するのは同じ id の同じ線である。id は再利用しないため、ほかの線と衝突しない。
 * - 挿入位置は削除前の位置とする。その後に線が減っていても末尾は超えない。
 * - 作成中の始点には触らない。削除するときと同じ扱いである。
 * - 復元したら記録を破棄する。2 回実行しても 2 本にはならない。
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
