// UI 層（地図）。頂点の印が上限のせいで表示されていないときに、その理由と［拡大］ボタンをオプション
// バーの「次の一手」に表示する（増分 8A の中身 3 / 設計書 §E.1 V9・§H.5）。
//
// この部品自身は何も描画しない（`null` を返す）。帯の見た目は `OptionBar.tsx` が持ち、
// ここは値を渡すだけの配線である（`ToolOptionBar` と同じ構成）。
//
// - 表示する条件は印を描く条件と同じである（教訓 5.30）。
//   編集できる状態であり、掴める道具（頂点）を使っていて、選択中の地物の表示領域内の頂点が上限を
//   超えているときに表示する。読むだけの状態ではもともと印を描かないため、「上限のため」と出すと
//   事実と異なる。
// - 計測中も表示しない（統合 8A〜8D の継ぎ目の検証 2-1）。
//   計測中は `activeTool` が null で「選択」と同じになるため、B114 からは印を描く条件だけで
//   表示されなくなった。`surveying` の条件はその保険として残している。
//   計測中に表示すると、次の一手の計測案内（終点を押す・Esc でやめる）を上書きしてしまい、
//   数が上限を下回った瞬間の後処理で次の一手を空にして「選択」の既定文に戻していた。
// - 帯への書き込みは書き込み元の識別子付きで行い、消去するときは自分が最後に書いた場合だけ空に戻す
//   （`clearChromeIfMine`。教訓 5.68 / 5.77）。帯が作り直された場合（道具の切り替え時）は書き直す
//   （`useOptionBarEpoch`）。

import { useCallback, useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import { useStore } from 'zustand';

import type { AddHostPorts } from '../add/host-ports';
import type { OptionBarAction, OptionBarStore } from '../shell/option-bar';
import { toolShowsVertexHandles } from '../shell/tools';
import { useOptionBarEpoch } from '../shell/useToolBarChrome';
import { EDIT_MODE } from '../state/session';

import { activeFeatureHandleCapStatus } from './active-feature-handles';
import {
  canZoomInFurther,
  featureAnchorNearCentre,
  handleCapText,
  zoomUntilHandlesShow,
} from './handle-cap';
import { HANDLE_CAP_STRINGS } from './strings';
import type { MountStore } from './mount/shared';

/**
 * カメラの読み書きインタフェース。実際のレンダラに接続されており、描画と同じものを使用する（教訓
 * 5.29）。
 */
type CameraPorts = Pick<AddHostPorts, 'readCamera' | 'writeCamera' | 'effectiveZoomRange'>;

export interface HandleCapNoticeProps {
  readonly store: MountStore;
  readonly optionBar: OptionBarStore;
  /** 実際のレンダラの参照（地図がマウントされる前は null）。 */
  readonly cameraRef: MutableRefObject<CameraPorts | null>;
}

/** ［拡大］ボタンの ID（`option-bar-next-action-handle-cap-zoom`）。 */
export const HANDLE_CAP_ZOOM_ACTION_ID = 'handle-cap-zoom';

export function HandleCapNotice(props: HandleCapNoticeProps): null {
  const { store, optionBar, cameraRef } = props;

  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  const activeFeature = useStore(store, (s) => s.activeFeature);
  const domain = useStore(store, (s) => s.domain);
  const currentTime = useStore(store, (s) => s.currentTime);
  const displayControl = useStore(store, (s) => s.displayControl);
  const filter = useStore(store, (s) => s.filter);
  const cap = useStore(store, (s) => s.appSettings.vertexMarkerCap);
  const selectedVertexIds = useStore(store, (s) => s.selection.vertexIds);
  const vertexOwner = useStore(store, (s) => s.selection.vertexOwner);
  // カメラは数え直す契機としてだけ購読する。実際に数えるときはレンダラの現在のカメラを使う。
  const camera = useStore(store, (s) => s.camera);
  const surveying = useStore(store, (s) => s.survey.active);

  // 計測中は表示しない（冒頭の注記、継ぎ目の検証 2-1 を参照）。
  const noticeApplies =
    mode !== EDIT_MODE.View && toolShowsVertexHandles(activeTool) && !surveying;

  const status = useMemo(() => {
    if (!noticeApplies || activeFeature === null) return null;
    const ports = cameraRef.current;
    if (ports === null) return null;
    const view = ports.readCamera();
    const counted = activeFeatureHandleCapStatus(
      domain,
      currentTime,
      activeFeature,
      displayControl,
      cap,
      filter,
      { selectedVertexIds, ownerFeatureId: vertexOwner },
      view,
    );
    if (counted === null) return null;
    // ズームの上限まで拡大していたら、［拡大］を出さず「拡大すると出ます」とも表示しない（設計適合
    // 2-4。押しても何も起きないボタンを出さないため）。
    return {
      ...counted,
      atMaxZoom: !canZoomInFurther(view.camera, view.viewport, ports.effectiveZoomRange()),
    };
    // `camera` は数え直す契機である。内部で読むのは実際のレンダラのカメラである。
  }, [
    noticeApplies,
    activeFeature,
    domain,
    currentTime,
    displayControl,
    cap,
    filter,
    selectedVertexIds,
    vertexOwner,
    camera,
    cameraRef,
  ]);

  // ［拡大］の処理。その地物の頂点が動かないように基準点とし、印が表示される位置まで拡大する
  // （handle-cap.ts）。関数の参照は固定する（通知バーは渡された値の同一性でボタンの差し替えを
  // 判断する）。処理の中では、ボタンを押した時点のストアを読む（教訓 5.6）。
  const zoomUntilShown = useCallback((): void => {
    const ports = cameraRef.current;
    if (ports === null) return;
    const s = store.getState();
    const featureId = s.activeFeature;
    if (featureId === null) return;
    const { camera: cam, viewport } = ports.readCamera();
    const selection = {
      selectedVertexIds: s.selection.vertexIds,
      ownerFeatureId: s.selection.vertexOwner,
    };
    const anchor = featureAnchorNearCentre(s.domain, s.currentTime, s.displayControl, featureId, {
      camera: cam,
      viewport,
    });
    const next = zoomUntilHandlesShow({
      camera: cam,
      viewport,
      range: ports.effectiveZoomRange(),
      anchor,
      stillCapped: (c) =>
        activeFeatureHandleCapStatus(
          s.domain,
          s.currentTime,
          featureId,
          s.displayControl,
          s.appSettings.vertexMarkerCap,
          s.filter,
          selection,
          { camera: c, viewport },
        ) !== null,
    });
    if (next !== cam) ports.writeCamera(next);
  }, [store, cameraRef]);

  const text =
    status === null ? null : handleCapText(status.counted, status.cap, status.atMaxZoom);
  const canZoom = status !== null && status.cap > 0 && !status.atMaxZoom;
  const actions = useMemo<readonly OptionBarAction[]>(
    () =>
      canZoom
        ? [{ id: HANDLE_CAP_ZOOM_ACTION_ID, label: HANDLE_CAP_STRINGS.zoom, onClick: zoomUntilShown }]
        : [],
    [canZoom, zoomUntilShown],
  );

  // 書き込み元の識別子（この部品のインスタンスごとに 1 個）。
  const writerRef = useRef<object>({});
  const epoch = useOptionBarEpoch(optionBar);
  useEffect(() => {
    const writer = writerRef.current;
    if (text === null) {
      optionBar.clearChromeIfMine(writer);
      return;
    }
    optionBar.setNextStep(text, actions, writer);
  }, [optionBar, epoch, text, actions]);
  // 部品がアンマウントされたら表示を取り下げる。ただし自分が最後に書いた場合だけ消す。
  useEffect(
    () => () => {
      optionBar.clearChromeIfMine(writerRef.current);
    },
    [optionBar],
  );

  return null;
}
