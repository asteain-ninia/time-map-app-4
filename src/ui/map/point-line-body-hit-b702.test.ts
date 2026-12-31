// B702: 点は線より上に描く。表示順と当たり判定を、同じ距離の場合に一致させる。
// 頂点優先・より近い地物を選ぶ規則・同種の並び・非表示の扱いは変えない。
import { describe, expect, it } from 'vitest';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { fid, history } from '../../domain/deletion/fixtures';
import { createLineFeature, createPointFeature } from '../../domain/feature';
import { asVertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence';
import { HIT_KIND } from '../../domain/selection';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex } from '../../domain/vertex';
import { worldToScreen, type Camera, type Viewport } from '../../render';
import { DEFAULT_FILTER_STATE, setIndividualHidden } from '../discovery/index';
import { buildEmptyProject } from '../file-ops/save-context';
import { liveHitTestAt } from './live-hit-test';

type Position = readonly [number, number];
const color = createColorInfo(false, '#102030', '#405060', '#708090');
const YEAR = timePointYear(1100);
const VIEW: Viewport = { widthCss: 800, heightCss: 600, devicePixelRatio: 1 };

function point(id: string, [lon, lat]: Position) {
  const vertex = createVertex(asVertexId('v-' + id), { lon, lat });
  const feature = createPointFeature(fid(id), createBasicAttributes(id, 0, 1), pointLineColorOf(color), vertex.id);
  return history(id, [{ year: 1000, features: [feature], vertices: [vertex] }]);
}

function line(id: string, places: readonly Position[]) {
  const vertices = places.map(([lon, lat], i) => createVertex(asVertexId('v-' + id + '-' + String(i)), { lon, lat }));
  const feature = createLineFeature(fid(id), createBasicAttributes(id, 0, 1), pointLineColorOf(color), vertices.map(v => v.id));
  return history(id, [{ year: 1000, features: [feature], vertices }]);
}

function hit(histories: DomainProject['histories'], [lon, lat]: Position, options: {
  center?: number; centerLat?: number; zoom?: number; handles?: boolean; hidden?: string;
} = {}) {
  const root = { ...buildEmptyProject(), histories };
  const camera: Camera = { centerLon: options.center ?? 0, centerLat: options.centerLat ?? 0, zoom: options.zoom ?? 10 };
  const at = { lon, lat };
  const toScreen = (p: typeof at) => worldToScreen(p, camera, VIEW);
  return liveHitTestAt({
    root, time: YEAR, point: toScreen(at), toScreen, radiusPx: 8, handlesDrawn: options.handles ?? false,
    wrap: { camera, viewport: VIEW },
    filter: options.hidden === undefined ? DEFAULT_FILTER_STATE : setIndividualHidden(DEFAULT_FILTER_STATE, fid(options.hidden), true),
  }, at);
}
const expectBody = (result: ReturnType<typeof hit>, id: string): void =>
  expect(result).toEqual({ kind: HIT_KIND.FeatureBody, featureId: fid(id) });

describe('B702: 点と線が同じ距離にある地物本体の当たり判定', () => {
  for (const reverse of [false, true]) {
    it(`重なる点を選ぶ、記録の順序を逆にする=${String(reverse)}`, () => {
      const records = [point('P', [15, 0]), line('L', [[0, 0], [30, 0]])];
      expectBody(hit(reverse ? records.reverse() : records, [15, 0]), 'P');
    });

    it(`継ぎ目の複製でも点を選ぶ、記録の順序を逆にする=${String(reverse)}`, () => {
      const records = [point('P', [-180, 0]), line('L', [[170, 0], [-170, 0]])];
      expectBody(hit(reverse ? records.reverse() : records, [180, 0], { center: 180 }), 'P');
    });
  }

  it('緯度・拡大率・周回を変えても、画面上の等距離を点と線で同じように比べる', () => {
    for (const zoom of [2.5, 10, 137.125]) {
      for (const lat of [-82, 0, 82]) {
        for (const seam of [false, true]) {
          const center = seam ? 180 : 0;
          const records = seam
            ? [point('P', [-180, lat]), line('L', [[170, lat], [-170, lat]])]
            : [point('P', [0, lat]), line('L', [[-10, lat], [10, lat]])];
          const options = { zoom, center, centerLat: lat };
          // ちょうど中心と、画面上で 2px 離れた場所。線の垂線の足は点と同じ。
          for (const offset of [0, 2 / zoom]) {
            const at: Position = [center, lat + offset];
            expectBody(hit(records, at, options), 'P');
            expectBody(hit(records.slice().reverse(), at, options), 'P');
          }
        }
      }
    }
  });

  it('点の印の線とは反対側も、端点と等距離なら点を選ぶ', () => {
    expectBody(hit([point('P', [0, 0]), line('L', [[0, 0], [30, 0]])], [-0.2, 0.1]), 'P');
  });

  it('両方がつかめる距離でも、線がより近ければ線を選ぶ', () => {
    expectBody(hit([line('L', [[0, 0], [30, 0]]), point('P', [15, 0.5])], [15, 0]), 'L');
  });
  it('点がより近ければ点を選ぶ', () => {
    expectBody(hit([point('P', [15, 0.5]), line('L', [[0, 0], [30, 0]])], [15, 0.5]), 'P');
  });
  it('等距離で後ろの点が隠れていれば、なお線を選べる', () => {
    expectBody(hit([point('P', [15, 0]), line('L', [[0, 0], [30, 0]])], [15, 0], { hidden: 'P' }), 'L');
  });
  it('同種同距離では引き続き後に描く地物を選ぶ', () => {
    expectBody(hit([point('P1', [15, 0]), point('P2', [15, 0])], [15, 0]), 'P2');
    expectBody(hit([line('L1', [[0, 0], [30, 0]]), line('L2', [[0, 0], [30, 0]])], [15, 0]), 'L2');
    // 先に点に当たり、あとからより近い線に替わっても同種の優先へ戻る。
    expectBody(hit([point('P', [15, 0.5]), line('L1', [[0, 0], [30, 0]]), line('L2', [[0, 0], [30, 0]])], [15, 0]), 'L2');
  });
  it('頂点を掴む道具では、頂点優先の規則のまま', () => {
    expect(hit([point('P', [15, 0]), line('L', [[0, 0], [30, 0]])], [15, 0], { handles: true }))
      .toEqual({ kind: HIT_KIND.Vertex, featureId: fid('P'), vertexId: asVertexId('v-P') });
  });
});
