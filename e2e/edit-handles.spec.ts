// 頂点の印と点線の囲みが、選択・ツール・編集モードに従って実際に描かれることを確かめる。計算する関数が正しくても、
// 描画への受け渡しや再描画の購読が機能していないと画面は変わらないため、描画されたフレームの図形数
// （`window.__E2E__`）で確認する。

import { test, expect } from '@playwright/test';

import {
  armVertexTool,
  addInputLayerBox,
  armAddAreaTool,
  commitOneFace,
  drawFace,
  enterEditMode,
  launchApp,
  squareCorners,
  DEFAULT_FACE_HALF,
} from './helpers';
import { primitiveCounts } from './map-observations';

test.describe('HB3-9 — 編集モードで選択地物に編集ハンドルが描画される', () => {
  test('面を選択するとハンドルが描かれ、選択解除/View で消える', async () => {
    const { app, page } = await launchApp();
    try {
      await expect
        .poll(async () => page.evaluate(() => typeof (window as unknown as {
          __E2E__?: unknown;
        }).__E2E__))
        .toBe('object');

      const { faceId, cx, cy } = await commitOneFace(page);
      expect(faceId.length).toBeGreaterThan(0);

      const activeFeature = page.getByTestId('app-active-feature');

      // 面には頂点 4 つと辺 4 本があるので、印は 8 個以上になる。
      await enterEditMode(page);
      // 編集モードに入っても選択は残るので、Escape で外してから選び直す。
      await page.keyboard.press('Escape');
      await expect(activeFeature).toHaveText('');
      await page.mouse.click(cx, cy);
      await expect(activeFeature).toHaveText(faceId);
      // 「選択」は地物だけを選ぶので、印を描かない。
      await expect.poll(async () => (await primitiveCounts(page)).handle).toBe(0);
      await armVertexTool(page);
      await expect.poll(async () => (await primitiveCounts(page)).handle, {
        message: 'edit handles must be drawn for the selected face in 編集モード',
      }).toBeGreaterThanOrEqual(8);

      await expect
        .poll(async () =>
          page.evaluate(() => (window as unknown as {
            __E2E__: { getActiveFeature: () => string };
          }).__E2E__.getActiveFeature()),
        )
        .toBe(faceId);

      // 閲覧モードでも選択は残るが、印は描かない。
      await page.getByTestId('mode-view').click();
      await expect(activeFeature).toHaveText(faceId);
      await expect.poll(async () => (await primitiveCounts(page)).handle, {
        message: 'handles must NOT draw in View mode (HB3-9 編集モード gate)',
      }).toBe(0);

      // 編集モードに入り直すとツールは「選択」から始まる。印は、選択ではなく編集モードとツールで決まる。
      await enterEditMode(page);
      await expect(activeFeature).toHaveText(faceId);
      await expect.poll(async () => (await primitiveCounts(page)).handle).toBe(0);
      await armVertexTool(page);
      await expect.poll(async () => (await primitiveCounts(page)).handle, {
        message: 'handles must reappear when the face is re-selected in 編集モード',
      }).toBeGreaterThanOrEqual(8);
    } finally {
      await app.close();
    }
  });

  // 頂点だけを選んでも、アクティブな地物は変わらない。それでも頂点の印を描き、選択だけが変わったときにも
  // 描き直す。
  test('アクティブ地物なしで頂点を直接クリックすると所有地物のハンドルが出て、空白クリックで消える', async () => {
    const { app, page } = await launchApp();
    try {
      await expect
        .poll(async () => page.evaluate(() => typeof (window as unknown as {
          __E2E__?: unknown;
        }).__E2E__))
        .toBe('object');

      // 入力層の範囲は空白をクリックする座標にも使うので、面のツールを選んでから取る。
      await armAddAreaTool(page);
      const a = await addInputLayerBox(page);
      const cx = a.x + a.width / 2;
      const cy = a.y + a.height / 2;
      const corners = squareCorners(cx, cy, DEFAULT_FACE_HALF);
      const faceId = await drawFace(page, corners);

      const activeFeature = page.getByTestId('app-active-feature');

      await enterEditMode(page);
      // 編集モードに入っても選択は残るので、Escape で外す。
      await page.keyboard.press('Escape');
      await expect(activeFeature).toHaveText('');
      await expect.poll(async () => (await primitiveCounts(page)).handle).toBe(0);
      await armVertexTool(page);

      const [vx, vy] = corners[0]!;
      await page.mouse.click(vx, vy);
      await expect(page.getByTestId('app-active-vertex')).toHaveText(/\S/);
      await expect(page.getByTestId('app-active-vertex-owner')).toHaveText(faceId);
      await expect(activeFeature).toHaveText(''); // アクティブな地物は空のまま
      await expect.poll(async () => (await primitiveCounts(page)).handle, {
        message:
          '頂点選択の所有地物には頂点ハンドル (と選択リング) が描かれる — 0 なら選択が不可視',
      }).toBeGreaterThanOrEqual(4);

      // 空白をクリックして、選択だけを変える。
      await page.mouse.click(a.x + 8, a.y + 8);
      await expect(page.getByTestId('app-active-vertex')).toHaveText('');
      await expect.poll(async () => (await primitiveCounts(page)).handle, {
        message:
          '選択解除は再描画されなければならない (selection を watch しないと古いハンドルが残る)',
      }).toBe(0);
    } finally {
      await app.close();
    }
  });

  // 頂点を選んだとき、その頂点を持つ地物を点線で囲む。ほかの線と区別するため、点線の数（dashedLine）を数える。
  test('頂点を選ぶと所有地物が点線で囲まれ、アクティブ化/選択解除で消える', async () => {
    const { app, page } = await launchApp();
    try {
      await expect
        .poll(async () => page.evaluate(() => typeof (window as unknown as {
          __E2E__?: unknown;
        }).__E2E__))
        .toBe('object');

      // 入力層の範囲は空白をクリックする座標にも使うので、面のツールを選んでから取る。
      await armAddAreaTool(page);
      const a = await addInputLayerBox(page);
      const cx = a.x + a.width / 2;
      const cy = a.y + a.height / 2;
      const corners = squareCorners(cx, cy, DEFAULT_FACE_HALF);
      const faceId = await drawFace(page, corners);

      const activeFeature = page.getByTestId('app-active-feature');

      await enterEditMode(page);
      // 編集モードに入っても選択は残るので、Escape で外す。
      await page.keyboard.press('Escape');
      await expect(activeFeature).toHaveText('');
      await expect.poll(async () => (await primitiveCounts(page)).dashedLine).toBe(0);
      await armVertexTool(page);

      const [vx, vy] = corners[0]!;
      await page.mouse.click(vx, vy);
      await expect(page.getByTestId('app-active-vertex-owner')).toHaveText(faceId);
      await expect(activeFeature).toHaveText(''); // アクティブな地物は空のまま
      await expect.poll(async () => (await primitiveCounts(page)).dashedLine, {
        message:
          'FR-82: 頂点選択コンテキスト地物は点線アウトラインで囲まれなければならない',
      }).toBeGreaterThanOrEqual(1);
      await expect.poll(async () => (await primitiveCounts(page)).handle)
        .toBeGreaterThanOrEqual(4);

      // 同じ地物をアクティブにすると、選択の表示を優先して点線は消える。両方出ると区別できない。
      await page.mouse.click(cx, cy);
      await expect(activeFeature).toHaveText(faceId);
      await expect.poll(async () => (await primitiveCounts(page)).dashedLine, {
        message: 'アクティブ地物には点線を重ねない (FR-82 の二状態は排他)',
      }).toBe(0);

      await page.mouse.click(a.x + 8, a.y + 8);
      await expect(activeFeature).toHaveText('');
      await expect.poll(async () => (await primitiveCounts(page)).dashedLine).toBe(0);
      await expect.poll(async () => (await primitiveCounts(page)).handle).toBe(0);

      // 閲覧モードでは点線も出ない。
      await page.mouse.click(vx, vy);
      await expect.poll(async () => (await primitiveCounts(page)).dashedLine)
        .toBeGreaterThanOrEqual(1);
      await page.getByTestId('mode-view').click();
      await expect.poll(async () => (await primitiveCounts(page)).dashedLine, {
        message: '点線アウトラインは編集モードのゲート下にある',
      }).toBe(0);
    } finally {
      await app.close();
    }
  });
});
