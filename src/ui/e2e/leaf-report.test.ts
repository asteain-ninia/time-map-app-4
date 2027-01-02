// leafReport の単体テスト（教訓 5.41: E2E からしか確認できない観測結果は純関数にして単体テストで
// 検証する）。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import { createLeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { multiPolygonAreaKm2 } from '../../domain/geo/geodesy';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing, POLE_SIDE } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex } from '../../domain/vertex';
import { DEFAULT_PROJECT_SETTINGS } from '../state/settings';

import { leafReport } from './leaf-report';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const color = createColorInfo(true, '#112233', '#ffb300', '#0d47a1');

function project(): DomainProject {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 8,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function addSquare(
  root: DomainProject,
  id: string,
  name: string,
  x0: number,
  x1: number,
): DomainProject {
  const vs = [
    createVertex(asVertexId(`${id}-0`), { lon: x0, lat: 0 }),
    createVertex(asVertexId(`${id}-1`), { lon: x1, lat: 0 }),
    createVertex(asVertexId(`${id}-2`), { lon: x1, lat: 1 }),
    createVertex(asVertexId(`${id}-3`), { lon: x0, lat: 1 }),
  ];
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 0),
    color,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vs.map((v) => v.id))]),
    { kindLabel: '国' },
  );
  return applyAddProposal(root, {
    featureId: asFeatureId(id),
    anchorTime: timePointYear(1000),
    snapshot: { feature, vertices: vs, sharedCandidateIds: new Map() },
  });
}

describe('leafReport — E2E が表示と独立に地物を読む口', () => {
  it('id と名前で地物を選び、素性・錨列・面積・重なり・点の持ち主を返す', () => {
    let root = addSquare(project(), 'a', '西', 0, 1);
    root = addSquare(root, 'b', '東', 1, 2);
    root = addSquare(root, 'c', '重なる', 1.5, 2.5);
    const at = timePointYear(1000);

    const apart = leafReport(root, at, {
      ids: ['a'],
      names: ['東'],
      probes: [
        { lon: 0.5, lat: 0.5 },
        { lon: 1.5, lat: 0.5 },
        { lon: 5, lat: 5 },
      ],
    });
    expect(apart.entries.map((e) => e.id).sort()).toEqual(['a', 'b']);
    const a = apart.entries.find((e) => e.id === 'a')!;
    expect(a.name).toBe('西');
    expect(a.kindLabel).toBe('国');
    expect(a.color).toEqual(color);
    expect(a.anchorStartYears).toEqual([1000]);
    expect(a.polygonCount).toBe(1);
    expect(a.areaKm2).toBeGreaterThan(0);
    // 隣り合うだけ（辺を接する）なら重なりは 0。
    expect(apart.maxPairOverlapKm2).toBe(0);
    expect(apart.totalAreaKm2).toBeCloseTo(a.areaKm2! * 2, 3);
    expect(apart.probeOwners).toEqual(['a', 'b', null]);

    // 重なる地物を混ぜると、重なりの面積が出る（東と半分重なる）。
    const overlapping = leafReport(root, at, { names: ['東', '重なる'] });
    expect(overlapping.maxPairOverlapKm2).toBeGreaterThan(a.areaKm2! * 0.4);
  });

  it('当たらない問い合わせは空を返す（何も変えない）', () => {
    const root = addSquare(project(), 'a', '西', 0, 1);
    const report = leafReport(root, timePointYear(1000), {});
    expect(report.entries).toEqual([]);
    expect(report.totalAreaKm2).toBe(0);
    expect(report.probeOwners).toEqual([]);
  });

  it('継ぎ目をまたぐ面の内側を、保存された座標のまま読み違えない（B90）', () => {
    const root = addSquare(project(), 'a', 'またぐ', 170, -170);
    const r = leafReport(root, timePointYear(1000), {
      ids: ['a'],
      probes: [
        { lon: 175, lat: 0.5 },
        { lon: -175, lat: 0.5 },
        { lon: 0, lat: 0.5 },
      ],
    });
    expect(r.probeOwners).toEqual(['a', 'a', null]);
  });

  it('継ぎ目をまたいで重なる 2 つの面の重なりを測る（B90）', () => {
    let root = addSquare(project(), 'a', 'A', 170, -170);
    root = addSquare(root, 'b', 'B', 175, -175);
    const r = leafReport(root, timePointYear(1000), { ids: ['a', 'b'] });
    expect(r.entries.map((e) => e.id).sort()).toEqual(['a', 'b']);
    const inner = r.entries.find((e) => e.id === 'b');
    expect(r.maxPairOverlapKm2).toBeCloseTo(inner?.areaKm2 ?? -1, 3);
  });

  // 世界を一周する輪は平面の多角形に変換できない。解釈できないまま返すと、面積は null、重なりは
  // 計測されずに 0 になり、面積や重なりを確認する検査が実質的に検証されないまま通過してしまう。
  it('世界を一周する輪を持つ面も、面積・片の数・点の持ち主・重なりを測る', () => {
    // 南緯 70 度から南極までの土地に、経度 0〜2 度・南緯 80〜78 度の穴がある。
    const coast = [-120, 0, 120].map((lon, i) => createVertex(asVertexId(`s-${String(i)}`), { lon, lat: -70 }));
    const hole = (
      [
        [0, -80],
        [2, -80],
        [2, -78],
        [0, -78],
      ] as const
    ).map(([lon, lat], i) => createVertex(asVertexId(`s-h${String(i)}`), { lon, lat }));
    const outerId = asRingId('r-s');
    const south = createLeafFeature(
      asFeatureId('s'),
      createBasicAttributes('南の土地', 0, 0),
      color,
      createShape([
        createTerritoryRing(outerId, coast.map((v) => v.id), undefined, POLE_SIDE.South),
        createHoleRing(asRingId('r-s-h'), hole.map((v) => v.id), outerId),
      ]),
    );
    const at = timePointYear(1000);
    let root = applyAddProposal(project(), {
      featureId: south.id,
      anchorTime: at,
      snapshot: { feature: south, vertices: [...coast, ...hole], sharedCandidateIds: new Map() },
    });
    const square = (id: string, name: string, west: number, southLat: number): void => {
      const vs = (
        [
          [west, southLat],
          [west + 2, southLat],
          [west + 2, southLat + 2],
          [west, southLat + 2],
        ] as const
      ).map(([lon, lat], i) => createVertex(asVertexId(`${id}-${String(i)}`), { lon, lat }));
      const feature = createLeafFeature(
        asFeatureId(id),
        createBasicAttributes(name, 0, 0),
        color,
        createShape([createTerritoryRing(asRingId(`r-${id}`), vs.map((v) => v.id))]),
      );
      root = applyAddProposal(root, {
        featureId: feature.id,
        anchorTime: at,
        snapshot: { feature, vertices: vs, sharedCandidateIds: new Map() },
      });
    };
    square('in-hole', '穴を埋める面', 0, -80);
    square('on-land', '土地に重なる面', 60, -80);

    const filled = leafReport(root, at, {
      ids: ['s', 'in-hole'],
      probes: [
        { lon: 1, lat: -79 },
        { lon: 100, lat: -85 },
        { lon: 179.9, lat: -85 },
        { lon: -179.9, lat: -85 },
        { lon: 100, lat: -60 },
      ],
    });
    const land = filled.entries.find((e) => e.id === 's')!;
    const inHole = filled.entries.find((e) => e.id === 'in-hole')!;
    expect(land.polygonCount).toBe(1);
    expect(land.ringCount).toBe(2);
    // 南緯 70 度より南の全部（球の帽子の広さ）から、穴の分を引いた広さ。
    const radiusKm = DEFAULT_PROJECT_SETTINGS.equatorLengthKm / (2 * Math.PI);
    const cap = 2 * Math.PI * radiusKm ** 2 * (1 - Math.sin((70 * Math.PI) / 180));
    expect(land.areaKm2).not.toBeNull();
    expect((land.areaKm2! + inHole.areaKm2!) / cap).toBeCloseTo(1, 6);
    expect(filled.probeOwners).toEqual(['in-hole', 's', 's', 's', null]);
    // 穴をちょうど埋める面とは重ならない。
    expect(filled.maxPairOverlapKm2).toBe(0);

    // 土地の上に置いた面は、その全部が重なる。
    const overlapping = leafReport(root, at, { ids: ['s', 'on-land'] });
    const onLand = overlapping.entries.find((e) => e.id === 'on-land')!;
    expect(overlapping.maxPairOverlapKm2 / onLand.areaKm2!).toBeCloseTo(1, 6);
  });

  it('幅の広い面と継ぎ目にかかる面の重なりは、継ぎ目の両側を足して測る', () => {
    // 帯は経度 -180〜179。子は 170〜190。重なるのは 170〜179 と 180〜190（保存は -180〜-170）の 2 か所。
    const lons = [-180, -90, 0, 90, 179];
    const band = [...lons.map((x) => ({ lon: x, lat: 0 })), ...[...lons].reverse().map((x) => ({ lon: x, lat: 1 }))];
    const vs = band.map((p, i) => createVertex(asVertexId(`band-${i}`), p));
    const feature = createLeafFeature(
      asFeatureId('band'),
      createBasicAttributes('帯', 0, 0),
      color,
      createShape([createTerritoryRing(asRingId('r-band'), vs.map((v) => v.id))]),
      { kindLabel: '国' },
    );
    let root = applyAddProposal(project(), {
      featureId: asFeatureId('band'),
      anchorTime: timePointYear(1000),
      snapshot: { feature, vertices: vs, sharedCandidateIds: new Map() },
    });
    root = addSquare(root, 'child', '子', 170, -170);
    const rect = (west: number, east: number) => [
      [
        [
          { lon: west, lat: 0 },
          { lon: east, lat: 0 },
          { lon: east, lat: 1 },
          { lon: west, lat: 1 },
        ],
      ],
    ];
    // ui の節を持たない根なので、観測は設定の既定（画面と同じ値）で測る。
    const geo = createGeoParams(DEFAULT_PROJECT_SETTINGS.equatorLengthKm, DEFAULT_PROJECT_SETTINGS.flattening);
    const expected = multiPolygonAreaKm2(rect(170, 179), geo) + multiPolygonAreaKm2(rect(-180, -170), geo);

    const r = leafReport(root, timePointYear(1000), { ids: ['band', 'child'] });

    expect(r.maxPairOverlapKm2 / expected).toBeCloseTo(1, 6);
  });
});
