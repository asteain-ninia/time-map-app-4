// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { allStyleRules, decl, declarationNames, matchingBodies, mediaRules, readCssRules, ruleBody, styleRules } from './css-rules';

describe('CSS の宣言を読む検査の共通の入口', () => {
  it('注釈や、別のセレクタ列にある宣言を本物の規則と間違えない', () => {
    const rules = readCssRules(`
      /* / .panel { height: 28px; } */
      .outside, .panel { height: 28px; }
      .panel { /* height: 28px; */ width: 10px; }
    `);
    expect(decl(ruleBody(rules, '.panel'), 'height')).toBeUndefined();
    expect(decl(ruleBody(rules, '.panel'), 'width')).toBe('10px');
    expect(decl(ruleBody(rules, '.outside,\n.panel'), 'height')).toBe('28px');
    expect(() => ruleBody(rules, '.outside')).toThrow();
  });

  it('後の同じセレクタが優先し、書かれなかった別の宣言は前から引き継ぐ', () => {
    const rules = readCssRules('.panel { height: 28px; width: 10px; } .panel { height: 40px; }');
    expect(decl(ruleBody(rules, '.panel'), 'height')).toBe('40px');
    expect(decl(ruleBody(rules, '.panel'), 'width')).toBe('10px');
  });

  it('重要な宣言が通常の宣言に負けず、同じ強さでは後の規則が勝つ', () => {
    const first = '.panel { height: 28px !important; } .panel { height: 40px; }';
    expect(decl(ruleBody(readCssRules(first), '.panel'), 'height')).toBe('28px');
    const last = first + '.panel { height: 50px !important; }';
    expect(decl(ruleBody(readCssRules(last), '.panel'), 'height')).toBe('50px');
  });

  it('媒体条件の外と内を分け、同じ条件の後の規則も読む', () => {
    const rules = readCssRules(`
      .panel { --h: 28px; }
      @media (max-height: 700px) { .panel { --h: 20px; } }
      @media (max-height:700px) { .panel { --h: 18px; } }
      @media (max-width: 700px) { .panel { --h: 40px; } }
    `);
    expect(decl(ruleBody(rules, '.panel'), '--h')).toBe('28px');
    expect(decl(ruleBody(mediaRules(rules, 'max-height: 700px'), '.panel'), '--h')).toBe('18px');
    expect(decl(ruleBody(mediaRules(rules, 'max-width: 700px'), '.panel'), '--h')).toBe('40px');
    expect(() => mediaRules(rules, 'max-height: 999px')).toThrow();
  });

  it('全体を調べる検査では媒体条件の中とキーフレームの宣言も数える', () => {
    const rules = readCssRules(`
      .panel { width: 10px; }
      @media (max-height: 700px) { .panel { width: 11px; } }
      @keyframes grow { from { width: 12px; } to { width: 13px; } }
    `);
    expect(styleRules(rules)).toHaveLength(1);
    expect(allStyleRules(rules).map((rule) => decl([rule.style], 'width'))).toEqual(['10px', '11px', '12px', '13px']);
  });

  it('引用符の中の空白と記号は、異なるセレクタのまま扱う', () => {
    const rules = readCssRules(`.panel[data-x="a,  b > c"] { width: 10px; } .panel[data-x="a,b>c"] { width: 20px; }`);
    expect(decl(ruleBody(rules, '.panel[data-x="a,  b > c"]'), 'width')).toBe('10px');
    expect(decl(ruleBody(rules, '.panel[data-x="a,b>c"]'), 'width')).toBe('20px');
  });

  it('宣言名と変数の中身を勝手に解釈せずに読む', () => {
    const body = ruleBody(readCssRules('.panel { --h: 28px; height: var(--h); width: min(200px, 90%); }'), '.panel');
    expect(declarationNames(body[0]!)).toEqual(['--h', 'height', 'width']);
    expect(decl(body, 'height')).toBe('var(--h)');
    expect(decl(body, 'width')).toBe('min(200px, 90%)');
  });

  it('明示した単純なセレクタ列だけを追加で照合できる', () => {
    const rules = readCssRules('.host > .a, .host>.b { pointer-events: none; } .host > .a { pointer-events: auto; } .a, .other { pointer-events: none; }');
    const group = (actual: string, target: string) => {
      const parts = actual.split(',');
      return parts.every((s) => /^\.host>\.[\w-]+$/.test(s)) && parts.includes(target);
    };
    expect(matchingBodies(rules, '.host > .a', group)).toHaveLength(2);
    expect(decl(ruleBody(rules, '.host > .a', group), 'pointer-events')).toBe('auto');
    expect(decl(ruleBody(rules, '.host>.b', group), 'pointer-events')).toBe('none');
  });

  it('読んだ style を文書に残さない', () => {
    const before = Array.from(document.head.children);
    const rules = readCssRules('.panel { width: 10px; }');
    expect(Array.from(document.head.children)).toEqual(before);
    expect(decl(ruleBody(rules, '.panel'), 'width')).toBe('10px');
  });
});
