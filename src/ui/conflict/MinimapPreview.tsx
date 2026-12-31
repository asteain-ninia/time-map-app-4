// 重なりの小さい地図。描く中身は `buildConflictPreview` が作り、ここでは `<canvas>` に描く。
// 重なり・形・残す側・大きさが変わったときだけ描き直す。

import { useEffect, useRef, useState } from 'react';

import { Canvas2DMapRenderer } from '../../render/canvas2d-renderer';
import type { Viewport } from '../../render/camera';
import type { Conflict } from '../../domain/consistency/index';

import {
  type ConflictShapes,
  buildConflictPreview,
} from './preview';
import { PREVIEW_STRINGS } from './strings';
import type { FeatureId } from '../../domain/ids';

export interface MinimapPreviewProps {
  readonly conflict: Conflict;
  readonly shapes: ConflictShapes;
  /** 残す側。まだ選んでいなければ undefined。 */
  readonly priorityFeatureId: FeatureId | undefined;
  /** 大きさ（CSS px）。 */
  readonly widthPx: number;
  readonly heightPx: number;
  readonly devicePixelRatio?: number | undefined;
  /** 2 件に付ける番号札。色で見分けられないときだけ渡る。重なっていない所に描く。 */
  readonly tags?: { readonly a: string; readonly b: string } | undefined;
}

function readPreviewPixelRatio(): number {
  const actual = window.devicePixelRatio;
  return Number.isFinite(actual) && actual > 0 ? actual : 1;
}

/** ウィンドウの画面の倍率。`override` があれば、それを使う。 */
function usePreviewPixelRatio(override: number | undefined): number {
  const [actual, setActual] = useState(readPreviewPixelRatio);
  useEffect(() => {
    if (override !== undefined) return;
    let media: MediaQueryList | null = null;
    const measure = (): void => {
      const ratio = readPreviewPixelRatio();
      setActual(ratio);
      if (typeof window.matchMedia !== 'function') return;
      const next = window.matchMedia(`(resolution: ${String(ratio)}dppx)`);
      media?.removeEventListener('change', measure);
      media = next;
      media.addEventListener('change', measure);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      media?.removeEventListener('change', measure);
    };
  }, [override]);
  return override ?? actual;
}

export function MinimapPreview(props: MinimapPreviewProps): JSX.Element {
  const { conflict, shapes, priorityFeatureId, widthPx, heightPx, tags } = props;
  const dpr = usePreviewPixelRatio(props.devicePixelRatio);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const viewport: Viewport = {
      widthCss: widthPx,
      heightCss: heightPx,
      devicePixelRatio: dpr,
    };
    const preview = buildConflictPreview(conflict, shapes, {
      viewport,
      priorityFeatureId,
      ...(tags !== undefined ? { tags } : {}),
    });
    // 2D の描画が使えない環境（テストなど）では、何も描かない。
    let ctx: CanvasRenderingContext2D | null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      return;
    }
    if (ctx === null) return;
    const renderer = new Canvas2DMapRenderer(canvas, { camera: preview.camera, viewport });
    renderer.drawBatch({ primitives: preview.primitives });
  }, [conflict, shapes, priorityFeatureId, widthPx, heightPx, dpr, tags?.a, tags?.b]);

  return (
    <canvas
      ref={canvasRef}
      className="conflict-preview__canvas"
      role="img"
      aria-label={PREVIEW_STRINGS.ariaLabel}
      data-testid={`conflict-preview-${conflict.id}`}
      data-tags={tags === undefined ? '' : `${tags.a}${tags.b}`}
      style={{ width: widthPx, height: heightPx }}
    />
  );
}
