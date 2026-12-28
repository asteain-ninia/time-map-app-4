// 土地の形に合わせた名前の描き方。絵の使い回しと、直接描く場合（NFR 5.1）。

import { describe, expect, it, vi } from 'vitest';

import { Canvas2DMapRenderer, type LayerSurface } from './canvas2d-renderer';
import { FakeCanvasSurface } from './fake-canvas';
import type { PlacedNamePrimitive } from './map-renderer';
import { nameColors } from './name-color';
import { NAME_LAYOUT, placedNamesOverlap, type PlacedName } from './name-placement';
import { NameSprites } from './name-sprites';

const NAME: PlacedName = {
  layout: NAME_LAYOUT.Vertical,
  at: { lon: 0, lat: 0 },
  fontDeg: 2,
  glyphs: [
    { text: 'デ', x: 0, y: -0.5, angle: 0, mirrored: false },
    { text: 'ー', x: 0, y: 0.5, angle: Math.PI / 2, mirrored: true },
  ],
  extent: { left: -0.6, right: 0.6, top: -1.1, bottom: 1.1 },
};
const drawn = (fontPx: number, name = NAME): PlacedNamePrimitive => ({
  kind: 'placedName', name, uncapped: name, fontPx, fill: '#111111', halo: '#eeeeee',
});

function sprites(clock = { time: 0, step: 0 }) {
  const layers: FakeCanvasSurface[] = [];
  const lost: (() => void)[] = [];
  const target = new FakeCanvasSurface();
  const names = new NameSprites(
    (onLost) => {
      const layer = new FakeCanvasSurface();
      layers.push(layer);
      lost.push(onLost);
      return layer as unknown as LayerSurface;
    },
    () => (clock.time += clock.step),
  );
  const frame = (p: readonly PlacedNamePrimitive[], zoom: number, paintMap = (): void => {}): boolean => {
    names.beginFrame(zoom);
    paintMap();
    for (const one of p) names.draw(target.ctx as unknown as CanvasRenderingContext2D, one, 100, 50, 1);
    return names.needsAnotherFrame;
  };
  const painted = (): number => layers.reduce((sum, layer) => sum + layer.ctx.fillTexts.length, 0);
  return { frame, painted, layers, lost, target };
}

describe('NameSprites', () => {
  it('動かすあいだは、1 度描いた絵を写すだけにする', () => {
    const s = sprites();
    s.frame([drawn(20)], 10);
    expect(s.painted()).toBe(2);
    expect(s.frame([drawn(20)], 10)).toBe(false);
    expect(s.painted()).toBe(2);
    expect(s.target.ctx.drawImages).toHaveLength(2);
    expect(s.target.ctx.fillTexts).toHaveLength(0);
  });

  it('倍率が変わるあいだは伸び縮みさせ、止まったら描き直す', () => {
    const s = sprites();
    s.frame([drawn(20)], 10);
    s.frame([drawn(20)], 10);
    expect(s.frame([drawn(30)], 15)).toBe(true);
    expect(s.painted()).toBe(2);
    expect(s.target.ctx.setTransforms.at(-2)![0]).toBeCloseTo(1.5, 6);
    expect(s.frame([drawn(30)], 15)).toBe(false);
    expect(s.painted()).toBe(4);
    expect(s.layers).toHaveLength(1);
  });

  it('時間の枠を使い切ったら、残りの名前は次のコマで描く', () => {
    const s = sprites({ time: 0, step: 3 });
    const many = [1, 2, 3].map(() => drawn(20, { ...NAME }));
    let frames = 1;
    while (s.frame(many, 10)) frames += 1;
    expect(frames).toBeGreaterThan(1);
    expect(s.painted()).toBe(6);
  });

  it('面や背景地図を描くのに時間がかかっても、名前を描き進める', () => {
    const clock = { time: 0, step: 0 };
    const s = sprites(clock);
    const many = [1, 2, 3].map(() => drawn(20, { ...NAME }));
    s.frame(many, 10, () => {
      clock.time += 100;
    });
    expect(s.painted()).toBe(6);
  });

  it('大きすぎる名前は絵にせず、地図に直接描く', () => {
    const s = sprites();
    s.frame([drawn(1500)], 10);
    expect(s.layers).toHaveLength(0);
    expect(s.target.ctx.fillTexts).toHaveLength(2);
  });

  it('見えている名前の絵が上限を超えたら、入らない名前を直接描き、どの名前も描き直し続けない', () => {
    const s = sprites();
    // 1 枚が約 240 万画素。上限には 6 枚まで入る。
    const wide = (): PlacedName => ({ ...NAME, extent: { left: -5, right: 5, top: -0.6, bottom: 0.6 } });
    const many = Array.from({ length: 12 }, () => drawn(420, wide()));
    expect(s.frame(many, 20)).toBe(false);
    const painted = s.painted();
    for (let i = 1; i <= 3; i += 1) {
      const copies = s.target.ctx.drawImages.length;
      const direct = s.target.ctx.fillTexts.length;
      expect(s.frame(many, 20)).toBe(false);
      expect(s.target.ctx.drawImages.length - copies + (s.target.ctx.fillTexts.length - direct) / 2).toBe(12);
    }
    expect(s.painted()).toBe(painted);
  });

  it('画面から外れた名前の絵は、上限に近づいたら捨てて、見えている名前に譲る', () => {
    const s = sprites();
    const wide = (): PlacedName => ({ ...NAME, extent: { left: -5, right: 5, top: -0.6, bottom: 0.6 } });
    const old = Array.from({ length: 6 }, () => drawn(420, wide()));
    const next = Array.from({ length: 6 }, () => drawn(420, wide()));
    s.frame(old, 20);
    s.frame(next, 20);
    s.frame(next, 20);
    const direct = s.target.ctx.fillTexts.length;
    s.frame(next, 20);
    expect(s.target.ctx.fillTexts).toHaveLength(direct);
  });

  it('直前のコマで使った絵は、このコマでまだ使っていなくても捨てない', () => {
    const s = sprites();
    const wide = (): PlacedName => ({ ...NAME, extent: { left: -5, right: 5, top: -0.6, bottom: 0.6 } });
    const known = Array.from({ length: 6 }, () => drawn(420, wide()));
    s.frame(known, 20);
    const painted = s.painted();
    // 新しい名前が先に描かれても、続けて見えている 6 つの絵は残り、新しい名前だけを直接描く。
    s.frame([drawn(420, wide()), ...known], 20);
    expect(s.painted()).toBe(painted);
    expect(s.target.ctx.drawImages).toHaveLength(12);
    expect(s.target.ctx.fillTexts).toHaveLength(2);
  });

  it.each([
    ['字の色', { fill: '#222222' }], ['縁取りの色', { halo: '#dddddd' }],
  ])('選択や配色で%sが変わったら、倍率が変わっている途中でも描き直す', (_, color) => {
    const s = sprites();
    s.frame([drawn(20)], 10);
    s.frame([{ ...drawn(20), ...color }], 10);
    expect(s.painted()).toBe(4);
    s.frame([drawn(30)], 15);
    expect(s.painted()).toBe(6);
  });

  it('字の上限に届いた後で並びが変わったら、拡大が止まってから描き直す', () => {
    const s = sprites();
    const bent = (): PlacedNamePrimitive => ({ ...drawn(20, { ...NAME }), uncapped: NAME });
    s.frame([bent()], 10);
    const next = bent();
    expect(s.frame([next], 15)).toBe(true);
    expect(s.painted()).toBe(2);
    expect(s.frame([next], 15)).toBe(false);
    expect(s.painted()).toBe(4);
  });

  it('絵が失われたら描き直す', () => {
    const s = sprites();
    s.frame([drawn(20)], 10);
    s.lost[0]!();
    s.frame([drawn(20)], 10);
    expect(s.painted()).toBe(4);
  });
});

describe('Canvas2DMapRenderer の名前', () => {
  const VIEW = { widthCss: 400, heightCss: 200, devicePixelRatio: 2 };

  it('下地を作れない環境では、縁取り・字の順に、向きを付けて直接描く', () => {
    const surface = new FakeCanvasSurface();
    const renderer = new Canvas2DMapRenderer(surface, {
      viewport: VIEW,
      camera: { centerLon: 0, centerLat: 0, zoom: 10 },
    });
    renderer.drawBatch({ primitives: [drawn(20)] });
    const { ctx } = surface;
    expect(ctx.strokeTexts.map((t) => t.text)).toEqual(['デ', 'ー']);
    expect(ctx.fillTexts.map((t) => t.text)).toEqual(['デ', 'ー']);
    expect(ctx.fonts[0]).toMatch(/^700 20px .*serif$/u);
    // 1 字目は、まん中から字の半分だけ上（物理ピクセルでは 2 倍）。
    expect(ctx.setTransforms).toContainEqual([2, 0, -0, 2, 400, 180]);
    // 長音符は 90 度回して左右を入れ替える。
    const mark = ctx.setTransforms.find((t) => Math.abs(t[0]!) < 1e-9 && t[5] === 220)!;
    expect(mark[1]).toBeCloseTo(2, 9);
    expect(mark[2]).toBeCloseTo(2, 9);
    // 後の描画に、名前の設定を残さない。
    expect(ctx.setTransforms.at(-1)).toEqual([2, 0, 0, 2, 0, 0]);
    expect([ctx.textAlign, ctx.textBaseline, ctx.lineJoin]).toEqual(['left', 'alphabetic', 'miter']);
  });

  it('日付変更線の向こうの周にも描き、画面の外の周には描かない', () => {
    // 1 フレームの時間枠を使い切ると、残りの名前は次のフレームに回る。遅い環境で数が変わらないように、時刻を
    // 固定する。
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    const count = (centerLon: number, zoom: number): number => {
      const surface = new FakeCanvasSurface();
      const renderer = new Canvas2DMapRenderer(surface, { viewport: VIEW, camera: { centerLon, centerLat: 0, zoom } });
      renderer.drawBatch({ primitives: [drawn(20)] });
      return surface.ctx.fillTexts.length / 2;
    };
    expect(count(720, 10)).toBe(1);
    expect(count(180, 10)).toBe(0);
    expect(count(180, 1.1)).toBe(2);
    clock.mockRestore();
  });
});

describe('名前の色', () => {
  it('面と同じ色みの、暗い字と明るい縁取りにする', () => {
    expect(nameColors('#3366cc', '#000000')).toEqual({ fill: 'hsl(220, 45%, 20%)', halo: 'hsl(220, 60%, 93%)' });
    expect(nameColors('rgba(51, 102, 204, 0.4)', '#000000').fill).toBe('hsl(220, 45%, 20%)');
  });

  it('塗りの無い面では、枠線の色から決める', () => {
    expect(nameColors('rgba(0, 0, 0, 0)', '#cc3333').fill).toBe('hsl(0, 45%, 20%)');
  });

  it('灰色の面と、読めない色では、灰色にする', () => {
    expect(nameColors('#888888', '#cc3333').fill).toBe('hsl(0, 0%, 20%)');
    expect(nameColors('white', 'black').fill).toBe('hsl(0, 0%, 20%)');
  });

  it('とても暗い面では、明るい字と暗い縁取りに入れ替える', () => {
    expect(nameColors('#101040', '#000000')).toEqual({ fill: 'hsl(240, 60%, 93%)', halo: 'hsl(240, 45%, 20%)' });
    // 境は相対輝度 0.1 で、灰色では 89 と 90 の間にある。
    expect(nameColors('#595959', '#000000').fill).toBe('hsl(0, 0%, 93%)');
    expect(nameColors('#5a5a5a', '#000000').fill).toBe('hsl(0, 0%, 20%)');
  });

  it('暗い色でも、下絵が透けるほど薄く塗った面では入れ替えない', () => {
    // 新しい地物の既定の不透明度 0.7 では入れ替える。
    expect(nameColors('rgba(16, 16, 64, 0.7)', '#000000').fill).toBe('hsl(240, 60%, 93%)');
    expect(nameColors('rgba(0, 100, 0, 0.7)', '#000000').fill).toBe('hsl(120, 60%, 93%)');
    expect(nameColors('rgba(16, 16, 64, 0.5)', '#000000').fill).toBe('hsl(240, 45%, 20%)');
    // 表示の不透明度を 0.3 にした面と、強調でほかより薄くなった面（0.7 の 0.25 倍）。
    expect(nameColors('rgba(16, 16, 64, 0.3)', '#000000').fill).toBe('hsl(240, 45%, 20%)');
    expect(nameColors('rgba(0, 0, 0, 0.175)', '#000000').fill).toBe('hsl(0, 0%, 20%)');
  });

  it('どちらの字も同じくらい見える境目では、書き出す（丸めた）色で比べる', () => {
    expect(nameColors('rgba(30, 35, 240, 0.7)', '#000000').fill).toBe('hsl(239, 45%, 20%)');
    expect(nameColors('rgba(20, 70, 160, 0.7)', '#000000').fill).toBe('hsl(219, 45%, 20%)');
  });
});

describe('placedNamesOverlap', () => {
  const at = (lon: number, lat: number): PlacedName => ({ ...NAME, at: { lon, lat } });
  it('字どうしの位置で判定し、360 度の違いは無視する', () => {
    const base = { name: at(0, 0), fontPx: 20 };
    expect(placedNamesOverlap(base, { name: at(1, 0), fontPx: 20 }, 10)).toBe(true);
    expect(placedNamesOverlap(base, { name: at(361, 0), fontPx: 20 }, 10)).toBe(true);
    expect(placedNamesOverlap(base, { name: at(3, 0), fontPx: 20 }, 10)).toBe(false);
    expect(placedNamesOverlap(base, { name: at(0, 5), fontPx: 20 }, 10)).toBe(false);
  });

  it('囲む長方形が重なっても、字の無い所なら重なりとしない', () => {
    const wide: PlacedName = {
      ...NAME,
      glyphs: [{ ...NAME.glyphs[0]!, x: -3, y: 0 }, { ...NAME.glyphs[0]!, x: 3, y: 0 }],
      extent: { left: -3.6, right: 3.6, top: -0.6, bottom: 0.6 },
    };
    expect(placedNamesOverlap({ name: wide, fontPx: 20 }, { name: at(0, 0), fontPx: 20 }, 10)).toBe(false);
  });
});
