// r3/r4 で作成した場面を残したまま、離れた空き領域へカメラを移して格子を描く。
import { expect, type Page } from '@playwright/test';

import { liveCamera, projectStats, returnToViewMode } from '../helpers';
import { armExplorationArea } from './explore-add-flow';
import { centreOf, disjointFrom, findFreeGridRegion, fixedGrid, gridMetrics, minimumGridZoom, occupiedRects, projectGridCell, type DrawnShapes, type GridCell, type GridSpec, type WorldPos } from './explore-grid-plan';

type RecordFinding = (kind: string, detail: string) => void;

async function mapBox(page: Page) {
  const box = await page.getByTestId('map-input-layer').boundingBox();
  if (box === null) throw new Error('地図の入力層が見えません');
  return box;
}

async function projectCell(page: Page, cell: { centre: WorldPos; halfDeg: number }) {
  const box = await mapBox(page);
  const camera = await liveCamera(page);
  return { ...projectGridCell(cell, camera, box), box, camera };
}

/** 離れた世界座標へ、読むだけの地図で実際にドラッグして近づく。
 * 目標が画面の外にあっても、毎回ドラッグ自体は画面の中央から内側へ行う。 */
async function centreMapOn(page: Page, target: WorldPos): Promise<void> {
  await returnToViewMode(page);
  const remaining = async () => {
    const p = await projectCell(page, { centre: target, halfDeg: 0 });
    return { dx: p.box.x + p.box.width / 2 - p.cx, dy: p.box.y + p.box.height / 2 - p.cy, box: p.box };
  };
  for (let n = 0; n < 60; n += 1) {
    const p = await remaining();
    const distance = Math.hypot(p.dx, p.dy);
    if (distance <= 2) return;
    const step = Math.min(1, 0.30 * Math.min(p.box.width, p.box.height) / distance);
    const x = p.box.x + p.box.width / 2, y = p.box.y + p.box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + p.dx * step, y + p.dy * step, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => {
      const q = await remaining();
      return Math.hypot(q.dx, q.dy);
    }, { message: '地図のドラッグで格子の置き場へ近づく', timeout: 5000 }).toBeLessThan(distance - 0.5);
  }
  throw new Error('格子の置き場へ地図を移せません');
}

async function getDrawnShapes(page: Page): Promise<DrawnShapes> {
  return page.evaluate(() => {
    const host = (window as unknown as { __E2E__?: { getDrawnFeatureShapes?: () => DrawnShapes } }).__E2E__;
    if (host?.getDrawnFeatureShapes === undefined) throw new Error('地図に描いた面の観測がありません');
    return host.getDrawnFeatureShapes();
  });
}

export async function prepareExplorationGrid(page: Page, record: RecordFinding, spec: GridSpec): Promise<GridCell[][]> {
  await returnToViewMode(page);
  const before = await projectStats(page);
  const shapes = await getDrawnShapes(page);
  if (before.leafCount > 0 && Object.keys(shapes).length === 0) {
    throw new Error('先に作った面の描画を観測できないので、重ならない置き場を保証できません');
  }
  const occupied = occupiedRects(shapes);
  const box = await mapBox(page);
  const metrics = gridMetrics(spec, box.width, box.height);
  const camera = await liveCamera(page);
  const region = findFreeGridRegion(occupied, metrics, { lon: camera.centerLon, lat: camera.centerLat });
  const centre = centreOf(region);
  await centreMapOn(page, centre);
  const minZoom = minimumGridZoom(metrics, region);
  for (let i = 0; (await liveCamera(page)).zoom < minZoom && i < 40; i += 1) {
    const beforeZoom = (await liveCamera(page)).zoom;
    await page.getByTestId('map-zoom-in').click();
    await expect.poll(async () => (await liveCamera(page)).zoom, { timeout: 5000 }).toBeGreaterThan(beforeZoom);
  }
  const zoom = (await liveCamera(page)).zoom;
  await centreMapOn(page, centre);
  const cells = fixedGrid(metrics, region, zoom);
  expect(disjointFrom(region, occupied)).toBe(true);
  record('grid-region', JSON.stringify({ region, zoom, priorFeatures: before.featureCount, occupiedPieces: occupied.length,
    cols: spec.cols, rows: spec.rows, first: cells[0]?.[0], last: cells.at(-1)?.at(-1) }));

  // この性能測定用の格子は、互いに離れた独立した面で構成する。偶然の共有や格子丸めを混ぜない。
  await armExplorationArea(page, record);
  await page.getByTestId('option-snap-button').click();
  const snap = page.getByTestId('snap-enabled');
  if (await snap.isChecked()) await snap.uncheck();
  await expect(snap).not.toBeChecked();
  const grid = page.getByTestId('add-grid-snap');
  if (await grid.count() > 0) {
    if (await grid.isChecked()) await grid.uncheck();
    await expect(grid).not.toBeChecked();
  }
  await page.getByTestId('option-snap-button').click();
  await returnToViewMode(page);
  return cells;
}

/**
 * 世界座標をそのつど現在のカメラで投影し、押せる範囲にない場合だけ地図を移動する。世界座標の点は
 * 変えない。右下の地図操作ボタンにも重ならない内側の範囲を使う。
 */
export async function gridCellAtScreen(page: Page, cell: GridCell): Promise<{ cx: number; cy: number; half: number }> {
  const fits = (p: Awaited<ReturnType<typeof projectCell>>) =>
    p.cx - p.half >= p.box.x + 20 && p.cx + p.half <= p.box.x + p.box.width - 20 &&
    p.cy - p.half >= p.box.y + 20 && p.cy + p.half <= p.box.y + p.box.height - 70;
  let p = await projectCell(page, cell);
  if (!fits(p)) {
    await centreMapOn(page, cell.centre);
    p = await projectCell(page, cell);
  }
  expect(fits(p), `格子 ${cell.row},${cell.col} の4隅が押せる範囲`).toBe(true);
  return { cx: p.cx, cy: p.cy, half: p.half };
}
