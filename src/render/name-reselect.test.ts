// 地図が止まってからの、名前の置き直し（FR-86）。
import { describe, expect, it } from 'vitest';

import { pointInPolygon, POINT_LOCATION } from '../domain/geometry/predicates';
import type { GeoMultiPolygon, GeoRing } from '../domain/geometry/types';
import { circlingRing, oneTurnRings, ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';

import type { Camera } from './camera';
import { SELECTION_ROLE } from './feature-layer';
import { inScreen, namedArea, reselectHarness, SCREEN, wholeName } from './fixtures-name-reselect';
import type { PlacedNamePrimitive } from './map-renderer';
import { NAME_LAYOUT } from './name-placement';
import { NAME_FADE_MS, NAME_SETTLE_MS } from './name-reselect';
import { clipLand } from './visible-land';

const ring = (points: readonly (readonly [number, number])[]): GeoRing => points.map(([lon, lat]) => ({ lon, lat }));
const box = (w: number, s: number, e: number, n: number): GeoRing => ring([[w, s], [e, s], [e, n], [w, n]]);
const camera = (centerLon: number, centerLat: number, zoom: number): Camera => ({ centerLon, centerLat, zoom });
const LONG = 5000;
const textOf = ({ name }: PlacedNamePrimitive): string => name.glyphs.map((g) => g.text).join('');

/** 60 度 × 24 度の国。名前は土地のまん中に大きく置かれる。 */
const LAND = namedArea('a', [[box(-30, -12, 30, 12)]], 'デーレ国');
const FAR = camera(0, 0, 10);
/** 国の右端に寄った画面。土地全体に合わせた名前は、左へはみ出す。 */
const EDGE = camera(25, 0, 40);

describe('止まるまでは変えない', () => {
  it('動かしている間は置き方を保ち、止まって少し後に画面の中へ置き直す', () => {
    const h = reselectHarness();
    h.frame([LAND], FAR);
    const [whole] = h.pass(LONG);
    for (let i = 1; i <= 20; i += 1) {
      const zoom = 10 + 1.5 * i;
      const [name] = h.frame([LAND], camera(1.25 * i, 0, zoom));
      expect(name!.uncapped).toBe(whole!.uncapped);
      h.pass(NAME_SETTLE_MS - 50);
    }
    const [cut] = h.frame([LAND], EDGE);
    expect(cut!.uncapped).toBe(whole!.uncapped);
    expect(inScreen(cut!, EDGE)).toBe(false);
    const settled = h.pass(LONG);
    expect(settled).toHaveLength(1);
    expect(settled[0]!.uncapped).not.toBe(whole!.uncapped);
    expect(settled[0]!.opacity).toBeUndefined();
    expect(inScreen(settled[0]!, EDGE)).toBe(true);
  });

  it('頂点や面を引いているあいだは置き直さず、離したあとに置き直す', () => {
    const h = reselectHarness();
    h.frame([LAND], EDGE, { paused: true });
    expect(h.waiting()).toBe(false);
    h.frame([LAND], EDGE);
    expect(inScreen(h.pass(LONG)[0]!, EDGE)).toBe(true);
  });
});

describe('替える条件', () => {
  it('はみ出していなければ替えず、描き直しも続けない', () => {
    const h = reselectHarness();
    const near = camera(5, 0, 18);
    const [before] = h.frame([LAND], near);
    expect(inScreen(before!, near)).toBe(true);
    expect(h.pass(LONG)[0]!.uncapped).toBe(before!.uncapped);
    const paints = h.paints();
    h.pass(LONG);
    expect(h.paints()).toBe(paints);
    expect(h.reselector.idle).toBe(true);
  });

  it('置き直した名前も、画面に収まり、字の大きさの差が小さければ保つ', () => {
    const h = reselectHarness();
    h.frame([LAND], EDGE);
    const [first] = h.pass(LONG);
    for (const lon of [25.1, 24.9, 25.2]) {
      h.frame([LAND], camera(lon, 0, 40));
      expect(h.pass(LONG)[0]!.uncapped).toBe(first!.uncapped);
    }
  });

  it('引いて字をはっきり大きくできるようになったら替える', () => {
    const h = reselectHarness();
    const strip = namedArea('a', [[box(-100, -3, 100, 3)]], 'デーレ国');
    const close = camera(98, 0, 60);
    h.frame([strip], close);
    const [small] = h.pass(LONG);
    const wider = camera(92, 0, 30);
    const [kept] = h.frame([strip], wider);
    expect(kept!.uncapped).toBe(small!.uncapped);
    const [grown] = h.pass(LONG);
    expect(grown!.fontPx).toBeGreaterThan(1.2 * kept!.fontPx);
    expect(inScreen(grown!, wider)).toBe(true);
  });

  it('土地全体が見えたら、土地全体に合わせた置き方へ戻る', () => {
    const h = reselectHarness();
    const [whole] = h.frame([LAND], FAR);
    h.pass(LONG);
    h.frame([LAND], EDGE);
    expect(h.pass(LONG)[0]!.uncapped).not.toBe(whole!.uncapped);
    h.frame([LAND], camera(3, 1, 11));
    expect(h.pass(LONG)[0]!.uncapped).toBe(whole!.uncapped);
  });

  it('斜めの国の中まで拡大したら、斜めの名前をやめて水平に置く', () => {
    const slope = namedArea('a', [[ring([[-40, -30], [-24, -30], [40, 18], [40, 30], [24, 30], [-40, -18]])]], 'デーレ国');
    const h = reselectHarness();
    h.frame([slope], camera(0, 0, 8));
    const [whole] = h.pass(LONG);
    expect([NAME_LAYOUT.Tilted, NAME_LAYOUT.Curved]).toContain(whole!.name.layout);
    const inside = camera(0, 0, 120);
    h.frame([slope], inside);
    const [level] = h.pass(LONG);
    expect(level!.name.layout).toBe(NAME_LAYOUT.Level);
    expect(inScreen(level!, inside)).toBe(true);
  });

  it('画面に見えている所が狭くて読める字を置けなければ、切れた名前を描かない', () => {
    const h = reselectHarness();
    const sliver = camera(41.2, 0, 40);
    // 名前の左の端が画面に掛かる位置に、土地全体に合わせた名前を置く。
    const [cut] = h.frame([LAND], sliver);
    expect(cut).toBeDefined();
    const wide = namedArea('a', [[box(-30, -12, 30.1, 12)]], 'デーレ国');
    const name = wholeName(wide);
    const g = reselectHarness({ wholes: () => ({ ...name, at: { lon: 28, lat: 0 } }) });
    expect(inScreen(g.frame([wide], sliver)[0]!, sliver)).toBe(false);
    expect(g.pass(LONG)).toHaveLength(0);
  });
});

describe('落ち着き', () => {
  it('止まっている間は、描き直しても答えが変わらない', () => {
    const h = reselectHarness();
    h.frame([LAND], EDGE);
    const [first] = h.pass(LONG);
    for (let i = 0; i < 10; i += 1) {
      h.frame([{ ...LAND, selected: i % 2 === 0 }], EDGE);
      expect(h.pass(LONG)[0]!.uncapped).toBe(first!.uncapped);
    }
  });

  it('別の所を回って同じ画面へ戻ると、同じ名前になる', () => {
    const coast = namedArea('a', [[ring([
      [-60, -20], [-20, -26], [0, -10], [20, -24], [60, -14], [58, 6], [30, 22], [10, 8], [-10, 26], [-40, 12],
    ])]], 'デーレ連邦');
    const stops = [camera(0, 0, 7), camera(20, 2, 25), camera(35, 0, 60), camera(-30, -5, 90), camera(5, 0, 40)];
    const h = reselectHarness();
    const visit = (c: Camera): PlacedNamePrimitive | undefined => {
      h.frame([coast], c);
      const names = h.pass(LONG);
      expect(names.length).toBeLessThanOrEqual(1);
      if (names[0] !== undefined) expect(inScreen(names[0], c)).toBe(true);
      return names[0];
    };
    const first = stops.map(visit);
    expect(new Set(first.map((n) => n?.uncapped)).size).toBeGreaterThan(2);
    for (const i of [3, 1, 4, 0, 2, 1, 3, 2, 0, 4]) {
      // ホイールで行って戻った端数のずれを足す。
      const c = { ...stops[i]!, zoom: stops[i]!.zoom * (1 + 1e-12) };
      expect(visit(c)?.uncapped).toBe(first[i]?.uncapped);
    }
  });
});

describe('替え方', () => {
  it('前の名前と溶け替え、終わったら描くのを止める', () => {
    const h = reselectHarness();
    h.frame([LAND], EDGE);
    const during = h.pass(NAME_SETTLE_MS + NAME_FADE_MS / 2);
    expect(during).toHaveLength(2);
    expect(during[0]!.leaving).toBe(true);
    expect(during[0]!.opacity! + during[1]!.opacity!).toBeCloseTo(1, 9);
    expect(h.reselector.idle).toBe(false);
    expect(h.pass(NAME_FADE_MS)).toHaveLength(1);
    expect(h.waiting()).toBe(false);
    expect(h.reselector.idle).toBe(true);
  });

  it('動きを減らす設定では、一度に替える', () => {
    const h = reselectHarness({ reduced: true });
    const [before] = h.frame([LAND], EDGE);
    const after = h.pass(NAME_SETTLE_MS + 1);
    expect(after).toHaveLength(1);
    expect(after[0]!.uncapped).not.toBe(before!.uncapped);
    expect(after[0]!.opacity).toBeUndefined();
    expect(h.waiting()).toBe(false);
  });

  it.each([
    ['上位領域', SELECTION_ROLE.Ancestor],
    ['下位領域', SELECTION_ROLE.Descendant],
  ])('溶け替えで消えていく名前は、%sの名前を隠さない（FR-86）', (_, selectionRole) => {
    // 選んだ州の名前は、左の端で切れて国の名前に重なっている。止まると、離れた右下へ置き直される。
    const selected = namedArea('c', [[ring([[-30, -12], [30, -12], [30, -2], [16, -2], [16, 12], [-30, 12]])]], '州', {
      selectionRole: SELECTION_ROLE.Selected,
    });
    const other = namedArea('p', [[box(-30, -12, 30, 12)]], '国', { selectionRole });
    const names = {
      c: { ...wholeName(selected), at: { lon: 14.2, lat: 5 } },
      p: { ...wholeName(other), at: { lon: 16.5, lat: 5 } },
    };
    const h = reselectHarness({ wholes: (a) => names[a.id as 'c' | 'p'] });
    expect(h.frame([other, selected], EDGE).map(textOf)).toEqual(['州']);
    const during = h.pass(NAME_SETTLE_MS + NAME_FADE_MS / 2);
    expect(during.filter((p) => p.leaving === true).map(textOf)).toEqual(['州']);
    expect(during.filter((p) => p.leaving !== true).map(textOf).sort()).toEqual(['国', '州']);
    expect(h.pass(LONG).map(textOf).sort()).toEqual(['国', '州']);
  });

  it('重なる上位領域の名前は、選んだ下位領域の名前が残って消える（FR-86）', () => {
    const child = namedArea('c', [[box(-30, -12, 30, 12)]], '州', { selectionRole: SELECTION_ROLE.Selected });
    const parent = namedArea('p', [[box(-30, -12, 30, 12)]], '国', { selectionRole: SELECTION_ROLE.Ancestor });
    const h = reselectHarness();
    h.frame([parent, child], EDGE);
    expect(h.pass(LONG).map(textOf)).toEqual(['州']);
  });
});

describe('形・名前・年が変わったとき', () => {
  it('形が変わったら、新しい土地の中へ置き直す', () => {
    const h = reselectHarness();
    h.frame([LAND], EDGE);
    h.pass(LONG);
    const shrunk = { ...LAND, shape: [[box(-30, -12, 20, -3)]] as GeoMultiPolygon };
    h.frame([shrunk], EDGE);
    const [name] = h.pass(LONG);
    expect(name).toBeDefined();
    expect(inScreen(name!, EDGE)).toBe(true);
    const half = (0.5 * name!.fontPx) / EDGE.zoom;
    expect(name!.name.at.lat + half).toBeLessThan(-3);
    expect(name!.name.at.lon).toBeLessThan(20);
  });

  describe('土地が減って、名前の字が外へ出たとき', () => {
    const VIEW = camera(25, 0, 30);
    const viewport = { ...SCREEN, widthCss: 1560, heightCss: 860 };
    const CUT = { ...LAND, shape: [[box(-30, -12, 5, 12)]] as GeoMultiPolygon };
    const settledOnLand = (options: Parameters<typeof reselectHarness>[0] = {}) => {
      const h = reselectHarness(options);
      h.frame([LAND], VIEW, { viewport });
      const [name] = h.pass(LONG);
      // 名前は、これから隣国になる所にある。
      expect(name!.name.at.lon).toBeGreaterThan(10);
      return h;
    };

    it.each([false, true])('溶け替えを待たずに、土地全体の置き方へ替える（頂点を引いている間: %s）', (paused) => {
      const h = settledOnLand();
      const names = h.frame([CUT], VIEW, { viewport, paused });
      expect(names).toHaveLength(1);
      expect(names[0]!.uncapped).toEqual(wholeName(CUT));
      expect(names[0]!.opacity).toBeUndefined();
    });

    it('新しい形の置き方がまだ計算できていなければ、計算できるまで隠す', () => {
      let ready = false;
      const old = wholeName(LAND);
      const next = wholeName(CUT);
      const h = settledOnLand({ wholes: (a) => (a.shape === CUT.shape && ready ? next : old) });
      expect(h.frame([CUT], VIEW, { viewport })).toEqual([]);
      ready = true;
      const [name] = h.frame([CUT], VIEW, { viewport });
      expect(name!.uncapped).toBe(next);
      expect(name!.opacity).toBeUndefined();
    });

    it('土地全体の置き方を描いていても、前の形の置き方が外へ出たら隠す', () => {
      const old = wholeName(LAND);
      const h = reselectHarness({ wholes: () => old });
      h.frame([LAND], FAR);
      h.pass(LONG);
      expect(h.frame([{ ...LAND, shape: [[box(-30, -12, -2, 12)]] }], FAR, { paused: true })).toEqual([]);
    });

    it('消えていく途中の名前も、外へ出たら描かない', () => {
      const h = reselectHarness();
      h.frame([LAND], EDGE);
      expect(h.pass(NAME_SETTLE_MS + NAME_FADE_MS / 2)).toHaveLength(2);
      const names = h.frame([{ ...LAND, shape: [[box(10, -12, 30, 12)]] }], EDGE);
      expect(names).toHaveLength(1);
      expect(names[0]!.leaving).toBeUndefined();
    });

    it('世界を一周する土地でも、外へ出たら替える', () => {
      const land = (south: number): { shape: GeoMultiPolygon; world: WorldArea } => {
        const world: WorldArea = [{ outer: circlingRing(ring([[0, south]]), 'north'), holes: [] }];
        return { shape: oneTurnRings(world), world };
      };
      const wide = namedArea('w', land(40).shape, '北国', { world: land(40).world });
      const c = camera(100, 60, 10);
      const h = reselectHarness();
      h.frame([wide], c);
      const [name] = h.pass(LONG);
      expect(name!.name.at.lat).toBeLessThan(75);
      const same = h.frame([{ ...wide, ...land(41) }], c);
      expect(same[0]!.uncapped).toBe(name!.uncapped);
      const moved = h.frame([{ ...wide, ...land(75) }], c);
      expect(moved).toHaveLength(1);
      expect(moved[0]!.name.at.lat).toBeGreaterThan(75);
    });
  });

  it('毎コマ形が変わっても、土地に収まっている名前は消えも動きもしない', () => {
    const h = reselectHarness();
    h.frame([LAND], EDGE);
    const [settled] = h.pass(LONG);
    for (let i = 1; i <= 20; i += 1) {
      const names = h.frame([{ ...LAND, shape: [[box(-30 + i, -12, 30, 12)]] }], EDGE);
      expect(names.map((p) => [p.uncapped, p.opacity])).toEqual([[settled!.uncapped, undefined]]);
      h.pass(16);
    }
  });

  it('群島の海をまたぐ名前は、島が少し動いても残す', () => {
    const isles = (d: number): GeoMultiPolygon => [0, 1, 2, 3].map((i) => [box(i * 8, d, i * 8 + 5, 5 + d)]);
    const group = namedArea('g', isles(0), '四島諸国連合会');
    const c = camera(10, 2, 36);
    const h = reselectHarness();
    h.frame([group], c);
    const [settled] = h.pass(LONG);
    const { name, fontPx } = settled!;
    const inSea = name.glyphs.filter((g) => {
      const at = { lon: name.at.lon + (g.x * fontPx) / c.zoom, lat: name.at.lat - (g.y * fontPx) / c.zoom };
      return group.shape.every((piece) => pointInPolygon(at, piece) === POINT_LOCATION.Outside);
    });
    expect(inSea.length).toBeGreaterThan(0);
    expect(h.frame([{ ...group, shape: isles(0.1) }], c).map((p) => p.uncapped)).toEqual([settled!.uncapped]);
  });

  it('見えていない所だけが変わったら、名前を動かさない', () => {
    const h = reselectHarness();
    h.frame([LAND], EDGE);
    const [before] = h.pass(LONG);
    h.frame([{ ...LAND, shape: [[box(-31, -12, 30, 12)]] }], EDGE);
    expect(h.pass(LONG)[0]!.uncapped).toBe(before!.uncapped);
  });

  it('名前が変わったら、前の名前は描かない', () => {
    const h = reselectHarness();
    h.frame([LAND], EDGE);
    h.pass(LONG);
    const text = h.frame([{ ...LAND, label: '新国' }], EDGE).map((p) => p.name.glyphs.map((g) => g.text).join(''));
    expect(text).not.toContain('デーレ国');
  });
});

describe('穴・日付変更線・一周する土地', () => {
  it('拡大すると名前に掛かる、ほかの国の入る穴を避ける', () => {
    // 土地全体の計算では、ますの間に落ちて見えない穴。
    const hole = box(-0.7, -0.6, 0.7, 0.6);
    const sea = namedArea('a', [[box(-80, -40, 80, 40), hole]], '海域');
    const whole = { ...wholeName(namedArea('b', [[box(-80, -40, 80, 40)]], '海')), at: { lon: 0, lat: 0 } };
    const h = reselectHarness({ wholes: () => whole });
    const close = camera(0, 0, 170);
    h.frame([sea], close);
    const [name] = h.pass(LONG);
    expect(name!.uncapped).not.toBe(whole);
    for (const g of name!.name.glyphs) for (const [dx, dy] of [[0, 0], [0.45, 0], [-0.45, 0], [0, 0.45], [0, -0.45]] as const) {
      const p = { lon: name!.name.at.lon + ((g.x + dx) * name!.fontPx) / 170, lat: name!.name.at.lat - ((g.y + dy) * name!.fontPx) / 170 };
      expect(pointInPolygon(p, [hole])).toBe(POINT_LOCATION.Outside);
    }
  });

  it('見えている飛び地に置き、大きな穴や海に掛けない', () => {
    const islands = namedArea('a', [[box(-45, -20, 5, 20)], [box(18, -8, 30, 8), box(21, -3, 27, 3)]], 'デーレ国');
    const c = camera(24, 0, 34);
    const h = reselectHarness();
    h.frame([islands], c);
    const [name] = h.pass(LONG);
    expect(name).toBeDefined();
    expect(inScreen(name!, c)).toBe(true);
    for (const g of name!.name.glyphs) {
      const at = { lon: name!.name.at.lon + (g.x * name!.fontPx) / c.zoom, lat: name!.name.at.lat - (g.y * name!.fontPx) / c.zoom };
      expect(pointInPolygon(at, islands.shape[1]!)).toBe(POINT_LOCATION.Inside);
    }
  });

  it('本土の端と島だけが見えていても、群島とみなさず、海をまたいで置かない', () => {
    const shape: GeoMultiPolygon = [
      [box(-60, -20, 2, 20)], [box(4, 5, 10, 9)], [box(5, -1, 11, 3)], [box(4, -8, 10, -3)],
    ];
    const c = camera(6, 0, 45);
    const h = reselectHarness();
    h.frame([namedArea('a', shape, 'デーレ国')], c);
    const [name] = h.pass(LONG);
    expect(inScreen(name!, c)).toBe(true);
    for (const g of name!.name.glyphs) {
      const at = { lon: name!.name.at.lon + (g.x * name!.fontPx) / c.zoom, lat: name!.name.at.lat - (g.y * name!.fontPx) / c.zoom };
      expect(shape.some((piece) => pointInPolygon(at, piece) === POINT_LOCATION.Inside)).toBe(true);
    }
  });

  it('画面の中へ入り込む細い湾に掛けない', () => {
    const coast = namedArea('a', [[ring([[-30, -15], [30, -15], [30, 15], [22, 15], [22, -1], [21, -1], [21, 15], [-30, 15]])]], '王国');
    const c = camera(21.5, 0, 60);
    const h = reselectHarness();
    h.frame([coast], c);
    const [name] = h.pass(LONG);
    expect(inScreen(name!, c)).toBe(true);
    for (const g of name!.name.glyphs) for (const dx of [-0.45, 0, 0.45]) {
      const at = { lon: name!.name.at.lon + ((g.x + dx) * name!.fontPx) / c.zoom, lat: name!.name.at.lat - (g.y * name!.fontPx) / c.zoom };
      expect(pointInPolygon(at, coast.shape[0]!)).toBe(POINT_LOCATION.Inside);
    }
  });

  it('日付変更線をまたぐ土地と、何周も離れた画面でも、画面の中に置く', () => {
    const seam = namedArea('a', [[box(150, -30, 210, 30)]], 'デーレ国');
    for (const lon of [205, -155, 565, 155, -205]) {
      const c = camera(lon, 0, 60);
      const h = reselectHarness();
      h.frame([seam], c);
      const [name] = h.pass(LONG);
      expect(name).toBeDefined();
      expect(inScreen(name!, c)).toBe(true);
    }
  });

  it('世界を一周する土地では、どの経度でも見えている所に置き、海の穴を避ける', () => {
    const world: WorldArea = [{
      outer: circlingRing(ring([[0, 40]]), 'north'),
      holes: [ordinaryRing(box(170, 55, 190, 70))],
    }];
    const pole = namedArea('a', oneTurnRings(world), '北極国', { world });
    for (const lon of [-170, 0, 90, 180]) {
      const c = camera(lon, 58, 40);
      const h = reselectHarness();
      h.frame([pole], c);
      const [name] = h.pass(LONG);
      expect(name).toBeDefined();
      expect(inScreen(name!, c)).toBe(true);
      expect(name!.name.at.lat).toBeGreaterThan(40);
      const at = { lon: ((name!.name.at.lon % 360) + 360) % 360, lat: name!.name.at.lat };
      expect(pointInPolygon(at, [box(170, 55, 190, 70)])).toBe(POINT_LOCATION.Outside);
    }
  });
});

describe('土地を画面で切る', () => {
  const rect = { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 };
  it('切った土地の内外が、元の土地と画面の重なりと一致する', () => {
    const shape: GeoMultiPolygon = [
      [ring([[-5, -5], [15, 2], [4, 5], [15, 12], [-5, 15], [3, 6]]), ring([[1, 2], [6, 3], [3, 4.5]])],
      [box(368, 1, 372, 3)],
    ];
    const clipped = clipLand(shape, undefined, rect);
    const inside = (land: GeoMultiPolygon, lon: number, lat: number): boolean =>
      land.some((piece) => pointInPolygon({ lon, lat }, piece) === POINT_LOCATION.Inside);
    let land = 0;
    for (let x = 0.13; x < 10; x += 0.37) for (let y = 0.11; y < 10; y += 0.37) {
      const expected = inside(shape, x, y) || inside(shape, x + 360, y);
      if (expected) land += 1;
      expect(inside(clipped, x, y)).toBe(expected);
    }
    expect(land).toBeGreaterThan(100);
  });

  it('画面に掛からない土地は残さず、全部入る土地は同じ輪を使う', () => {
    const own = box(2, 2, 5, 5);
    const clipped = clipLand([[own], [box(20, 0, 30, 5)]], undefined, rect);
    expect(clipped).toHaveLength(1);
    expect(clipped[0]![0]).toBe(own);
  });
});

it('画面の大きさが変わっても、画面の中へ置き直す', () => {
  const h = reselectHarness();
  h.frame([LAND], camera(0, 0, 25));
  h.pass(LONG);
  const narrow = { ...SCREEN, widthCss: 200 };
  h.frame([LAND], camera(0, 0, 25), { viewport: narrow });
  const [name] = h.pass(LONG);
  expect(inScreen(name!, camera(0, 0, 25), narrow)).toBe(true);
});
