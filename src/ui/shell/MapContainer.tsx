// 中央の地図のコンテナ。描画と入力の処理は、この要素へ React の外から取り付ける。

import { useEffect, useRef, type ReactNode } from 'react';

import { APP_STRINGS } from './strings';

export interface MapContainerProps {
  /** 要素を 1 回だけ渡す。返した関数は後片付けで呼ばれる。 */
  readonly onMount?: (el: HTMLDivElement) => (() => void) | void;
  /** 地図の区画内だけに配置する要素。コンテナは `pointer-events: none` で、内部の部品だけが操作を受け取る。 */
  readonly mapOverlay?: ReactNode;
}

export function MapContainer(props: MapContainerProps): JSX.Element {
  const { onMount, mapOverlay } = props;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;

    const cleanup = onMount?.(el);
    return () => {
      if (typeof cleanup === 'function') cleanup();
    };
  }, [onMount]);

  return (
    <div className="map-area" data-testid="map-area" aria-label={APP_STRINGS.mapAriaLabel}>
      <div ref={ref} className="map-area__canvas-mount" data-testid="map-canvas-mount" />
      {/* 地図の操作を受ける層。処理は `map/mount/input.ts`。 */}
      <div className="map-area__input" data-testid="map-input-layer" />
      {mapOverlay != null && (
        <div className="map-area__overlay" data-testid="map-overlay">
          {mapOverlay}
        </div>
      )}
    </div>
  );
}
