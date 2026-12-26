// ページに出てくる画面の名前（［ ］の中身）を、アプリの文言の表と突き合わせる。
//
// 文言の表は `npm run ui-text:catalog` と同じ目録（`scripts/ui-text-catalog.ts` の `buildCatalog`）から
// 引く。名前は **まるごと** 1 つの文に一致しなければならない（「分割」と「✂ 分割」はどちらも表に
// あるが、「割」は無い）。照合のしかたは巡回との突き合わせ（`scripts/ui-text-tour-match.ts`）と同じ:
// 決まった文はそのまま、埋め込みのある関数は型（〔年〕の札は年、ほかの札は任意の文字にした正規表現）で当てる。
// 決まった文字のかな・漢字が 2 文字未満の型（「〔名前〕」だけ等）は何にでも当たるので使わない。

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { buildCatalog, type Catalog, type SourceFile } from '../../../scripts/ui-text-catalog';
import { normalize, patternRegex } from '../../../scripts/ui-text-tour-match';
import { SCREEN_NAME_PATTERN } from './render';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) out.push(full);
  }
  return out;
}

/** リポジトリの文言の目録（`npm run ui-text:catalog` と同じ材料: `src` と `e2e` の .ts/.tsx）。 */
export async function loadRepoCatalog(repoRoot: string): Promise<Catalog> {
  const files: SourceFile[] = [...walk(join(repoRoot, 'src')), ...walk(join(repoRoot, 'e2e'))].map((abs) => ({
    path: relative(repoRoot, abs).split(sep).join('/'),
    text: readFileSync(abs, 'utf8').replace(/\r\n/g, '\n'),
  }));
  return buildCatalog({
    files,
    loadModule: async (path) =>
      (await import(/* @vite-ignore */ pathToFileURL(join(repoRoot, path)).href)) as Record<string, unknown>,
  });
}

export interface NameIndex {
  readonly literals: ReadonlySet<string>;
  readonly patterns: readonly RegExp[];
}

/** 〔年〕の札に入る文字。アプリの `formatTimePoint` の書き方（「1950年」「紀元前667年」「1200年5月3日」）。 */
const YEAR = '(?:紀元前)?\\d+年(?:\\d+月(?:\\d+日)?)?';

export function buildNameIndex(catalog: Pick<Catalog, 'entries'>): NameIndex {
  const literals = new Set<string>();
  const patterns: RegExp[] = [];
  for (const entry of catalog.entries) {
    if (entry.kind === 'text' && entry.text !== null) literals.add(normalize(entry.text));
    for (const s of entry.samples) literals.add(normalize(s));
    if (entry.kind === 'function') {
      const re = patternRegex(entry, (label) => (label === '年' ? YEAR : null));
      if (re !== null) patterns.push(new RegExp(`^(?:${re.source})$`));
    }
  }
  literals.delete('');
  return { literals, patterns };
}

export function isKnownScreenName(name: string, index: NameIndex): boolean {
  const n = normalize(name);
  if (n === '') return false;
  return index.literals.has(n) || index.patterns.some((re) => re.test(n));
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

/** 組み立てたページの、読者に見える文字（スクリプトとスタイルの中身・タグを除く）。 */
export function visibleText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, (m, code: string) => {
      if (code.startsWith('#x') || code.startsWith('#X')) return String.fromCodePoint(parseInt(code.slice(2), 16));
      if (code.startsWith('#') && code !== '#39') return String.fromCodePoint(parseInt(code.slice(1), 10));
      return ENTITIES[code] ?? m;
    });
}

export interface NameProblem {
  readonly page: string;
  readonly name: string;
}

export interface NameCheck {
  /** 出てきた名前 → 出たページ。 */
  readonly used: ReadonlyMap<string, readonly string[]>;
  /** 表に無い名前。 */
  readonly unknown: readonly NameProblem[];
}

/** 全部のページの画面の名前を突き合わせる。 */
export function checkScreenNames(pages: ReadonlyMap<string, string>, index: NameIndex): NameCheck {
  const used = new Map<string, string[]>();
  const unknown: NameProblem[] = [];
  for (const [page, html] of pages) {
    for (const m of visibleText(html).matchAll(SCREEN_NAME_PATTERN)) {
      const name = normalize(m[1] ?? '');
      const where = used.get(name) ?? [];
      if (!where.includes(page)) where.push(page);
      used.set(name, where);
      if (!isKnownScreenName(name, index) && !unknown.some((u) => u.page === page && u.name === name)) {
        unknown.push({ page, name });
      }
    }
  }
  return { used, unknown };
}
