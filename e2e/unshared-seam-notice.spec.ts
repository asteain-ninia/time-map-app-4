// B324: 本物の読み込み（ZIP→整合性検査→反映→状態行）で、通知だけでは修復の確認を出さない。境の件数は、開いた
// 記録を画面に表示した後で数えるので、通知は開いた少し後に表示される。「出ない」の確認は、開いた後の操作を
// 済ませてから読み取る（開いた直後に確認すると、数え終わる前なので何もしなくても通る）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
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


/** D の境へ250年に接するN。300年にDの国が始まる前だけ接する場合と、後も接する場合。 */
function writeExistenceFixture(name: string, stays: boolean): string {
  const d = leafTile('D', -50, 0, 10, 10, 'P');
  const nNear = leafTile('N', -40, 2, 10, 4);
  const nFar = leafTile('N', -35, 2, 10, 4);
  const a = leafTile('A', 40, 0, 10, 10);
  const b = leafTile('B', 50, 0, 10, 10);
  const histories = [
    history('D', [{ year: 200, features: [{ ...d.feature, directDomain: true }], vertices: d.vertices }]),
    history('P', [{ year: 300, features: [aggregate('P')], vertices: [] }]),
    history('N', [
      { year: 200, features: [nFar.feature], vertices: nFar.vertices },
      { year: 250, features: [nNear.feature], vertices: nNear.vertices },
      ...(stays ? [] : [{ year: 300, features: [nFar.feature], vertices: nFar.vertices }]),
    ]),
    history('A', [{ year: 200, features: [a.feature], vertices: a.vertices }]),
    history('B', [{ year: 200, features: [b.feature], vertices: b.vertices }]),
  ];
  const path = test.info().outputPath(name + '.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize({ ...buildEmptyProject(), histories }), baseMapImage: new Uint8Array() }));
  return path;
}

test('B324: 地図に存在しない直轄領の境は知らせず、実在する年の境は知らせる', async () => {
  const off = writeExistenceFixture('absent-domain', false);
  const on = writeExistenceFixture('present-domain', true);
  const { app, page } = await launchApp();
  try {
    for (const [path, count] of [[off, 1], [on, 2]] as const) {
      expect(await loadProject(page, path)).toBe('loaded');
      await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
      // 別の面の実在する境の知らせを待つ。数え終わる前の「無い」を成功にしない。
      await expect(page.getByTestId('statusbar-result')).toContainText(REPAIR_STRINGS.unsharedSeams(count));
      await jumpToYear(page, 250);
      expect((await committedVertices(page, 'D')).size).toBe(0);
      await jumpToYear(page, 300);
      // 直轄領しか無い国は、直轄領と同じ形の 1 枚の面として表示する（B252・B259）。
      expect((await committedVertices(page, 'P')).size).toBe(4);
      expect((await committedVertices(page, 'D')).size).toBe(0);
      await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    }
  } finally { await app.close(); }
});
