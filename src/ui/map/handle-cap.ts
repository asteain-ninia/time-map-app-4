// 頂点の印が上限のせいで出ていないときの、理由の文と［拡大］。
//
// 表示領域の頂点が上限（既定 2,000）を超えると、印は 1 つも描かれない（FR-110）。理由が出ないと、
// 頂点ツールが壊れて見える。
//
// ［拡大］は、印が出るまで何段か重ねる（最大 30 段。ズームの上限で止まる）。画面の中央を
// 基準にすると、地物が画面の外へ出て、印が出ないまま理由だけが消えることがあるので、中央にいちばん
// 近い頂点を基準にする。

import type { FeatureId } from '../../domain/ids';
import { computeHandles } from '../../domain/editing/handles';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import {
  worldToScreen,
  wrapTurnsForLonSpan,
  zoomStepAtCursor,
  type Camera,
  type ScreenPoint,
  type Viewport,
  type ZoomRange,
} from '../../render';
import type { DisplayControlInput } from '../../render/display-pipeline';

import { resolveDisplayFor } from './display-resolution-cache';
import { keyboardZoomFactor, viewportCentre } from './keyboard-zoom';
import { HANDLE_CAP_STRINGS } from './strings';

/** 「2,230」の形（桁区切り）。 */
const NUMBER_FORMAT = new Intl.NumberFormat('ja-JP');

/**
 * 「次の一手」に出す文。上限が 0 のときと、ズームの上限のときは拡大を勧めない（拡大しても印は
 * 出ない）。
 */
export function handleCapText(counted: number, cap: number, atMaxZoom = false): string {
  const c = NUMBER_FORMAT.format(counted);
  if (cap <= 0) return HANDLE_CAP_STRINGS.reasonCapZero(c);
  const k = NUMBER_FORMAT.format(cap);
  return atMaxZoom ? HANDLE_CAP_STRINGS.reasonAtMaxZoom(c, k) : HANDLE_CAP_STRINGS.reason(c, k);
}

/** まだ拡大できるか。［拡大］と同じ計算で調べる。 */
export function canZoomInFurther(
  camera: Camera,
  viewport: Viewport,
  range: ZoomRange | undefined,
): boolean {
  const next = zoomStepAtCursor(
    camera,
    viewport,
    viewportCentre(viewport),
    keyboardZoomFactor('in'),
    range,
  );
  return next.zoom > camera.zoom;
}

/** 重ねる段の上限（1 段は約 1.33 倍）。 */
export const HANDLE_CAP_MAX_ZOOM_STEPS = 30;

/**
 * 画面の中央にいちばん近い頂点の、画面の座標（±360° の複製も見る）。画面に頂点が無ければ中央を
 * 返す。
 */
export function featureAnchorNearCentre(
  root: DomainProject,
  time: TimePoint,
  displayControl: DisplayControlInput,
  featureId: FeatureId,
  view: { readonly camera: Camera; readonly viewport: Viewport },
): ScreenPoint {
  const centre = viewportCentre(view.viewport);
  const resolution = resolveDisplayFor(root, time, displayControl);
  const feature =
    resolution.areaFeaturesById.get(featureId) ??
    resolution.features.find((f) => f.id === featureId);
  if (feature === undefined) return centre;
  const turns = wrapTurnsForLonSpan(-180, 180, view.camera, view.viewport);
  const w = view.viewport.widthCss;
  const h = view.viewport.heightCss;
  let best: ScreenPoint | null = null;
  let bestD = Infinity;
  for (const handle of computeHandles(feature, resolution.vertices).vertices) {
    for (const turn of turns) {
      const s = worldToScreen(
        { lon: handle.position.lon + 360 * turn, lat: handle.position.lat },
        view.camera,
        view.viewport,
      );
      if (s.x < 0 || s.x > w || s.y < 0 || s.y > h) continue;
      const d = (s.x - centre.x) ** 2 + (s.y - centre.y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
  }
  return best ?? centre;
}

/**
 * 印が出るまで拡大したカメラを返す。`stillCapped` は、まだ上限を超えているか。`anchor` は拡大の
 * 基準の点。
 */
export function zoomUntilHandlesShow(input: {
  readonly camera: Camera;
  readonly viewport: Viewport;
  readonly range: ZoomRange | undefined;
  readonly anchor: ScreenPoint;
  readonly stillCapped: (camera: Camera) => boolean;
  readonly maxSteps?: number;
}): Camera {
  const factor = keyboardZoomFactor('in');
  const max = input.maxSteps ?? HANDLE_CAP_MAX_ZOOM_STEPS;
  let cam = input.camera;
  for (let i = 0; i < max; i += 1) {
    if (!input.stillCapped(cam)) break;
    const next = zoomStepAtCursor(cam, input.viewport, input.anchor, factor, input.range);
    // ズームの上限に達してこれ以上拡大できない場合はここで止める。
    if (!(next.zoom > cam.zoom)) break;
    cam = next;
  }
  return cam;
}
