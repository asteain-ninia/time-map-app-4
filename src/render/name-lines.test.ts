// 名前を折り返す位置と、縦書きのます。

import { describe, expect, it } from 'vitest';

import { textWidth, verticalCells, wrapName } from './name-lines';

describe('wrapName', () => {
  it('7 字までの名前は折り返さない', () => {
    expect(wrapName('エテ合議国')).toEqual([]);
    expect(wrapName('ラナ小帝国連邦')).toEqual([]);
  });

  it('語の切れ目で 2 行にする', () => {
    expect(wrapName('サンザカイガ帝国')[0]).toEqual(['サンザカイガ', '帝国']);
    expect(wrapName('トルエ巫術都市国')[0]).toEqual(['トルエ', '巫術都市国']);
  });

  it('長い語の途中では切らない', () => {
    for (const lines of wrapName('南ラヴィエン諸侯領国')) expect(lines.join('/')).not.toMatch(/諸\/侯|侯領\/国/u);
  });

  it('中黒は行の終わりに、かっこは行の始まりに置く', () => {
    const cuts = wrapName('ポラン・シュコ・トゥガイア（地冨神国）').map((lines) => lines.join('/'));
    expect(cuts.length).toBeGreaterThan(0);
    for (const cut of cuts) {
      expect(cut).not.toMatch(/\/・|（\/|\/）/u);
    }
    expect(cuts.some((cut) => cut.includes('/（'))).toBe(true);
  });

  it('12 字以上の名前は 3 行でも試し、1 字だけの行は作らない', () => {
    const cuts = wrapName('アルラーク及び東方諸侯領連合王国臨時摂政政府');
    expect(new Set(cuts.map((lines) => lines.length))).toEqual(new Set([2, 3]));
    for (const lines of cuts) for (const line of lines) expect([...line].length).toBeGreaterThanOrEqual(2);
  });

  it('切れ目の無い名前は折り返さない', () => {
    expect(wrapName('アイウエオカキクケコ')).toEqual([]);
  });
});

it('半角文字と中黒は、全角の字より狭い', () => {
  expect(textWidth('国')).toBe(1);
  expect(textWidth('・')).toBeLessThan(1);
  expect(textWidth('A1')).toBeLessThan(2);
});

it('縦書きでは、英数字を 2 字まで 1 ますに入れる', () => {
  expect(verticalCells('第12管区A')).toEqual(['第', '12', '管', '区', 'A']);
});
