// 頂点の印が上限のせいで出ていないときに、理由と［拡大］ボタンをオプションバーの「次の一手」へ
// 出す。自分では何も描かない（`null` を返す）。
//
// - 出す条件は、印を描く条件と同じ。閲覧のみではもともと印を描かないので、「上限のため」と出すと
//   事実と違う。
// - 計測中は出さない。計測の案内（終点を押す・Esc でやめる）を上書きしてしまう。
// - 消すのは、自分が最後に書いたときだけ（`clearChromeIfMine`。教訓 5.68・5.77）。
//   ツールの切り替えで
//   オプションバーが作り直されたら書き直す（`useOptionBarEpoch`）。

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

/** カメラの読み書き。描画と同じものを使う（教訓 5.29）。 */
type CameraPorts = Pick<AddHostPorts, 'readCamera' | 'writeCamera' | 'effectiveZoomRange'>;

export interface HandleCapNoticeProps {
  readonly store: MountStore;
  readonly optionBar: OptionBarStore;
  /** 実際のレンダラの参照（地図がマウントされる前は null）。 */
  readonly cameraRef: MutableRefObject<CameraPorts | null>;
}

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
    // ズームの上限まで拡大していたら、［拡大］は出さない（押しても何も起きない）。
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

  // その地物の頂点が動かないように、印が出る倍率まで拡大する（handle-cap.ts）。オプションバーは
  // 渡された値の同一性でボタンを差し替えるので、関数の参照は固定する。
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
