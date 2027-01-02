// B689: 1100年でドラッグし、1300年だけの重なりで相手を残す。より新しい年の輪郭が戻っていれば反映を
// 表示しない。
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { FEATURE_KIND, withLeafShape } from '../src/domain/feature';
import { asRingId, asVertexId } from '../src/domain/ids';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { APP_STRINGS } from '../src/ui/shell/strings';
import { committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, worldToClient } from './helpers';
import { writeProjectFile } from './fixtures/project-file';

for (const kind of ['vertex','move'] as const) {
  test(`B689: ${kind} の移動後、1300年の輪郭が元へ戻ったら後年反映の知らせを出さない`, async () => {
    const a = leafTile('a', 0, 0, 20, 20);
    const b = leafTile('b', 20, -10, 20, 40);
    if (a.feature.kind !== FEATURE_KIND.Leaf) throw new Error('fixture');
    const newer = kind === 'vertex' ? a.vertices : a.vertices.map((v,i) =>
      i === 2 ? v : createVertex(asVertexId(`later-${i}`),v.coordinate));
    const later = withLeafShape(a.feature,
      createShape([createTerritoryRing(asRingId('r-a-later'), newer.map(v=>v.id))]));
    const path = writeProjectFile('carry-move.gimoza', {
      histories:[
        history('a',[{year:1000,features:[a.feature],vertices:a.vertices},
          {year:1300,features:[{...later,attributes:{...later.attributes,name:'後の名'}}],vertices:newer}]),
        history('b',[{year:1300,features:[b.feature],vertices:b.vertices}]),
      ],
    });
    const {app,page}=await launchApp();
    try {
      expect(await loadProject(page,path)).toBe('loaded');
      await enterEditMode(page);
      await jumpToYear(page,1300);
      const coords = async () => [...(await committedVertices(page,'a')).values()]
        .map(({lon,lat})=>`${lon},${lat}`).sort();
      const square = ['0,0','0,20','20,0','20,20'];
      expect(await coords()).toEqual(square);
      await jumpToYear(page,1100);
      // 吸着を切って、移動による座標の変化と競合解決だけを見る。
      await page.getByTestId('tool-add.area').click();
      await page.getByTestId('option-snap-button').click();
      if (await page.getByTestId('snap-enabled').isChecked()) await page.getByTestId('snap-enabled').uncheck();
      if (await page.getByTestId('option-snap-button').getAttribute('aria-expanded') === 'true') await page.getByTestId('option-snap-button').click();
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('feature-list-item-a').click();
      await page.getByTestId(`tool-edit.${kind}`).click();
      const from = await worldToClient(page,kind==='vertex'?{lon:20,lat:20}:{lon:10,lat:10});
      const to = await worldToClient(page,kind==='vertex'?{lon:28,lat:20}:{lon:18,lat:10});
      await page.mouse.move(from.x,from.y);
      await page.mouse.down();
      await page.mouse.move(to.x,to.y,{steps:10});
      await page.mouse.up();
      const dialog=page.getByTestId('conflict-dialog');
      await expect(dialog).toBeVisible();
      const choices=dialog.locator('input[data-testid^="policy-"][data-testid$="-b"]');
      expect(await choices.count()).toBeGreaterThan(0);
      for (const choice of await choices.all()) await choice.check();
      await page.getByTestId('conflict-apply').click();
      await expect(dialog).toHaveCount(0);
      const result=page.getByTestId('statusbar-result');
      await expect(result).toContainText('重なりを解消しました');
      await expect(result).not.toContainText(APP_STRINGS.vertexCarriedForward('1100年','1300年',1));
      expect(await coords()).not.toEqual(square);
      await jumpToYear(page,1300);
      expect(await coords()).toEqual(square);
      await jumpToYear(page,1000);
      expect(await coords()).toEqual(square);
    } finally {
      await app.close();
    }
  });
}
