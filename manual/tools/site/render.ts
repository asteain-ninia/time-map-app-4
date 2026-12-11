// マニュアルのページの外枠（上の目次・見出し・前後のページ・下の版の印）を組む純粋な関数。
//
// サイトの中のリンクは全部、相対パスにする（GitHub Pages はリポジトリ名の下
// `/time-map-app-4/` に載るので、`/` から始まるリンクは置き場がずれる）。サイトの外へのリンクは
// 見本のページの出典にだけ置く（`build.ts`）。目次も前後のリンクも
// ここで HTML に書き込み、読者のブラウザのスクリプトでは足さない（リンクの確かめが見えるように）。

/** 上の目次に並べるページ。 */
export interface NavPage {
  /** サイトの根からのパス（`/` 区切り）。 */
  readonly file: string;
  readonly nav: string;
}

/** どのページの下にも書く版の印。 */
export interface BuildStamp {
  /** 録画と組み立ての版（`git rev-parse --short HEAD`）。 */
  readonly commit: string;
  /** 作業コピーにコミットしていない変更があったか。 */
  readonly dirty: boolean;
  /** 組み立てた日（手元の時計の日付。`YYYY-MM-DD`）。 */
  readonly builtAt: string;
}

export interface PageLink {
  /** サイトの根からのパス。 */
  readonly file: string;
  readonly label: string;
}

export interface LayoutInput {
  readonly siteTitle: string;
  readonly pageTitle: string;
  /** このページのサイトの根からのパス。 */
  readonly path: string;
  readonly nav: readonly NavPage[];
  /** 目次で「いまのページ」と示す項目（サイトの根からのパス）。無ければ null。 */
  readonly current: string | null;
  /** 本文（信頼できる HTML。リポジトリの中のページの元から作る）。 */
  readonly body: string;
  readonly prev: PageLink | null;
  readonly next: PageLink | null;
  readonly stamp: BuildStamp;
}

/** 外枠がどのページからも読むファイル（ページの元の `assets` に入っていなければならない）。 */
export const LAYOUT_ASSETS = ['style.css', 'site.js'] as const;

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** `from` のページから `to` を指す相対パス（どちらもサイトの根からのパス）。 */
export function relativeHref(from: string, to: string): string {
  const depth = from.split('/').length - 1;
  return '../'.repeat(depth) + to;
}

/**
 * 画面の名前は全角の角かっこ ［ ］ で囲んで書く（ページの中の決まりはこの 1 つだけ）。
 * かっこの中身が画面の名前で、組み立ての道具が文言の表と突き合わせる（`names.ts`）。
 */
export const SCREEN_NAME_PATTERN = /［([^［］<>]*)］/gu;

/** 本文の中の画面の名前に印（`ui-name`）を付ける。タグの中は触らない。 */
export function markScreenNames(html: string): string {
  return html
    .split(/(<[^>]*>)/)
    .map((part) =>
      part.startsWith('<') ? part : part.replace(SCREEN_NAME_PATTERN, (m) => `<span class="ui-name">${m}</span>`),
    )
    .join('');
}

/**
 * ヘッダのフォントの切り替え。`site.js` が出して、押した方を `html` の `data-font` に当てる。
 * スクリプトが動かないときは `hidden` のまま隠れ、ページは asteain で読める。
 * 文字はサイトの文なので、画面の名前の印 ［ ］ で囲まない。
 */
export const FONT_SWITCH = `      <div class="font-switch switch-buttons" role="group" aria-label="フォント" hidden>
        <span>フォント</span>
        <button type="button" data-font="asteain" aria-pressed="true">asteain</button>
        <button type="button" data-font="device" aria-pressed="false">端末のフォント</button>
      </div>`;

function stampText(stamp: BuildStamp): string {
  const dirty = stamp.dirty ? '（コミットしていない変更を含む）' : '';
  return `録画と組み立ての版: <code>${escapeHtml(stamp.commit)}</code>${dirty}\u3000組み立てた日: ${escapeHtml(stamp.builtAt)}`;
}

export function renderLayout(input: LayoutInput): string {
  const href = (to: string): string => escapeHtml(relativeHref(input.path, to));
  const navLinks = input.nav
    .map((p) => {
      const current = p.file === input.current ? ' aria-current="page"' : '';
      return `      <a href="${href(p.file)}"${current}>${escapeHtml(p.nav)}</a>`;
    })
    .join('\n');
  const prev = input.prev === null ? '<span></span>' : `<a href="${href(input.prev.file)}">← ${escapeHtml(input.prev.label)}</a>`;
  const next = input.next === null ? '<span></span>' : `<a href="${href(input.next.file)}">${escapeHtml(input.next.label)} →</a>`;
  const title =
    input.pageTitle === input.siteTitle ? input.siteTitle : `${input.pageTitle} | ${input.siteTitle}`;
  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="${href(LAYOUT_ASSETS[0])}">
  <script src="${href(LAYOUT_ASSETS[1])}"></script>
</head>
<body>
<div class="wrap">
  <div class="top">
    <div class="top-row">
      <div class="series"><a href="${href('index.html')}">${escapeHtml(input.siteTitle)}</a></div>
${FONT_SWITCH}
    </div>
    <nav class="pages" aria-label="ページ">
${navLinks}
    </nav>
  </div>
  <main>
    <h1>${escapeHtml(input.pageTitle)}</h1>
${markScreenNames(input.body)}
  </main>
  <footer class="next">${prev}${next}</footer>
  <footer class="stamp">${stampText(input.stamp)}</footer>
</div>
</body>
</html>
`;
}

/** ページの元の `{{名前}}` を差し込む。知らない名前があれば例外（書き間違いを黙って残さない）。 */
export function fillPlaceholders(source: string, values: Readonly<Record<string, string>>, where: string): string {
  return source.replace(/\{\{([^{}]+)\}\}/g, (_, key: string) => {
    const v = values[key.trim()];
    if (v === undefined) throw new Error(`${where}: 差し込みの名前「${key}」は知らない名前です`);
    return v;
  });
}

/** 動画の時刻（`m:ss`）を秒にする。 */
export function parseClock(at: string): number {
  const m = /^(\d+):([0-5]\d)$/.exec(at);
  if (m === null) throw new Error(`動画の時刻「${at}」は m:ss の形で書きます`);
  return Number(m[1]) * 60 + Number(m[2]);
}
