// 測量のツールの部品。
// - {@link SurveyToolController}: いつも置く。線を地図に描き、ツールやモードの切り替えと
//   Escape で、測りかけを捨てる。測量をやめても、測った線は残す。
// - {@link SurveyMapBridge}: 測量の間だけ、地図の上に重ねる入力の層。
//
// 状態はストアにあり、ここでは持たない。

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { DrawPrimitive } from '../../render/map-renderer';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';
import type { SessionStore } from '../state/store';
import { useToolKeydown } from '../shell/useToolKeydown';
import { useReportDrawing } from '../shell/useToolReports';
import type { ScreenToWorld } from '../shell/tool-ports';

import {
  buildSurveyPrimitives,
  DEFAULT_SURVEY_STYLE,
  type SurveyStyle,
} from './survey-batch';

/** 線を描く口。 */
export interface SurveyDrawSink {
  drawSurvey(primitives: readonly DrawPrimitive[]): void;
}

/** 押してから離すまでにこれ以上動いたら、測量の点ではなく地図の移動とする（px）。 */
export const SURVEY_CLICK_MOVE_THRESHOLD_PX = 5;

export interface SurveyToolControllerProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 線を描く口。 */
  readonly drawSink: SurveyDrawSink;
  /** 測りかけ（始点だけを決めた状態）かを通知する。真の間、ホストは全体のショートカットを止める。 */
  readonly onDrawingChange?: ((drafting: boolean) => void) | undefined;
  /** 描き方。 */
  readonly style?: SurveyStyle | undefined;
}

export function SurveyToolController<S>(
  props: SurveyToolControllerProps<S>,
): JSX.Element | null {
  const { store, drawSink } = props;
  const style = props.style ?? DEFAULT_SURVEY_STYLE;

  const survey = useStore(store, (s) => s.survey);
  const activeTool = useStore(store, (s) => s.activeTool);
  const mode = useStore(store, (s) => s.mode);

  // 変わるたびに全部を描き直す。測量をやめても線は出たままで、消えるのはクリアしたときだけ。
  useEffect(() => {
    drawSink.drawSurvey(buildSurveyPrimitives(survey, style));
  }, [survey, style, drawSink]);

  // ツールを選んだら、測量を終了する。入力レイヤーを 2 つ重ねないため。測った線は残す。
  useEffect(() => {
    if (survey.active && activeTool !== null) {
      store.getState().surveyDisable();
    }
  }, [survey.active, activeTool, store]);

  // モードを切り替えたら、測りかけだけを捨てる。測量は続ける。最初の描画で動かないよう、
  // 前のモードと比べる。
  const prevModeRef = useRef(mode);
  useEffect(() => {
    if (prevModeRef.current === mode) return;
    prevModeRef.current = mode;
    store.getState().surveyCancelDraft();
  }, [mode, store]);

  // Escape で測りかけを捨てる。測りかけがある間だけ受ける。
  const drafting = survey.active && survey.draft !== null;
  useToolKeydown({
    active: drafting,
    confirmOpen: null,
    escapeInEditable: false,
    onEscape: (e) => {
      e.preventDefault();
      store.getState().surveyCancelDraft();
    },
    deps: [drafting, store],
  });

  // 測りかけかをホストへ伝える。
  useReportDrawing(props.onDrawingChange, drafting);

  return null;
}

export interface SurveyMapBridgeProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 画面の座標を、地図の座標にする。描画と同じ変換を使う。 */
  readonly screenToWorld: ScreenToWorld;
  /** ホイールと中ボタンを、地図の移動・拡大へ渡す。 */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /**
   * 確認の画面が地図を覆っているか。開いたら、押している左ボタンを無効にする。そうしないと、
   * 離したときに測量の点が打たれる。
   */
  readonly boardOpen?: boolean | undefined;
}

/**
 * 測量の間、地図の上に重ねる入力の層。左クリックで点を打ち、ホイールと中ボタンは地図へ渡す。
 * 左ドラッグは地図の移動にする。
 *
 * リスナーは DOM に直接付ける。React の `onWheel` では `preventDefault()` が効かない。
 */
export function SurveyMapBridge<S>(props: SurveyMapBridgeProps<S>): JSX.Element | null {
  const { store, screenToWorld } = props;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;
  const active = useStore(store, (s) => s.survey.active);
  if (!active) return null;
  return (
    <SurveyInputLayer
      store={store}
      screenToWorld={screenToWorld}
      mapCameraInput={mapCameraInput}
      boardOpen={props.boardOpen ?? false}
    />
  );
}

function SurveyInputLayer<S>(props: {
  readonly store: StoreApi<SessionStore<S>>;
  readonly screenToWorld: ScreenToWorld;
  readonly mapCameraInput: MapCameraInput;
  readonly boardOpen: boolean;
}): JSX.Element {
  const { store, screenToWorld, mapCameraInput, boardOpen } = props;
  const ref = useRef<HTMLDivElement | null>(null);
  // 押している左ボタン。
  const pressRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  // 次のポインターのイベントより先に動くよう、描画の確定と同時に行う。捕捉も外す。残すと、
  // 画面の裏で線の先が動き続ける。
  useLayoutEffect(() => {
    if (!boardOpen) return;
    const press = pressRef.current;
    if (press === null) return;
    pressRef.current = null;
    const el = ref.current;
    if (el !== null && typeof el.hasPointerCapture === 'function' && el.hasPointerCapture(press.pointerId)) {
      el.releasePointerCapture(press.pointerId);
    }
  }, [boardOpen]);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const view = el.ownerDocument.defaultView ?? window;

    // カーソルを追う線は、1 フレームに 1 回だけ書く。
    let pendingHover: { x: number; y: number } | null = null;
    let rafId: number | null = null;
    const flushHover = (): void => {
      rafId = null;
      const p = pendingHover;
      pendingHover = null;
      if (p === null) return;
      // 同じフレームの中で確定か取り消しをしていたら、書かない。
      if (store.getState().survey.draft === null) return;
      store.getState().surveyUpdateHover(screenToWorld(p.x, p.y));
    };
    const scheduleHover = (x: number, y: number): void => {
      pendingHover = { x, y };
      if (rafId !== null) return;
      if (typeof view.requestAnimationFrame === 'function') {
        rafId = view.requestAnimationFrame(flushHover);
      } else {
        flushHover();
      }
    };

    const onPointerDown = (e: PointerEvent): void => {
      if (e.button === 0) {
        // 左ボタンは測量に使うので、地図へ渡さない。
        pressRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
        // レイヤーの外で離しても受け取れるよう、捕捉する。そうしないと、押したまま外へ出て
        // 戻ったとき、中断したはずのクリックが点になる。jsdom には捕捉が無い。
        if (typeof el.setPointerCapture === 'function') {
          try {
            el.setPointerCapture(e.pointerId);
          } catch {
            /* 捕捉できなければ、pointerleave で取り消す。 */
          }
        }
        return;
      }
      mapCameraInput.pointerDown(e, e.clientX, e.clientY);
    };
    const onPointerMove = (e: PointerEvent): void => {
      // しきい値を超えて動いたら、押した位置を基準に地図の移動へ切り替える。離しても点は打たない。
      //
      // 下の、移動を渡す行より先に行う。後だと、しきい値を超えた 1 回分の動きが、地図に伝わらない。
      const p = pressRef.current;
      if (
        p !== null &&
        p.pointerId === e.pointerId &&
        Math.hypot(e.clientX - p.x, e.clientY - p.y) >= SURVEY_CLICK_MOVE_THRESHOLD_PX
      ) {
        pressRef.current = null;
        mapCameraInput.beginPan?.(e, p.x, p.y);
      }
      // 地図の移動が続くよう、動きは全部渡す。
      mapCameraInput.pointerMove(e, e.clientX, e.clientY);
      if (store.getState().survey.draft !== null) {
        scheduleHover(e.clientX, e.clientY);
      }
    };
    const onPointerUp = (e: PointerEvent): void => {
      mapCameraInput.pointerUp(e, e.clientX, e.clientY);
      if (e.button !== 0) return;
      const p = pressRef.current;
      pressRef.current = null;
      if (p === null || p.pointerId !== e.pointerId) return;
      const movedPx = Math.hypot(e.clientX - p.x, e.clientY - p.y);
      // 動かしていたら、点を打たない。
      if (movedPx >= SURVEY_CLICK_MOVE_THRESHOLD_PX) return;
      // 点は、押した位置に打つ。
      store.getState().surveyClickPoint(screenToWorld(p.x, p.y));
    };
    const onPointerCancel = (e: PointerEvent): void => {
      if (pressRef.current?.pointerId === e.pointerId) pressRef.current = null;
      mapCameraInput.pointerCancel(e.pointerId);
    };
    // 領域の外へ出たら、押下状態を解除する。ポインター捕捉が効かないときのため。
    const onPointerLeave = (): void => {
      pressRef.current = null;
    };
    // ブラウザのメニューを出さない。右ボタンは地図へ渡すので、アプリのメニューが出る。
    const onContextMenu = (e: MouseEvent): void => e.preventDefault();
    const onWheel = (e: WheelEvent): void => {
      // ページのスクロールを止める。
      e.preventDefault();
      mapCameraInput.wheel(e.clientX, e.clientY, e.deltaY, e.deltaMode);
    };

    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerCancel);
    el.addEventListener('pointerleave', onPointerLeave);
    el.addEventListener('contextmenu', onContextMenu);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerCancel);
      el.removeEventListener('pointerleave', onPointerLeave);
      el.removeEventListener('contextmenu', onContextMenu);
      el.removeEventListener('wheel', onWheel);
      if (rafId !== null && typeof view.cancelAnimationFrame === 'function') {
        view.cancelAnimationFrame(rafId);
      }
    };
  }, [store, screenToWorld, mapCameraInput]);

  return (
    <div
      ref={ref}
      className="survey-tool__input"
      data-testid="survey-input-layer"
    />
  );
}
