// マニュアルの静的サイトを組み立てる（ファイルを読み書きする部分。外枠は `render.ts`）。
//
// 材料:
//   - ページの元 `manual/site/`: `site.json`（ページの並び）・`samples.json`（見本の一覧）・
//     `operations.json`（操作の章の節）・`pages/*.html`（本文の断片）・`style.css`・`site.js`
//   - 見本ごとの入力 `manual/samples/<見本の id>/page.json`（無い見本は「準備中」）
//   - 動画 `manual/dist/videos/<名前>.webm` と、その記録 `<名前>.json`（`npm run e2e:manual` が書く）。記録は
//     手順の時刻を引くのに読むだけで、サイトへは写さない
//   - 静止画 `manual/dist/stills/<名前>.png`（同じく `npm run e2e:manual` が書く）。操作の章の節の `still` と、
//     `pages/*.html` の `<img src="stills/<名前>.png">` が名指しする
//   - 見本の前後の .gimoza（既定は生成器が書く `manual/out/`）
// 出すもの: `manual/dist/site/`（追跡しない）。隣の一時のフォルダで組み立て、最後まで通ったら前のサイトと
// 入れ替える（途中で止まったときは、前のサイトがそのまま残る）。

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { z } from 'zod';

import { extractRefs } from './links';
import {
  escapeHtml,
  fillPlaceholders,
  parseClock,
  relativeHref,
  renderLayout,
  SCREEN_NAME_PATTERN,
  LAYOUT_ASSETS,
  type BuildStamp,
  type NavPage,
} from './render';

// ---------------------------------------------------------------------------
// ページの元の形
// ---------------------------------------------------------------------------

const SiteSchema = z.object({
  title: z.string().min(1),
  pages: z
    .array(
      z.object({
        file: z.string().regex(/^[a-z0-9-]+\.html$/),
        nav: z.string().min(1),
        title: z.string().min(1),
        source: z.string().min(1),
      }),
    )
    .min(1),
  /** 見本の一覧のページ（`pages` のどれか）。見本のページの「戻る」先。 */
  sampleListPage: z.string(),
  /** 録画についてのページ（`pages` のどれか）。見本のページの動画の下から指す。 */
  recordingPage: z.string(),
  /** 自分で試すときの合わせ方（`pages` のどれかと、その中の印。`intro.html#try`）。見本のページから指す。 */
  tryPage: z.string(),
  /** 操作の章の節の並び（`manual/site/` の中のファイル）。ページの元の `{{operations}}` に差し込む。 */
  operations: z.string().optional(),
  assets: z.array(z.string().regex(/^[a-z0-9-]+\.[a-z]+$/)),
});

/**
 * 操作の手順の 1 つ。動画の時刻は、操作ログ（録画スクリプト `e2e/__manual__/recorder.ts` が動画と同じ
 * フォルダに出力する `<動画の名前>.json`）の操作名で指定する。`label` がその操作名で、`nth` は同じ名前が
 * ログに 2 回以上あるときの何回目か（1 から）を表す。録り直すと、時刻は新しいログから取得し直される。ログに
 * 名前のない操作を指す手順だけは、`at` に動画の時刻（`m:ss`）を手で書く（録り直したら手で合わせる）。
 */
const stepSchema = z.union([
  z.object({ label: z.string().min(1), nth: z.number().int().min(1).optional(), text: z.string().min(1) }).strict(),
  z.object({ at: z.string(), text: z.string().min(1) }).strict(),
]);
type Step = z.infer<typeof stepSchema>;

/** 動画の記録のうち、手順の時刻に使う分（全体の形は `e2e/__manual__/recorder.ts` の `RecordingLog`）。 */
const RecordingLogSchema = z.object({
  operations: z.array(z.object({ seconds: z.number().min(0), label: z.string().optional() })),
});

/** 動画の時刻（秒）が決まった手順。 */
export interface TimedStep {
  readonly seconds: number;
  readonly text: string;
}

/** ダウンロードのファイル。`file` は見本のファイルの置き場からのパス。 */
const DownloadSchema = z.object({ label: z.string().min(1), file: z.string().min(1) });

/**
 * 操作の章の節（`manual/site/operations.json`）。文はプレーンテキストで書く（HTML は書けない）。動画のある
 * 節は手順に動画の時刻を書く。動画を録れない節（OS のウィンドウを使う操作）は、`noVideo` に理由を書き、
 * 実際の画面の静止画（`still`。`manual/dist/stills/` のもの）を添えられる。`downloads` は、章の全部の節で
 * 使う練習用のファイル（ページの元の `{{operations-downloads}}` に差し込む）。
 */
export const OperationsSchema = z.object({
  sections: z
    .array(
      z
        .object({
          /** ページの中の印（`operations.html#<id>`）。 */
          id: z.string().regex(/^[a-z0-9-]+$/),
          title: z.string().min(1),
          /** 何ができるか（段落ごと）。 */
          lead: z.array(z.string().min(1)).min(1),
          /** 録画の始まりの状態（段落ごと）。 */
          start: z.array(z.string().min(1)).optional(),
          /** 動画の名前（`manual/dist/videos/<名前>.webm`）。 */
          video: z.string().regex(/^[a-z0-9-]+$/).optional(),
          /** 動画を録らなかった理由（`video` が無いときに書く）。 */
          noVideo: z.string().min(1).optional(),
          /** 操作の手順（時刻の指し方は `stepSchema`）。動画のある節だけに書く。 */
          steps: z.array(stepSchema).optional(),
          /** 本物の画面の静止画（`manual/dist/stills/<file>`）。 */
          still: z.object({ file: z.string().regex(/^[a-z0-9-]+\.png$/), caption: z.string().min(1) }).optional(),
          /** 気をつけること（段落ごと）。 */
          notes: z.array(z.string().min(1)).optional(),
        })
        .superRefine((s, ctx) => {
          if ((s.video === undefined) === (s.noVideo === undefined)) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: `節 ${s.id}: video と noVideo のどちらか一方だけを書く` });
          }
          if ((s.video === undefined) !== (s.steps === undefined)) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: `節 ${s.id}: steps は動画のある節にだけ書く（動画の時刻を指すので）` });
          }
        }),
    )
    .min(1),
  downloads: z.array(DownloadSchema),
});
export type Operations = z.infer<typeof OperationsSchema>;

const SampleListSchema = z.object({
  groups: z
    .array(
      z.object({
        heading: z.string().min(1),
        note: z.string().optional(),
        items: z.array(
          z.object({
            /** 見本の番号（`01`）か、番号の無いものは置き場の名前そのもの。 */
            id: z.string().regex(/^[a-z0-9-]+$/),
            title: z.string().min(1),
            ops: z.string().min(1),
          }),
        ),
      }),
    )
    .min(1),
});

/** 見本 1 本ぶんの入力（`manual/samples/<id>/page.json`）。文は素の文字で書く（HTML は書けない）。 */
export const SamplePageSchema = z.object({
  title: z.string().min(1),
  /** 何年の出来事か（`1993`・`1867〜1959` など）。 */
  years: z.string().min(1),
  /** 何が起きたか（段落ごと）。 */
  summary: z.array(z.string().min(1)).min(1),
  /** 始まりの状態（段落ごと）。 */
  start: z.array(z.string().min(1)).min(1),
  /** 動画の名前（`manual/dist/videos/<名前>.webm`）。 */
  video: z.string().regex(/^[a-z0-9-]+$/),
  /** 操作の手順（時刻の指し方は `stepSchema`）。 */
  steps: z.array(stepSchema).min(1),
  /** 前後のファイル。 */
  downloads: z.array(DownloadSchema),
  /** ダウンロードが無いときに、その理由として出す文。 */
  downloadsNote: z.string().optional(),
  /**
   * 出典。`url` は外部リンクにする。外部リンクを置くのはここだけで、リンク検査（`links.ts`）はここに書いた URL
   * 以外は許可しない。`text` の中に書いた URL はそのまま文字列として表示される。
   */
  sources: z
    .array(
      z.object({
        text: z.string().min(1),
        url: z.string().regex(/^https:\/\/[^\s"<>]+$/, 'https:// で始まる URL を書く').optional(),
      }),
    )
    .min(1),
});
export type SamplePage = z.infer<typeof SamplePageSchema>;

// ---------------------------------------------------------------------------
// 組み立て
// ---------------------------------------------------------------------------

export interface BuildInput {
  /** `manual/site` */
  readonly siteDir: string;
  /** `manual/samples` */
  readonly samplesDir: string;
  /** 動画と、その記録（`<名前>.json`）の置き場（`manual/dist/videos`）。 */
  readonly videoDir: string;
  /** 静止画の置き場（`manual/dist/stills`）。 */
  readonly stillDir: string;
  /** 見本の前後の .gimoza の置き場（既定は `manual/out`）。 */
  readonly sampleFilesDir: string;
  /** 書き出し先（`manual/dist/site`）。組み立てが最後まで通ったときだけ、中身を入れ替える。 */
  readonly outDir: string;
  readonly stamp: BuildStamp;
}

export interface BuildResult {
  /** 書いたファイル（サイトの根からのパス）。 */
  readonly files: readonly string[];
  /** 組み立てたページの文字（サイトの根からのパス → HTML）。 */
  readonly pages: ReadonlyMap<string, string>;
  /** 見本の数（番号のある見本のうち、できたもの / 一覧の全部）。 */
  readonly samples: { readonly ready: number; readonly total: number };
  /** 出典の URL（置いたページ → URL）。サイトの外へのリンクは、ここにある物だけを置く。 */
  readonly externalLinks: ReadonlyMap<string, readonly string[]>;
  /**
   * 手順の数と、そのうち時刻を手で書いた（`at`）手順の数（見本・節ごと）。手で書いた時刻は、録り直しても
   * 操作ログから取得し直されない。
   */
  readonly steps: { readonly total: number; readonly handTimed: ReadonlyMap<string, number> };
}

function readJson<T>(path: string, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(JSON.parse(readFileSync(path, 'utf8')) as unknown);
  if (!parsed.success) {
    throw new Error(`${path} の形が違います: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join(' / ')}`);
  }
  return parsed.data;
}

/** ページの元が名指しする静止画の名前（`<img src="stills/<名前>">`）。 */
export function pageStills(source: string): string[] {
  return extractRefs(source).flatMap(({ value }) => (value.startsWith('stills/') ? [value.slice('stills/'.length)] : []));
}

/** 一覧の 1 項目に当たる見本の置き場の名前（`01` なら `01-` で始まる置き場）。無ければ null。 */
export function findSampleDir(samplesDir: string, id: string): string | null {
  if (!existsSync(samplesDir)) return null;
  const hits = readdirSync(samplesDir).filter(
    (name) =>
      (name === id || name.startsWith(`${id}-`)) && existsSync(join(samplesDir, name, 'page.json')),
  );
  if (hits.length > 1) throw new Error(`見本 ${id} のページの入力が 2 つ以上あります: ${hits.join(', ')}`);
  return hits[0] ?? null;
}

function paragraphs(texts: readonly string[]): string {
  return texts.map((t) => `<p>${escapeHtml(t)}</p>`).join('\n');
}

/**
 * 手順の時刻を決める。`label` の手順は、操作ログ（`logPath`）でその名前の操作を開始した時刻（秒は切り捨てる）。
 * `at` の手順は、書いてある時刻。名前がログにない・何回目かを特定できない・前の手順より前の時刻になるときは、
 * 自動調整せずエラーで止める（録り直しで操作の並びが変わったのに、ページが古いままのとき）。
 */
function timeSteps(steps: readonly Step[], logPath: string, where: string): TimedStep[] {
  let operations: z.infer<typeof RecordingLogSchema>['operations'] | null = null;
  let previous = 0;
  return steps.map((step) => {
    let seconds: number;
    if ('at' in step) {
      seconds = parseClock(step.at);
    } else {
      if (operations === null) {
        if (!existsSync(logPath)) throw new Error(`${where} の動画の記録がありません（手順の時刻を引く）: ${logPath}`);
        operations = readJson(logPath, RecordingLogSchema).operations;
      }
      const named = operations.filter((o) => o.label === step.label);
      if (named.length === 0) throw new Error(`${where}: 動画の記録に「${step.label}」という名前の操作がありません（${logPath}）`);
      if (step.nth === undefined && named.length > 1) {
        throw new Error(`${where}: 「${step.label}」という名前の操作が動画の記録に ${named.length} 回あります。何回目かを nth に書きます`);
      }
      const operation = named[(step.nth ?? 1) - 1];
      if (operation === undefined) {
        throw new Error(`${where}: 「${step.label}」という名前の操作は動画の記録に ${named.length} 回しかありません（nth ${step.nth ?? 1}）`);
      }
      seconds = Math.floor(operation.seconds);
    }
    if (seconds < previous) {
      throw new Error(`${where}: 手順「${step.text.slice(0, 20)}…」の時刻 ${formatClock(seconds)} が、前の手順の ${formatClock(previous)} より前です`);
    }
    previous = seconds;
    return { seconds, text: step.text };
  });
}

function formatClock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** 文の中の画面の名前（かっこの中身。出た順・重なりなし）。 */
export function screenNamesIn(texts: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const m of t.matchAll(SCREEN_NAME_PATTERN)) {
      const name = m[1] ?? '';
      if (!out.includes(name)) out.push(name);
    }
  }
  return out;
}

/** 動画の枠（見本のページと操作の章で同じ物）。`src` と `recordingHref` は、置くページからの相対。 */
export function renderVideoFigure(src: string, recordingHref: string): string {
  return `<figure class="video-box">
<video controls preload="metadata" width="1280" height="800" src="${escapeHtml(src)}"></video>
<figcaption><strong>仮の動画です。</strong>画面の見た目や手順の細部は、いまのアプリと違うことがあります。gimoza 1.0.0 で撮り直します。実際のアプリをマウスとキーボードで操作して録画しました（<a href="${escapeHtml(recordingHref)}">録画について</a>）。手順の時刻を押すと、その場面へ移動します。</figcaption>
</figure>`;
}

/** 操作の手順の並び。時刻のボタンを押すと、同じ節の動画（無ければページの最初の動画）をその時刻へ移す（`site.js`）。 */
export function renderStepList(steps: readonly TimedStep[]): string {
  const items = steps
    .map(
      (s) =>
        `<li><button type="button" class="seek" data-seek="${s.seconds}">${formatClock(s.seconds)}</button><span>${escapeHtml(s.text)}</span></li>`,
    )
    .join('\n');
  return `<ol class="steps">\n${items}\n</ol>`;
}

/**
 * 操作の章の本文（`{{operations}}` に差し込む。目次と節）。動画と静止画のリンクはサイトのルートページからの相対
 * パス。`steps` は、動画のある節の、時刻が決まった手順（節の id → 手順）。
 */
export function renderOperations(
  ops: Operations,
  steps: ReadonlyMap<string, readonly TimedStep[]>,
  recordingHref: string,
): string {
  const toc = ops.sections.map((s) => `<li><a href="#${escapeHtml(s.id)}">${escapeHtml(s.title)}</a></li>`).join('\n');
  const sections = ops.sections
    .map((s) => {
      const parts = [`<section id="${escapeHtml(s.id)}">`, `<h2>${escapeHtml(s.title)}</h2>`, paragraphs(s.lead)];
      if (s.start !== undefined) parts.push('<h3>開始時の状態</h3>', paragraphs(s.start));
      if (s.video !== undefined) parts.push('<h3>動画</h3>', renderVideoFigure(`videos/${s.video}.webm`, recordingHref));
      if (s.noVideo !== undefined) parts.push('<h3>動画</h3>', `<p>${escapeHtml(s.noVideo)}</p>`);
      if (s.still !== undefined) {
        parts.push(
          `<figure class="still-box">\n<img src="stills/${escapeHtml(s.still.file)}" alt="${escapeHtml(s.still.caption)}" width="1280" height="800">\n<figcaption>${escapeHtml(s.still.caption)}</figcaption>\n</figure>`,
        );
      }
      const timed = steps.get(s.id);
      if (timed !== undefined) parts.push('<h3>操作の手順</h3>', renderStepList(timed));
      if (s.notes !== undefined) parts.push('<h3>注意点</h3>', paragraphs(s.notes));
      parts.push('</section>');
      return parts.join('\n');
    })
    .join('\n');
  return `<ul class="toc">\n${toc}\n</ul>\n${sections}`;
}

/** ダウンロードのリンクの並び。`href` は、置くページからの相対。 */
function renderDownloads(downloads: readonly { label: string; href: string }[]): string {
  return `<ul>\n${downloads.map((d) => `<li><a href="${escapeHtml(d.href)}" download>${escapeHtml(d.label)}</a></li>`).join('\n')}\n</ul>`;
}

/** 見本 1 本のページの本文。動画とファイルとほかのページのリンクはこのページ（`samples/<id>.html`）からの相対。 */
export function renderSampleBody(
  page: SamplePage,
  steps: readonly TimedStep[],
  downloads: readonly { label: string; href: string }[],
  recordingHref: string,
  tryHref: string,
): string {
  const files =
    downloads.length === 0
      ? `<p>${escapeHtml(page.downloadsNote ?? 'この見本には、ダウンロードできるファイルはありません。')}</p>`
      : renderDownloads(downloads);
  const sources = page.sources
    .map((s) => {
      const link =
        s.url === undefined ? '' : `<br><a class="url" href="${escapeHtml(s.url)}" rel="external noopener">${escapeHtml(s.url)}</a>`;
      return `<li>${escapeHtml(s.text)}${link}</li>`;
    })
    .join('\n');
  const names = screenNamesIn([...page.summary, ...page.start, ...page.steps.map((s) => s.text)]);
  const nameList =
    names.length === 0 ? '<p>ありません。</p>' : `<ul class="names">\n${names.map((n) => `<li>［${escapeHtml(n)}］</li>`).join('\n')}\n</ul>`;
  return `<p class="lead">${escapeHtml(page.years)}</p>
<section>
<h2>何が起きたか</h2>
${paragraphs(page.summary)}
</section>
<section>
<h2>開始時の状態</h2>
${paragraphs(page.start)}
<p>ダウンロードしたファイルを開いた直後は、年・地図の位置・編集ロックがこの状態と異なることがあります。合わせ方は「<a href="${escapeHtml(tryHref)}">自分で試すとき</a>」を参照してください。</p>
</section>
<section>
<h2>動画</h2>
${renderVideoFigure(`../videos/${page.video}.webm`, recordingHref)}
</section>
<section>
<h2>操作の手順</h2>
${renderStepList(steps)}
</section>
<section>
<h2>開始時と保存後のファイル</h2>
${files}
</section>
<section>
<h2>出典</h2>
<ul class="sources">
${sources}
</ul>
</section>
<section>
<h2>この見本で使う画面上の名称</h2>
${nameList}
</section>`;
}

interface ListedSample {
  readonly id: string;
  readonly title: string;
  readonly ops: string;
  /** できている見本の置き場の名前。準備中なら null。 */
  readonly dir: string | null;
}

/** 見本の一覧（`samples.html` に差し込む）。準備中の見本はリンクにしない。 */
export function renderSampleList(
  groups: readonly { heading: string; note?: string | undefined; items: readonly ListedSample[] }[],
): string {
  return groups
    .map((g) => {
      const items = g.items
        .map((it) => {
          const ico = /^\d+$/.test(it.id) ? it.id : '試';
          const title =
            it.dir === null
              ? `<span class="title">${escapeHtml(it.title)}</span> <span class="badge">準備中</span>`
              : `<a class="title" href="samples/${escapeHtml(it.dir)}.html">${escapeHtml(it.title)}</a>`;
          const cls = it.dir === null ? ' class="pending"' : '';
          return `<li data-ico="${escapeHtml(ico)}"${cls}>${title}<span class="ops">${escapeHtml(it.ops)}</span></li>`;
        })
        .join('\n');
      const note = g.note === undefined ? '' : `<p>${escapeHtml(g.note)}</p>\n`;
      return `<h2>${escapeHtml(g.heading)}</h2>\n${note}<ul class="menu">\n${items}\n</ul>`;
    })
    .join('\n');
}

function copyInto(outDir: string, rel: string, from: string, written: string[]): void {
  const to = join(outDir, ...rel.split('/'));
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  written.push(rel);
}

function writeInto(outDir: string, rel: string, text: string, written: string[]): void {
  const to = join(outDir, ...rel.split('/'));
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, text);
  written.push(rel);
}

/**
 * サイトをビルドして `input.outDir` に置く。ビルドは隣の一時フォルダ（`<outDir>.building-…`）で行い、最後まで
 * 通ったときだけ、前のサイトと入れ替える。入力（動画・記録・静止画・見本のファイル・ページの元）が足りない・形式が
 * 違うなどで途中で止まったときは、前のサイトに触らない（一時フォルダだけを消す）。
 */
export function buildSite(input: BuildInput): BuildResult {
  mkdirSync(dirname(input.outDir), { recursive: true });
  const building = mkdtempSync(`${input.outDir}.building-`);
  try {
    const result = buildInto(input, building);
    replaceDir(building, input.outDir);
    return result;
  } catch (error) {
    try {
      rmSync(building, { recursive: true, force: true });
    } catch (cleanupError) {
      // 掃除の失敗で差し替えの失敗や、復元できなかった退避先の案内を隠さない。
      const message = error instanceof Error ? error.message : String(error);
      throw new AggregateError([error, cleanupError], `${message}（一時フォルダも削除できませんでした: ${building}）`, { cause: error });
    }
    throw error;
  }
}

/** サイトの入れ替え時だけ、一時的な名前変更の拒否を短く待ってやり直す。 */
function renameSiteDir(from: string, to: string): void {
  const delays = [20, 40];
  for (let retry = 0; ; retry += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const wait = delays[retry];
      if (wait === undefined || (code !== 'EPERM' && code !== 'EBUSY')) throw error;
      // 同期の組み立て処理。待つのは最大 2 回（合計 60 ms）。
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

/**
 * `to` を `from` の中身に入れ替える（`from` はなくなる）。前の `to` は、新しいものを配置できてから
 * 消す。配置できなければ前の `to` を戻す。
 */
function replaceDir(from: string, to: string): void {
  if (!existsSync(to)) {
    renameSiteDir(from, to);
    return;
  }
  const old = `${from}.old`;
  renameSiteDir(to, old);
  try {
    renameSiteDir(from, to);
  } catch (error) {
    try {
      renameSiteDir(old, to);
    } catch (restoreError) {
      // 戻せなかった古いサイトは消さず、場所と差し替え・復元両方の失敗を知らせる。
      throw new AggregateError([error, restoreError], `前のサイトを戻せませんでした。退避先: ${old}`, { cause: error });
    }
    throw error;
  }
  rmSync(old, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

/** サイトを `outDir`（空のフォルダ）に組み立てる。 */
function buildInto(input: BuildInput, outDir: string): BuildResult {
  const site = readJson(join(input.siteDir, 'site.json'), SiteSchema);
  const list = readJson(join(input.siteDir, 'samples.json'), SampleListSchema);

  // 外枠（`render.ts`）が全部のページから読む 2 つ
  for (const asset of LAYOUT_ASSETS) {
    if (!site.assets.includes(asset)) throw new Error(`site.json: assets に ${asset} がありません（どのページも読みます）`);
  }
  for (const key of ['sampleListPage', 'recordingPage'] as const) {
    if (!site.pages.some((p) => p.file === site[key])) throw new Error(`site.json: ${key} の ${site[key]} が pages にありません`);
  }

  const written: string[] = [];
  const pages = new Map<string, string>();
  const externalLinks = new Map<string, readonly string[]>();
  let stepTotal = 0;
  const handTimed = new Map<string, number>();
  const timed = (steps: readonly Step[], video: string, where: string): TimedStep[] => {
    stepTotal += steps.length;
    const byHand = steps.filter((s) => 'at' in s).length;
    if (byHand > 0) handTimed.set(where, byHand);
    return timeSteps(steps, join(input.videoDir, `${video}.json`), where);
  };
  // GitHub Pages の Jekyll に通させない（`_` で始まる名前を落とさない・そのまま配る）。
  writeInto(outDir, '.nojekyll', '', written);
  for (const asset of site.assets) copyInto(outDir, asset, join(input.siteDir, asset), written);

  // 見本の一覧と、できている見本のページ
  const listed = list.groups.map((g) => ({
    heading: g.heading,
    note: g.note,
    items: g.items.map((it) => ({ ...it, dir: findSampleDir(input.samplesDir, it.id) })),
  }));
  const ready = listed.flatMap((g) => g.items).filter((it) => it.dir !== null);
  const numbered = listed.flatMap((g) => g.items).filter((it) => /^\d+$/.test(it.id));
  const nav: NavPage[] = site.pages.map((p) => ({ file: p.file, nav: p.nav }));
  const values: Record<string, string> = {
    commit: escapeHtml(input.stamp.commit),
    samples: renderSampleList(listed),
    'sample-count': String(numbered.length),
    'sample-ready': String(numbered.filter((it) => it.dir !== null).length),
  };

  const copyStill = (file: string, where: string): void => {
    const still = join(input.stillDir, file);
    if (!existsSync(still)) throw new Error(`${where} の静止画がありません: ${still}`);
    copyInto(outDir, `stills/${file}`, still, written);
  };

  /** 見本のファイルを `files/<置き場>/` へ写し、サイトの根からのパスを返す。 */
  const copyDownloads = (items: readonly { label: string; file: string }[], dir: string, where: string): { label: string; rel: string }[] =>
    items.map((d) => {
      const from = join(input.sampleFilesDir, d.file);
      if (!existsSync(from) || !statSync(from).isFile()) throw new Error(`${where}のファイルがありません: ${from}`);
      const rel = `files/${dir}/${basename(d.file)}`;
      copyInto(outDir, rel, from, written);
      return { label: d.label, rel };
    });

  // 操作の章: 節の動画と静止画を写し、本文を `{{operations}}` に差し込む（ページはサイトの根に置く）。
  if (site.operations !== undefined) {
    const ops = readJson(join(input.siteDir, site.operations), OperationsSchema);
    const sectionSteps = new Map<string, readonly TimedStep[]>();
    for (const s of ops.sections) {
      if (s.video !== undefined) {
        const video = join(input.videoDir, `${s.video}.webm`);
        if (!existsSync(video)) throw new Error(`操作の章の節 ${s.id} の動画がありません: ${video}`);
        copyInto(outDir, `videos/${s.video}.webm`, video, written);
        if (s.steps !== undefined) sectionSteps.set(s.id, timed(s.steps, s.video, `操作の章の節 ${s.id}`));
      }
      if (s.still !== undefined) {
        copyStill(s.still.file, `操作の章の節 ${s.id}`);
      }
    }
    values['operations-downloads'] = renderDownloads(
      copyDownloads(ops.downloads, 'operations', '操作の章').map((d) => ({ label: d.label, href: d.rel })),
    );
    values['operations'] = renderOperations(ops, sectionSteps, site.recordingPage);
  }

  site.pages.forEach((p, i) => {
    const source = readFileSync(join(input.siteDir, p.source), 'utf8');
    for (const file of pageStills(source)) copyStill(file, `ページ ${p.source}`);
    const prev = site.pages[i - 1];
    const next = site.pages[i + 1];
    const html = renderLayout({
      siteTitle: site.title,
      pageTitle: p.title,
      path: p.file,
      nav,
      current: p.file,
      body: fillPlaceholders(source, values, p.source),
      prev: prev === undefined ? null : { file: prev.file, label: prev.nav },
      next: next === undefined ? null : { file: next.file, label: next.nav },
      stamp: input.stamp,
    });
    writeInto(outDir, p.file, html, written);
    pages.set(p.file, html);
  });

  const listPage = site.sampleListPage;
  for (const { dir } of ready) {
    if (dir === null) continue;
    const page = readJson(join(input.samplesDir, dir, 'page.json'), SamplePageSchema);
    const path = `samples/${dir}.html`;
    const video = join(input.videoDir, `${page.video}.webm`);
    if (!existsSync(video)) throw new Error(`見本 ${dir} の動画がありません: ${video}`);
    copyInto(outDir, `videos/${page.video}.webm`, video, written);
    const steps = timed(page.steps, page.video, `見本 ${dir}`);
    const downloads = copyDownloads(page.downloads, dir, `見本 ${dir} `).map((d) => ({ label: d.label, href: relativeHref(path, d.rel) }));
    const html = renderLayout({
      siteTitle: site.title,
      pageTitle: page.title,
      path,
      nav,
      current: listPage,
      body: renderSampleBody(page, steps, downloads, relativeHref(path, site.recordingPage), relativeHref(path, site.tryPage)),
      prev: { file: listPage, label: '見本の一覧' },
      next: null,
      stamp: input.stamp,
    });
    writeInto(outDir, path, html, written);
    pages.set(path, html);
    externalLinks.set(path, page.sources.flatMap((s) => (s.url === undefined ? [] : [s.url])));
  }

  return {
    files: written,
    pages,
    samples: { ready: numbered.filter((it) => it.dir !== null).length, total: numbered.length },
    externalLinks,
    steps: { total: stepTotal, handTimed },
  };
}
