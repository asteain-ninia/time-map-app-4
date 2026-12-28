// 組み立てたサイトを Node の http で `/time-map-app-4/` の下に配り、全部のページの全部のリンク・動画・
// ダウンロードと、スタイルシートの `url()`（フォントなど）が 200 で返るかを確かめる（`file://` では
// 確かめない。GitHub Pages と同じ置き方で見る）。
//
// GitHub Pages より厳しめに見る:
//   - パスの大文字と小文字を区別する（Windows のファイルは区別しないので、名前を 1 つずつ突き合わせる）
//   - `/time-map-app-4/` の外は 404
//   - `http:`・`https:`・`//`・`/` で始まるリンクは、それだけで失敗（外へのリンクと根からのリンクを置かない）。
//     通すのは、組み立てが「このページのこの URL」と名指しした物（見本のページの出典）だけ。外の行き先は
//     取りに行かない（書き方だけを見る）
//   - フォルダを指すリンクも失敗（`index.html` まで書く）
//   - `#名前` の行き先がページに無ければ失敗
//   - どのページからも辿れないファイルがあれば失敗（置いただけで使っていないもの）

import { createReadStream, readdirSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';

/** GitHub Pages で載る場所（リポジトリ名の下）。 */
export const BASE_PATH = '/time-map-app-4/';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.gimoza': 'application/octet-stream',
};

/** `rel`（`/` 区切り）を、大文字と小文字まで一致するファイルとして探す。無ければ null。 */
export function resolveExact(root: string, rel: string): string | null {
  const segments = rel.split('/');
  let dir = root;
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') return null;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return null;
    }
    if (!names.includes(seg)) return null;
    dir = join(dir, seg);
  }
  try {
    return statSync(dir).isFile() ? dir : null;
  } catch {
    return null;
  }
}

export interface RunningServer {
  /** `http://127.0.0.1:<port>` */
  readonly origin: string;
  close(): Promise<void>;
}

/** `root` を `basePath` の下に配る（空いている番号のポートで待つ）。 */
export function startServer(root: string, basePath: string = BASE_PATH): Promise<RunningServer> {
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith(basePath)) {
      res.writeHead(404).end();
      return;
    }
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname.slice(basePath.length));
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const file = resolveExact(root, rel);
    if (file === null) {
      res.writeHead(404).end();
      return;
    }
    const size = statSync(file).size;
    const type = CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
    // Range リクエストに対応する（GitHub Pages も対応している）。対応しないと、Chromium は動画の
    // 途中へ移動できない（`seekable` が空になり、手順の時刻を押しても 0 秒に戻る）。
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range !== null && (range[1] !== '' || range[2] !== '')) {
      const start = range[1] === '' ? Math.max(0, size - Number(range[2])) : Number(range[1]);
      const end = range[1] === '' || range[2] === '' ? size - 1 : Math.min(Number(range[2]), size - 1);
      if (start > end || start >= size) {
        res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
        return;
      }
      res.writeHead(206, {
        'content-type': type,
        'content-length': end - start + 1,
        'content-range': `bytes ${start}-${end}/${size}`,
        'accept-ranges': 'bytes',
      });
      createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes' });
    createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

export interface Ref {
  readonly attr: string;
  readonly value: string;
}

function decodeAttr(v: string): string {
  return v.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

/** ページの中のリンク（`href`・`src`・`poster`）。スクリプトの中身は見ない。 */
export function extractRefs(html: string): Ref[] {
  const body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => m.replace(/>[\s\S]*<\//, '></'));
  const out: Ref[] = [];
  for (const tag of body.matchAll(/<[a-z][^>]*>/gi)) {
    for (const a of tag[0].matchAll(/\s(href|src|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      out.push({ attr: (a[1] ?? '').toLowerCase(), value: decodeAttr(a[2] ?? a[3] ?? '') });
    }
  }
  return out;
}

/** スタイルシートの中の `url()` の行き先（注釈の中は拾わない）。 */
export function extractCssUrls(css: string): Ref[] {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const out: Ref[] = [];
  for (const m of body.matchAll(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi)) {
    out.push({ attr: 'url', value: m[1] ?? m[2] ?? m[3] ?? '' });
  }
  return out;
}

/** ページの中の `id`（`#名前` の行き先）。 */
export function extractIds(html: string): Set<string> {
  const ids = new Set<string>();
  for (const m of html.matchAll(/\sid\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) ids.add(decodeAttr(m[1] ?? m[2] ?? ''));
  return ids;
}

/** 外へのリンク・根からのリンクなら、その理由。サイトの中の相対リンクなら null。 */
export function forbiddenRef(value: string): string | null {
  if (value.trim() === '') return '空のリンク';
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return '外へのリンク（スキームつき）';
  if (value.startsWith('//')) return '外へのリンク（//）';
  if (value.startsWith('/')) return 'サイトの根からのリンク（Pages ではリポジトリ名の下に載るので置き場がずれる）';
  if (/\\/.test(value)) return '逆斜線の入ったリンク';
  return null;
}

function listFiles(root: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, prefix))) {
    const rel = prefix === '' ? name : `${prefix}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) out.push(...listFiles(root, rel));
    else out.push(rel);
  }
  return out;
}

export interface LinkProblem {
  readonly page: string;
  readonly ref: string;
  readonly problem: string;
}

export interface LinkCheck {
  /** 確かめたページ（サイトの根からのパス）。 */
  readonly pages: readonly string[];
  /** `url()` を確かめたスタイルシート（サイトの根からのパス）。 */
  readonly stylesheets: readonly string[];
  /** 200 を確かめた行き先の数（重なりなし。ページそのものも含む）。 */
  readonly fetched: number;
  /** 通した外へのリンクの数（名指しされた物。取りに行っていない）。 */
  readonly external: number;
  readonly problems: readonly LinkProblem[];
}

/** 中のリンクを辿るファイル（ページとスタイルシート）。 */
function isDocument(rel: string): boolean {
  return rel.endsWith('.html') || rel.endsWith('.css');
}

/**
 * `index.html` から辿れるページとスタイルシートをすべて開き、リンクと `url()` をすべて確認する。`root` は公開
 * フォルダ（辿れないファイルを見つけるのに使う）。`allowedExternal` は許可する外部リンク（ページ → URL。
 * `buildSite` の `externalLinks`）で、そのページの `href` がその URL と同じときだけ通す。
 */
export async function checkLinks(
  root: string,
  origin: string,
  allowedExternal: ReadonlyMap<string, readonly string[]> = new Map(),
  basePath: string = BASE_PATH,
): Promise<LinkCheck> {
  const base = `${origin}${basePath}`;
  const problems: LinkProblem[] = [];
  const status = new Map<string, number>();
  const texts = new Map<string, string>();
  const reached = new Set<string>(['.nojekyll']);
  let external = 0;

  async function fetchRel(rel: string): Promise<number> {
    const known = status.get(rel);
    if (known !== undefined) return known;
    const res = await fetch(base + rel.split('/').map(encodeURIComponent).join('/'));
    const body = Buffer.from(await res.arrayBuffer());
    status.set(rel, res.status);
    if (res.status === 200 && isDocument(rel)) texts.set(rel, body.toString('utf8'));
    return res.status;
  }

  const queue = ['index.html'];
  const seen = new Set(queue);
  const anchorChecks: { page: string; ref: string; target: string; id: string }[] = [];
  for (let page = queue.shift(); page !== undefined; page = queue.shift()) {
    const code = await fetchRel(page);
    reached.add(page);
    const text = texts.get(page);
    if (code !== 200 || text === undefined) {
      problems.push({ page, ref: page, problem: `ページが ${code} で返った` });
      continue;
    }
    // スタイルシートの `url()` は、ページではなくスタイルシートの置き場から辿る（下の `new URL` の基準）
    const refs = page.endsWith('.css') ? extractCssUrls(text) : extractRefs(text);
    for (const ref of refs) {
      if (ref.attr === 'href' && allowedExternal.get(page)?.includes(ref.value) === true) {
        external += 1;
        continue;
      }
      const bad = forbiddenRef(ref.value);
      if (bad !== null) {
        problems.push({ page, ref: ref.value, problem: bad });
        continue;
      }
      const url = new URL(ref.value, base + page);
      if (url.origin !== origin || !url.pathname.startsWith(basePath)) {
        problems.push({ page, ref: ref.value, problem: `${basePath} の外を指している` });
        continue;
      }
      const target = decodeURIComponent(url.pathname.slice(basePath.length));
      const id = url.hash === '' ? null : decodeURIComponent(url.hash.slice(1));
      if (target === '' || target.endsWith('/')) {
        problems.push({ page, ref: ref.value, problem: 'フォルダを指している（index.html まで書く）' });
        continue;
      }
      const got = await fetchRel(target);
      reached.add(target);
      if (got !== 200) {
        problems.push({ page, ref: ref.value, problem: `${got} で返った` });
        continue;
      }
      if (isDocument(target) && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
      if (id !== null) anchorChecks.push({ page, ref: ref.value, target, id });
    }
  }
  for (const a of anchorChecks) {
    const html = texts.get(a.target);
    if (html === undefined || !extractIds(html).has(a.id)) {
      problems.push({ page: a.page, ref: a.ref, problem: `行き先のページに #${a.id} が無い` });
    }
  }
  for (const file of listFiles(root)) {
    if (!reached.has(file)) problems.push({ page: '-', ref: file, problem: 'どのページからも辿れない' });
  }
  return {
    pages: [...seen].filter((rel) => rel.endsWith('.html')),
    stylesheets: [...seen].filter((rel) => rel.endsWith('.css')),
    fetched: status.size,
    external,
    problems,
  };
}
