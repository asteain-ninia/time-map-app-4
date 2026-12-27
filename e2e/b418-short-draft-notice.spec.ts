import { expect, test, type Page } from '@playwright/test';
import { DRAFT_DISCARD_STRINGS } from '../src/ui/shell/strings';
import {
  addInputLayerBox,
  armAddAreaTool,
  commitOneFace,
  committedVertices,
  enterEditMode,
  launchApp,
  projectStats,
  targetSelectedFace,
} from './helpers';

const tools = [
  { id: 'edit.knife', countId: 'knife-cut-count', dialog: 'knife-draft-discard-confirm', points: 1 },
  { id: 'edit.ring', countId: 'ring-edit-vertex-count', dialog: 'ring-edit-draft-discard-confirm', points: 2 },
  { id: 'edit.drill', countId: 'drill-vertex-count', dialog: 'drill-draft-discard-confirm', points: 2 },
  { id: 'add.line', countId: 'add-vertex-count', dialog: 'add-draft-discard-confirm', points: 1 },
  { id: 'add.area', countId: 'add-vertex-count', dialog: 'add-draft-discard-confirm', points: 2 },
] as const;

async function arm(page: Page, tool: (typeof tools)[number], cx: number, cy: number) {
  if (tool.id === 'add.area' || tool.id === 'add.line') {
    if (tool.id === 'add.area') await armAddAreaTool(page);
    else await page.getByTestId('tool-add.line').click();
    const box = await addInputLayerBox(page);
    const x = Math.round(box.x + box.width * 0.75);
    const y = Math.round(box.y + box.height * 0.25);
    await page.mouse.click(x, y);
    if (tool.points === 2) await page.mouse.click(x + 35, y + 15);
  } else {
    await page.getByTestId(`tool-${tool.id}`).click();
    await targetSelectedFace(page, tool.id, cx, cy);
    await page.mouse.click(tool.id === 'edit.knife' ? cx - 200 : cx - 35, cy - 30);
    if (tool.points === 2) await page.mouse.click(cx + 35, cy - 30);
  }
  await expect(page.getByTestId(tool.countId)).toHaveText(String(tool.points));
}

for (const tool of tools) {
  for (const destination of ['lock', 'survey', 'toolbar-off'] as const) {
    if (tool.id === 'add.line' && destination !== 'toolbar-off') continue;
    test(`B418: ${tool.id} → ${destination} の短い下書きは捨てた点数を知らせる`, async () => {
      const { app, page } = await launchApp();
      try {
        const { faceId, cx, cy } = await commitOneFace(page);
        await enterEditMode(page);
        const dismiss = page.getByTestId('statusbar-result-dismiss');
        if (await dismiss.isVisible()) await dismiss.click();
        const before = await projectStats(page);
        const vertices = await committedVertices(page, faceId);
        await arm(page, tool, cx, cy);

        const button = page.getByTestId(destination === 'lock' ? 'mode-view' :
          destination === 'survey' ? 'survey-toggle' : `tool-${tool.id}`);
        if (destination === 'toolbar-off') await expect(button).toHaveAttribute('aria-pressed', 'true');
        await button.click();
        await expect(button).toHaveAttribute('aria-pressed', destination === 'toolbar-off' ? 'false' : 'true');
        await expect(page.getByTestId(tool.dialog)).toHaveCount(0);
        await expect(page.getByTestId(tool.countId)).toHaveCount(0);
        expect(await projectStats(page)).toEqual(before);
        expect(await committedVertices(page, faceId)).toEqual(vertices);
        await expect(page.getByTestId('statusbar-result')).toHaveText(
          DRAFT_DISCARD_STRINGS.discarded(tool.points) + '×',
          { timeout: 2000 },
        );
      } finally {
        await app.close();
      }
    });
  }
}
