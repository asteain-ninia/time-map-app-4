// UI layer (U20 / shell): the central map area mount boundary (技術方針 2.3).
//
// React provides ONLY a mount container here. The imperative render layer attaches
// to the container ref and watches the canvas size itself (`add/host-ports.ts`); NO
// map-draw state is held in React, so the 60FPS path never rides a React re-render
// (技術方針 2.3, 受け入れ基準 10). The container also hosts the map INPUT layer
// (教訓 5.14): the input handlers attach to that element directly
// (`map/mount/input.ts`); front overlays (modal / draggable panel / context menu)
// sit above it and take input first.

import { useEffect, useRef, type ReactNode } from 'react';

import { APP_STRINGS } from './strings';

export interface MapContainerProps {
  /**
   * Called once with the container element so a later render unit can mount its
   * Canvas. Returns an optional cleanup run on unmount.
   */
  readonly onMount?: (el: HTMLDivElement) => (() => void) | void;
  /**
   * Controls anchored to the MAP AREA (not the whole shell): floating map widgets
   * such as the FR-12 経度シフト control. They render ABOVE the input layer but are
   * scoped to the map cell, so their absolute positioning is relative to the map
   * (`.map-area`, inset:0) and they can never overlap / steal clicks from the
   * surrounding chrome (toolbar / sidebar / timeline) the way a full-shell overlay
   * panel would (教訓 5.14: 背面の操作を奪わない). Each child opts back into pointer
   * events; the empty container is pointer-events:none so it never blocks the map.
   */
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
      {/* The render layer mounts into this element (Canvas, later unit). */}
      <div ref={ref} className="map-area__canvas-mount" data-testid="map-canvas-mount" />
      {/* The map INPUT layer: pointer events for pan/zoom/feature ops are
          captured here by the handlers in `map/mount/input.ts` (教訓 5.14).
          Front overlays sit ABOVE this layer and take input first. */}
      <div className="map-area__input" data-testid="map-input-layer" />
      {/* Map-anchored floating controls (FR-12 経度シフト 等). Above the input
          layer, scoped to the map cell; the container itself is transparent to
          pointer events so only the controls themselves capture input. */}
      {mapOverlay != null && (
        <div className="map-area__overlay" data-testid="map-overlay">
          {mapOverlay}
        </div>
      )}
    </div>
  );
}
