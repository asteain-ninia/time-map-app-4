// r3/r4 の小さい対照。B491 の実際の重なりを取りやめた後、次の面へ進める。
import { expect, test } from '@playwright/test';

import { drawFace, jumpToYear, launchApp, loadProject, projectStats, worldToClient, type ScreenPoint } from '../helpers';
import { writeProject } from '../many-anchors';
import { armExplorationArea, commitExplorationFace } from './explore-add-flow';

test('探索：重なりを取りやめた面を次の面のために明示的に破棄し、保存が終わるまで待つ', async () => {
  const path = writeProject(undefined, 1);
  const { app, page } = await launchApp();
  const findings: { kind: string; detail: string }[] = [];
  const record = (kind: string, detail: string) => findings.push({ kind, detail });
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1000);
    const before = await projectStats(page);
    await armExplorationArea(page, record);

    // conflict-apply-cancel.spec.ts と同じ、b を横切る既知の輪。
    const corners: ScreenPoint[] = [];
    for (const [lon, lat] of [[-100, 60], [-25, 60], [-25, -60], [-100, -60]] as const) {
      const p = await worldToClient(page, { lon, lat });
      corners.push([p.x, p.y]);
    }
    await drawFace(page, corners, { name: '取りやめる面', waitForSelection: false });
    await expect(page.getByTestId('conflict-dialog')).toBeVisible();
    await page.getByTestId('conflict-cancel').click();
    await expect(page.getByTestId('conflict-dialog')).toHaveCount(0);
    await expect(page.getByTestId('add-vertex-count')).toHaveText('4');

    // 描きかけがあるまま面の道具を押すと、破棄の確認が開く。
    const area = page.getByTestId('tool-add.area');
    await area.click();
    await expect(page.getByTestId('add-draft-discard-confirm')).toBeVisible();
    await expect(area).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('add-draft-discard-no').click();
    await expect(page.getByTestId('add-vertex-count')).toHaveText('4');
    expect((await projectStats(page)).historyCount).toBe(before.historyCount);

    // r3/r4 と同じ口で、離れた次の面を新しい描画として始める。
    const centre = await worldToClient(page, { lon: 60, lat: 0 });
    const edge = await worldToClient(page, { lon: 68, lat: 0 });
    const half = Math.abs(edge.x - centre.x);
    const next = await commitExplorationFace(page, record, centre.x, centre.y, half, { name: '次の面' });
    expect(next).toBe('committed');
    expect(findings.map((f) => f.kind)).toEqual(['add-rearm-discard']);
    await expect(page.getByTestId('add-draft-discard-confirm')).toHaveCount(0);
    await expect(page.getByTestId('add-tool')).toHaveAttribute('data-phase', 'idle');
    expect((await projectStats(page)).historyCount).toBe(before.historyCount + 1);

    // 正常保存後の構え直しは確認なし。新たな面を同じ座標に足さない。
    await armExplorationArea(page, record);
    await expect(page.getByTestId('add-vertex-count')).toHaveText('0');
    expect(findings.map((f) => f.kind)).toEqual(['add-rearm-discard']);
  } finally {
    await app.close();
  }
});
