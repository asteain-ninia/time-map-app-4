// UI 層（U16 / 地図）。地図セルの中に常設する 2 つの部品（設計書 §B.5 の台帳 #10 と #11）。
//
// - #10 ズームと全体表示: 右下から 16px 内側に配置する。
//   外側の層は `pointer-events: none` とし、ボタンの矩形だけでクリックを受ける。
//   K-2 で起きた 3 回の不具合はいずれも DOM 要素が地図を覆ったことが原因だったため、
//   覆いを作らない構造にする。
// - #11 縮尺バー: 下端中央から少し左、16px 内側に配置する。
//   クリックは受け付けない表示専用の部品である。
//
// 増分 5 では配置しなかった（司令塔の決定 2026-09-06）。
// 増分 5 の方針は地図上から操作可能な部品を無くすことであり、常設のボタンを追加するのと逆
// 方向だったためである。`e2e/inc5-shell.spec.ts` の 5×5 の走査が揃ったこの増分で追加する。
//
// ボタンの実行先はメニューやキーボードと同じコマンドレジストリを通す（教訓 5.13）。
// ここで直接カメラを操作すると、同じ操作の実装が二重になる。
//
// 拡大・縮小・全体表示は編集ではないため、「読むだけ」でも利用できる。

import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { COMMAND_ID, type CommandRegistry } from '../shell/commands';
import type { SessionStore } from '../state/store';

import { chooseScaleBar } from './scale-bar';
import { MAP_VIEW_CONTROL_STRINGS, MAP_VIEW_CONTROL_TEXT } from './strings';

/** 画面に表示する文言。テストに直書きさせないために再公開する（教訓 5.64）。 */
export { MAP_VIEW_CONTROL_STRINGS };

export interface MapViewControlsProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** コマンドレジストリ。メニューやキーボードと同じ経路でコマンドを実行する。 */
  readonly registry: CommandRegistry;
}

export function MapViewControls<S>(props: MapViewControlsProps<S>): JSX.Element {
  const { store, registry } = props;
  // 60Hz で更新されるズーム値は、この末端のコンポーネントだけで購読する（技術方針 2.3）。
  const zoom = useStore(store, (s) => s.camera.zoom);
  const centerLat = useStore(store, (s) => s.camera.centerLat);
  const equatorLengthKm = useStore(store, (s) => s.projectSettings.equatorLengthKm);
  // コマンドレジストリは React の状態管理外にあるため購読せず、実行可能かどうかはクリック直前に
  // 確認する。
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

      {/* #11 縮尺バー。横の線と縦の線は、同じ距離を表す。`pointer-events: none` でクリックを受け付けない。
          縮尺を計算できないズームではバー自体を非表示にする（「—」を描くと物差しとして
          嘘になるため）。 */}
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
