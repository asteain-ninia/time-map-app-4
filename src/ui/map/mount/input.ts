// 地図の入力。DOM のリスナーを付け、ディスパッチャをカメラと当たり判定につなぐ。

import type { MutableRefObject } from 'react';

import type { AddHostPorts } from '../../add/host-ports';
import {
  CURSOR_READOUT_INTERVAL_MS,
  CursorPositionStore,
} from '../../shell/cursor-position';
import { BROWSER_CLOCK, throttleTrailing } from '../../shell/map-resize';
import { toolPansFromEmptyPress, toolPansFromFeaturePress } from '../../shell/tools';
import { timePointKey } from '../../../domain/anchor-id';
import { TIME_CHANGE_SOURCE } from '../../state/store';
import { POINTER_BUTTON, pointerButtonFromCode } from '../dispatch';
import { DRAG_CANCEL_CAUSE, type DragCancelCause, type DragYearHost } from '../drag-year';
import { PointerDispatcher, type NormalizedPointer } from '../PointerDispatcher';
import type { ZoomDirection } from '../keyboard-zoom';
import type { ZoomRange } from '../../../render/camera';
import {
  NOOP_ADD_PORT,
  type CameraPort,
  type ContextMenuPort,
  type EditSessionPort,
  type HitTester,
  type MapCameraInput,
  type SelectionPort,
} from '../ports';
import {
  createVertexCandidateGesture,
  watchCandidateStaleness,
  type DescribedVertexCandidate,
  type VertexCandidateStore,
  type VertexSelectionView,
} from '../vertex-candidates';
import type { FeatureId } from '../../../domain/ids';
import type { MountStore, MountTransients } from './shared';

const LEFT_BUTTON_MASK = 1;

export interface MountInputOptions {
  readonly store: MountStore;
  /** カメラの唯一の読み書き用ポート。描画側と同じ実体を使う。 */
  readonly ports: AddHostPorts;
  /** 入力を受ける、地図の層。 */
  readonly hookTarget: HTMLElement;
  /** カーソル座標を取得するための地図のセル。ツールの入力レイヤー上の移動イベントもここに届く。 */
  readonly mapCell: HTMLElement;
  /** 複数モジュール間で共有する可変の参照。押下前の、保留中の再描画のフラッシュなどに使う。 */
  readonly transients: MountTransients;
  /** ステータスバーのカーソル座標を保持する React 外のストア。 */
  readonly cursorPositionStore: CursorPositionStore;
  /** ツールのオーバーレイへ渡すカメラ専用の入口を格納する参照。この関数内で値を設定する。 */
  readonly cameraInputRef: MutableRefObject<MapCameraInput | null>;
  /** クリック位置の当たり判定を行うオブジェクト。 */
  readonly hitTester: HitTester;
  /** 選択状態を書き込むポート。 */
  readonly selectionPort: SelectionPort;
  /** 編集ドラッグ操作を受け付けるポート。 */
  readonly editSession: EditSessionPort;
  /** 右クリックメニューを開くためのポート。 */
  readonly contextMenu: ContextMenuPort;
  /** 頂点の候補一覧。押した場所の近くに頂点が 2 つ以上あり、動かさずに離したときだけ表示する。 */
  readonly vertexCandidates?: {
    readonly store: VertexCandidateStore;
    readonly probe: (point: {
      readonly x: number;
      readonly y: number;
    }) => readonly DescribedVertexCandidate[];
    readonly nameOf: (featureId: FeatureId) => string;
  };
  /** ダイアログが開いた直後に呼ぶ関数。押している途中なら取り消す。 */
  readonly boardOpenedRef: MutableRefObject<(() => void) | null>;
  /** 読み込みの開始を受け取る関数を格納する参照。編集のドラッグの途中なら、記録せずに取り消す。 */
  readonly loadStartedRef?: MutableRefObject<(() => void) | null>;
  /** ドラッグの間の、年の扱いを伝える口。 */
  readonly dragYearHostRef?: MutableRefObject<DragYearHost | null>;
  /** ホイールの 1 目盛りごとに、倍率を変える前に呼ぶ関数を格納する参照（上限・下限の通知に使う）。 */
  readonly wheelZoomNoticeRef?: MutableRefObject<
    ((direction: ZoomDirection, zoomBefore: number, range: ZoomRange) => void) | null
  >;
}

export interface MountInput {
  /** 後始末。購読とリスナーを外し、カーソルの座標の更新を止める。 */
  readonly dispose: () => void;
}

/** ディスパッチャを作り、リスナーを登録する。 */
export function createMountInput(options: MountInputOptions): MountInput {
  const {
    store,
    ports,
    hookTarget,
    mapCell,
    transients,
    cursorPositionStore,
    cameraInputRef,
    hitTester,
    selectionPort,
    editSession,
    contextMenu,
    vertexCandidates,
  } = options;

  // カメラは描画と同じものを使う。追加は専用の入力レイヤーが扱うので、ここでは何もしない。
  const cameraPort: CameraPort = {
    read: () => ports.readCamera(),
    write: (camera) => {
      // ストアへは、onCameraChange を通って反映される。ここで直接は書かない。
      ports.writeCamera(camera);
    },
  };

  const dispatcher = new PointerDispatcher({
    getMode: () => store.getState().mode,
    getLeftPan: () => {
      const tool = store.getState().activeTool;
      return {
        fromEmpty: toolPansFromEmptyPress(tool),
        fromFeature: toolPansFromFeaturePress(tool),
      };
    },
    camera: cameraPort,
    hitTester,
    selection: selectionPort,
    editSession,
    add: NOOP_ADD_PORT,
    contextMenu,
    // 設定の変更がすぐ効くよう、範囲はホイールのたびに読む。
    getZoomRange: () => ports.effectiveZoomRange(),
    onWheelZoom: (direction, zoomBefore, range) =>
      options.wheelZoomNoticeRef?.current?.(direction, zoomBefore, range),
  });

  // クライアントの座標を、地図の左上を基準にした CSS px に直す。
  const toSurface = (clientX: number, clientY: number): { x: number; y: number } => {
    const box = hookTarget.getBoundingClientRect();
    return { x: clientX - box.left, y: clientY - box.top };
  };

  // 頂点の候補一覧の、押下・移動・解放。歴上点・ツール・カメラなどが変わったら一覧を消す。
  const candidateGesture =
    vertexCandidates === undefined
      ? undefined
      : createVertexCandidateGesture({
          store: vertexCandidates.store,
          probe: vertexCandidates.probe,
          activeFeature: () => store.getState().selection.activeFeature,
          nameOf: vertexCandidates.nameOf,
        });
  const unwatchCandidates =
    candidateGesture === undefined
      ? (): void => {}
      : watchCandidateStaleness(store, () => candidateGesture.cancel());
  // 候補一覧で行に乗せた頂点を、地図の上で囲む。
  const unwatchHover =
    vertexCandidates === undefined
      ? (): void => {}
      : vertexCandidates.store.subscribeHover((hover) => {
          transients.candidateHover = hover;
          transients.scheduleEditPreviewRedraw();
        });

  // カーソルの座標を、間を空けてステータスバーへ渡す。最後の位置は必ず渡す。
  //
  // 地図の外へ出たときと片付けのときに、待っている分を取り消す。取り消さないと、消した座標がまた
  // 出る。
  let cursorReadoutDisposed = false;
  // 最後のポインターの位置。カメラだけが動いたときに、座標を計算し直す。
  let lastCursorClient: { readonly x: number; readonly y: number } | null = null;
  const publishCursorPosition = throttleTrailing(
    (clientX: number, clientY: number): void => {
      if (cursorReadoutDisposed) return;
      cursorPositionStore.set(ports.screenToWorld(clientX, clientY));
    },
    CURSOR_READOUT_INTERVAL_MS,
    BROWSER_CLOCK,
  );

  // カメラが変わったら、座標を計算し直す。
  let prevCamera = store.getState().camera;
  const unwatchCursorCamera = store.subscribe((s) => {
    if (s.camera === prevCamera) return;
    prevCamera = s.camera;
    if (lastCursorClient !== null) publishCursorPosition(lastCursorClient.x, lastCursorClient.y);
  });
  // 離したことを受け取れなかった操作は、記録せずに取り消す。残すと、
  // 歴上点を変えられないままになり、次のクリックで古いドラッグが確定する。
  const cancelledFor = (heldEdit: boolean, cause: DragCancelCause): void => {
    if (!heldEdit) return;
    options.dragYearHostRef?.current?.cancelled(cause, store.getState().currentTime);
  };
  const dropLostPress = (pointerId: number): void => {
    const heldEdit = dispatcher.holdsEditPressOf(pointerId);
    dispatcher.pointerCancel(pointerId);
    candidateGesture?.cancel(pointerId);
    cancelledFor(heldEdit, DRAG_CANCEL_CAUSE.LostRelease);
  };
  /**
   * 同じポインターの `pointerdown` がまた来たら、前に離したことを受け取れていない。
   * 押したままほかのボタンを押しても、`pointerdown` は来ない。
   */
  const dropPressBeforeNewPress = (pointerId: number): void => {
    if (dispatcher.isTracking(pointerId)) dropLostPress(pointerId);
  };
  const dropPressIfReleaseLost = (sample: NormalizedPointer): void => {
    if (dispatcher.lostRelease(sample)) dropLostPress(sample.pointerId);
  };
  const dropPressesOnWindowLeft = (): void => {
    const heldEdit = dispatcher.holdsEditPress;
    dispatcher.pointerLeave();
    candidateGesture?.cancel();
    cancelledFor(heldEdit, DRAG_CANCEL_CAUSE.WindowLeft);
  };
  const onDocumentVisibility = (): void => {
    if (hookTarget.ownerDocument.visibilityState === 'hidden') dropPressesOnWindowLeft();
  };

  // Shift を押しながらの押下なら、その押下が選択を変える前の頂点の選択。
  const shiftBaseOf = (e: PointerEvent): VertexSelectionView | undefined => {
    if (!e.shiftKey) return undefined;
    const { vertexIds, vertexOwner } = store.getState().selection;
    return { vertexIds, vertexOwner };
  };
  const onPointerDown = (e: PointerEvent): void => {
    dropPressBeforeNewPress(e.pointerId);
    // 保留中の描画を先に済ませる。済ませないと、見えているものと違う地物に当たる。
    transients.flushRedraw();
    const { x, y } = toSurface(e.clientX, e.clientY);
    // 一覧は押すたびに閉じ、要るときだけ出し直す。
    candidateGesture?.press(
      { x, y },
      pointerButtonFromCode(e.button) === POINTER_BUTTON.Left,
      e.pointerId,
      shiftBaseOf(e),
    );
    // ポインターの捕捉と解放は、ディスパッチャに任せる。
    const heldBefore = dispatcher.holdsEditPress;
    dispatcher.pointerDown(PointerDispatcher.normalize(e, x, y), hookTarget);
    if (heldBefore || !dispatcher.holdsEditPress) return;
    // 読み込み中は編集のドラッグを始めない。選択とパンはできる。
    if (store.getState().refuseEditDuringLoad()) {
      dispatcher.pointerCancel(e.pointerId);
      candidateGesture?.cancel(e.pointerId);
      return;
    }
    // 押したときの歴上点に記録するので、ここから自動再生を進めない。
    options.dragYearHostRef?.current?.pressBegan();
  };
  const onPointerMove = (e: PointerEvent): void => {
    const { x, y } = toSurface(e.clientX, e.clientY);
    const sample = PointerDispatcher.normalize(e, x, y, true);
    dropPressIfReleaseLost(sample);
    dispatcher.pointerMove(sample);
    candidateGesture?.move({ x, y }, e.pointerId);
  };
  // カーソルの座標。当たり判定と同じ変換を使う。
  const onCursorMove = (e: PointerEvent): void => {
    lastCursorClient = { x: e.clientX, y: e.clientY };
    publishCursorPosition(e.clientX, e.clientY);
  };
  const onCursorLeave = (): void => {
    // 遅れて届く分を先に取り消す。後だと、消した座標がまた出る。
    publishCursorPosition.cancel();
    lastCursorClient = null;
    cursorPositionStore.clear();
  };
  const onPointerUp = (e: PointerEvent): void => {
    const { x, y } = toSurface(e.clientX, e.clientY);
    dispatcher.pointerUp(PointerDispatcher.normalize(e, x, y));
    // クリックの選択が決まってから、一覧を出す。
    candidateGesture?.release({ x, y }, e.pointerId);
  };
  const onPointerCancel = (e: PointerEvent): void => {
    dispatcher.pointerCancel(e.pointerId);
    candidateGesture?.cancel(e.pointerId);
  };
  const onPointerLeave = (): void => {
    dispatcher.pointerLeave();
    // 地図の外で離した押下を残さない。出ている一覧はそのままにする。
    candidateGesture?.leave();
  };
  // ドラッグ中の Escape で、元の位置へ戻す。先に受け取って伝播を止める。止めないと、同じ Escape で
  // 選択まで外れる。
  const keyWindow = hookTarget.ownerDocument.defaultView;
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (!dispatcher.cancelSelectEdit()) return;
    candidateGesture?.cancel();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  // ブラウザのメニューを出さない。
  const onContextMenu = (e: MouseEvent): void => e.preventDefault();
  const onWheel = (e: WheelEvent): void => {
    // ページのスクロールを抑止し、ホイール操作をズームとして扱う。
    e.preventDefault();
    const { x, y } = toSurface(e.clientX, e.clientY);
    dispatcher.wheel({ x, y, deltaY: e.deltaY, deltaMode: e.deltaMode });
  };

  hookTarget.addEventListener('pointerdown', onPointerDown);
  hookTarget.addEventListener('pointermove', onPointerMove);
  hookTarget.addEventListener('pointerup', onPointerUp);
  hookTarget.addEventListener('pointercancel', onPointerCancel);
  hookTarget.addEventListener('pointerleave', onPointerLeave);
  hookTarget.addEventListener('contextmenu', onContextMenu);
  // `preventDefault` を効かせるため。
  hookTarget.addEventListener('wheel', onWheel, { passive: false });
  keyWindow?.addEventListener('keydown', onKeyDown, true);
  keyWindow?.addEventListener('blur', dropPressesOnWindowLeft);
  hookTarget.ownerDocument.addEventListener('visibilitychange', onDocumentVisibility);
  // 入力レイヤーより上の地図のセルに付ける。ツールの入力レイヤーが覆っていてもイベントが届く。
  mapCell.addEventListener('pointermove', onCursorMove);
  mapCell.addEventListener('pointerleave', onCursorLeave);

  // ツールの層から、移動と拡大の操作を受け取る窓口。ツールの層が地図を覆うので、これが無いと、
  // 描画中に中ボタンとホイールが効かない。左ボタンの操作は受け付けない。
  cameraInputRef.current = {
    wheel: (clientX, clientY, deltaY, deltaMode): void => {
      const { x, y } = toSurface(clientX, clientY);
      dispatcher.wheel({ x, y, deltaY, deltaMode });
    },
    pointerDown: (e, clientX, clientY): void => {
      if (e.button === 0) return;
      dropPressBeforeNewPress(e.pointerId);
      // 当たり判定の前に、待っている描画を実行する。
      transients.flushRedraw();
      const { x, y } = toSurface(clientX, clientY);
      // 捕捉するのは、押されたツールの層。離すのはディスパッチャが行う。
      dispatcher.pointerDown(
        PointerDispatcher.normalize(e, x, y),
        e.currentTarget as Element | null ?? undefined,
      );
    },
    pointerMove: (e, clientX, clientY): void => {
      // 始めていないポインターの移動は、ディスパッチャが無視する。
      const { x, y } = toSurface(clientX, clientY);
      const sample = PointerDispatcher.normalize(e, x, y, true);
      dropPressIfReleaseLost(sample);
      dispatcher.pointerMove(sample);
    },
    pointerUp: (e, clientX, clientY): void => {
      const { x, y } = toSurface(clientX, clientY);
      dispatcher.pointerUp(PointerDispatcher.normalize(e, x, y));
    },
    pointerCancel: (pointerId): void => {
      dispatcher.pointerCancel(pointerId);
    },
    // 測っている間の左ドラッグを、地図の移動にする。中ボタンに書き換えて、同じ経路に通す。基準は、
    // 最初に押した位置。
    beginPan: (e, pressClientX, pressClientY): void => {
      dropPressBeforeNewPress(e.pointerId);
      transients.flushRedraw();
      const { x, y } = toSurface(pressClientX, pressClientY);
      const n = PointerDispatcher.normalize(e, x, y);
      dispatcher.pointerDown(
        // 実際に押しているのは左ボタンのままなので、解放判定には左ボタンのビットマスクを使う。
        { ...n, button: POINTER_BUTTON.Middle, pressMask: LEFT_BUTTON_MASK },
        (e.currentTarget as Element | null) ?? undefined,
      );
    },
  };

  // モードかツールが変わったら、途中の操作を捨てる。ツールだけが変わることもある。
  let prevMode = store.getState().mode;
  let prevActiveTool = store.getState().activeTool;
  // 計測の開始と終了でも捨てる。モードもツールも変わらないことがあるので、別に見る。
  let prevSurveyActive = store.getState().survey.active;
  let prevTime = store.getState().currentTime;
  let prevDomain = store.getState().domain;
  let prevLoadNonce = store.getState().projectLoadNonce;
  const unsubscribeMode = store.subscribe((s) => {
    // 止められずに歴上点か書類が変わったら、編集のドラッグを記録せずに取り消す。
    if (dispatcher.holdsEditPress) {
      let cause: DragCancelCause | null = null;
      if (s.projectLoadNonce !== prevLoadNonce) cause = DRAG_CANCEL_CAUSE.Project;
      else if (timePointKey(s.currentTime) !== timePointKey(prevTime)) cause = DRAG_CANCEL_CAUSE.Time;
      else if (s.domain !== prevDomain) cause = DRAG_CANCEL_CAUSE.Document;
      if (cause !== null) {
        dispatcher.cancelSelectEdit();
        candidateGesture?.cancel();
        options.dragYearHostRef?.current?.cancelled(cause, s.currentTime);
      }
    }
    prevTime = s.currentTime;
    prevDomain = s.domain;
    prevLoadNonce = s.projectLoadNonce;
    const surveySwitched = s.survey.active !== prevSurveyActive;
    prevSurveyActive = s.survey.active;
    if (s.mode === prevMode && s.activeTool === prevActiveTool && !surveySwitched) return;
    prevMode = s.mode;
    prevActiveTool = s.activeTool;
    dispatcher.onModeChange();
  });

  // ドラッグの間は、歴上点を変えさせない。設定の変更で範囲外になったときだけは止められないので、
  // 上の監視処理が取り消す。
  // 引いている間に再生を始めさせないため、いま引いているかを調べる関数を渡す。
  options.dragYearHostRef?.current?.registerEditPressProbe(() => dispatcher.holdsEditPress);
  const removeTimeGate = store.getState().addTimeChangeGate((time, source) => {
    if (source === TIME_CHANGE_SOURCE.RangeClamp || !dispatcher.holdsEditPress) return false;
    // 同じ歴上点への書き込みは変更とみなさない。
    if (timePointKey(time) === timePointKey(store.getState().currentTime)) return false;
    options.dragYearHostRef?.current?.timeMoveRefused(source);
    return true;
  });

  // ダイアログが開いたら、左ボタンの押下を終える。
  options.boardOpenedRef.current = (): void => {
    if (dispatcher.holdsEditPress) {
      // 先に取り消す。後だと、`pointerleave` が知らせずに終えてしまう。
      dispatcher.cancelSelectEdit();
      candidateGesture?.cancel();
      options.dragYearHostRef?.current?.cancelled(
        DRAG_CANCEL_CAUSE.Board,
        store.getState().currentTime,
      );
      return;
    }
    // 矩形選択なども終える。捕捉しているので `pointerleave` は届かない。
    const foldedPan = dispatcher.foldPressedLeftPans();
    const foldedSelect = dispatcher.cancelSelectEdit();
    if (foldedPan || foldedSelect) candidateGesture?.cancel();
  };

  // 読み込みが始まった時点で取り消す。反映まで待つと、その間に離した操作が、これから切り替わる
  // プロジェクトへ記録される。
  if (options.loadStartedRef !== undefined) {
    options.loadStartedRef.current = (): void => {
      if (!dispatcher.holdsEditPress) return;
      dispatcher.cancelSelectEdit();
      candidateGesture?.cancel();
      cancelledFor(true, DRAG_CANCEL_CAUSE.LoadStarted);
    };
  }

  const dispose = (): void => {
    options.dragYearHostRef?.current?.registerEditPressProbe(null);
    options.boardOpenedRef.current = null;
    if (options.loadStartedRef !== undefined) options.loadStartedRef.current = null;
    removeTimeGate();
    unsubscribeMode();
    unwatchCandidates();
    unwatchHover();
    transients.candidateHover = null;
    candidateGesture?.cancel();
    hookTarget.removeEventListener('pointerdown', onPointerDown);
    hookTarget.removeEventListener('pointermove', onPointerMove);
    hookTarget.removeEventListener('pointerup', onPointerUp);
    hookTarget.removeEventListener('pointercancel', onPointerCancel);
    hookTarget.removeEventListener('pointerleave', onPointerLeave);
    hookTarget.removeEventListener('contextmenu', onContextMenu);
    hookTarget.removeEventListener('wheel', onWheel);
    keyWindow?.removeEventListener('keydown', onKeyDown, true);
    keyWindow?.removeEventListener('blur', dropPressesOnWindowLeft);
    hookTarget.ownerDocument.removeEventListener('visibilitychange', onDocumentVisibility);
    mapCell.removeEventListener('pointermove', onCursorMove);
    mapCell.removeEventListener('pointerleave', onCursorLeave);
    // 後始末。遅れて届く分が、破棄したレンダラーを使わないようにする。
    unwatchCursorCamera();
    publishCursorPosition.cancel();
    cursorReadoutDisposed = true;
    cursorPositionStore.clear();
    cameraInputRef.current = null;
  };

  return { dispose };
}
