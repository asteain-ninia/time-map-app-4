// 地図の UI 層: 頂点のハンドルが上限のため表示されていないときの理由と［拡大］ボタン（増分 8A の
// 中身 3 / 設計書 §E.1 V9・§H.5「次の一手をボタンにする」/ FR-110）。
//
// 対応する問題: 選択した地物の頂点が表示領域内に上限（既定 2,000）より多くあると、
// 頂点のハンドルは 1 つも描かれない（FR-110 の性能制約）。
// 全体表示のまま「ヴィオニア大陸付近の領域01」（2,230 頂点）を選ぶとこの状態になるが、
// 理由も操作手順も出ていなかったため、利用者には頂点ツールが壊れているように見えていた。
//
// - 理由はオプションバーの「次の一手」に表示する（拒否時と同じ枠を使う。
//   設計書 §H.5 に従い、新しい表示場所を作らない）。文言は設計書 §E.1 V9 のとおり。
// - ［拡大］はハンドルが表示されるまで拡大する。表示領域の中央を基準に拡大すると地物が画面の外へ
//   出て「表示領域内 0 個 ≤ 上限」になり、ハンドルが出ないまま理由だけが消える恐れがある。
//   そのため、画面中央に最も近いその地物の頂点を固定点にして拡大する。
//   その頂点は拡大後も画面の同じ位置に残るため、表示領域内の頂点数は 1 個を下回らない。
// - 1 回の押下で 1 段ではなく、ハンドルが出るまで段階を重ねる（1 段はキーボードの Ctrl+= と同じ
//   倍率。最大 30 段。ズームの上限に達したらそこで止める）。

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

/** 画面に出る言葉（教訓 5.64）。文は設計書 §E.1 V9 のとおり。 */
export { HANDLE_CAP_STRINGS };

/** 「2,230」の形（桁区切り）。 */
const NUMBER_FORMAT = new Intl.NumberFormat('ja-JP');

/**
 * 「次の一手」に表示する文言を返す。上限が 0 のとき、およびズームの上限に達しているときは拡大を
 * 勧めない（どちらも拡大してもハンドルは出ない）。
 */
export function handleCapText(counted: number, cap: number, atMaxZoom = false): string {
  const c = NUMBER_FORMAT.format(counted);
  if (cap <= 0) return HANDLE_CAP_STRINGS.reasonCapZero(c);
  const k = NUMBER_FORMAT.format(cap);
  return atMaxZoom ? HANDLE_CAP_STRINGS.reasonAtMaxZoom(c, k) : HANDLE_CAP_STRINGS.reason(c, k);
}

/**
 * まだ拡大できるかを判定する（増分 8A の手直し・設計適合 2-4）。
 * 判定には［拡大］が段階を重ねるときと同じ計算（{@link zoomUntilHandlesShow} の「次の段で倍率が
 * 上がるか」）を画面中央に対して使う。
 */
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

/** ［拡大］で重ねる段の上限（1 段 ≒ 1.33 倍なので、30 段で 5,000 倍を超える）。 */
export const HANDLE_CAP_MAX_ZOOM_STEPS = 30;

/**
 * 地物の頂点のうち、画面中央に最も近いものの画面座標を返す（±360° の複製も対象に含める）。
 * 地物が無い場合、または画面内に頂点が 1 つも無い場合は画面中央を返す。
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
 * ハンドルが表示されるまで拡大したカメラを返す（書き込みは呼び出し側が 1 回だけ行う）。
 * `stillCapped` はそのカメラでまだ上限を超えているかを返す。`anchor` は拡大の固定点とする画面座標。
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
