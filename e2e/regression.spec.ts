// 全体を通した回帰検査: 時間軸の移動、外部への通信が無いこと、作成途中の下書きの破棄、分割後の選択の維持。

import { test, expect, type Page } from '@playwright/test';

import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import {
  addInputLayerBox,
  armAddAreaTool,
  drawFace,
  enterAddMode,
  launchApp,
  placeVertices,
} from './helpers';

test.describe('FR-01 — 時間軸に沿った状態再現が live shell で成立する', () => {
  test('stepping the timeline forward changes the displayed current time (FR-68 / FR-71)', async () => {
    const { app, page } = await launchApp();
    try {
      const current = page.getByTestId('timeline-current');
      await expect(current).toBeVisible();
      const before = (await current.textContent())?.trim() ?? '';

      await page.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, RAIL_STRINGS.unitYear) }).click();

      await expect(async () => {
        const after = (await current.textContent())?.trim() ?? '';
        expect(after).not.toBe(before);
      }).toPass();
    } finally {
      await app.close();
    }
  });

  test('stepping forward then back returns to the SAME displayed current time (BUGHUNT:time-roundtrip)', async () => {
    // 1 年進めて 1 年戻したとき、表示も元と同じになる（年の粒度が年月日に変わって「0年1月1日」にならない）。
    const { app, page } = await launchApp();
    try {
      const current = page.getByTestId('timeline-current');
      await expect(current).toBeVisible();
      const t0 = (await current.textContent())?.trim() ?? '';
      expect(t0).not.toBe('');

      const forward = page.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, RAIL_STRINGS.unitYear) });
      await forward.click();
      // 進んだことを確かめる（空振りの防止）。
      await expect(async () => {
        const t1 = (await current.textContent())?.trim() ?? '';
        expect(t1).not.toBe(t0);
      }).toPass();

      await page.getByRole('button', { name: RAIL_STRINGS.stepBackLabel(1, RAIL_STRINGS.unitYear) }).click();
      await expect(async () => {
        const t2 = (await current.textContent())?.trim() ?? '';
        expect(t2).toBe(t0);
      }).toPass();
    } finally {
      await app.close();
    }
  });

  test('the map canvas mount stays present across a time move (即時再描画の土台 FR-71)', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('map-canvas-mount')).toBeAttached();
      const forward = page.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, RAIL_STRINGS.unitYear) });
      await expect(forward).toBeVisible();
      await forward.click();
      await expect(page.getByTestId('map-canvas-mount')).toBeAttached();
      await expect(page.getByTestId('app-shell')).toBeVisible();
    } finally {
      await app.close();
    }
  });
});

test.describe('FR-02 — オフライン完結: レンダラは外部発信しない', () => {
  test('no external network request is issued during a real boot+interact session', async () => {
    const { app, page } = await launchApp();
    const external: string[] = [];
    // 画面はローカルの URL だけを読む。http(s)/ws の要求があれば違反。静的な検査は単体テストにもある。
    page.on('request', (req) => {
      const url = req.url();
      if (/^(https?|ws|wss):\/\//i.test(url)) external.push(url);
    });
    try {
      // 遅れて始まる通信も拾えるように、地図の操作と時刻の移動をしておく。
      const inputLayer = page.getByTestId('map-input-layer');
      const box = await inputLayer.boundingBox();
      if (box) {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 20, {
          steps: 4,
        });
        await page.mouse.up();
      }
      const forward = page.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, RAIL_STRINGS.unitYear) });
      if ((await forward.count()) > 0) await forward.click();
      await page.waitForTimeout(300);
      expect(external).toEqual([]);
    } finally {
      await app.close();
    }
  });
});

async function placeOneVertex(page: Page): Promise<void> {
  const b = await addInputLayerBox(page);
  await placeVertices(page, [[b.x + b.width / 2, b.y + b.height / 2]]);
}

test.describe('回帰観点 — 一時状態の破棄 (教訓 5.2 / FR-78)', () => {
  test('選択→キャンセル→再作成 でドラフト値が引き継がれない', async () => {
    const { app, page } = await launchApp();
    try {
      await enterAddMode(page);
      await page.getByTestId('tool-add.line').click();
      await placeOneVertex(page);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('1');

      await page.getByTestId('add-cancel').click();

      // 追加ツールは選ばれたままなので、新しい空の下書きが始まる。
      await expect(page.getByTestId('add-vertex-count')).toHaveText('0');
    } finally {
      await app.close();
    }
  });

  test('ツール/モード切替でも一時プレビューが破棄される', async () => {
    const { app, page } = await launchApp();
    try {
      await enterAddMode(page);
      await page.getByTestId('tool-add.line').click();
      await placeOneVertex(page);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('1');

      await page.getByTestId('tool-add.area').click();
      await expect(page.getByTestId('add-vertex-count')).toHaveText('0');

      // 編集をやめる入口は鍵だけ。
      await placeOneVertex(page);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
      await page.getByTestId('mode-view').click();
      await expect(page.getByTestId('app-mode')).toHaveText('view');
      await expect(page.getByTestId('add-tool')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
});

test.describe('回帰観点 — 構造変更後の選択維持 (教訓 5.11 / FR-94)', () => {
  // 画面の座標から作った分断線は、世界座標が整数にならない。2 つの片の継ぎ目の頂点が丸めの単位まで一致しないと、
  // 細い重なりができて重なりの解決で止まる。分断線は切る前に丸めの格子へ揃える
  // （`src/domain/knife/split-geometry.ts` の snapCutLine）。
  test('分割後に選択が結果から再解決され維持される (分割継ぎ目の量子化整合)', async () => {
    const { app, page } = await launchApp();
    try {
      await armAddAreaTool(page);
      const a = await addInputLayerBox(page);
      const cx = a.x + a.width / 2;
      const cy = a.y + a.height * 0.45;
      // 固定 px では地図の高さによって外へ出るので、地図の高さから決める。奇数の端数は残す（世界座標が整数にならない
      // ことが、このテストの入力条件）。
      const half = Math.min(110, Math.round(a.height * 0.17));
      const pierce = half + 30;
      const corners: ReadonlyArray<readonly [number, number]> = [
        [cx - half - 3, cy - half + 3],
        [cx + half + 1, cy - half - 1],
        [cx + half - 1, cy + half + 1],
        [cx - half + 3, cy + half - 3],
      ];
      await drawFace(page, corners);
      const active = page.getByTestId('app-active-feature');

      await page.getByTestId('tool-edit.knife').click();

      const knifeLayer = page.getByTestId('knife-input-layer');
      await expect(knifeLayer).toBeVisible();
      // 確定した面が選択されているので、ツールを選んだ時に対象になっている。
      await expect(page.getByTestId('knife-tool')).toHaveAttribute('data-flow', 'drawing-cut');
      // 面の外から外へ貫く。x を少しずらして、世界座標を整数にしない。
      await page.mouse.click(cx + 2, cy - pierce);
      await page.mouse.click(cx - 3, cy + pierce);
      await expect(page.getByTestId('knife-cut-count')).toHaveText('2');

      // 2 点の線なので片は 2 つ。
      await page.getByTestId('knife-confirm-cut').click();
      await expect(page.getByTestId('knife-choose-0')).toBeVisible();
      await page.getByTestId('knife-choose-0').click();
      await page.getByTestId('knife-confirm-inheritor').click();
      await expect(page.getByTestId('add-save')).toBeVisible();
      await page.getByTestId('add-save').click();

      // 重なりの解決で止まらずに確定し、選択が結果の地物へ移る。
      await expect(page.getByTestId('knife-conflict-paused')).toHaveCount(0);
      await expect(async () => {
        expect(((await active.textContent()) ?? '').trim()).not.toBe('');
      }).toPass();
      // 確定してもツールは残り、次の対象を待つ。
      await expect(page.getByTestId('knife-tool')).toHaveAttribute(
        'data-flow',
        'selecting-target',
      );
    } finally {
      await app.close();
    }
  });
});
