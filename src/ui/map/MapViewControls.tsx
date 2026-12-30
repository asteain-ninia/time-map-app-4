// 地図の中にいつも出す、ズームのボタン（右下）と縮尺バー（下端）。
//
// - 外側の要素は `pointer-events: none` にし、ボタンだけが押下を受ける（地図を覆わない）。
// - ボタンは、メニューやキーボードと同じコマンドを呼ぶ。編集ではないので、閲覧のみでも使える。

import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { COMMAND_ID, type CommandRegistry } from '../shell/commands';
import type { SessionStore } from '../state/store';

import { chooseScaleBar } from './scale-bar';
import { MAP_VIEW_CONTROL_STRINGS, MAP_VIEW_CONTROL_TEXT } from './strings';

export interface MapViewControlsProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** コマンドレジストリ。メニューやキーボードと同じ経路でコマンドを実行する。 */
  readonly registry: CommandRegistry;
}

export function MapViewControls<S>(props: MapViewControlsProps<S>): JSX.Element {
  const { store, registry } = props;
  // ドラッグ中も細かく変わる値なので、この末端の部品だけで購読する（技術方針 2.3）。
  const zoom = useStore(store, (s) => s.camera.zoom);
  const centerLat = useStore(store, (s) => s.camera.centerLat);
  const equatorLengthKm = useStore(store, (s) => s.projectSettings.equatorLengthKm);
  // コマンドを実行できるかは、押したときに確かめる。
  const bar = chooseScaleBar(zoom, equatorLengthKm, centerLat);

  return (
    <>
      <div className="map-view-controls" data-testid="map-view-controls">
        <button
          type="button"
          className="map-view-controls__button"
          data-testid="map-zoom-in"
          aria-label={MAP_VIEW_CONTROL_STRINGS.zoomIn}
          title={MAP_VIEW_CONTROL_STRINGS.zoomIn}
          onClick={() => registry.dispatch(COMMAND_ID.ViewZoomIn)}
        >
          {MAP_VIEW_CONTROL_TEXT.zoomInButton}
        </button>
        <button
          type="button"
          className="map-view-controls__button"
          data-testid="map-zoom-out"
          aria-label={MAP_VIEW_CONTROL_STRINGS.zoomOut}
          title={MAP_VIEW_CONTROL_STRINGS.zoomOut}
          onClick={() => registry.dispatch(COMMAND_ID.ViewZoomOut)}
        >
          {MAP_VIEW_CONTROL_TEXT.zoomOutButton}
        </button>
        <button
          type="button"
          className="map-view-controls__button"
          data-testid="map-fit-all"
          aria-label={MAP_VIEW_CONTROL_STRINGS.fitAll}
          title={MAP_VIEW_CONTROL_STRINGS.fitAll}
          onClick={() => registry.dispatch(COMMAND_ID.ViewFitAll)}
        >
          {MAP_VIEW_CONTROL_TEXT.fitAllButton}
        </button>
      </div>

      {/* 縮尺バー。横の線と縦の線は、同じ距離を表す。縮尺を計算できないズームでは出さない。 */}
      {bar !== null && (
        <div className="map-scale-bar" data-testid="map-scale-bar" aria-hidden="true">
          <span className="map-scale-bar__label" data-testid="map-scale-bar-label">
            {bar.label}
          </span>
          <span
            className="map-scale-bar__rule"
            data-testid="map-scale-bar-rule"
            data-horizontal={bar.width !== null}
            style={{
              width: `${String(Math.round(bar.width ?? 0))}px`,
              height: `${String(Math.round(bar.height))}px`,
            }}
          />
        </div>
      )}
    </>
  );
}
