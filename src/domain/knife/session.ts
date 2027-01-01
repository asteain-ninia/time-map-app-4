// ナイフツールの操作の途中の状態。どの関数も、渡された状態を変えずに新しい状態を返す。
// 合わない段階で呼ばれた関数は、何もしない。やめるときは必ず {@link idle} の状態に戻る。

import type { FeatureId } from '../ids';
import { canCircleCut } from './circling-cut';
import {
  KNIFE_LINE_KIND,
  MIN_POINTS_TO_CLOSE,
  createClosedKnifeLine,
  createOpenKnifeLine,
  shouldCloseOnCircleClick,
  withAppendedPoint,
  withoutLastPoint,
  type KnifeLine,
} from './knife-line';
import { arrangeIslands, INITIAL_PLACES, islandArrangementProblem, withIslandPlace, type IslandPlace } from './islands';
import type { SplitResult } from './split-geometry';
import { inheritedSplit } from './split-inheritance';
import type { WorldCoordinate } from '../coordinate';

export const KNIFE_PHASE = {
  /** ナイフツールを使っていない。 */
  Inactive: 'inactive',
  /** 切る面を選んでいる。 */
  SelectingTarget: 'selecting-target',
  /** 対象選択済み。分断線頂点列を蓄積。固定円・ガイド文表示 (FR-90 / FR-92). */
  DrawingCut: 'drawing-cut',
  /** 分割成立後。継承先選択モーダル (小さい方プレビュー) 表示 (FR-93). */
  ChoosingInheritor: 'choosing-inheritor',
  /** 新しい地物の属性を入力している。 */
  EnteringProperties: 'entering-properties',
} as const;

export interface InactiveState {
  readonly phase: typeof KNIFE_PHASE.Inactive;
}

export interface SelectingTargetState {
  readonly phase: typeof KNIFE_PHASE.SelectingTarget;
}

export interface DrawingCutState {
  readonly phase: typeof KNIFE_PHASE.DrawingCut;
  readonly targetId: FeatureId;
  readonly line: KnifeLine;
}

export interface ChoosingInheritorState {
  readonly phase: typeof KNIFE_PHASE.ChoosingInheritor;
  readonly targetId: FeatureId;
  readonly line: KnifeLine;
  /** 分けた結果。島は、いまの行き先と引き継ぎ先で片に入れてある。 */
  readonly result: SplitResult;
  /** 図と地図で示している島（`result.outlines.islands` の番号）。 */
  readonly shownIsland: number | null;
  /** いま選んでいる片の、`result.pieces` での番号。最初は、いちばん大きい片。 */
  readonly selectedIndex: number;
}

export interface EnteringPropertiesState {
  readonly phase: typeof KNIFE_PHASE.EnteringProperties;
  readonly targetId: FeatureId;
  readonly line: KnifeLine;
  readonly result: SplitResult;
  /** 引き継ぐと決めた片の番号。ほかの片はまとめて新しい地物になる。 */
  readonly inheritIndex: number;
}

export type KnifeState =
  | InactiveState
  | SelectingTargetState
  | DrawingCutState
  | ChoosingInheritorState
  | EnteringPropertiesState;

/** 使っていない状態。 */
export function idle(): KnifeState {
  return { phase: KNIFE_PHASE.Inactive };
}

/** ナイフツールを始める。 */
export function startKnife(): KnifeState {
  return { phase: KNIFE_PHASE.SelectingTarget };
}

/** やめる。取り消し・ツールの切り替え・モードの切り替えで使う。 */
export function cancelKnife(): KnifeState {
  return idle();
}

/** 切る面を選ぶ。末端地物かどうかは、呼び出し側が確かめておく。 */
export function selectTarget(state: KnifeState, targetId: FeatureId): KnifeState {
  if (state.phase !== KNIFE_PHASE.SelectingTarget) return state;
  return {
    phase: KNIFE_PHASE.DrawingCut,
    targetId,
    line: createOpenKnifeLine([]),
  };
}

/** 分断線に点を足す。閉じた線には足せない。 */
export function placeCutPoint(state: KnifeState, point: WorldCoordinate): KnifeState {
  if (state.phase !== KNIFE_PHASE.DrawingCut) return state;
  if (state.line.kind === KNIFE_LINE_KIND.Closed) return state;
  return { ...state, line: withAppendedPoint(state.line, point) };
}

/**
 * 1〜2 点の分断線を、世界を一周する線にする（［一周の輪郭にする］）。3 点以上では、最初の点の円を
 * クリックして閉じる。
 */
export function circleCutLine(state: KnifeState): KnifeState {
  if (state.phase !== KNIFE_PHASE.DrawingCut || !canCircleCut(state.line)) return state;
  return { ...state, line: createClosedKnifeLine(state.line.points) };
}

/** 最後の点を取り消す。閉じた線の点が {@link MIN_POINTS_TO_CLOSE} を下回ると、開いた線に戻る。 */
export function undoLastCutPoint(state: KnifeState): KnifeState {
  if (state.phase !== KNIFE_PHASE.DrawingCut) return state;
  const reduced = withoutLastPoint(state.line);
  if (
    reduced.kind === KNIFE_LINE_KIND.Closed &&
    reduced.points.length < MIN_POINTS_TO_CLOSE
  ) {
    return { ...state, line: createOpenKnifeLine(reduced.points) };
  }
  return { ...state, line: reduced };
}

/** クリックに応じて、線を閉じるか点を足す。円の中か（`insideCircle`）は、呼び出し側が調べる。 */
export function clickInsideCircle(
  state: KnifeState,
  point: WorldCoordinate,
  insideCircle: boolean,
): KnifeState {
  if (state.phase !== KNIFE_PHASE.DrawingCut) return state;
  if (state.line.kind === KNIFE_LINE_KIND.Closed) return state;
  if (shouldCloseOnCircleClick(state.line.points.length, insideCircle)) {
    return { ...state, line: { kind: KNIFE_LINE_KIND.Closed, points: state.line.points } };
  }
  return { ...state, line: withAppendedPoint(state.line, point) };
}

/**
 * 分断線を確定し、引き継ぎ先を選ぶ段階へ進む。`inheritorIndex` は最初に選んで
 * おく片の番号。
 */
export function confirmCut(
  state: KnifeState,
  result: SplitResult,
  inheritorIndex: number,
): KnifeState {
  if (state.phase !== KNIFE_PHASE.DrawingCut) return state;
  return {
    phase: KNIFE_PHASE.ChoosingInheritor,
    targetId: state.targetId,
    line: state.line,
    result: arrangeIslands(result, inheritorIndex),
    shownIsland: null,
    selectedIndex: inheritorIndex,
  };
}

/** 引き継ぎ先の片を選ぶ。 */
export function selectInheritor(state: KnifeState, index: number): KnifeState {
  if (state.phase !== KNIFE_PHASE.ChoosingInheritor) return state;
  return { ...state, selectedIndex: index, result: arrangeIslands(state.result, index) };
}

/** 島の行き先を変え、片を組み直す。 */
export function placeIsland(state: KnifeState, island: number, place: IslandPlace): KnifeState {
  if (state.phase !== KNIFE_PHASE.ChoosingInheritor) return state;
  const { outlines, islandPlaces = INITIAL_PLACES } = state.result;
  if (outlines === undefined) return state;
  const places = withIslandPlace(outlines, islandPlaces, island, place, state.selectedIndex);
  return places === islandPlaces ? state : { ...state, result: arrangeIslands(state.result, state.selectedIndex, places) };
}

/** 図と地図で示す島を選ぶ。null なら示さない。 */
export function showIsland(state: KnifeState, island: number | null): KnifeState {
  if (state.phase !== KNIFE_PHASE.ChoosingInheritor || state.shownIsland === island) return state;
  return { ...state, shownIsland: island };
}

/** 引き継ぎ先を決めて、新しい地物の属性を入力する段階へ進む。 */
export function confirmInheritor(state: KnifeState): KnifeState {
  if (state.phase !== KNIFE_PHASE.ChoosingInheritor || islandArrangementProblem(state.result) !== null || inheritedSplit(state.result, state.selectedIndex) === undefined) return state;
  return {
    phase: KNIFE_PHASE.EnteringProperties,
    targetId: state.targetId,
    line: state.line,
    result: state.result,
    inheritIndex: state.selectedIndex,
  };
}

/** 線を描く段階に戻る。 */
export function backToDrawing(state: KnifeState): KnifeState {
  if (
    state.phase !== KNIFE_PHASE.ChoosingInheritor &&
    state.phase !== KNIFE_PHASE.EnteringProperties
  ) {
    return state;
  }
  return {
    phase: KNIFE_PHASE.DrawingCut,
    targetId: state.targetId,
    line: state.line,
  };
}

/** 地図の全面に、切る面を目立たせる表示を出すか。 */
export function isOverlayVisible(state: KnifeState): boolean {
  return (
    state.phase === KNIFE_PHASE.SelectingTarget ||
    state.phase === KNIFE_PHASE.DrawingCut
  );
}

/** 最初の点の円を出すか。 */
export function isFixedCircleVisible(state: KnifeState): boolean {
  return state.phase === KNIFE_PHASE.DrawingCut && state.line.points.length >= 1;
}
