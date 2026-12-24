import { describe, expect, it } from 'vitest';
import {
  disjointFrom, findFreeGridRegion, fixedGrid, gridMetrics, minimumGridZoom,
  nearestWorldTurn, occupiedRects, projectGridCell, type DrawnShapes,
} from '../../e2e/__bughunt__/explore-grid-plan';

const spec = { cols: 10, rows: 6, half: 14, stepX: 48, stepY: 42 };
const rectangle = (west: number, east: number, south: number, north: number) =>
  [[[ [west,south],[east,south],[east,north],[west,north] ]]];

describe('探索用世界座標固定の格子', () => {
  it('巣状と左右の先行面を保守的に避けて全60面を同じ世界領域に置く', () => {
    const shapes: DrawnShapes = {
      nest: rectangle(-65, 65, -51, 79),
      west: rectangle(-172, -86, -30, 56),
      east: rectangle(96, 172, -15, 68),
    };
    const occupied = occupiedRects(shapes);
    const metrics = gridMetrics(spec, 940, 416);
    const region = findFreeGridRegion(occupied, metrics, { lon: 0, lat: 0 });
    expect(disjointFrom(region, occupied)).toBe(true);
    const zoom = minimumGridZoom(metrics, region) * 1.01;
    const grid = fixedGrid(metrics, region, zoom);
    expect(grid.flat()).toHaveLength(60);
    const boxes = grid.flat().map(({ centre, halfDeg }) => ({
      west: centre.lon - halfDeg, east: centre.lon + halfDeg,
      south: centre.lat - halfDeg, north: centre.lat + halfDeg,
    }));
    for (const [i, box] of boxes.entries()) {
      expect(box.west).toBeGreaterThan(region.west);
      expect(box.east).toBeLessThan(region.east);
      expect(box.south).toBeGreaterThan(region.south);
      expect(box.north).toBeLessThan(region.north);
      expect(disjointFrom(box, occupied)).toBe(true);
      expect(disjointFrom(box, boxes.slice(0, i))).toBe(true);
    }
    // カメラの倍率・中心を変えてもセルの世界座標は変えず、周回の選択だけを変える。
    const cell = grid[0]![0]!;
    expect(nearestWorldTurn(cell.centre.lon, cell.centre.lon + 360)).toBeCloseTo(cell.centre.lon + 360);
    expect(fixedGrid(metrics, region, zoom)[0]![0]).toEqual(cell);
    const box = { x: 40, y: 70, width: 940, height: 416 };
    for (const camera of [
      { centerLon: cell.centre.lon, centerLat: cell.centre.lat, zoom },
      { centerLon: cell.centre.lon + 360 + 5, centerLat: cell.centre.lat - 2, zoom: zoom * 1.12 },
    ]) {
      const screen = projectGridCell(cell, camera, box);
      expect(nearestWorldTurn(cell.centre.lon, camera.centerLon))
        .toBeCloseTo(camera.centerLon + (screen.cx - box.x - box.width / 2) / camera.zoom, 8);
      expect(cell.centre.lat)
        .toBeCloseTo(camera.centerLat - (screen.cy - box.y - box.height / 2) / camera.zoom, 8);
      expect(screen.half / camera.zoom).toBeCloseTo(cell.halfDeg, 8);
    }
  });

  it('日付変更線の反対側の複製も避け、接する矩形も許さない', () => {
    const occupied = occupiedRects({ seam: rectangle(175, 190, -10, 10) });
    expect(disjointFrom({ west: -178, east: -172, south: -5, north: 5 }, occupied)).toBe(false);
    expect(disjointFrom({ west: -170, east: -160, south: -5, north: 5 }, occupied)).toBe(false);
    expect(disjointFrom({ west: -169, east: -160, south: -5, north: 5 }, occupied)).toBe(true);
    expect(disjointFrom({ west: -178, east: -172, south: 11, north: 15 }, occupied)).toBe(true);
  });

  it('安全な置き場がない、または倍率不足なら面を試し打ちせず失敗する', () => {
    const metrics = gridMetrics(spec, 940, 416);
    expect(() => findFreeGridRegion([{ west: -180, east: 180, south: -90, north: 90 }], metrics, { lon: 0, lat: 0 })).toThrow('置き場');
    const empty = findFreeGridRegion([], metrics, { lon: 0, lat: 0 });
    expect(() => fixedGrid(metrics, empty, minimumGridZoom(metrics, empty) * 0.99)).toThrow('倍率');
    expect(() => occupiedRects({ broken: rectangle(0, Infinity, 0, 10) })).toThrow('有限');
  });
});
