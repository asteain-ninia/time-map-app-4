// 右サイドバーの一覧と名前の編集を、実アプリの画面だけで確かめる。
//
// 「見えている」は `toBeVisible()` ではなく、矩形の交差で数える。`toBeVisible()` は、祖先のスクロール範囲の外に
// ある要素も真にする（教訓 5.62）。
//
// 実データの検査は `real-data-inc4.spec.ts`、Ctrl+P の中身は `help-tools.spec.ts`。

import { expect, test, type Page } from '@playwright/test';

import {
  commitOneFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  listedFeatureCount,
  loadSyntheticProject,
} from './helpers';
import { SYNTHETIC_LOAD_LIMIT_MS } from '../scripts/test-lesson-rules.mjs';

/** 現在の視点（ズームと平行移動）を 1 つの文字列で返す。 */
async function readCamera(page: Page): Promise<string> {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="map-input-layer"]');
    if (el === null) return '';
    return `${el.getAttribute('data-zoom') ?? ''}|${el.getAttribute('data-pan-x') ?? ''}|${
      el.getAttribute('data-pan-y') ?? ''
    }`;
  });
}

/**
 * 視点が安定する（同じ値が 2 回続く）まで待って、その値を返す。固定の待ち時間では、並列実行時だけ間に
 * 合わないことがある。
 */
async function settledCamera(page: Page): Promise<string> {
  let prev = await readCamera(page);
  for (let i = 0; i < 40; i += 1) {
    await page.waitForTimeout(100);
    const now = await readCamera(page);
    if (now === prev) return now;
    prev = now;
  }
  return prev;
}

async function withinLoadLimit(load: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `合成データの読み込みが ${String(SYNTHETIC_LOAD_LIMIT_MS)}ms を超えた。アプリが遅いと読む前に、まず合成データの形を疑う（開発ガイド §5.60）`,
        ),
      );
    }, SYNTHETIC_LOAD_LIMIT_MS);
  });
  try {
    await Promise.race([load(), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** 一覧の行のうち、DOM に載っている数（仮想スクロールなので件数とは違う）。 */
async function ledgerDomRows(page: Page): Promise<number> {
  return page.locator('[data-testid^="ledger-row-"]').count();
}

/** 一覧の行のうち、区画の矩形と交差して見えている数。 */
async function rowsInsidePanel(page: Page): Promise<number> {
  return page.evaluate(() => {
    const panel = document.querySelector('[data-testid="sidebar-panel-list"]');
    if (panel === null) return -1;
    const p = panel.getBoundingClientRect();
    let n = 0;
    for (const el of document.querySelectorAll('[data-testid^="ledger-row-"]')) {
      const r = el.getBoundingClientRect();
      const top = Math.max(r.top, p.top);
      const bottom = Math.min(r.bottom, p.bottom);
      if (bottom - top > 0 && r.width > 0) n += 1;
    }
    return n;
  });
}

test.describe('右パネルの 2 区画・台帳', () => {
  test('2 区画が同時に見える（タブを押さずに一覧と素性欄が両方読める）', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('sidebar-panel-list')).toBeVisible();
      await expect(page.getByTestId('sidebar-panel-properties')).toBeVisible();
      await expect(page.getByTestId('unified-list')).toBeVisible();
      await expect(page.getByTestId('property-panel')).toBeVisible();

      await commitOneFace(page);
      await expect(
        page.getByTestId('sidebar-panel-properties').getByTestId('basic-info'),
      ).toBeVisible();
      await expect(page.getByTestId('unified-list')).toBeVisible();

      await expect(page.getByTestId('sidebar-splitter')).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('どの窓の大きさでも、一覧の行が区画の中に見えている（起動直後 / 1280×800 / 800×600 / 1366×768）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 30);
      await expect(page.getByTestId('unified-list-count')).toHaveText('30件');
      expect(await rowsInsidePanel(page), '起動直後の窓で行が 1 行も区画に入っていない').toBeGreaterThan(0);

      for (const size of [
        { width: 1280, height: 800 },
        { width: 800, height: 600 },
        { width: 1366, height: 768 },
      ]) {
        await page.setViewportSize(size);
        await page.waitForTimeout(300);
        expect(
          await rowsInsidePanel(page),
          `${String(size.width)}×${String(size.height)} で行が 1 行も区画に入っていない`,
        ).toBeGreaterThan(0);
      }
    } finally {
      await app.close();
    }
  });

  test('器をいちばん低くしても、名前欄が保存列の下に潜らない', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 30);
      await enterEditMode(page);
      // 境界を下いっぱいまで下げて、下の区画をいちばん低くする。
      const splitter = page.getByTestId('sidebar-splitter');
      await splitter.focus();
      for (let i = 0; i < 40; i += 1) await splitter.press('ArrowDown');
      await page.waitForTimeout(200);

      await page.getByTestId('feature-list-item-syn-0000').click();
      const name = page.getByLabel('名前', { exact: true });
      await name.focus();
      await expect(name).toBeFocused();

      const overlap = await page.evaluate(() => {
        const input = document.querySelector('input[aria-label="名前"]');
        const bar = document.querySelector('[data-testid="property-save-bar"]');
        const body = document.querySelector(
          '[data-testid="sidebar-panel-properties"] .sidebar__panel-body',
        );
        if (input === null || bar === null || body === null) return null;
        const i = input.getBoundingClientRect();
        const b = bar.getBoundingClientRect();
        const v = body.getBoundingClientRect();
        return {
          covered: Math.max(0, Math.min(i.bottom, b.bottom) - Math.max(i.top, b.top)),
          // 枠の中に入っている高さと、入りうる高さ（枠が入力欄より低いこともある）。
          insideBody: Math.max(0, Math.min(i.bottom, v.bottom) - Math.max(i.top, v.top)),
          couldBeInside: Math.min(i.height, v.height),
        };
      });
      expect(overlap, '名前欄・保存列・器のどれかが見つからない').not.toBeNull();
      expect(overlap?.covered, '名前欄が保存列に覆われている').toBe(0);
      expect(
        overlap === null ? -1 : overlap.insideBody,
        '名前欄が素性欄の器の外にある',
      ).toBeGreaterThanOrEqual((overlap?.couldBeInside ?? 0) - 1);
    } finally {
      await app.close();
    }
  });

  // 選択によって区画の大きさが変わると、ダブルクリックの 2 回目が境界に当たり、インライン編集が
  // 開かない。
  test('K-3: 地物を選んでも、右パネルの 2 区画の矩形が動かない', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 30);
      const rects = async (): Promise<unknown> =>
        page.evaluate(() =>
          ['sidebar-panel-list', 'sidebar-panel-properties'].map((id) => {
            const el = document.querySelector(`[data-testid="${id}"]`);
            if (el === null) return null;
            const r = el.getBoundingClientRect();
            return {
              y: Math.round(r.y),
              h: Math.round(r.height),
              w: Math.round(r.width),
            };
          }),
        );
      const before = await rects();
      await page.getByTestId('feature-list-item-syn-0000').click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0000');
      await page.waitForTimeout(200);
      expect(await rects(), '地物を選んだら区画の矩形が動いた（K-3）').toEqual(before);
    } finally {
      await app.close();
    }
  });

  test('隠した地物を一覧から選んでも、地図には出る（「必ず描く」が引き受けた）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 10);
      const drawn = async (): Promise<number> =>
        page.evaluate(() => {
          const e2e = (window as unknown as { __E2E__?: { getDrawnFeatureCount: () => number } })
            .__E2E__;
          if (e2e === undefined) throw new Error('__E2E__ not ready');
          return e2e.getDrawnFeatureCount();
        });
      const all = await drawn();
      await page.getByTestId('ledger-eye-syn-0000').click();
      await expect.poll(async () => drawn()).toBe(all - 1);
      await expect(page.getByTestId('ledger-row-syn-0000')).toHaveAttribute(
        'data-hidden',
        'true',
      );
      await page.getByTestId('feature-list-item-syn-0000').click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0000');
      await expect.poll(async () => drawn()).toBe(all);
      await page.getByTestId('option-display-button').click();
      await expect(page.getByTestId('display-hidden-notice')).toBeVisible();
      await page.getByTestId('display-relax-individual').click();
      await expect(page.getByTestId('ledger-row-syn-0000')).toHaveAttribute(
        'data-hidden',
        'false',
      );
    } finally {
      await app.close();
    }
  });

  test('5,000 行の合成データでも、台帳の DOM の行は 20 個以下（仮想スクロール）', async () => {
    test.setTimeout(180_000);
    const { app, page } = await launchApp();
    try {
      // 合成データの構造を崩すと計算量が二乗になり、テスト全体のタイムアウトまで何も出ずに待つことになるので、
      // 読み込みに時間の上限を設ける（教訓 5.60）。
      await withinLoadLimit(async () => {
        await loadSyntheticProject(page, 5000);
        await expect(page.getByTestId('unified-list-count')).toHaveText('5000件', {
          timeout: SYNTHETIC_LOAD_LIMIT_MS,
        });
      });
      expect(await listedFeatureCount(page)).toBe(5000);

      const rows = await ledgerDomRows(page);
      expect(rows).toBeGreaterThan(0);
      expect(rows).toBeLessThanOrEqual(20);

      await page.getByTestId('ledger-scroller').evaluate((el) => {
        el.scrollTop = 28 * 2000;
      });
      await expect(page.getByTestId('ledger-row-syn-2000')).toHaveCount(1);
      expect(await ledgerDomRows(page)).toBeLessThanOrEqual(20);
      expect(await ledgerDomRows(page)).toBeGreaterThan(0);

      // 行の実際の高さが 28px からずれていると（28.8px など）、5,000 行で誤差が 4,000px 分累積し、最後の行に
      // 届かない。
      await page.getByTestId('ledger-scroller').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect(page.getByTestId('ledger-row-syn-4999')).toHaveCount(1);
      await expect.poll(() => page.evaluate(() => {
        const row = document.querySelector('[data-testid="ledger-row-syn-4999"]');
        const scroller = document.querySelector('[data-testid="ledger-scroller"]');
        if (row === null || scroller === null) return -1;
        const r = row.getBoundingClientRect();
        const s = scroller.getBoundingClientRect();
        return Math.max(0, Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top));
      }), { message: '5,000 行目が一覧の器と交差していない' }).toBeGreaterThan(0);
      await expect(page.getByTestId('feature-list-item-syn-4999')).toHaveText(/合成地物4999/);
      const rowHeight = await page
        .locator('[data-testid^="ledger-row-"]')
        .first()
        .evaluate((el) => el.getBoundingClientRect().height);
      expect(rowHeight).toBeCloseTo(28, 0);
    } finally {
      await app.close();
    }
  });

  test('行が [色][名前][種別][錨の本数][👁] を運ぶ', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 20);
      const id = 'syn-0000';
      await expect(page.getByTestId(`ledger-color-${id}`)).toBeVisible();
      await expect(page.getByTestId(`feature-list-item-${id}`)).toContainText('合成地物0000');
      await expect(page.getByTestId(`ledger-kind-${id}`)).toHaveText('合成の州');
      await expect(page.getByTestId(`ledger-anchors-${id}`)).toHaveText('1本');
      await expect(page.getByTestId(`ledger-eye-${id}`)).toBeVisible();

      // 隠しても行は残る。消えると、隠したことを一覧から取り消せない。
      await page.getByTestId(`ledger-eye-${id}`).click();
      await expect(page.getByTestId(`ledger-row-${id}`)).toHaveAttribute('data-hidden', 'true');
      await expect(page.getByTestId(`ledger-eye-${id}`)).toHaveText('🚫');
      await page.getByTestId(`ledger-eye-${id}`).click();
      await expect(page.getByTestId(`ledger-row-${id}`)).toHaveAttribute('data-hidden', 'false');
    } finally {
      await app.close();
    }
  });

  test('一覧のその場編集（ダブルクリックで改名）が保存の 1 本を通る', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 10);
      await enterEditMode(page);
      // 先頭の行を使う。仮想スクロールなので、見えていない行を指定すると、Playwright の自動スクロールと行の
      // 再生成が競合して不安定になる。
      const row = page.getByTestId('feature-list-item-syn-0000');
      await row.dblclick();
      const input = page.getByTestId('ledger-name-input-syn-0000');
      await expect(input).toBeVisible();
      await input.fill('その場で改名');
      await input.press('Enter');
      await expect(page.getByTestId('feature-list-item-syn-0000')).toContainText('その場で改名');
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('feature-list-item-syn-0000')).toContainText('合成地物0000');
    } finally {
      await app.close();
    }
  });

  // 選択だけでなく、折りたたまれた上位領域の下の行も一覧に出ることを一連の操作で確認する。
  test('V3 の 3 手: Ctrl+P で選ぶと、一覧に行が出て素性欄にも出る', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 30);
      await page.keyboard.press('Control+p');
      await page.getByTestId('jump-palette-input').fill('合成地物0011');
      await page.keyboard.press('Enter');

      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0011');
      await expect(page.getByTestId('feature-list-item-syn-0011')).toHaveCount(1);
      expect(await rowsInsidePanel(page)).toBeGreaterThan(0);
      await expect(
        page.getByTestId('sidebar-panel-properties').getByTestId('basic-info'),
      ).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('一覧を鍵盤で操れる（矢印・Home/End・Enter・F2）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 30);
      await enterEditMode(page);
      await page.getByTestId('feature-list-item-syn-0000').click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0000');

      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0001');
      await page.keyboard.press('ArrowDown');
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0002');
      await page.keyboard.press('ArrowUp');
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0001');

      // 仮想スクロールなので、End の行き先の行は DOM に無い。
      await page.keyboard.press('End');
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0029');
      await page.keyboard.press('Home');
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0000');

      await page.keyboard.press('F2');
      await expect(page.getByTestId('ledger-name-input-syn-0000')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ledger-name-input-syn-0000')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test('読むだけでその場編集を試すと、理由と「鍵を直せるにする」ボタンが出る', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 10);
      await expect(page.getByTestId('app-mode')).toHaveText('view');
      await page.getByTestId('feature-list-item-syn-0000').dblclick();
      await expect(page.getByTestId('ledger-name-input-syn-0000')).toHaveCount(0);
      await expect(page.getByTestId('option-bar-next-step')).toContainText('閲覧のみ');
      const unlock = page.getByTestId('option-bar-next-action-ledger-unlock');
      await expect(unlock).toBeVisible();
      await unlock.click();
      await expect(page.getByTestId('app-mode')).toHaveText('edit');
      // 鍵が開けば入力欄が開く（検査が空振りしていないことの確認）。
      await page.getByTestId('feature-list-item-syn-0000').dblclick();
      await expect(page.getByTestId('ledger-name-input-syn-0000')).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('親欄の 3 ボタンは押せ、押すと所属変更の板が開く', async () => {
    const { app, page } = await launchApp();
    try {
      await commitOneFace(page);
      await expect(page.getByTestId('parent-row')).toBeVisible();
      for (const id of ['parent-pick', 'parent-create', 'parent-clear']) {
        await expect(page.getByTestId(id)).toBeEnabled();
      }
      await expect(page.getByTestId('parent-disabled-reason')).toHaveCount(0);
      // 押した時に所属変更へ進む（保存ボタンでは上位領域を変えない）。
      await page.getByTestId('parent-create').click();
      await expect(page.getByTestId('reparent-options-dialog')).toBeVisible();
      await expect(page.getByTestId('reparent-parent-create')).toBeChecked();
    } finally {
      await app.close();
    }
  });

  test('表示制御はオプションバーの「表示 ▾」から 1 クリックで開く（C7）', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 10);
      await expect(page.getByTestId('option-display-panel')).toBeHidden();
      await page.getByTestId('option-display-button').click();
      await expect(page.getByTestId('display-filter')).toBeVisible();

      await expect(page.getByTestId('display-filter-label-row-合成の州')).toBeVisible();
      await page.getByTestId('display-filter-label-hide-合成の州').click();
      // 隠しても一覧の行は消えず、件数は 10 件のまま。その種別の 5 件に 🚫 が付き、行の 🚫 を押すと種別の［非表示］が
      // 外れる。
      await expect(page.getByTestId('unified-list-count')).toHaveText('10件');
      await expect(page.getByTestId('ledger-row-syn-0000')).toHaveAttribute(
        'data-hidden',
        'true',
      );
      await expect(page.getByTestId('ledger-row-syn-0001')).toHaveAttribute(
        'data-hidden',
        'false',
      );
      // 開いたままだとパネルが行を覆う。
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('option-display-panel')).toBeHidden();
      await page.getByTestId('ledger-eye-syn-0000').click();
      await expect(page.getByTestId('ledger-row-syn-0000')).toHaveAttribute(
        'data-hidden',
        'false',
      );
    } finally {
      await app.close();
    }
  });

  // 歴史の錨が無い年では、保存列に説明文とボタン 2 つが加わって高くなる。本文がその分狭くなっても、名前欄を
  // マウスで押せることを、欄の中央の `elementFromPoint` で確かめる。`force: true` で押すと、他の要素に
  // 覆われていても通ってしまう。
  test('錨の無い年で保存列が育っても、名前欄は本文の中に出て押せる（1280×800 / 1366×768 / 800×600）', async () => {
    test.setTimeout(180_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 30);
      await enterEditMode(page);
      await page.getByTestId('feature-list-item-syn-0000').click();
      await expect(page.getByTestId('property-panel')).toBeVisible();

      // 合成データの歴史の錨は 0 年にしかない。
      await jumpToYear(page, 1500);

      for (const size of [
        { width: 1280, height: 800 },
        { width: 1366, height: 768 },
        { width: 800, height: 600 },
      ]) {
        const label = `${String(size.width)}x${String(size.height)}`;
        await page.setViewportSize(size);
        await page.waitForTimeout(300);

        await page.getByLabel('名前', { exact: true }).scrollIntoViewIfNeeded();
        await page.waitForTimeout(120);

        const m = await page.evaluate(() => {
          const input = document.querySelector('input[aria-label="名前"]');
          const bar = document.querySelector('[data-testid="property-save-bar"]');
          const head = document.querySelector('.property-panel__head');
          const body = document.querySelector('[data-testid="property-panel-body"]');
          if (input === null || bar === null || head === null || body === null) return null;
          const i = input.getBoundingClientRect();
          const b = bar.getBoundingClientRect();
          const h = head.getBoundingClientRect();
          const v = body.getBoundingClientRect();
          const overlap = (a: DOMRect, c: DOMRect): number =>
            Math.max(0, Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top));
          const hit = document.elementFromPoint(i.left + i.width / 2, i.top + i.height / 2);
          return {
            barHeight: b.height,
            coveredByBar: overlap(i, b),
            coveredByHead: overlap(i, h),
            insideBody: overlap(i, v),
            inputHeight: i.height,
            bodyHeight: v.height,
            hitIsInput: hit === input || (hit !== null && input.contains(hit)),
            hitWhat:
              hit === null
                ? 'null'
                : `${hit.tagName}#${hit.getAttribute('data-testid') ?? ''}.${String(hit.className)}`,
            // 失敗したときに、何が前面に出ているかまで分かるようにする。
            stack: document
              .elementsFromPoint(i.left + i.width / 2, i.top + i.height / 2)
              .slice(0, 4)
              .map((e) => `${e.tagName}.${String(e.className)}`)
              .join(' > '),
            headHeight: h.height,
            point: [i.left + i.width / 2, i.top + i.height / 2] as const,
          };
        });

        expect(m, `${label}: 名前欄・保存列・見出し・本文のどれかが見つからない`).not.toBeNull();
        if (m === null) continue;
        // 前提の確認（保存列が高くなっている）。
        expect(
          m.barHeight,
          `${label}: 保存列が育っていない（筋書きが再現できていない）`,
        ).toBeGreaterThan(90);
        // 1px 未満は端数。本文と保存列は境界を共有しているので、`scrollIntoView` で端に寄せると、小数の丸めで 0.8px ほど
        // 触れることがある。
        expect(m.coveredByBar, `${label}: 名前欄が保存列に覆われている`).toBeLessThan(1);
        expect(m.coveredByHead, `${label}: 名前欄が見出しに覆われている`).toBeLessThan(1);
        // 覆われていなくても、本文の高さが 0 なら中身は 1px も見えない。
        expect(
          m.bodyHeight,
          `${label}: 本文の取り分が名前欄 1 つぶんに足りない`,
        ).toBeGreaterThanOrEqual(m.inputHeight);
        expect(
          m.insideBody,
          `${label}: 名前欄が本文の外にある（本文 ${String(Math.round(m.bodyHeight))}px）`,
        ).toBeGreaterThanOrEqual(Math.min(m.inputHeight, m.bodyHeight) - 2);
        expect(
          m.hitIsInput,
          `${label}: 名前欄の真ん中（${m.point
            .map((n) => Math.round(n))
            .join(',')}）を押すと ${m.hitWhat} が前に出る（見出し ${String(
            Math.round(m.headHeight),
          )}px ／ 保存列 ${String(Math.round(m.barHeight))}px ／ 本文 ${String(
            Math.round(m.bodyHeight),
          )}px ／ 重なり ${m.stack}）`,
        ).toBe(true);
      }
    } finally {
      await app.close();
    }
  });

  // 一覧の枠の `onKeyDown` は中の入力欄のキーイベントも受け取るため、入力欄の Home などを横取りすると、フォーカスが
  // 一覧へ移り、編集中の文字が消える。
  test('一覧の中の入力欄で Home/End/矢印を押しても、焦点も打ちかけも奪われない', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 30);
      const filter = page.getByTestId('unified-list-filter');
      await filter.click();
      await filter.fill('合成地物00');
      for (const key of ['Home', 'End', 'ArrowDown', 'ArrowUp']) {
        await page.keyboard.press(key);
        await expect(filter, `${key} で絞り込み欄から焦点が飛んだ`).toBeFocused();
        await expect(filter, `${key} で打ちかけが変わった`).toHaveValue('合成地物00');
      }

      await filter.fill('');
      await enterEditMode(page);
      await page.getByTestId('feature-list-item-syn-0003').click();
      await page.getByTestId('ledger-scroller').press('F2');
      const inline = page.getByTestId('ledger-name-input-syn-0003');
      await expect(inline).toBeVisible();
      await inline.fill('打ちかけの名前');
      for (const key of ['Home', 'End', 'ArrowDown']) {
        await page.keyboard.press(key);
        await expect(inline, `${key} でその場編集が閉じた`).toBeVisible();
        await expect(inline, `${key} で焦点が飛んだ`).toBeFocused();
        await expect(inline, `${key} で打ちかけが消えた`).toHaveValue('打ちかけの名前');
      }
    } finally {
      await app.close();
    }
  });

  // 名前欄の Enter は保存するだけで、フォーカスは残る。フォーカスが入力欄にあるだけで Ctrl+Z を
  // 無効にすると、何も起きない。
  test('名前欄に焦点を残したまま Ctrl+Z が効く（Enter で保存した直後）', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 30);
      await enterEditMode(page);
      await page.getByTestId('feature-list-item-syn-0000').click();
      const name = page.getByLabel('名前', { exact: true });
      await name.fill('直した名前');
      await name.press('Enter'); // 焦点は名前欄に残る
      await expect(page.getByTestId('feature-list-item-syn-0000')).toContainText('直した名前');

      const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? '');
      expect(focusedTag, 'Enter で保存した直後に焦点が入力欄に無い').toBe('INPUT');

      await page.keyboard.press('Control+z');
      await expect(page.getByTestId('feature-list-item-syn-0000')).toContainText('合成地物0000');
    } finally {
      await app.close();
    }
  });

  // 隠れていても、選んだ地物は地図に描かれる。どこに描いたかが分かるように、視点も合わせる。
  test('隠した行を一覧から選ぶと、視点が合って状態行が理由を言う', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticProject(page, 30);
      // 離れた地物を選んで視点を動かしておく。仮想スクロールなので、遠い番号の行は DOM に無く
      // 取得できない。
      await page.getByTestId('feature-list-item-syn-0003').click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0003');
      const before = await settledCamera(page);

      // syn-0000 を隠す（合成データは 3.5 度ごとに並ぶので、0003 とは離れている）。隠せたことは状態行の件数で
      // 確認する。👁 を押すと状態行が 1 行増えて一覧が縮むので、行が DOM から外れることがある。
      await page.getByTestId('ledger-eye-syn-0000').click();
      await expect(page.getByTestId('ledger-footer')).toContainText('（うち 1 件は非表示）');

      // 「検索して移動」から選ぶ。隠した直後は行が組み直されるので、行をクリックしようとすると、押す前に要素が
      // 消えることがある。どちらから選んでも `onFocusFeatureCamera` を通る。
      await page.keyboard.press('Control+p');
      await expect(page.getByTestId('jump-palette')).toBeVisible();
      await page.getByTestId('jump-palette-input').fill('合成地物0000');
      await expect(page.locator('[data-kind="feature"]').first()).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('jump-palette')).toHaveCount(0);
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-0000');
      await expect
        .poll(async () => readCamera(page), { message: '隠れた行を選んでも視点が動かない' })
        .not.toBe(before);
      await expect(page.getByTestId('statusbar-result')).toContainText('現在の表示条件で非表示になっています');
      await expect(page.getByTestId('statusbar-result')).toContainText(
        '選択中のみ地図に表示しています',
      );
    } finally {
      await app.close();
    }
  });
});
