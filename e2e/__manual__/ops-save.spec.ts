// マニュアルの操作の章「保存」の録画（型は `ops-draw.spec.ts`。部品は `ops.ts`）。
//
// 録り直しは 2 行:
//   npm run build
//   npm run e2e:manual -- e2e/__manual__/ops-save.spec.ts
//
// 筋書き:
//   準備（録画の外）: ops-base の写し（ops-base.gimoza）を開き、1950 年を表示し、地図を寄せる。
//   録画: 鍵を開ける → 地図でチェコを選び、右の欄で種別を打ち替えて［1950年に錨を作って保存］（題の横に未保存の
//         印が付く）→ Ctrl+S → 上書き保存の確認で［上書き保存する］→ 印が消える → ［ファイル］→［名前を付けて
//         保存］で別の名前のファイルに書く（題がその名前になる）。
//   検査（録画の後）: 開いたファイル（上書き保存した物）と、名前を付けて保存したファイルを読み直し、どちらも
//         チェコの種別が 1949 年は元のまま・1950 年は打ったとおりで、データ整合性チェックの食い違いが 0。

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename } from 'node:path';

import { expect } from '@playwright/test';

import { OVERWRITE_STRINGS } from '../../src/ui/file-ops/strings';
import { EDIT_PLAN_STRINGS } from '../../src/ui/property/edit-plan-strings';
import { CZECH, OPS_SAMPLE_ID, OPS_YEAR, openOpsBase } from './ops';
import { recordScenario } from './recorder';
import { expectSampleFileClean, featuresAtTime, readProjectFile, readSavedSample, sampleStartIn, timeDigest } from './sample';
import { propertyField } from './edit-steps';
import { saveAsFromMenu, unlockEditing } from './steps';
import { whenText } from './when';
import { verifySampleBytes } from '../../manual/tools/verify';

const IN_CZECH = { lon: 15.5, lat: 49.8 } as const;
const OLD_KIND = '国';
const NEW_KIND = '共和国';
const SAVED_FILE = 'ops-save-copy.gimoza';
const OPENED_FILE = `${OPS_SAMPLE_ID}.gimoza`;

recordScenario('ops-save', {
  savedFileName: SAVED_FILE,
  prepare: async (page, files) => {
    await openOpsBase(page, files);
  },
  act: async (ctx) => {
    const { page } = ctx;
    const identity = page.getByTestId('app-identity-file');
    const dirty = page.getByTestId('app-identity-dirty');
    const result = page.getByTestId('statusbar-result');
    ctx.mark('始まりの姿');
    await expect(identity).toHaveText(OPENED_FILE);
    await expect(dirty).toHaveCount(0);
    await ctx.pause(1500);
    await unlockEditing(ctx, { label: '鍵を開ける' });
    await ctx.pause(600);
    await ctx.click(await ctx.mapPoint(IN_CZECH), { label: '地図でチェコを選ぶ' });
    await expect(page.getByTestId('app-active-feature')).toHaveText(CZECH);
    await ctx.pause(800);
    const kind = propertyField(ctx, 'kindLabel');
    await ctx.scrollUntilVisible(kind, page.getByTestId('property-panel-body'));
    await expect(kind).toHaveValue(OLD_KIND);
    await ctx.type(kind, NEW_KIND, { label: '種別を打ち替える' });
    const save = page.getByTestId('save-button');
    await expect(save).toHaveText(EDIT_PLAN_STRINGS.saveLabelNewAnchor(whenText(OPS_YEAR)));
    await ctx.click(save, { label: `${String(OPS_YEAR)}年に錨を作成して保存` });
    await expect(save).toBeDisabled();
    await expect(dirty).toBeVisible();
    ctx.mark('未保存の印');
    await ctx.pause(2500);

    // 上書き保存（Ctrl+S）。確認の板で行き先を確かめてから書く。
    await ctx.press('Control+s', { label: 'Ctrl+S で上書き保存' });
    const board = page.getByTestId('overwrite-dialog');
    await expect(board).toBeVisible();
    await expect(page.getByTestId('overwrite-body')).toHaveText(OVERWRITE_STRINGS.body(OPENED_FILE));
    // ダイアログは保存先のフルパスを表示する。利用者のフォルダ名（短い名前の ~ を含む）が映っていないこと
    // （recorder.ts の manualWorkRoot）。
    const shownPath = page.getByTestId('overwrite-path');
    await expect(shownPath).not.toContainText(basename(homedir()));
    await expect(shownPath).not.toContainText('~');
    await ctx.pause(3000);
    await ctx.click(page.getByTestId('overwrite-confirm'), { label: '上書き保存する' });
    await expect(board).toHaveCount(0);
    await expect(result).toContainText(OVERWRITE_STRINGS.saved(OPENED_FILE));
    await expect(dirty).toHaveCount(0);
    await ctx.pause(2500);

    // 名前を付けて保存。
    await ctx.press('Escape', { label: '選びを外す' });
    await ctx.pause(600);
    await saveAsFromMenu(ctx, SAVED_FILE, { label: '名前を付けて保存' });
    await ctx.pause(2500);
  },
  verify: async (page, files) => {
    await expect(page.getByTestId('app-identity-file')).toHaveText(SAVED_FILE);
    const { report, saved, pristine } = readSavedSample(files, OPS_SAMPLE_ID);
    expectSampleFileClean(report);
    const openedPath = sampleStartIn(files, OPS_SAMPLE_ID).openedPath;
    expectSampleFileClean(verifySampleBytes(readFileSync(openedPath), undefined));
    const overwritten = readProjectFile(openedPath);
    const kindAt = (p: typeof saved, year: number) => featuresAtTime(p, year).find((f) => f.id === CZECH)?.kindLabel;
    for (const [what, p] of [
      ['上書き保存したファイル', overwritten],
      ['名前を付けて保存したファイル', saved],
    ] as const) {
      expect(kindAt(p, OPS_YEAR - 1), `${what}の${whenText(OPS_YEAR - 1)}の種別`).toBe(OLD_KIND);
      expect(kindAt(p, OPS_YEAR), `${what}の${whenText(OPS_YEAR)}の種別`).toBe(NEW_KIND);
      expect(timeDigest(p, OPS_YEAR - 1), `${what}の${whenText(OPS_YEAR - 1)}の姿`).toBe(timeDigest(pristine, OPS_YEAR - 1));
    }
    expect(timeDigest(overwritten, OPS_YEAR), '2 つのファイルの 1950 年の姿').toBe(timeDigest(saved, OPS_YEAR));
  },
});
