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
 * {@link LongitudeShiftControl} をセッションストアと地図のカメラにつなぐ。表示はストアの
 * `centerLon` を読み、変更は実際のカメラを読んで書き戻す。地図がまだ無い間は何もしない。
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
      // ズーム倍率での割り算はここ 1 回だけ。中心経度は連続した値のまま持ち、[-180,
      // 180) に収めるのは表示のときだけ（FR-07）。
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
