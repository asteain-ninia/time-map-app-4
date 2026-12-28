// 道具の地図入力の受け口とカメラの素通し（6道具共通。測るは別物なので使わない）。
//
// 透明な受け口を地図の上に置き、左ボタンの押し（と、道具によっては動かす・出る）を
// 道具へ渡し、車輪と左以外のポインタはカメラ（パン・ズーム）へ素通しする。
// 道具ごとの差異は、見た目の名前と testid、幕の印（data-locked）を出すかどうか、
// 動かす・出るを受けるかどうかだけなので、引数で渡す。ctrlKey は常に渡し、
// 使わない道具は読み捨てる。
//
// 車輪とポインタの受け付けは React の props ではなく ref 経由で直接付ける。
// React は onWheel を passive な受け付けとして登録するため、ページのスクロールを
// preventDefault で止められない。車輪1目盛りはズームであってスクロールではない。
// 直接付けたポインタの受け付けは、中ボタンのパンが受け口自身でポインタを掴む
// （setPointerCapture）ためにも要る。カメラ側が e.currentTarget で行う。

import { useCallback, useEffect, useRef } from 'react';

import type { MapCameraInput } from '../map/index';

/** カメラ素通しの5つの受け手。受け口へそのまま渡す。 */
export interface ToolCameraPassthrough {
  readonly onMapWheel: (e: {
    clientX: number;
    clientY: number;
    deltaY: number;
    deltaMode: number;
  }) => void;
  readonly onMapCameraPointerDown: (e: PointerEvent) => void;
  readonly onMapCameraPointerMove: (e: PointerEvent) => void;
  readonly onMapCameraPointerUp: (e: PointerEvent) => void;
  readonly onMapCameraPointerCancel: (e: PointerEvent) => void;
}

/**
 * マウスホイールと左ボタン以外のポインタをカメラへ素通しする受け手を作る。左ボタンはツールの
 * 入力なので、カメラへは渡さない。
 */
export function useToolCameraPassthrough(
  mapCameraInput: MapCameraInput,
): ToolCameraPassthrough {
  const onMapWheel = useCallback(
    (e: { clientX: number; clientY: number; deltaY: number; deltaMode: number }) => {
      mapCameraInput.wheel(e.clientX, e.clientY, e.deltaY, e.deltaMode);
    },
    [mapCameraInput],
  );
  const onMapCameraPointerDown = useCallback(
    (e: PointerEvent) => {
      if (e.button === 0) return; // 左ボタンは道具の入力
      mapCameraInput.pointerDown(e, e.clientX, e.clientY);
    },
    [mapCameraInput],
  );
  const onMapCameraPointerMove = useCallback(
    (e: PointerEvent) => mapCameraInput.pointerMove(e, e.clientX, e.clientY),
    [mapCameraInput],
  );
  const onMapCameraPointerUp = useCallback(
    (e: PointerEvent) => mapCameraInput.pointerUp(e, e.clientX, e.clientY),
    [mapCameraInput],
  );
  const onMapCameraPointerCancel = useCallback(
    (e: PointerEvent) => mapCameraInput.pointerCancel(e.pointerId),
    [mapCameraInput],
  );
  return {
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  };
}

export interface ToolInputBridgeProps extends ToolCameraPassthrough {
  /** 見た目の名前（CSSが指す。道具ごとに変えない）。 */
  readonly className: string;
  /** テストが指す名前（道具ごとに変えない）。 */
  readonly testId: string;
  /**
   * 幕として置いているか（N-13）。渡した道具だけ data-locked を出す。
   * 見た目（カーソル）だけを変える。
   */
  readonly locked?: boolean;
  readonly onMapPointerDown: (e: {
    clientX: number;
    clientY: number;
    button?: number;
    ctrlKey?: boolean;
  }) => void;
  /** 仮の頂点をカーソルに追わせる道具だけ渡す。 */
  readonly onMapPointerMove?: (e: {
    clientX: number;
    clientY: number;
    ctrlKey?: boolean;
  }) => void;
  /** ポインタが地図を出た（カーソルを追う仮の頂点と辺を消す道具だけ渡す）。 */
  readonly onMapPointerLeave?: () => void;
}

/** 道具の地図入力の受け口。左ボタンの入力とカメラ素通しを分ける。 */
export function ToolInputBridge(props: ToolInputBridgeProps): JSX.Element {
  const ref = useRef<HTMLDivElement | null>(null);
  const {
    onMapPointerDown,
    onMapPointerMove,
    onMapPointerLeave,
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  } = props;
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      onMapWheel({
        clientX: e.clientX,
        clientY: e.clientY,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('pointerdown', onMapCameraPointerDown);
    el.addEventListener('pointermove', onMapCameraPointerMove);
    el.addEventListener('pointerup', onMapCameraPointerUp);
    el.addEventListener('pointercancel', onMapCameraPointerCancel);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('pointerdown', onMapCameraPointerDown);
      el.removeEventListener('pointermove', onMapCameraPointerMove);
      el.removeEventListener('pointerup', onMapCameraPointerUp);
      el.removeEventListener('pointercancel', onMapCameraPointerCancel);
    };
  }, [
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  ]);
  return (
    <div
      ref={ref}
      className={props.className}
      data-testid={props.testId}
      data-locked={
        props.locked === undefined ? undefined : props.locked ? 'true' : 'false'
      }
      onPointerDown={(e) =>
        onMapPointerDown({
          clientX: e.clientX,
          clientY: e.clientY,
          button: e.button,
          ctrlKey: e.ctrlKey,
        })
      }
      onPointerMove={
        onMapPointerMove === undefined
          ? undefined
          : (e) =>
              onMapPointerMove({
                clientX: e.clientX,
                clientY: e.clientY,
                ctrlKey: e.ctrlKey,
              })
      }
      onPointerLeave={onMapPointerLeave}
    />
  );
}
