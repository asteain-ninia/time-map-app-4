// 上部バーの経度移動パネル。セッションのストアと地図のカメラ（レンダラの読み書きインタフェース）に
// 接続する。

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
 * FR-12 経度シフトパネル。U18 の {@link LongitudeShiftControl} をマウントし、
 * 現在のセッションストアとレンダラのカメラに接続する（教訓 5.7 合成ルートの結線漏れ）。
 *
 * 数値表示はストア最上位の `centerLon` を購読する。これは publishCameraHooks がレンダラカメラの
 * 変更のたびに反映しているのと同じ値であるため、パン・ホイール・シフト・プリセットを単一の真実
 * 源から追跡できる（単一の真実源、技術方針 2.5）。
 *
 * シフトやプリセットを適用するときは、実際のレンダラのカメラを読み、再計算した centerLon を持つ
 * 新しいカメラを `writeCamera` で書き戻す。これは U40 のパンやホイール操作と同じカメラであり、
 * カメラや経度の真実源が二重にならない（教訓 5.29）。ズーム倍率は現在のカメラのズームを使って
 * `applyLongitudeShift` 内で 1 回だけ適用する。ウィジェットは生のシフト操作量だけを返し、
 * ズームを参照しないため、倍率が二重に適用されることはない（教訓 5.16）。
 * 地図がマウントされる前はレンダラ参照が null であり、ハンドラは何もしない（数値表示の描画は
 * 行う）。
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
      // ズーム倍率はドメイン側で 1 回だけ適用する（教訓 5.16）。
      // 連続した中心経度はスカラー値のまま保持し、範囲 [-180, 180) に収めるのは表示時だけにする
      // （FR-07）。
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

  // HB3-1（裁定 2026-08-06）: 絶対経度への移動。ウィジェットはドメイン
  // （`parseAbsoluteCenterLon`）で解析して範囲 [-180, 180) に収めた値を渡すため、
  // プリセットと同じカメラ経路でそのまま書き込む（単一の真実源、教訓 5.29）。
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
