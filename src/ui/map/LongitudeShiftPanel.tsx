// 上のバーの経度の移動の部品。セッションの店と、地図のカメラ（描き手の読み書きの口）に結ぶ。

import { useCallback } from 'react';
import { useStore } from 'zustand';
import { createSessionStore } from '../state/store';
import type { AddHostPorts } from '../add/host-ports';
import { LongitudeShiftControl } from './index';
import {
  applyLongitudeShift,
  centerLonForPreset,
  type CenterLonPreset,
} from '../../domain/basemap/index';
import type { DomainRoot } from '../consistency-context';

/**
 * FR-12 経度シフト panel: mounts the U18 {@link LongitudeShiftControl} bound to the
 * LIVE session store + the renderer camera (教訓 5.7 合成ルートの結線漏れ).
 *
 * The readout subscribes to the store's top-level `centerLon` truth (the SAME
 * value publishCameraHooks mirrors from every live render-camera change), so it
 * tracks pans / wheels / shifts / presets from one source (単一真実源, 技術方針 2.5).
 *
 * A shift / preset is applied by reading the LIVE renderer camera and writing a NEW
 * camera with the recomputed centerLon back through `writeCamera` — the SAME camera
 * the U40 pan/wheel path writes, so there is no second camera/longitude truth (教訓
 * 5.29). The zoom is applied EXACTLY once, inside `applyLongitudeShift` against the
 * live camera zoom; the widget reports a RAW shift操作量 and never sees zoom, so the
 * factor can never double-apply (教訓 5.16). Before the map mounts the renderer ref
 * is null and the handlers are honest no-ops (the widget still renders the readout).
 */
export function LongitudeShiftPanel(props: {
  readonly store: ReturnType<typeof createSessionStore<DomainRoot>>;
  readonly rendererRef: React.MutableRefObject<AddHostPorts | null>;
}): JSX.Element {
  const { store, rendererRef } = props;
  const centerLon = useStore(store, (s) => s.centerLon);

  const onShift = useCallback(
    (shift: number): void => {
      const ports = rendererRef.current;
      if (ports === null) return;
      const { camera } = ports.readCamera();
      // Zoom applied ONCE in the domain (教訓 5.16); the continuous center stays a
      // scalar (FR-07, folding only at display time).
      const nextLon = applyLongitudeShift(camera.centerLon, shift, camera.zoom);
      ports.writeCamera({ ...camera, centerLon: nextLon });
    },
    [rendererRef],
  );

  const onPreset = useCallback(
    (preset: CenterLonPreset): void => {
      const ports = rendererRef.current;
      if (ports === null) return;
      const { camera } = ports.readCamera();
      ports.writeCamera({ ...camera, centerLon: centerLonForPreset(preset) });
    },
    [rendererRef],
  );

  // HB3-1 (裁定 2026-08-06): absolute longitude jump. The widget passes a value the
  // domain already parsed/folded (`parseAbsoluteCenterLon`), so this writes it
  // verbatim through the SAME camera path as a preset (単一真実源, 教訓 5.29).
  const onSetCenter = useCallback(
    (nextCenterLon: number): void => {
      const ports = rendererRef.current;
      if (ports === null) return;
      const { camera } = ports.readCamera();
      ports.writeCamera({ ...camera, centerLon: nextCenterLon });
    },
    [rendererRef],
  );

  return (
    <LongitudeShiftControl
      centerLon={centerLon}
      onShift={onShift}
      onPreset={onPreset}
      onSetCenter={onSetCenter}
    />
  );
}
