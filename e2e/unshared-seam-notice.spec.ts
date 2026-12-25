// B324: 本物の読み込み（ZIP→整合性検査→反映→状態行）で、知らせだけでは修復を聞かない。
// 境の件数は、開いた記録を画面に出した後で数えるので、知らせは開いた少し後に出る。「出ない」は、開いた後の操作を
// 済ませてから読む（開いた直後に読むと、数え終わる前なので何もしなくても通る）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { REPAIR_STRINGS, INCONSISTENCY_LABEL_TEXT } from '../src/ui/file-ops/strings';
import { committedVertices, jumpToYear, launchApp, loadProject, projectStats } from './helpers';

function writeFixture(name:string, kind:'notice'|'clean'|'repair'){
  const a=leafTile('A',0,0,10,10);
  const b=leafTile('B',10,0,10,10,undefined,kind==='clean'?[a]:[]);
  // 同じ座標の別IDに加え、日付変更線のT字（共通端点は無い）。
  const w=leafTile('W',170,70,10,15);
  const e=leafTile('E',-180,73,5,9);
  const histories=[
    history('A',[{year:1000,features:[a.feature],vertices:a.vertices}]),
    history('B',[{year:1000,features:[b.feature],vertices:kind==='repair'?b.vertices.filter((_,i)=>i!==1):b.vertices}]),
  ];
  if(kind==='notice')histories.push(
    history('W',[{year:1000,features:[w.feature],vertices:w.vertices}]),
    history('E',[{year:1000,features:[e.feature],vertices:e.vertices}]),
  );
  const path=test.info().outputPath(name+'.gimoza');
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,buildTmap({manifest:serialize({...buildEmptyProject(),histories}),baseMapImage:new Uint8Array()}));
  return {path,a,b};
}

test('通知だけの境界2組は板を出さず開く、IDと座標は変えず、正常な次のファイルで知らせを消す',async()=>{
  const given=writeFixture('notice','notice'),clean=writeFixture('clean','clean');
  const {app,page}=await launchApp();
  try{
    expect(await loadProject(page,given.path)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    const status=page.getByTestId('statusbar-result');
    await expect(status).toContainText(REPAIR_STRINGS.unsharedSeams(2));
    expect((await status.textContent())?.split(INCONSISTENCY_LABEL_TEXT.unsharedSeam)).toHaveLength(2);
    await jumpToYear(page,1200);
    const expected=(vertices:typeof given.a.vertices)=>new Map(vertices.map(v=>[String(v.id),v.coordinate]));
    expect(await committedVertices(page,'A')).toEqual(expected(given.a.vertices));
    expect(await committedVertices(page,'B')).toEqual(expected(given.b.vertices));
    await expect.poll(async()=> (await projectStats(page)).featureCount).toBe(4);
    expect(await loadProject(page,clean.path)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await expect(status).not.toContainText(INCONSISTENCY_LABEL_TEXT.unsharedSeam);
    await jumpToYear(page,1300);
    await expect.poll(async()=> (await projectStats(page)).featureCount).toBe(2);
    await expect(status).not.toContainText(INCONSISTENCY_LABEL_TEXT.unsharedSeam);
  }finally{await app.close();}
});

test('本当に修復が必要な行のみ聞く。境の片側が修復で除外されたら通知しない',async()=>{
  const given=writeFixture('repair','repair');
  const {app,page}=await launchApp();
  try{
    const loading=loadProject(page,given.path);
    const repair=page.getByTestId('repair-dialog');
    await expect(repair).toBeVisible();
    await expect(repair).not.toContainText(INCONSISTENCY_LABEL_TEXT.unsharedSeam);
    await page.getByTestId('repair-apply').click();
    expect(await loading).toBe('loaded');
    await expect(repair).toHaveCount(0);
    await expect(page.getByTestId('statusbar-result')).not.toContainText(INCONSISTENCY_LABEL_TEXT.unsharedSeam);
    await jumpToYear(page,1200);
    await expect.poll(async()=> (await projectStats(page)).featureCount).toBe(1);
    await expect(page.getByTestId('statusbar-result')).not.toContainText(INCONSISTENCY_LABEL_TEXT.unsharedSeam);
  }finally{await app.close();}
});
