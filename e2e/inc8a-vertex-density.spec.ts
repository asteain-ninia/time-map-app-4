// 頂点が密な所で、狙った頂点を選べることを確かめる。合成データの検査はいつでも走り、実データの検査は複写元が
// 無ければ skip する。
//
// ⚠️ 実データの正本はアプリで開かない（教訓 5.48）。一時ディレクトリへ複写して開き、最後に正本のサイズと更新時刻が
// 動いていないことを確かめる。

import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { SURVEY_STRINGS } from '../src/ui/survey/strings';

import { RING_BREAK_PHRASE_TEXT } from '../src/ui/strings';
import { COMMAND_ID } from '../src/ui/shell/commands';
import { APP_STRINGS, MENU_ITEM_LABELS } from '../src/ui/shell/strings';

import {
  armVertexTool,
  DEFAULT_FACE_HALF,
  changedVertexIds,
  commitOneFace,
  committedVertices,
  launchApp,
  launchAppWithProject,
  liveCamera,
  openVertexCandidatesOnTinySquare,
  selectedVertexIds,
  vertexHandlePositions,
  worldToClient,
  type WorldPos,
  activeFeature,
} from './helpers';
import { canonicalPath, REAL_DATA_FILE } from './real-data-file';
import { primitiveCounts } from './map-observations';

const key = (p: WorldPos): string => `${p.lon.toFixed(9)},${p.lat.toFixed(9)}`;

/**
 * 狙った頂点を掴めるかを見る。座標を丸めて比べると隣の頂点と見分けられないので、頂点の id で照合する。
 *
 * 1. `target` の位置をクリックする。候補一覧が出たら、いま選んでいる地物の行のうち、いちばん近いもの以外
 *    （クリックだけでは掴まれない頂点）を選ぶ。出なければ、選ばれた頂点が `target` の座標にあることを確かめる。
 * 2. 同じ位置を押して `direction` へ 6px 動かす。動いた印がちょうど 1 つであることを見てから離し、確定した
 *    データで、位置が変わった（または吸着で共有へ付け替えられた）頂点が狙いの id だけであることを確かめる。
 */
async function grabTargetedVertex(
  page: Page,
  target: WorldPos,
  direction: 'inward' | 'outward',
): Promise<{ usedList: boolean }> {
  const at = await worldToClient(page, target);
  await page.mouse.click(at.x, at.y);
  const list = page.getByTestId('vertex-candidates');
  const featureId = await activeFeature(page);
  let expectedId: string;
  let usedList = false;
  if ((await list.count()) > 0) {
    usedList = true;
    const rows = list.locator(`button[data-feature-id="${featureId}"]`);
    const n = await rows.count();
    expect(n, '一覧に、いま選んでいる地物の頂点が 1 つも無い').toBeGreaterThan(0);
    const row = rows.nth(n >= 2 ? 1 : 0);
    const label = (await row.locator('.vertex-candidates__name').textContent()) ?? '';
    expect(label).toMatch(/^頂点 #.+（\d+\.\d\d°[NS] \d+\.\d\d°[EW]/);
    const testId = (await row.getAttribute('data-testid')) ?? '';
    expectedId = testId.replace(/^vertex-candidate-/, '');
    await row.click();
    await expect(list).toHaveCount(0);
    await expect(page.getByTestId('app-active-vertex')).toHaveText(expectedId);
  } else {
    await expect(page.getByTestId('app-active-vertex')).toHaveText(/\S/);
    expectedId = ((await page.getByTestId('app-active-vertex').textContent()) ?? '').trim();
    const p = (await committedVertices(page, featureId)).get(expectedId);
    expect(p, 'クリックで選ばれた頂点が、選んでいる地物に無い').toBeDefined();
    expect(key(p!)).toBe(key(target));
  }

  const committedBefore = await committedVertices(page, featureId);
  expect(committedBefore.has(expectedId)).toBe(true);
  const before = await vertexHandlePositions(page);
  expect(before.length).toBeGreaterThan(0);
  const c = {
    lon: before.reduce((s, h) => s + h.lon, 0) / before.length,
    lat: before.reduce((s, h) => s + h.lat, 0) / before.length,
  };
  const centre = await worldToClient(page, c);
  const vx = centre.x - at.x;
  const vy = centre.y - at.y;
  const len = Math.hypot(vx, vy);
  // 押す所が印の重心そのもの（小さな四角の真ん中）なら向きが決まらないので、右下へ動かす。
  const [ux, uy] = len < 1 ? [Math.SQRT1_2, Math.SQRT1_2] : [vx / len, vy / len];
  const sign = direction === 'inward' ? 1 : -1;
  const dx = sign * 6 * ux;
  const dy = sign * 6 * uy;

  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + dx / 2, at.y + dy / 2);
  await page.mouse.move(at.x + dx, at.y + dy);
  await expect
    .poll(async () => {
      const during = new Set((await vertexHandlePositions(page)).map(key));
      return before.filter((p) => !during.has(key(p))).map(key);
    })
    .toEqual([key(committedBefore.get(expectedId)!)]);
  await page.mouse.up();
  // 頂点が密な所では、6px で隣の辺を越えて輪郭が交わることがあり、そのときは拒否されて何も変わらない。
  const refused = page.getByTestId('statusbar-result').filter({ hasText: RING_BREAK_PHRASE_TEXT.selfCross });
  await expect
    .poll(async () => {
      const changed = changedVertexIds(committedBefore, await committedVertices(page, featureId));
      return (await refused.count()) > 0 ? changed.length === 0 : changed.join() === expectedId;
    })
    .toBe(true);
  return { usedList };
}

/** 頂点の印のうち、地図の真ん中寄りにあるもの（端の部品に当たらない所）。 */
async function handleNearMapCentre(page: Page): Promise<WorldPos> {
  const handles = await vertexHandlePositions(page);
  const box = (await page.getByTestId('map-input-layer').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  let best: WorldPos | null = null;
  let bestD = Infinity;
  for (const h of handles) {
    const s = await worldToClient(page, h);
    if (s.x < box.x + 60 || s.x > box.x + box.width - 200 || s.y < box.y + 60 || s.y > box.y + box.height - 160) {
      continue;
    }
    const d = Math.hypot(s.x - cx, s.y - cy);
    if (d < bestD) {
      bestD = d;
      best = h;
    }
  }
  expect(best, '地図の真ん中寄りに頂点の印が無い').not.toBeNull();
  return best!;
}

async function setVertexMarkerCap(page: Page, cap: number): Promise<void> {
  await page.getByTestId('menu-tools').click();
  await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
  await page.getByTestId('settings-tab-app').click();
  await page.getByLabel('全頂点マーカー表示上限').fill(String(cap));
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
}

test.describe('増分 8A — 頂点の候補一覧・理由と［拡大］・矩形の枠・辺の中点', () => {
  test('候補一覧の行は「頂点 #…（座標）」で、選んだ頂点が次のドラッグで掴まれる', async () => {
    const { app, page } = await launchApp();
    try {
      await openVertexCandidatesOnTinySquare(page);
      const rows = page.getByTestId('vertex-candidates').locator('button[data-feature-id]');
      // 一辺 0.05° の四角はズームの上限でも数 px なので、4 隅が全部候補に入る。
      await expect(rows).toHaveCount(4);
      await expect(rows.first().locator('.vertex-candidates__name')).toHaveText(
        /^頂点 #syn-0000-v\d（\d+\.\d\d°[NS] \d+\.\d\d°[EW]）$/,
      );
      await page.keyboard.press('Escape');
      const handles = await vertexHandlePositions(page);
      const centre = {
        lon: handles.reduce((s, h) => s + h.lon, 0) / handles.length,
        lat: handles.reduce((s, h) => s + h.lat, 0) / handles.length,
      };
      const { usedList } = await grabTargetedVertex(page, centre, 'outward');
      expect(usedList).toBe(true);
    } finally {
      await app.close();
    }
  });

  test('ドラッグでは候補一覧が出ない（クリックのときだけ）', async () => {
    const { app, page } = await launchApp();
    try {
      const at = await openVertexCandidatesOnTinySquare(page);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('vertex-candidates')).toHaveCount(0);
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x + 20, at.y + 20);
      await page.mouse.up();
      await expect(page.getByTestId('vertex-candidates')).toHaveCount(0);
    } finally {
      await app.close();
    }
  });

  test('印が上限で出ないときは理由と［拡大］が出て、［拡大］で印が出る', async () => {
    const { app, page } = await launchApp();
    try {
      await commitOneFace(page);
      await armVertexTool(page);
      await expect.poll(async () => (await vertexHandlePositions(page)).length).toBe(4);
      // 上限を 3 にすると、4 隅が全部見える全体表示では印が出ない。
      await setVertexMarkerCap(page, 3);
      try {
        const next = page.getByTestId('option-bar-next-step');
        await expect(next).toContainText('頂点が 4 あり、上限 3 のため頂点の印を表示していません。拡大すると表示されます。');
        await expect.poll(async () => (await primitiveCounts(page)).handle).toBe(0);
        const zoom = page.getByTestId('option-bar-next-action-handle-cap-zoom');
        await expect(zoom).toHaveText('拡大');
        await zoom.click();
        await expect.poll(async () => (await vertexHandlePositions(page)).length).toBeGreaterThan(0);
        await expect(next).not.toContainText('上限 3');
        // 鍵が閉じているときは印をもともと描かないので、理由も出さない。
        await page.getByTestId('map-fit-all').click();
        await expect(next).toContainText('上限 3');
        await page.getByTestId('mode-view').click();
        await expect(next).not.toContainText('上限 3');
      } finally {
        await setVertexMarkerCap(page, 2000);
      }
    } finally {
      await app.close();
    }
  });

  test('空いた所からドラッグすると矩形選択の枠が描かれ、離すと消えて中の頂点が選ばれる', async () => {
    const { app, page } = await launchApp();
    try {
      const { corners } = await commitOneFace(page);
      await armVertexTool(page);
      const [lx, ty] = corners[0]!; // 左上の隅
      const base = (await primitiveCounts(page)).dashedLine;
      await page.mouse.move(lx - 30, ty - 30);
      await page.mouse.down();
      await page.mouse.move(lx - 10, ty - 10);
      await page.mouse.move(lx + 20, ty + 20);
      await expect.poll(async () => (await primitiveCounts(page)).dashedLine).toBe(base + 1);
      await page.mouse.up();
      await expect.poll(async () => (await primitiveCounts(page)).dashedLine).toBe(base);
      await expect(page.getByTestId('app-active-vertex')).toHaveText(/\S/);
    } finally {
      await app.close();
    }
  });

  test('辺の中点の印をクリックすると頂点が 1 つ増え、Ctrl+Z 1 回で戻る', async () => {
    const { app, page } = await launchApp();
    try {
      const { corners } = await commitOneFace(page);
      await armVertexTool(page);
      await expect.poll(async () => (await vertexHandlePositions(page)).length).toBe(4);
      const [x0, y0] = corners[0]!;
      const [x1] = corners[1]!;
      expect(x1 - x0).toBe(DEFAULT_FACE_HALF * 2);
      const featureId = await activeFeature(page);
      const before = await committedVertices(page, featureId);
      expect(before.size).toBe(4);
      await page.mouse.click((x0 + x1) / 2, y0);
      await expect.poll(async () => (await vertexHandlePositions(page)).length).toBe(5);
      const after = await committedVertices(page, featureId);
      expect(after.size).toBe(5);
      expect(changedVertexIds(before, after)).toEqual([]);
      const added = [...after.keys()].filter((id) => !before.has(id));
      expect(added).toHaveLength(1);
      const top: WorldPos[] = [];
      for (const p of before.values()) {
        if (Math.abs((await worldToClient(page, p)).y - y0) < 1) top.push(p);
      }
      expect(top).toHaveLength(2);
      const mid = after.get(added[0]!)!;
      expect(mid.lon).toBeCloseTo((top[0]!.lon + top[1]!.lon) / 2, 9);
      expect(mid.lat).toBeCloseTo((top[0]!.lat + top[1]!.lat) / 2, 9);
      await page.keyboard.press('Control+z');
      await expect.poll(async () => (await vertexHandlePositions(page)).length).toBe(4);
      expect([...(await committedVertices(page, featureId)).entries()]).toEqual([
        ...before.entries(),
      ]);
    } finally {
      await app.close();
    }
  });
});

/**
 * 小さな四角で一覧を出し、`pickIndex` 行目の頂点 X を選ぶ。X と、X 以外の隅（Y の候補）を id とウィンドウの座標で
 * 返す。隅どうしは 2.5px ほどしか離れていないので、どれも互いに掴める距離にある。
 */
async function pickFromTinySquare(page: Page, pickIndex = 0) {
  await openVertexCandidatesOnTinySquare(page);
  const featureId = await activeFeature(page);
  const row = page.getByTestId('vertex-candidates').locator('button[data-feature-id]').nth(pickIndex);
  const x = ((await row.getAttribute('data-testid')) ?? '').replace(/^vertex-candidate-/, '');
  await row.click();
  await expect(page.getByTestId('vertex-candidates')).toHaveCount(0);
  await expect(page.getByTestId('app-active-vertex')).toHaveText(x);
  const committed = await committedVertices(page, featureId);
  const at = async (id: string) => worldToClient(page, committed.get(id)!);
  const others = [...committed.keys()].filter((id) => id !== x);
  return { featureId, x, others, committed, at };
}

test.describe('増分 8A の手直し — 一覧から選んだ頂点の優先は直後の左ドラッグ 1 回だけ（反証 重 3）', () => {
  test('X を一覧で選んだまま、隣の Y の真上を右クリックして「頂点を削除」すると、消えるのは Y', async () => {
    const { app, page } = await launchApp();
    try {
      const { featureId, x, others, at } = await pickFromTinySquare(page);
      const y = others[0]!;
      const yAt = await at(y);
      await page.mouse.click(yAt.x, yAt.y, { button: 'right' });
      const menu = page.getByTestId('context-menu');
      await expect(menu).toBeVisible();
      // 右クリックの対象は Y。
      await expect(page.getByTestId('app-active-vertex')).toHaveText(y);
      await menu.locator('[data-item-kind="deleteVertex"]').click();
      await page.getByTestId('vertex-delete-impact-confirm').click();
      await expect
        .poll(async () => [...(await committedVertices(page, featureId)).keys()].sort())
        .toEqual([x, ...others.slice(1)].sort());
    } finally {
      await app.close();
    }
  });

  test('X を一覧で選んだまま Y を Shift+クリックすると、選択は {X, Y}（X が外れない）', async () => {
    const { app, page } = await launchApp();
    try {
      const { x, others, at } = await pickFromTinySquare(page);
      const y = others[0]!;
      const yAt = await at(y);
      await page.keyboard.down('Shift');
      await page.mouse.click(yAt.x, yAt.y);
      await page.keyboard.up('Shift');
      await expect.poll(async () => selectedVertexIds(page)).toEqual([x, y].sort());
    } finally {
      await app.close();
    }
  });

  test('印は次の押下で必ず消える: 1 回目の押下（Escape で取り消し）のあと、Y を押してドラッグすると Y が動く', async () => {
    const { app, page } = await launchApp();
    try {
      const { featureId, x, others, at } = await pickFromTinySquare(page);
      const y = others[0]!;
      const yAt = await at(y);
      const before = await committedVertices(page, featureId);
      // 1 回目: 一覧から選んだ直後なので、Y の真上を押しても X が掴まれる。
      await page.mouse.move(yAt.x, yAt.y);
      await page.mouse.down();
      await page.mouse.move(yAt.x, yAt.y + 10);
      await page.mouse.move(yAt.x, yAt.y + 20);
      await page.keyboard.press('Escape');
      await page.mouse.up();
      expect(changedVertexIds(before, await committedVertices(page, featureId))).toEqual([]);
      await expect(page.getByTestId('app-active-vertex')).toHaveText(x);
      // 2 回目: X はまだ選ばれていて Y から掴める距離にあるが、最寄りの Y が動く。
      await page.mouse.move(yAt.x, yAt.y);
      await page.mouse.down();
      await page.mouse.move(yAt.x, yAt.y + 10);
      await page.mouse.move(yAt.x, yAt.y + 20);
      await page.mouse.up();
      await expect
        .poll(async () => changedVertexIds(before, await committedVertices(page, featureId)))
        .toEqual([y]);
    } finally {
      await app.close();
    }
  });

  test('矩形で選んだ集合の外の隣を押してドラッグすると、動くのは押した 1 点だけ', async () => {
    const { app, page } = await launchApp();
    try {
      await openVertexCandidatesOnTinySquare(page);
      await page.keyboard.press('Escape');
      const featureId = await activeFeature(page);
      const before = await committedVertices(page, featureId);
      const screen = await Promise.all(
        [...before.entries()].map(async ([id, p]) => ({ id, s: await worldToClient(page, p) })),
      );
      const xs = screen.map((e) => e.s.x);
      const ys = screen.map((e) => e.s.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const midX = (minX + maxX) / 2;
      // 左の 2 隅だけを囲む（右の縁は左右の隅のちょうど間）。
      await page.mouse.move(minX - 40, Math.min(...ys) - 40);
      await page.mouse.down();
      await page.mouse.move(minX - 20, Math.min(...ys) - 20);
      await page.mouse.move(midX, Math.max(...ys) + 40);
      await page.mouse.up();
      const left = screen.filter((e) => e.s.x < midX).map((e) => e.id).sort();
      expect(left).toHaveLength(2);
      await expect.poll(async () => selectedVertexIds(page)).toEqual(left);
      // 右の隅は選んでいないが、左の隅から掴める距離にある。
      const right = screen.find((e) => e.s.x > midX)!;
      await page.mouse.move(right.s.x, right.s.y);
      await page.mouse.down();
      await page.mouse.move(right.s.x + 10, right.s.y);
      await page.mouse.move(right.s.x + 20, right.s.y);
      await page.mouse.up();
      await expect
        .poll(async () => changedVertexIds(before, await committedVertices(page, featureId)))
        .toEqual([right.id]);
    } finally {
      await app.close();
    }
  });
});

test.describe('増分 8A の手直し — Escape・上限のズーム・一覧の止め方・行と地図の結びつき', () => {
  test('頂点のドラッグ中に Escape を押すと元の位置へ戻り、離しても何も確定しない（V9）', async () => {
    const { app, page } = await launchApp();
    try {
      const { corners } = await commitOneFace(page);
      await armVertexTool(page);
      await expect.poll(async () => (await vertexHandlePositions(page)).length).toBe(4);
      const [vx, vy] = corners[0]!;
      await page.mouse.click(vx, vy);
      await expect(page.getByTestId('app-active-vertex')).toHaveText(/\S/);
      const selected = ((await page.getByTestId('app-active-vertex').textContent()) ?? '').trim();
      const featureId = await activeFeature(page);
      const before = await committedVertices(page, featureId);
      const handlesBefore = (await vertexHandlePositions(page)).map(key).sort();
      const undoBefore = await page.getByTestId('app-can-undo').textContent();
      await page.mouse.move(vx, vy);
      await page.mouse.down();
      await page.mouse.move(vx + 20, vy + 20);
      await page.mouse.move(vx + 40, vy + 40);
      await expect
        .poll(async () => (await vertexHandlePositions(page)).map(key).sort())
        .not.toEqual(handlesBefore);
      await page.keyboard.press('Escape');
      await expect
        .poll(async () => (await vertexHandlePositions(page)).map(key).sort())
        .toEqual(handlesBefore);
      await page.mouse.move(vx + 60, vy + 60);
      await page.mouse.up();
      // 離しても確定しない。Escape はドラッグの取り消しに使われるので、選択も残る。
      expect(changedVertexIds(before, await committedVertices(page, featureId))).toEqual([]);
      await expect(page.getByTestId('app-can-undo')).toHaveText(undoBefore ?? '');
      await expect(page.getByTestId('app-active-vertex')).toHaveText(selected);
      expect((await vertexHandlePositions(page)).map(key).sort()).toEqual(handlesBefore);
    } finally {
      await app.close();
    }
  });

  test('ズームの上限まで寄っても印が上限で出ないときは、［拡大］を出さず「拡大すると出ます」も言わない', async () => {
    const { app, page } = await launchApp();
    try {
      await openVertexCandidatesOnTinySquare(page);
      await page.keyboard.press('Escape');
      // 一辺 0.05° の四角はズームの上限でも数 px なので、4 隅が全部視野に入ったまま。
      await setVertexMarkerCap(page, 3);
      try {
        const next = page.getByTestId('option-bar-next-step');
        const atLimit = (): Promise<boolean> => next.textContent().then((text) => text?.includes('これ以上拡大できません。') === true);
        for (let i = 0; i < 40 && !(await atLimit()); i += 1) {
          const beforeZoom = (await liveCamera(page)).zoom;
          await page.keyboard.press('Control+=');
          await expect.poll(async () => (await liveCamera(page)).zoom > beforeZoom || (await atLimit())).toBe(true);
        }
        await expect(next).toContainText('頂点が 4 あり、上限 3 のため頂点の印を表示していません。これ以上拡大できません。');
        await expect(next).not.toContainText('拡大すると表示されます');
        await expect(page.getByTestId('option-bar-next-action-handle-cap-zoom')).toHaveCount(0);
        // この四角だけの「全体表示」は上限まで拡大されるので、縮小で確かめる。
        await page.keyboard.press('Control+-');
        await expect(next).toContainText('拡大すると表示されます');
        await expect(page.getByTestId('option-bar-next-action-handle-cap-zoom')).toBeVisible();
      } finally {
        await setVertexMarkerCap(page, 2000);
      }
    } finally {
      await app.close();
    }
  });

  test('一覧が出ている間の Delete・Ctrl+Z は止まり、止めた理由が状態行に出る（設計書 §D.4 のまま）', async () => {
    const { app, page } = await launchApp();
    try {
      await openVertexCandidatesOnTinySquare(page);
      const featureId = await activeFeature(page);
      const before = await committedVertices(page, featureId);
      const result = page.getByTestId('statusbar-result');
      // 一覧の DOM が出てから、閉じる操作とキーボードの登録が走る。開いた直後に、止めるべきキーを送ると不安定になるので、
      // やり直すものが無い Ctrl+Y を送り、断りの文が出たことで登録の完了を知る。やり直せる記録が無いことは先に確かめる。
      await expect(page.getByTestId('app-can-redo')).toHaveText('0');
      await expect(page.getByTestId('app-focus-owner')).toHaveText('popover');
      await expect.poll(async () => {
        await page.keyboard.press('Control+y');
        return await result.textContent();
      }).toContain(APP_STRINGS.shortcutBusyPopover(MENU_ITEM_LABELS[COMMAND_ID.EditRedo]));
      await expect(page.getByTestId('vertex-candidates')).toBeVisible();
      expect(changedVertexIds(before, await committedVertices(page, featureId))).toEqual([]);

      await page.keyboard.press('Delete');
      await expect(result).toContainText('「削除」は現在使用できません');
      await expect(result).toContainText('閉じてから');
      expect(changedVertexIds(before, await committedVertices(page, featureId))).toEqual([]);
      await page.keyboard.press('Control+z');
      await expect(result).toContainText('「元に戻す」は現在使用できません');
      await expect(page.getByTestId('vertex-candidates')).toBeVisible();
      expect(changedVertexIds(before, await committedVertices(page, featureId))).toEqual([]);
    } finally {
      await app.close();
    }
  });

  test('一覧の行に乗っている間だけ、地図の上でその頂点が輪で囲まれる', async () => {
    const { app, page } = await launchApp();
    try {
      await openVertexCandidatesOnTinySquare(page);
      const base = (await primitiveCounts(page)).line;
      const row = page.getByTestId('vertex-candidates').locator('button[data-feature-id]').nth(1);
      await row.hover();
      await expect.poll(async () => (await primitiveCounts(page)).line).toBe(base + 1);
      expect((await vertexHandlePositions(page)).length).toBe(4);
      await page.getByTestId('vertex-candidates').locator('.vertex-candidates__head').hover();
      await expect.poll(async () => (await primitiveCounts(page)).line).toBe(base);
      await row.hover();
      await expect.poll(async () => (await primitiveCounts(page)).line).toBe(base + 1);
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await primitiveCounts(page)).line).toBe(base);
    } finally {
      await app.close();
    }
  });
});

test.describe('増分 8A — 実データ（デーレ界）の密度で頂点を狙う（V9）', () => {
  test.skip(
    !existsSync(canonicalPath),
    `実データが無い (${canonicalPath})。DERLE_TMAP_DIR で置き場を指定する`,
  );

  async function withRealData(body: (page: Page) => Promise<void>): Promise<void> {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-inc8a-'));
    const workingCopy = join(workDir, REAL_DATA_FILE);
    copyFileSync(canonicalPath, workingCopy);
    const canonicalBefore = statSync(canonicalPath);
    const { app, page } = await launchAppWithProject(workingCopy);
    try {
      await body(page);
    } finally {
      await app.close();
      rmSync(workDir, { recursive: true, force: true });
    }
    const canonicalAfter = statSync(canonicalPath);
    expect(canonicalAfter.size).toBe(canonicalBefore.size);
    expect(canonicalAfter.mtimeMs).toBe(canonicalBefore.mtimeMs);
  }

  async function selectByName(page: Page, name: string): Promise<void> {
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('unified-list-filter').fill(name);
    const row = page.locator('[data-testid^="feature-list-item-"]').filter({ hasText: name }).first();
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
  }

  // 一覧が出る点 A・B（B は A の一覧の矩形の外）を探し、A の一覧が出たまま B を押しても、一覧が無い状態から B を
  // 押したのと同じ結果になることを確かめる。B が一覧の矩形の上にあれば、行を押したことになって別の頂点が選ばれる。
  // これは不具合ではない（行を押せばその頂点を選ぶのが正しい）。一覧の外の押下はそのまま地図に届く。
  test('B86: 一覧が出たまま一覧の外の点を押すと、素の状態から押したのと同じ結果になる', async () => {
    test.setTimeout(240_000);
    await withRealData(async (page) => {
      await armVertexTool(page);
      const map = (await page.getByTestId('map-input-layer').boundingBox())!;
      const cx = map.x + map.width / 2;
      const cy = map.y + map.height / 2;
      const list = page.getByTestId('vertex-candidates');
      const vertexNow = async (): Promise<string> =>
        ((await page.getByTestId('app-active-vertex').textContent()) ?? '').trim();
      const rowsNow = async (): Promise<string[]> =>
        list.locator('[data-testid^="vertex-candidate-v"]').evaluateAll((els) =>
          els.map((e) => e.getAttribute('data-testid') ?? ''),
        );
      const fresh = async (): Promise<void> => {
        for (let i = 0; i < 4; i += 1) await page.keyboard.press('Escape');
        await expect(list).toHaveCount(0);
        // Escape をくり返すとツールが「選択」へ戻るので、選び直す。
        await armVertexTool(page);
      };

      interface Spot {
        readonly x: number;
        readonly y: number;
        readonly box: { x: number; y: number; width: number; height: number };
        readonly vertex: string;
        readonly feature: string;
        readonly rows: string[];
      }
      const spots: Spot[] = [];
      for (const dy of [-120, -60, 0, 60, 120]) {
        for (const dx of [-240, -180, -120, -60, 0, 60, 120, 180, 240]) {
          await fresh();
          await page.mouse.click(cx + dx, cy + dy);
          if ((await list.count()) === 0) continue;
          spots.push({
            x: cx + dx,
            y: cy + dy,
            box: (await list.boundingBox())!,
            vertex: await vertexNow(),
            feature: await activeFeature(page),
            rows: await rowsNow(),
          });
        }
      }
      const outside = (s: Spot, p: { x: number; y: number }): boolean =>
        p.x < s.box.x - 4 ||
        p.x > s.box.x + s.box.width + 4 ||
        p.y < s.box.y - 4 ||
        p.y > s.box.y + s.box.height + 4;
      let pair: { a: Spot; b: Spot } | null = null;
      for (const a of spots) {
        const b = spots.find((s) => s !== a && outside(a, s) && s.vertex !== a.vertex);
        if (b !== undefined) {
          pair = { a, b };
          break;
        }
      }
      expect(pair, `一覧が出る点が 2 つ見つからない（見つかった点 ${String(spots.length)}）`).not.toBeNull();
      const { a, b } = pair!;
      expect(b.feature).toBe('');

      await fresh();
      await page.mouse.click(a.x, a.y);
      await expect(list).toHaveCount(1);
      await page.mouse.click(b.x, b.y);
      await expect(list).toHaveCount(1);
      expect(await vertexNow()).toBe(b.vertex);
      expect(await activeFeature(page)).toBe(b.feature);
      expect(await rowsNow()).toEqual(b.rows);
    });
  });

  test('バアカ（601 頂点）: 全体表示のまま、候補一覧から選んだ頂点を掴める', async () => {
    test.setTimeout(180_000);
    await withRealData(async (page) => {
      await armVertexTool(page);
      await selectByName(page, 'バアカ');
      await page.getByTestId('map-fit-all').click();
      await expect.poll(async () => (await vertexHandlePositions(page)).length, {
        timeout: 20_000,
      }).toBeGreaterThan(100);
      const target = await handleNearMapCentre(page);
      const { usedList } = await grabTargetedVertex(page, target, 'inward');
      // 全体表示では隣の頂点まで 1px 未満なので、必ず一覧を通っている。
      expect(usedList).toBe(true);
    });
  });

  test('領域01（2,230 頂点）: 全体表示では理由と［拡大］が出て、［拡大］のあと狙った頂点を掴める', async () => {
    test.setTimeout(180_000);
    await withRealData(async (page) => {
      await armVertexTool(page);
      await selectByName(page, 'ヴィオニア大陸付近の領域01');
      await page.getByTestId('map-fit-all').click();
      const next = page.getByTestId('option-bar-next-step');
      await expect(next).toContainText('頂点が 2,230 あり、上限 2,000 のため頂点の印を表示していません。拡大すると表示されます。');
      await expect.poll(async () => (await vertexHandlePositions(page)).length).toBe(0);
      await page.getByTestId('option-bar-next-action-handle-cap-zoom').click();
      await expect.poll(async () => (await vertexHandlePositions(page)).length, {
        timeout: 20_000,
      }).toBeGreaterThan(0);
      await expect(next).not.toContainText('上限 2,000');
      const target = await handleNearMapCentre(page);
      await grabTargetedVertex(page, target, 'inward');
    });
  });

  // 測量中に地図を動かすと視野内の頂点の数が変わるが、頂点の印の上限の通知や、選択のツールの案内に置き換わらない。
  test('領域01 を選んだまま測ると、地図を動かしても寄っても、次の一手は測るの案内のまま', async () => {
    test.setTimeout(180_000);
    await withRealData(async (page) => {
      await armVertexTool(page);
      await selectByName(page, 'ヴィオニア大陸付近の領域01');
      await page.getByTestId('map-fit-all').click();
      const next = page.getByTestId('option-bar-next-step');
      const zoomAction = page.getByTestId('option-bar-next-action-handle-cap-zoom');
      await expect(next).toContainText('上限 2,000');

      await page.getByTestId('survey-toggle').click();
      await expect(page.getByTestId('survey-input-layer')).toBeVisible();
      const idle = SURVEY_STRINGS.nextStepIdle;
      await expect(next).toContainText(idle);
      await expect(zoomAction).toHaveCount(0);

      const box = (await page.getByTestId('map-input-layer').boundingBox())!;
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      // 視野内の頂点の数を変える。
      for (let i = 0; i < 2; i += 1) {
        const before = await liveCamera(page);
        await page.mouse.move(cx, cy);
        await page.mouse.wheel(0, -120);
        await expect.poll(async () => (await liveCamera(page)).zoom).toBeGreaterThan(before.zoom);
        await expect(next).toContainText(idle);
        await expect(zoomAction).toHaveCount(0);
      }
      for (let i = 0; i < 12; i += 1) {
        const before = await liveCamera(page);
        await page.mouse.move(cx, cy);
        await page.mouse.down({ button: 'middle' });
        await page.mouse.move(cx + 60, cy + 20, { steps: 4 });
        await page.mouse.up({ button: 'middle' });
        await expect
          .poll(async () => (await liveCamera(page)).centerLon)
          .not.toBe(before.centerLon);
        await expect(next).toContainText(idle);
        await expect(zoomAction).toHaveCount(0);
      }
      await page.mouse.click(cx, cy);
      await expect(next).toContainText('終点を指定');
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, 120);
      await page.mouse.wheel(0, 120);
      await expect(next).toContainText('終点を指定');
      await expect(zoomAction).toHaveCount(0);
    });
  });
});
