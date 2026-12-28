// マニュアルのサイトの組み立て（`npm run manual:site`）の部品を固定する。
//
// 動画とその記録（`manual/dist/videos`）・静止画（`manual/dist/stills`）と見本のファイル（`manual/out`）は追跡して
// いないので、ここでは読まない。組み立ては一時フォルダの材料で確かめ、最後の 1 本だけ、追跡しているページの元
// （`manual/site` と `manual/samples/*/page.json`）を本物の文言の目録と突き合わせる（アプリ側で画面の名前を
// 変えたら、ここが赤になる）。手順が指す操作の名前が本物の動画の記録にあるかは、ここでは見ない
// （`npm run manual:site` が本物の記録で見る）。

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type { CatalogEntry } from '../../../scripts/ui-text-catalog';
import { buildSite, findSampleDir, OperationsSchema, pageStills, screenNamesIn, type BuildInput } from './build';
import { checkLinks, extractCssUrls, extractRefs, forbiddenRef, resolveExact, startServer } from './links';
import { buildNameIndex, checkScreenNames, isKnownScreenName, loadRepoCatalog, visibleText } from './names';
import { FONT_SWITCH, fillPlaceholders, markScreenNames, parseClock, relativeHref, renderLayout } from './render';

vi.mock('node:fs', async (importActual) => {
  const fs = await importActual<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync), rmSync: vi.fn(fs.rmSync) };
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const STAMP = { commit: 'abc1234', dirty: false, builtAt: '2026-12-10' } as const;

const temps: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'gimoza-manual-site-'));
  temps.push(d);
  return d;
}
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function put(root: string, rel: string, text: string): void {
  const p = join(root, ...rel.split('/'));
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
}

/** ページの元の手順（`label` と `nth` で動画の記録の操作を指すか、`at` に時刻を書く）。 */
type SourceStep = { label: string; nth?: number | undefined; text: string } | { at: string; text: string };

/** 手順が指す名前と回数を満たす、仮の動画の記録（時刻は手順の順に進む）。 */
function logFor(steps: readonly SourceStep[]): string {
  const operations: { seconds: number; op: string; label: string }[] = [];
  let seconds = 0;
  for (const step of steps) {
    if ('at' in step) {
      seconds = parseClock(step.at);
      continue;
    }
    const have = operations.filter((o) => o.label === step.label).length;
    for (let n = have; n < (step.nth ?? 1); n += 1) operations.push({ seconds, op: 'click', label: step.label });
  }
  return JSON.stringify({ operations });
}

function entry(partial: Partial<CatalogEntry> & Pick<CatalogEntry, 'kind'>): CatalogEntry {
  return {
    id: 'x', file: 'src/ui/x.ts', layer: 'ui', table: 'X', exported: true, key: null, line: 1,
    evaluation: 'literal', text: null, pattern: null, params: [], samples: [], fragments: [], refs: [],
    testRefs: [], tableUsedWhole: false, screens: [], sameTextGroup: null, ...partial,
  };
}

describe('ページの外枠', () => {
  it('相対リンクは深さだけ ../ を付ける', () => {
    expect(relativeHref('index.html', 'style.css')).toBe('style.css');
    expect(relativeHref('samples/a.html', 'style.css')).toBe('../style.css');
  });

  it('画面の名前の印は文字の部分にだけ付き、タグの中は触らない', () => {
    expect(markScreenNames('<a title="［保存］">［保存］を押す</a>')).toBe(
      '<a title="［保存］"><span class="ui-name">［保存］</span>を押す</a>',
    );
  });

  it('ヘッダのフォントの切り替えは隠して書き、スクリプトを描画の前に読む', () => {
    const html = renderLayout({
      siteTitle: '手引き', pageTitle: '手引き', path: 'samples/a.html', nav: [], current: null, body: '',
      prev: null, next: null, stamp: STAMP,
    });
    expect(html).toContain(FONT_SWITCH);
    expect(FONT_SWITCH).toMatch(/class="font-switch[^"]*"[^>]*hidden>/);
    expect(FONT_SWITCH).toContain('data-font="asteain" aria-pressed="true"');
    expect(FONT_SWITCH).toContain('data-font="device"');
    // サイトの文なので、画面の名前の印で囲まない
    expect(screenNamesIn([visibleText(FONT_SWITCH)])).toEqual([]);
    expect(html).toContain('<script src="../site.js"></script>');
  });

  it('知らない差し込みの名前は例外', () => {
    expect(fillPlaceholders('{{a}}と{{ b }}', { a: '1', b: '2' }, 'p')).toBe('1と2');
    expect(() => fillPlaceholders('{{c}}', {}, 'p.html')).toThrow('p.html');
  });

  it('動画の時刻は m:ss', () => {
    expect(parseClock('1:05')).toBe(65);
    expect(() => parseClock('65')).toThrow();
    expect(() => parseClock('0:75')).toThrow();
  });
});

describe('画面の名前の突き合わせ', () => {
  const index = buildNameIndex({
    entries: [
      entry({ kind: 'text', text: '✂ 分割' }),
      entry({ kind: 'text', text: '分割' }),
      entry({
        kind: 'function',
        evaluation: 'markers',
        text: '〔年〕に錨を作成して保存',
        pattern: [{ param: 0, label: '年' }, 'に錨を作成して保存'],
        samples: ['1200年に錨を作成して保存'],
      }),
      // 決まった文字の無い型は何にでも当たるので使わない
      entry({ kind: 'function', evaluation: 'markers', text: '「〔名前〕」', pattern: ['「', { param: 0, label: '名前' }, '」'] }),
    ],
  });

  it('まるごと一致だけを認める（部分の一致は認めない）', () => {
    expect(isKnownScreenName('分割', index)).toBe(true);
    expect(isKnownScreenName('✂  分割', index)).toBe(true);
    expect(isKnownScreenName('割', index)).toBe(false);
    expect(isKnownScreenName('分割する', index)).toBe(false);
    expect(isKnownScreenName('', index)).toBe(false);
  });

  it('埋め込みのある文は型で当てる。札だけの型は使わない', () => {
    expect(isKnownScreenName('1500年に錨を作成して保存', index)).toBe(true);
    expect(isKnownScreenName('1500年に錨を作成して保存する', index)).toBe(false);
    expect(isKnownScreenName('「なんでも」', index)).toBe(false);
    // 〔年〕の札には年だけを当てる。何でも当てると、別の文の古い言い方が通ってしまう
    expect(isKnownScreenName('紀元前667年に錨を作成して保存', index)).toBe(true);
    expect(isKnownScreenName('1500年3月2日に錨を作成して保存', index)).toBe(true);
    expect(isKnownScreenName('最上位に錨を作成して保存', index)).toBe(false);
  });

  it('全部のページから表に無い名前を拾う（スクリプトの中は見ない）', () => {
    const pages = new Map([
      ['a.html', '<p>［分割］と<span class="ui-name">［切る］</span></p><script>"［無視］"</script>'],
      ['b.html', '<p>［分割］&amp;［✂ 分割］</p>'],
    ]);
    const r = checkScreenNames(pages, index);
    expect(r.unknown).toEqual([{ page: 'a.html', name: '切る' }]);
    expect(r.used.get('分割')).toEqual(['a.html', 'b.html']);
    expect(visibleText('<p>A&amp;B&#12354;</p>')).toBe('A&Bあ');
  });

  it('見本の文の中の名前を出た順に重なりなく並べる', () => {
    expect(screenNamesIn(['［保存］を押す', '［名前］と［保存］'])).toEqual(['保存', '名前']);
  });
});

describe('リンクの確かめ', () => {
  it('外へのリンクと根からのリンクは、それだけで失敗', () => {
    expect(forbiddenRef('https://example.com/')).not.toBeNull();
    expect(forbiddenRef('//example.com/a.css')).not.toBeNull();
    expect(forbiddenRef('/time-map-app-4/a.html')).not.toBeNull();
    expect(forbiddenRef('mailto:a@b')).not.toBeNull();
    expect(forbiddenRef('')).not.toBeNull();
    expect(forbiddenRef('../a.html#x')).toBeNull();
  });

  it('リンクの属性を拾い、スクリプトの中身は拾わない', () => {
    const refs = extractRefs('<a href="a.html">x</a><video src=\'v.webm\'></video><script src="s.js">"<a href=\'no.html\'>"</script>');
    expect(refs.map((r) => r.value)).toEqual(['a.html', 'v.webm', 's.js']);
  });

  it('スタイルシートの url() を拾い、注釈の中と local() は拾わない', () => {
    const css = '/* url("old.woff") */ @font-face { src: url("a.woff"), local("X"); } b { background: url(img/b.png) } c { x: url( \'c.svg\' ) }';
    expect(extractCssUrls(css).map((r) => r.value)).toEqual(['a.woff', 'img/b.png', 'c.svg']);
  });

  it('スタイルシートの url() は、スタイルシートの置き場から辿る。無い行き先と、どこからも指さないフォントを挙げる', async () => {
    const root = tempDir();
    put(root, 'index.html', '<link rel="stylesheet" href="css/s.css"><a href="sub/p.html">p</a>');
    put(root, 'sub/p.html', '<link rel="stylesheet" href="../css/s.css">');
    put(root, 'css/s.css', '@font-face { src: url("../font/a.woff"); } b { background: url(missing.png); }');
    put(root, 'font/a.woff', 'f');
    put(root, 'font/unused.woff', 'u');
    const server = await startServer(root);
    try {
      const r = await checkLinks(root, server.origin);
      expect(r.stylesheets).toEqual(['css/s.css']);
      expect([...r.pages].sort()).toEqual(['index.html', 'sub/p.html']);
      expect(r.problems.map((p) => `${p.page} ${p.ref} ${p.problem}`).sort()).toEqual(
        ['- font/unused.woff どのページからも辿れない', 'css/s.css missing.png 404 で返った'].sort(),
      );
    } finally {
      await server.close();
    }
  });

  it('大文字と小文字を区別してファイルを探す', () => {
    const root = tempDir();
    put(root, 'dir/Page.html', 'x');
    expect(resolveExact(root, 'dir/Page.html')).not.toBeNull();
    expect(resolveExact(root, 'dir/page.html')).toBeNull();
    expect(resolveExact(root, 'dir/../dir/Page.html')).toBeNull();
  });

  it('/time-map-app-4/ の下だけを配る', async () => {
    const root = tempDir();
    put(root, 'index.html', 'x');
    const server = await startServer(root);
    try {
      expect((await fetch(`${server.origin}/time-map-app-4/index.html`)).status).toBe(200);
      expect((await fetch(`${server.origin}/time-map-app-4/`)).status).toBe(200);
      expect((await fetch(`${server.origin}/index.html`)).status).toBe(404);
      expect((await fetch(`${server.origin}/time-map-app-4/INDEX.html`)).status).toBe(404);
      // 範囲の要求（動画の途中へ移るのに要る）
      const part = await fetch(`${server.origin}/time-map-app-4/index.html`, { headers: { range: 'bytes=0-0' } });
      expect(part.status).toBe(206);
      expect(part.headers.get('content-range')).toBe('bytes 0-0/1');
      expect(await part.text()).toBe('x');
      expect((await fetch(`${server.origin}/time-map-app-4/index.html`, { headers: { range: 'bytes=5-' } })).status).toBe(416);
    } finally {
      await server.close();
    }
  });

  it('壊れたリンク・無い行き先・フォルダへのリンク・辿れないファイルを全部挙げる', async () => {
    const root = tempDir();
    put(root, 'index.html', '<a href="b/c.html#here">c</a><a href="missing.html">m</a><a href="https://x.example/">x</a><a href="b/">d</a><a href="#top">t</a>');
    put(root, 'b/c.html', '<h2 id="there">c</h2><a href="../index.html">back</a><img src="../Pic.png"><a href="https://ok.example/">o</a><img src="https://ok.example/">');
    put(root, 'pic.png', 'p');
    put(root, 'orphan.css', 'o');
    const server = await startServer(root);
    try {
      // 外へのリンクは、名指ししたページの、名指しした URL の `href` だけを通す（別のページの同じ URL・`src` は通さない）
      const r = await checkLinks(root, server.origin, new Map([['b/c.html', ['https://ok.example/', 'https://x.example/']]]));
      expect(r.external).toBe(1);
      const got = r.problems.map((p) => `${p.page} ${p.ref}`).sort();
      expect(got).toEqual(
        [
          'index.html missing.html',
          'index.html https://x.example/',
          'b/c.html https://ok.example/',
          'index.html b/',
          'index.html #top',
          'index.html b/c.html#here',
          'b/c.html ../Pic.png',
          '- pic.png',
          '- orphan.css',
        ].sort(),
      );
    } finally {
      await server.close();
    }
  });
});

describe('組み立て', () => {
  function fixture(): BuildInput {
    const root = tempDir();
    put(root, 'site/site.json', JSON.stringify({
      title: '手引き',
      pages: [
        { file: 'index.html', nav: '表紙', title: '手引き', source: 'pages/index.html' },
        { file: 'list.html', nav: '一覧', title: '一覧', source: 'pages/list.html' },
        { file: 'rec.html', nav: '録画', title: '録画', source: 'pages/rec.html' },
      ],
      sampleListPage: 'list.html',
      recordingPage: 'rec.html',
      tryPage: 'rec.html#try',
      assets: ['style.css', 'site.js'],
    }));
    put(root, 'site/samples.json', JSON.stringify({
      groups: [{ heading: '第 1 波', items: [
        { id: '01', title: 'ある見本', ops: '分割' },
        { id: '02', title: '次の見本', ops: '結合' },
      ] }],
    }));
    put(root, 'site/pages/index.html', '<p>版 {{commit}}・{{sample-ready}} / {{sample-count}}</p><a href="list.html">一覧</a>');
    put(root, 'site/pages/list.html', '{{samples}}');
    put(root, 'site/pages/rec.html', '<p id="try">録画</p>');
    put(root, 'site/style.css', 'body{}');
    put(root, 'site/site.js', '');
    put(root, 'samples/01-some/page.json', JSON.stringify({
      title: 'ある見本', years: '1993', summary: ['起きたこと'], start: ['始まり'], video: 'v01',
      steps: [{ label: '分割を押す', text: '［分割］を押す' }],
      downloads: [{ label: '始まりのファイル', file: '01-some.gimoza' }],
      sources: [{ text: '出典', url: 'https://example.org/' }],
    }));
    put(root, 'samples/01-some/sample.json', '{}');
    put(root, 'videos/v01.webm', 'v');
    put(root, 'videos/v01.json', JSON.stringify({ video: 'v01.webm', seconds: 9.9, operations: [
      { seconds: 0.5, op: 'mark', label: '始まりの姿' },
      { seconds: 2.1, op: 'scroll' },
      { seconds: 3.9, op: 'click', label: '分割を押す' },
      { seconds: 6.2, op: 'click', label: '年を進める' },
      { seconds: 8.4, op: 'click', label: '年を進める' },
    ] }));
    put(root, 'out/01-some.gimoza', 'g');
    return {
      siteDir: join(root, 'site'),
      samplesDir: join(root, 'samples'),
      videoDir: join(root, 'videos'),
      stillDir: join(root, 'stills'),
      sampleFilesDir: join(root, 'out'),
      outDir: join(root, 'dist', 'site'),
      stamp: STAMP,
    };
  }

  /** 操作の章を足した組み立ての材料（動画の節と、動画を録れない静止画の節）。 */
  function withOperations(): BuildInput {
    const input = fixture();
    const site = JSON.parse(readFileSync(join(input.siteDir, 'site.json'), 'utf8')) as Record<string, unknown>;
    put(input.siteDir, 'site.json', JSON.stringify({
      ...site,
      pages: [...(site['pages'] as unknown[]), { file: 'ops.html', nav: '操作', title: '操作', source: 'pages/ops.html' }],
      operations: 'ops.json',
    }));
    put(input.siteDir, 'pages/ops.html', '<p class="lead">操作</p>\n{{operations-downloads}}\n{{operations}}');
    put(input.siteDir, 'ops.json', JSON.stringify({ sections: [
      { id: 'draw', title: '描く', lead: ['面を描きます'], video: 'op-draw', steps: [{ at: '0:05', text: '［保存］を押す' }] },
      { id: 'image', title: '差し替え', lead: ['画像を選びます'], noVideo: 'OS の窓は録れません', still: { file: 'op-image.png', caption: '設定の画面' } },
    ], downloads: [{ label: '練習用のファイル', file: 'practice.gimoza' }] }));
    put(input.sampleFilesDir, 'practice.gimoza', 'g');
    put(input.videoDir, 'op-draw.webm', 'v');
    put(input.stillDir, 'op-image.png', 'p');
    return input;
  }

  describe('B390: サイトの差し替え', () => {
    type Phase = 'backup' | 'install' | 'restore';
    const rename = vi.mocked(renameSync);
    const actualRename = rename.getMockImplementation()!;
    /** Vitest 2.1 の withImplementation は同期の例外で元に戻らない。入れ子でも直前の実装を戻す。 */
    function withFsMock<F extends (...args: never[]) => unknown, R>(
      mock: MockInstance<F>, implementation: Parameters<MockInstance<F>['mockImplementation']>[0], run: () => R,
    ): R {
      const previous = mock.getMockImplementation();
      if (previous === undefined) throw new Error('元のファイル操作がありません');
      mock.mockImplementation(implementation);
      try {
        return run();
      } finally {
        mock.mockImplementation(previous);
      }
    }

    /**
     * 本物の差し替え。負荷の高い Windows では、作成したばかりのフォルダのリネームが一時的に失敗することがある。ここで
     * 待ってやり直し、製品の再試行回数に、テストで注入していないエラーが混ざらないようにする。
     */
    const renameForReal: typeof actualRename = (from, to) => {
      for (let tries = 0; ; tries += 1) {
        try {
          actualRename(from, to);
          return;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (tries === 40 || (code !== 'EPERM' && code !== 'EBUSY')) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
        }
      }
    };

    function inject(input: BuildInput, fail: (phase: Phase, calls: number) => Error | undefined) {
      const calls = { backup: 0, install: 0, restore: 0 };
      const attempt = (from: Parameters<typeof renameSync>[0], to: Parameters<typeof renameSync>[1]): void => {
        const phase = from === input.outDir ? 'backup' : String(from).endsWith('.old') ? 'restore' : 'install';
        const error = fail(phase, ++calls[phase]);
        if (error !== undefined) throw error;
        renameForReal(from, to);
      };
      return { calls, run: () => withFsMock(rename, attempt, () => buildSite(input)) };
    }
    const errno = (code: string) => Object.assign(new Error(code), { code });

    it.each(['first-install', 'backup', 'install'] as const)('%s: 一時的な拒否のあとで入れ替える', (phase) => {
      const input = fixture();
      if (phase !== 'first-install') put(input.outDir, 'old.bin', '前のサイト');
      const expectedPhase = phase === 'first-install' ? 'install' : phase;
      const { calls, run } = inject(input, (step, n) => step === expectedPhase && n === 1 ? errno('EPERM') : undefined);
      run();
      expect(calls[expectedPhase]).toBe(2);
      expect(existsSync(join(input.outDir, 'index.html'))).toBe(true);
      expect(readdirSync(dirname(input.outDir))).toEqual(['site']);
    });

    it.each([false, true])('差し替えが失敗したら前のデータを失わない（復元も失敗: %s）', (restoreFails) => {
      const input = fixture();
      const original = Buffer.from([0, 255, 1, 128]);
      put(input.outDir, 'sub/old.bin', '');
      writeFileSync(join(input.outDir, 'sub/old.bin'), original);
      const installError = errno('EPERM');
      const restoreError = errno('EBUSY');
      const { calls, run } = inject(input, (phase) =>
        phase === 'install' ? installError : phase === 'restore' && restoreFails ? restoreError : undefined);
      let thrown: unknown;
      try { run(); } catch (error) { thrown = error; }
      expect(rename.getMockImplementation()).toBe(actualRename);
      expect(calls).toEqual({ backup: 1, install: 3, restore: restoreFails ? 3 : 1 });
      const parent = dirname(input.outDir);
      if (restoreFails) {
        expect(thrown).toBeInstanceOf(AggregateError);
        expect(thrown).toMatchObject({ cause: installError, errors: [installError, restoreError] });
        const [backup] = readdirSync(parent);
        expect(backup).toMatch(/^site\.building-.*\.old$/);
        expect((thrown as Error).message).toContain(join(parent, backup!));
        expect(readFileSync(join(parent, backup!, 'sub/old.bin'))).toEqual(original);
      } else {
        expect(thrown).toBe(installError);
        expect(readdirSync(parent)).toEqual(['site']);
        expect(readFileSync(join(input.outDir, 'sub/old.bin'))).toEqual(original);
      }
    });

    it('復元と一時フォルダの掃除が両方失敗しても退避先と元の失敗を知らせる', () => {
      const input = fixture();
      put(input.outDir, 'old.bin', '前のサイト');
      const installError = errno('EPERM');
      const restoreError = errno('EBUSY');
      const cleanupError = errno('EPERM');
      const { run } = inject(input, (phase) =>
        phase === 'install' ? installError : phase === 'restore' ? restoreError : undefined);
      const remove = vi.mocked(rmSync);
      const actualRemove = remove.getMockImplementation()!;
      let thrown: unknown;
      try {
        withFsMock(remove, (path, options) => {
          if (String(path).startsWith(`${input.outDir}.building-`)) throw cleanupError;
          actualRemove(path, options);
        }, run);
      } catch (error) { thrown = error; }
      expect(remove.getMockImplementation()).toBe(actualRemove);
      expect(rename.getMockImplementation()).toBe(actualRename);
      const parent = dirname(input.outDir);
      const backup = readdirSync(parent).find((name) => name.endsWith('.old'))!;
      expect(readFileSync(join(parent, backup, 'old.bin'), 'utf8')).toBe('前のサイト');
      expect(thrown).toBeInstanceOf(AggregateError);
      expect((thrown as Error).message).toContain(join(parent, backup));
      expect(thrown).toMatchObject({
        cause: { cause: installError, errors: [installError, restoreError] },
        errors: [expect.any(AggregateError), cleanupError],
      });
    });

    it('別の理由で拒否されたら、やり直さず前のサイトを保つ', () => {
      const input = fixture();
      put(input.outDir, 'old.bin', '前のサイト');
      const unrelated = errno('EXDEV');
      const { calls, run } = inject(input, (phase) => phase === 'backup' ? unrelated : undefined);
      expect(run).toThrow(unrelated);
      expect(calls).toEqual({ backup: 1, install: 0, restore: 0 });
      expect(readFileSync(join(input.outDir, 'old.bin'), 'utf8')).toBe('前のサイト');
      expect(readdirSync(dirname(input.outDir))).toEqual(['site']);
    });
  });

  it('操作の章は節ごとに動画か静止画を写し、時刻のボタンを節の中に置き、リンクが全部通る', async () => {
    const input = withOperations();
    const r = buildSite(input);
    expect(r.files).toContain('videos/op-draw.webm');
    expect(r.files).toContain('stills/op-image.png');
    const ops = r.pages.get('ops.html') ?? '';
    expect(ops).toContain('<a href="#draw">描く</a>');
    expect(ops).toMatch(/<section id="draw">[\s\S]*src="videos\/op-draw\.webm"[\s\S]*data-seek="5"[\s\S]*<\/section>/);
    expect(ops).toMatch(/<section id="image">[\s\S]*OS の窓は録れません[\s\S]*src="stills\/op-image\.png"[\s\S]*<\/section>/);
    expect(ops).toContain('href="rec.html"');
    // 練習用のファイルを、見本のファイルと同じ置き場から写して、ダウンロードのリンクを出す
    expect(r.files).toContain('files/operations/practice.gimoza');
    expect(ops).toContain('<a href="files/operations/practice.gimoza" download>練習用のファイル</a>');
    // 時刻を手で書いた手順（at）は、どこに何件あるかを返す
    expect(r.steps).toEqual({ total: 2, handTimed: new Map([['操作の章の節 draw', 1]]) });
    const server = await startServer(input.outDir);
    try {
      expect((await checkLinks(input.outDir, server.origin, r.externalLinks)).problems).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it('操作の章の動画や静止画が無ければ失敗し、動画と手順の書き方の食い違いを断る', () => {
    const input = withOperations();
    rmSync(join(input.videoDir, 'op-draw.webm'));
    expect(() => buildSite(input)).toThrow('動画がありません');
    const input2 = withOperations();
    rmSync(join(input2.stillDir, 'op-image.png'));
    expect(() => buildSite(input2)).toThrow('静止画がありません');
    const input4 = withOperations();
    rmSync(join(input4.sampleFilesDir, 'practice.gimoza'));
    expect(() => buildSite(input4)).toThrow('操作の章のファイルがありません');
    const input3 = withOperations();
    put(input3.siteDir, 'ops.json', JSON.stringify({ sections: [
      { id: 'x', title: 'x', lead: ['x'], noVideo: '録れない', steps: [{ at: '0:01', text: 'x' }] },
    ] }));
    expect(() => buildSite(input3)).toThrow('steps は動画のある節にだけ');
  });

  it('ページの元が名指しする静止画を写し、無ければ失敗する', async () => {
    const input = fixture();
    put(input.siteDir, 'pages/rec.html', '<p id="try">録画</p><img src="stills/page-a.png" alt="図">');
    expect(() => buildSite(input)).toThrow('ページ pages/rec.html の静止画がありません');
    put(input.stillDir, 'page-a.png', 'p');
    const r = buildSite(input);
    expect(r.files).toContain('stills/page-a.png');
    const server = await startServer(input.outDir);
    try {
      expect((await checkLinks(input.outDir, server.origin, r.externalLinks)).problems).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it('できている見本はリンク、無い見本は準備中。動画とファイルを写し、リンクが全部通る', async () => {
    const input = fixture();
    const r = buildSite(input);
    expect(r.samples).toEqual({ ready: 1, total: 2 });
    expect([...r.files].sort()).toEqual(
      ['.nojekyll', 'style.css', 'site.js', 'index.html', 'list.html', 'rec.html', 'samples/01-some.html', 'videos/v01.webm', 'files/01-some/01-some.gimoza'].sort(),
    );
    const list = r.pages.get('list.html') ?? '';
    expect(list).toContain('href="samples/01-some.html"');
    expect(list).toMatch(/次の見本<\/span> <span class="badge">準備中<\/span>/);
    const sample = r.pages.get('samples/01-some.html') ?? '';
    expect(sample).toContain('src="../videos/v01.webm"');
    expect(sample).toContain('href="../files/01-some/01-some.gimoza" download');
    // 手順の時刻は、操作ログで同じ名前の操作の時刻（3.9 秒）の秒を切り捨てたもの。ログはサイトへ
    // コピーしない
    expect(sample).toContain('<button type="button" class="seek" data-seek="3">0:03</button>');
    expect(r.steps).toEqual({ total: 1, handTimed: new Map() });
    expect(sample).toContain('href="../rec.html"');
    // 「開始時の状態」に、自分で試すときの合わせ方へのリンクを出す
    expect(sample).toMatch(/<h2>開始時の状態<\/h2>[\s\S]*href="\.\.\/rec\.html#try"[\s\S]*<h2>動画<\/h2>/);
    // 出典の URL は外へのリンクにし、置いたページと一緒に返す
    expect(sample).toContain('<a class="url" href="https://example.org/" rel="external noopener">https://example.org/</a>');
    expect(r.externalLinks).toEqual(new Map([['samples/01-some.html', ['https://example.org/']]]));
    expect(sample).toContain('abc1234');
    expect(r.pages.get('index.html')).toContain('版 abc1234・1 / 2');
    const server = await startServer(input.outDir);
    try {
      const links = await checkLinks(input.outDir, server.origin, r.externalLinks);
      expect(links.problems).toEqual([]);
      expect(links.external).toBe(1);
      // 名指しが無ければ、出典のリンクも外へのリンクとして失敗する
      expect((await checkLinks(input.outDir, server.origin)).problems.map((p) => `${p.page} ${p.ref}`)).toEqual([
        'samples/01-some.html https://example.org/',
      ]);
    } finally {
      await server.close();
    }
  });

  it('出典の URL は https:// で始まるものだけを受ける', () => {
    for (const url of ['http://example.org/', 'javascript:alert(1)', 'example.org', 'https://example.org/a b']) {
      const input = fixture();
      const path = join(input.samplesDir, '01-some', 'page.json');
      const page = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
      writeFileSync(path, JSON.stringify({ ...page, sources: [{ text: '出典', url }] }));
      expect(() => buildSite(input), url).toThrow('https:// で始まる URL');
    }
  });

  /** 見本 01 の手順を差し替えて組み立てる。 */
  function buildWithSteps(steps: readonly SourceStep[], prepare?: (input: BuildInput) => void): string {
    const input = fixture();
    const path = join(input.samplesDir, '01-some', 'page.json');
    const page = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...page, steps }));
    prepare?.(input);
    return buildSite(input).pages.get('samples/01-some.html') ?? '';
  }

  it('同じ名前の操作が 2 回以上あれば何回目かで指し、名前の無い操作は時刻を手で書ける', () => {
    const sample = buildWithSteps([
      { label: '始まりの姿', text: '始まり' },
      { at: '0:02', text: '欄を下へ送る' },
      { label: '年を進める', nth: 1, text: '進める' },
      { label: '年を進める', nth: 2, text: 'もう一度進める' },
    ]);
    expect([...sample.matchAll(/data-seek="(\d+)"/g)].map((m) => m[1])).toEqual(['0', '2', '6', '8']);
  });

  it('手順が指す操作が動画の記録から決まらなければ、合わせずに失敗する', () => {
    expect(() => buildWithSteps([{ label: '無い名前', text: 'x' }])).toThrow('「無い名前」という名前の操作がありません');
    expect(() => buildWithSteps([{ label: '年を進める', text: 'x' }])).toThrow('何回目かを nth に書きます');
    expect(() => buildWithSteps([{ label: '年を進める', nth: 3, text: 'x' }])).toThrow('2 回しかありません');
    expect(() => buildWithSteps([{ label: '年を進める', nth: 2, text: 'x' }, { label: '分割を押す', text: 'y' }])).toThrow('より前です');
    expect(() => buildWithSteps([{ label: '分割を押す', text: 'x' }], (input) => rmSync(join(input.videoDir, 'v01.json')))).toThrow(
      '動画の記録がありません',
    );
    // 名前と時刻の両方を書いた手順は受けない（どちらで決めるかが分からない）
    expect(() => buildWithSteps([{ label: '分割を押す', at: '0:03', text: 'x' } as SourceStep])).toThrow('形が違います');
    // 時刻を手で書いた手順だけなら、記録は読まない
    expect(
      buildWithSteps([{ at: '0:07', text: 'x' }], (input) => rmSync(join(input.videoDir, 'v01.json'))),
    ).toContain('data-seek="7"');
  });

  it('見本の動画やファイルが無ければ失敗する', () => {
    const input = fixture();
    rmSync(join(input.videoDir, 'v01.webm'));
    expect(() => buildSite(input)).toThrow('動画がありません');
    const input2 = fixture();
    rmSync(join(input2.sampleFilesDir, '01-some.gimoza'));
    expect(() => buildSite(input2)).toThrow('ファイルがありません');
  });

  it('入力が欠けて止まったときは前のサイトがそのまま残り、通ったときだけ中身を入れ替える', () => {
    const input = withOperations();
    buildSite(input);
    const dist = dirname(input.outDir);
    // 前のサイトにだけある物（次に通った組み立てでは無くなる）
    put(input.outDir, 'stale.html', '前のサイト');
    const before = readFileSync(join(input.outDir, 'index.html'), 'utf8');
    const broken: [string, string, string][] = [
      [join(input.videoDir, 'v01.webm'), '動画がありません', 'v'],
      [join(input.videoDir, 'v01.json'), '動画の記録がありません', readFileSync(join(input.videoDir, 'v01.json'), 'utf8')],
      [join(input.stillDir, 'op-image.png'), '静止画がありません', 'p'],
      [join(input.sampleFilesDir, '01-some.gimoza'), 'ファイルがありません', 'g'],
    ];
    for (const [path, message, content] of broken) {
      rmSync(path);
      expect(() => buildSite(input), path).toThrow(message);
      expect(readFileSync(join(input.outDir, 'index.html'), 'utf8'), path).toBe(before);
      expect(readFileSync(join(input.outDir, 'stale.html'), 'utf8'), path).toBe('前のサイト');
      expect(existsSync(join(input.outDir, 'videos', 'v01.webm')), path).toBe(true);
      expect(existsSync(join(input.outDir, 'stills', 'op-image.png')), path).toBe(true);
      // 作りかけの一時のフォルダを残さない
      expect(readdirSync(dist), path).toEqual(['site']);
      writeFileSync(path, content);
    }
    // 入力を戻して組むと通り、前のサイトにだけあった物は無くなる
    const r = buildSite(input);
    expect(existsSync(join(input.outDir, 'stale.html'))).toBe(false);
    expect(readFileSync(join(input.outDir, 'index.html'), 'utf8')).toBe(r.pages.get('index.html'));
    expect(readdirSync(dist)).toEqual(['site']);
  });

  it('見本の置き場は番号か名前で引き、page.json の無い置き場は数えない', () => {
    const input = fixture();
    put(input.samplesDir, '02-other/sample.json', '{}');
    expect(findSampleDir(input.samplesDir, '01')).toBe('01-some');
    expect(findSampleDir(input.samplesDir, '02')).toBeNull();
    put(input.samplesDir, '01-dup/page.json', '{}');
    expect(() => findSampleDir(input.samplesDir, '01')).toThrow('2 つ以上');
  });
});

describe('追跡しているページの元', () => {
  it('全部のページの画面の名前が、アプリの文言の表にある', async () => {
    // 動画と見本のファイルは、page.json が指定する名前で空のものを置いてビルドする。操作ログは、手順が指す
    // 操作の名前と回数を満たす仮のものを置く
    const root = tempDir();
    const samplesDir = join(repoRoot, 'manual', 'samples');
    const videoDir = join(root, 'videos');
    const sampleFilesDir = join(root, 'out');
    const site = JSON.parse(readFileSync(join(repoRoot, 'manual', 'site', 'samples.json'), 'utf8')) as {
      groups: { items: { id: string }[] }[];
    };
    for (const id of site.groups.flatMap((g) => g.items.map((it) => it.id))) {
      const dir = findSampleDir(samplesDir, id);
      if (dir === null) continue;
      const page = JSON.parse(readFileSync(join(samplesDir, dir, 'page.json'), 'utf8')) as {
        video: string;
        steps: SourceStep[];
        downloads: { file: string }[];
      };
      put(videoDir, `${page.video}.webm`, '');
      put(videoDir, `${page.video}.json`, logFor(page.steps));
      for (const d of page.downloads) put(sampleFilesDir, d.file, '');
    }
    // 操作の章の節の動画（と仮の記録）と静止画も、operations.json が名指しする名前で置く
    const stillDir = join(root, 'stills');
    const ops = OperationsSchema.parse(JSON.parse(readFileSync(join(repoRoot, 'manual', 'site', 'operations.json'), 'utf8')));
    for (const s of ops.sections) {
      if (s.video !== undefined) {
        put(videoDir, `${s.video}.webm`, '');
        put(videoDir, `${s.video}.json`, logFor(s.steps ?? []));
      }
      if (s.still !== undefined) put(stillDir, s.still.file, '');
    }
    for (const d of ops.downloads) put(sampleFilesDir, d.file, '');
    // ページの元が名指しする静止画も置く
    const pagesDir = join(repoRoot, 'manual', 'site', 'pages');
    for (const name of readdirSync(pagesDir)) {
      for (const file of pageStills(readFileSync(join(pagesDir, name), 'utf8'))) put(stillDir, file, '');
    }
    const r = buildSite({
      siteDir: join(repoRoot, 'manual', 'site'),
      samplesDir,
      videoDir,
      stillDir,
      sampleFilesDir,
      outDir: join(root, 'site'),
      stamp: STAMP,
    });
    const catalog = await loadRepoCatalog(repoRoot);
    expect(catalog.loadErrors).toEqual([]);
    const names = checkScreenNames(r.pages, buildNameIndex(catalog));
    expect(names.unknown).toEqual([]);
    expect(names.used.size).toBeGreaterThan(0);
    const server = await startServer(join(root, 'site'));
    try {
      expect((await checkLinks(join(root, 'site'), server.origin, r.externalLinks)).problems).toEqual([]);
    } finally {
      await server.close();
    }
  }, 120_000);
});
