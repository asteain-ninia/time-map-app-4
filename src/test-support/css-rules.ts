// jsdom の CSSOM から宣言を読む。実寸、セレクタの当たり判定や詳細度、窓の条件の評価は行わない。
export function readCssRules(source: string): readonly CSSRule[] {
  const style = document.createElement('style');
  style.textContent = source;
  document.head.append(style);
  try {
    if (style.sheet === null) throw new Error('CSS stylesheet not found');
    return Array.from(style.sheet.cssRules);
  } finally {
    style.remove();
  }
}

/** 条件の外（または指定した条件の中）の規則だけ。別の @media を混ぜない。 */
export function styleRules(rules: readonly CSSRule[]): readonly CSSStyleRule[] {
  return rules.filter((rule): rule is CSSStyleRule => rule.type === CSSRule.STYLE_RULE);
}

/** 同じ条件の規則が後で追加されても、上書きを見落とさない。条件の成立自体は検査しない。 */
export function mediaRules(rules: readonly CSSRule[], condition: string): readonly CSSRule[] {
  const normalise = (text: string) => text.replace(/\s*([():])\s*/g, '$1').trim();
  const matches = rules.filter((rule): rule is CSSMediaRule =>
    rule.type === CSSRule.MEDIA_RULE && normalise((rule as CSSMediaRule).conditionText) === normalise(`(${condition})`),
  );
  if (matches.length === 0) throw new Error(`@media rule not found: ${condition}`);
  return matches.flatMap((rule) => Array.from(rule.cssRules));
}

/** 全宣言を調べる検査では、@media やキーフレームの内側も読む。 */
export function allStyleRules(rules: readonly CSSRule[]): readonly (CSSStyleRule | CSSKeyframeRule)[] {
  return rules.flatMap((rule) => {
    if (rule.type === CSSRule.STYLE_RULE || rule.type === CSSRule.KEYFRAME_RULE) {
      return [rule as CSSStyleRule | CSSKeyframeRule];
    }
    if ('cssRules' in rule) return allStyleRules(Array.from((rule as CSSGroupingRule).cssRules));
    return [];
  });
}

/** 空白と改行の違いを除く。引用符の中やエスケープされた文字はそのままにする。 */
export function normaliseSelector(selector: string): string {
  return selector.trim().replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|\s*[,>]\s*|\s+/g,
    (part) => /^["'\\]/.test(part) ? part : part.trim() || ' ',
  );
}

export function matchingBodies(
  rules: readonly CSSRule[],
  selector: string,
  alsoMatches?: (actual: string, target: string) => boolean,
): readonly CSSStyleDeclaration[] {
  const target = normaliseSelector(selector);
  return styleRules(rules)
    .filter((rule) => {
      const actual = normaliseSelector(rule.selectorText);
      return actual === target || alsoMatches?.(actual, target) === true;
    })
    .map((rule) => rule.style);
}

/** セレクタ列全体を照合する。単独の規則を、別の長いセレクタ列の一部と取り違えない。 */
export function ruleBody(
  rules: readonly CSSRule[],
  selector: string,
  alsoMatches?: (actual: string, target: string) => boolean,
): readonly CSSStyleDeclaration[] {
  const bodies = matchingBodies(rules, selector, alsoMatches);
  if (bodies.length === 0) throw new Error(`CSS rule not found: ${selector}`);
  return bodies;
}

/** 同じセレクタの規則が複数あれば、後の宣言と !important を優先する。 */
export function decl(bodies: readonly CSSStyleDeclaration[], prop: string): string | undefined {
  let value: string | undefined;
  let important = false;
  for (const body of bodies) {
    const next = body.getPropertyValue(prop).trim().replace(/\s+/g, ' ');
    const nextImportant = body.getPropertyPriority(prop) === 'important';
    if (next !== '' && (!important || nextImportant)) {
      value = next;
      important = nextImportant;
    }
  }
  return value;
}

/** 宣言の名前（CSSOM で読めるもの）。引用符付き値を宣言名と間違えない。 */
export function declarationNames(body: CSSStyleDeclaration): readonly string[] {
  return Array.from({ length: body.length }, (_, i) => body[i]!);
}
