// 名前の置き直しを、時計と予約を手で進めて確かめるための道具。
import type { GeoMultiPolygon } from '../domain/geometry/types';

import type { Camera, Viewport } from './camera';
import { buildFeaturePrimitives, DEFAULT_LABEL_THRESHOLDS, DEFAULT_SCREEN_SIZES, type EvaluatedArea } from './feature-layer';
import type { PlacedNamePrimitive } from './map-renderer';
import { placedNameBox, placeName, type PlacedName } from './name-placement';
import { NameReselector } from './name-reselect';

export const SCREEN: Viewport = { widthCss: 900, heightCss: 600, devicePixelRatio: 1 };

/** 土地全体に合わせた置き方。 */
export function wholeName({ shape, world, label }: EvaluatedArea): PlacedName {
  const steps = placeName(shape, label, 0, world);
  let step = steps.next();
  while (step.done !== true) step = steps.next();
  if (step.value.kind !== 'placed') throw new Error('名前が置けない');
  return step.value.name;
}

export function namedArea(id: string, shape: GeoMultiPolygon, label: string, extra: Partial<EvaluatedArea> = {}): EvaluatedArea {
  return {
    kind: 'area', id, shape, label, selected: false,
    style: { fill: '#ccccee', stroke: '#112233', selectedColor: '#00eeee' }, ...extra,
  };
}

/** `wholes` を渡すと、土地全体に合わせた置き方の計算を省く。 */
export function reselectHarness({ reduced = false, wholes }: { reduced?: boolean; wholes?: (area: EvaluatedArea) => PlacedName } = {}) {
  let time = 0;
  let timers: { at: number; run: () => void }[] = [];
  let last: { areas: readonly EvaluatedArea[]; camera: Camera; viewport: Viewport; paused: boolean } | null = null;
  let drawn: PlacedNamePrimitive[] = [];
  let paints = 0;
  const known = new Map<string, PlacedName>();
  const wholeOf = wholes ?? ((area: EvaluatedArea): PlacedName => {
    const key = `${JSON.stringify(area.shape)}/${area.label}`;
    const name = known.get(key) ?? wholeName(area);
    known.set(key, name);
    return name;
  });
  const reselector = new NameReselector({
    schedule: (run, delayMs) => {
      const timer = { at: time + delayMs, run };
      timers.push(timer);
      return () => { timers = timers.filter((t) => t !== timer); };
    },
    now: () => time,
    repaint: () => paint(),
    reducedMotion: () => reduced,
  });
  const paint = (): void => {
    if (last === null) return;
    paints += 1;
    const { areas, camera, viewport, paused } = last;
    reselector.beginFrame(camera, viewport);
    drawn = buildFeaturePrimitives(areas, {
      camera, viewport, sizes: DEFAULT_SCREEN_SIZES, thresholds: DEFAULT_LABEL_THRESHOLDS, lod: false,
      placeAreaName: wholeOf,
      shownAreaNames: (area, whole) => reselector.shown(
        { id: area.id, shape: area.shape, name: area.label, ...(area.world === undefined ? {} : { world: area.world }) }, whole),
    }).filter((p): p is PlacedNamePrimitive => p.kind === 'placedName');
    reselector.endFrame(paused);
  };
  return {
    reselector,
    /** 1 コマ描き、描いた名前を返す。 */
    frame: (areas: readonly EvaluatedArea[], camera: Camera, { viewport = SCREEN, paused = false } = {}): readonly PlacedNamePrimitive[] => {
      last = { areas, camera, viewport, paused };
      paint();
      return drawn;
    },
    /** 時計を `ms` 進める。その間の予約を順に動かす。 */
    pass: (ms: number): readonly PlacedNamePrimitive[] => {
      const end = time + ms;
      for (;;) {
        const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (next === undefined) break;
        timers = timers.filter((t) => t !== next);
        time = Math.max(time, next.at);
        next.run();
      }
      time = end;
      return drawn;
    },
    paints: () => paints,
    waiting: () => timers.length > 0,
  };
}

/** 名前の全部（縁取りを含む）が画面に入っているか。 */
export function inScreen({ name, fontPx }: PlacedNamePrimitive, camera: Camera, viewport: Viewport = SCREEN): boolean {
  const box = placedNameBox(name, fontPx);
  const gap = name.at.lon - camera.centerLon;
  const x = viewport.widthCss / 2 + (gap - 360 * Math.round(gap / 360)) * camera.zoom;
  const y = viewport.heightCss / 2 - (name.at.lat - camera.centerLat) * camera.zoom;
  return x + box.left >= 0 && x + box.right <= viewport.widthCss && y + box.top >= 0 && y + box.bottom <= viewport.heightCss;
}
