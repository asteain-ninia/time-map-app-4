// バックアップの世代から戻す・壊れたファイルを修復する・自動保存を設定する、を実アプリで確かめる。
//
// 名前を付けて保存の行き先は `E2E_SAVE_AS_PATH`、「開く」ダイアログの答えは `E2E_OPEN_PATH` で渡す（OS の
// ダイアログは Playwright から操作できない）。行き先は起動ごとに 1 つなので、戻したあとの保存が新しいファイルに
// なることは、別の行き先で起動し直して見分ける。
//
// 保存の完了は、世代のファイルが新しく 1 つできたことと、未保存の印が消えたことで待つ。状態行の「保存しました」は
// 前回の文が残っているので、待ちの印にならない。世代の数は、間引きが終わるまで `expect.poll` で待って数える。

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { test, expect, type Page } from '@playwright/test';

import { commitOneFace, enterEditMode, launchApp, loadProject, openSettings, renameProject } from './helpers';
import { FRESH_LAUNCH } from './shared-launch';

/** `dir` にある `baseName` の世代のファイル名（古い順）。 */
function backupsIn(dir: string, baseName: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.startsWith(`${baseName}.bak.`))
    .sort();
}

/** Ctrl+S を押し、`target` の世代が新しく 1 つできるまで待つ。上書きの確認が出ないことも確かめる。 */
async function saveAndWaitForNewBackup(page: Page, target: string): Promise<void> {
  const dir = dirname(target);
  const base = basename(target);
  const before = new Set(backupsIn(dir, base));
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('overwrite-dialog')).toHaveCount(0);
  await expect
    .poll(() => backupsIn(dir, base).some((name) => !before.has(name)), { timeout: 15_000 })
    .toBe(true);
  // 世代は作ってから古いものを消すので、新しい世代ができた時点では保存が終わっていない。未保存の印が消えるまで
  // 待つ。
  await expect(page.getByTestId('app-identity-dirty')).toHaveCount(0);
}

async function projectName(page: Page): Promise<string> {
  await openSettings(page);
  const value = await page.getByLabel('プロジェクト名').inputValue();
  await page.getByTestId('settings-cancel').click();
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
  return value;
}

/**
 * 新規プロジェクトに面を 1 つ描き、名前を `firstName` にして `target` へ保存する。続けて `moreNames` ごとに名前を
 * 変えて上書き保存する。世代は保存のたびに作られ、古い順に `firstName`, ...`moreNames` の中身を持つ。
 */
async function saveGenerations(
  page: Page,
  target: string,
  firstName: string,
  moreNames: readonly string[],
): Promise<void> {
  await commitOneFace(page);
  await renameProject(page, firstName);
  await saveAndWaitForNewBackup(page, target);
  for (const name of moreNames) {
    await renameProject(page, name);
    await saveAndWaitForNewBackup(page, target);
  }
}

/** 設定で世代数と間隔を書く。確認が出たら確定する。 */
async function applyBackupSettings(page: Page, interval: string, generations: string): Promise<void> {
  await openSettings(page);
  await page.getByTestId('settings-tab-backup').click();
  await expect(page.getByTestId('settings-backup-interval')).toBeEnabled();
  await page.getByTestId('settings-backup-interval').fill(interval);
  await page.getByTestId('settings-backup-generations').fill(generations);
  await page.getByTestId('settings-backup-apply').click();
  // 世代数を下げたときは必ず確認が出る。上げたときは出ない。
  const confirm = page.getByTestId('backup-shrink-confirm');
  const applied = page.getByTestId('settings-backup-applied');
  await expect(confirm.or(applied)).toBeVisible();
  if (await confirm.isVisible()) await confirm.click();
  await expect(applied).toBeVisible();
  await page.getByTestId('settings-cancel').click();
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
}

async function openBackupFromMenu(page: Page): Promise<void> {
  await page.getByTestId('menu-file').click();
  const item = page.getByTestId('menu-items-file').locator('[data-command="file.openBackup"]');
  await expect(item).toBeEnabled();
  await item.click();
}

async function fileMenu(page: Page, command: 'file.new' | 'file.open'): Promise<void> {
  await page.getByTestId('menu-file').click();
  await page.getByTestId('menu-items-file').locator(`[data-command="${command}"]`).click();
}

async function expectRestoredFrom(page: Page, sourceName: string): Promise<void> {
  const identity = page.getByTestId('app-identity-file');
  await expect(identity).toHaveAttribute('data-restored', 'true');
  await expect(identity).toContainText(`${sourceName}（`);
  await expect(identity).toContainText('の世代から復旧・保存先は未確定）');
}

test.describe('自動保存からの復旧と設定（V14・V12 の④）', () => {
  test('V14 (a): 古い世代を選ぶとその中身が戻り、保存先は未確定。Ctrl+S は名前を付けて保存へ落ち、開き直しても中身は残る', { annotation: FRESH_LAUNCH }, async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-8d-restore-'));
    const original = join(workDir, 'original.gimoza');
    const restoredTarget = join(workDir, 'restored.gimoza');
    try {
      // 1 回目の起動: 名前を変えながら 3 回保存して、中身の違う世代を 3 つ作る。
      {
        const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: original } });
        try {
          await saveGenerations(page, original, '世代その1', ['世代その2', '世代その3']);
        } finally {
          await app.close();
        }
      }
      const generations = backupsIn(workDir, 'original.gimoza');
      expect(generations).toHaveLength(3);
      const backupBytes = new Map(generations.map((n) => [n, readFileSync(join(workDir, n))]));
      const originalBytes = readFileSync(original);

      // 2 回目の起動: 元のファイルを開き、編集して、2 番目に新しい世代へ戻す。
      {
        const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: restoredTarget } });
        try {
          expect(await loadProject(page, original)).toBe('loaded');
          await expect(page.getByTestId('app-identity-file')).toHaveText('original.gimoza');
          expect(await projectName(page)).toBe('世代その3');
          await renameProject(page, '戻す前の編集');

          await openBackupFromMenu(page);
          const rows = page.getByTestId('backup-row');
          await expect(rows).toHaveCount(3);
          await expect(page.getByTestId('backup-intro')).toContainText('original.gimoza');
          await expect(page.getByTestId('backup-row-saved-at').first()).toHaveText(
            /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/,
          );
          await expect(page.getByTestId('backup-row-size').first()).toHaveText(/(KB|MB|バイト)$/);
          // 地物数は一覧が出たあとで埋まる。
          await expect(page.getByTestId('backup-row-features').first()).toHaveText('1 件');

          // 2 番目に新しい行（「世代その2」を保存したときの世代）を押し、保存せずに続行する。
          await rows.nth(1).click();
          await expect(page.getByTestId('backup-dialog')).toHaveCount(0);
          await expect(page.getByTestId('unsaved-dialog')).toBeVisible();
          await page.getByTestId('unsaved-discard').click();

          await expectRestoredFrom(page, 'original.gimoza');
          await expect(page.getByTestId('app-identity-dirty')).toHaveCount(0);
          expect(await page.title()).toContain('の世代から復旧・保存先は未確定');
          expect(await projectName(page)).toBe('世代その2');
          // 保存先が無いので、自動保存は動かない。
          await expect(page.getByTestId('statusbar-last-saved')).toHaveAttribute(
            'data-auto-save-armed',
            'false',
          );

          // 上書きの確認は出ず、新しいファイルができる。世代も元のファイルも変わらない。
          await saveAndWaitForNewBackup(page, restoredTarget);
          await expect(page.getByTestId('statusbar-result')).toContainText(
            '保存しました（restored.gimoza）',
          );
          await expect(page.getByTestId('app-identity-file')).toHaveText('restored.gimoza');
          for (const [name, bytes] of backupBytes) {
            expect(readFileSync(join(workDir, name)).equals(bytes), name).toBe(true);
          }
          expect(readFileSync(original).equals(originalBytes)).toBe(true);
          expect(backupsIn(workDir, 'original.gimoza')).toEqual(generations);
        } finally {
          await app.close();
        }
      }

      // 3 回目の起動: 保存したファイルを開き直しても、戻した世代の中身のまま。
      {
        const { app, page } = await launchApp();
        try {
          expect(await loadProject(page, restoredTarget)).toBe('loaded');
          expect(await projectName(page)).toBe('世代その2');
        } finally {
          await app.close();
        }
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('V14 (a): 世代が上限まで溜まった状態で最古の行を選び、未保存の確認で「保存」しても、選んだ世代は消えずに開ける', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-8d-prune-'));
    const original = join(workDir, 'capped.gimoza');
    const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: original } });
    try {
      // ファイルを開く前でも、世代数を下げるので確認が出る。
      await applyBackupSettings(page, '5', '3');
      await saveGenerations(page, original, '世代その1', ['世代その2', '世代その3']);
      expect(backupsIn(workDir, 'capped.gimoza')).toHaveLength(3);
      await renameProject(page, '世代その4');

      await openBackupFromMenu(page);
      const rows = page.getByTestId('backup-row');
      await expect(rows).toHaveCount(3);
      // いちばん古い行（「世代その1」）を押し、保存して続行する。
      await rows.nth(2).click();
      await expect(page.getByTestId('unsaved-dialog')).toBeVisible();
      await page.getByTestId('unsaved-save').click();

      // 確認での保存が世代を 1 つ足しても、選んだ世代は間引かれずに開ける。
      await expectRestoredFrom(page, 'capped.gimoza');
      expect(await projectName(page)).toBe('世代その1');
      expect(backupsIn(workDir, 'capped.gimoza')).toHaveLength(4);
    } finally {
      // 同じワーカーの検査は userData を共有しているので、既定へ戻す。
      try {
        await applyBackupSettings(page, '5', '10');
      } finally {
        await app.close();
        rmSync(workDir, { recursive: true, force: true });
      }
    }
  });

  test('V14 (a): 元のファイルが壊れて開けなくても、新しく起動したところから世代へ戻せる（新規のあとは元のファイルを選ばせる）', { annotation: FRESH_LAUNCH }, async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-8d-corrupt-'));
    const original = join(workDir, 'world.gimoza');
    const rescued = join(workDir, 'rescued.gimoza');
    try {
      {
        const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: original } });
        try {
          await saveGenerations(page, original, '世代その1', ['世代その2']);
        } finally {
          await app.close();
        }
      }
      const generations = backupsIn(workDir, 'world.gimoza');
      expect(generations).toHaveLength(2);
      // ファイルの後ろ半分を切り捨てて、ZIP を壊す。
      const whole = readFileSync(original);
      writeFileSync(original, whole.subarray(0, Math.floor(whole.length / 2)));
      const brokenBytes = readFileSync(original);

      const { app, page } = await launchApp({
        extraEnv: { E2E_SAVE_AS_PATH: rescued, E2E_OPEN_PATH: original },
      });
      page.on('dialog', (dialog) => {
        void dialog.dismiss();
      });
      try {
        expect(await loadProject(page, original)).toBe('not-loaded');
        await openBackupFromMenu(page);
        await expect(page.getByTestId('backup-intro')).toContainText('world.gimoza');
        await expect(page.getByTestId('backup-row')).toHaveCount(2);
        await page.getByTestId('backup-cancel').click();
        await expect(page.getByTestId('backup-dialog')).toHaveCount(0);

        // 新規にすると、主プロセスも前のファイルを保持しなくなる。一覧にも設定にも「無い」とは
        // 表示されない。
        await fileMenu(page, 'file.new');
        await openSettings(page);
        await page.getByTestId('settings-tab-backup').click();
        await expect(page.getByTestId('settings-backup-generation-count')).toContainText(
          '開いているファイルがありません',
        );
        await page.getByTestId('settings-cancel').click();
        await openBackupFromMenu(page);
        await expect(page.getByTestId('backup-no-basis')).toContainText('開いているファイルがありません');
        await expect(page.getByTestId('backup-dialog')).not.toContainText('戻せる世代はまだありません');

        await page.getByTestId('backup-pick-source').click();
        const rows = page.getByTestId('backup-row');
        await expect(rows).toHaveCount(2);
        await expect(page.getByTestId('backup-intro')).toContainText('world.gimoza');
        // 新規で何も変えていないので、未保存の確認は出ない。
        await rows.nth(1).click();
        await expectRestoredFrom(page, 'world.gimoza');
        expect(await projectName(page)).toBe('世代その1');

        await saveAndWaitForNewBackup(page, rescued);
        await expect(page.getByTestId('app-identity-file')).toHaveText('rescued.gimoza');
        expect(readFileSync(original).equals(brokenBytes)).toBe(true);
        expect(backupsIn(workDir, 'world.gimoza')).toEqual(generations);
      } finally {
        await app.close();
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('V14: 世代のファイルを D&D でも「開く」でも、直接開いたら保存先にしない（世代は上書きしない）', { annotation: FRESH_LAUNCH }, async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-8d-bak-'));
    const original = join(workDir, 'direct.gimoza');
    const rescued = join(workDir, 'from-bak.gimoza');
    try {
      {
        const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: original } });
        try {
          await saveGenerations(page, original, '世代その1', ['世代その2']);
        } finally {
          await app.close();
        }
      }
      const [olderName] = backupsIn(workDir, 'direct.gimoza');
      const older = join(workDir, olderName!);
      const olderBytes = readFileSync(older);

      const { app, page } = await launchApp({
        extraEnv: { E2E_SAVE_AS_PATH: rescued, E2E_OPEN_PATH: older },
      });
      try {
        // E2E の投入口は、ドラッグ＆ドロップと同じ経路を通る。
        expect(await loadProject(page, older)).toBe('loaded');
        await expectRestoredFrom(page, 'direct.gimoza');
        expect(await projectName(page)).toBe('世代その1');
        await saveAndWaitForNewBackup(page, rescued);
        await expect(page.getByTestId('app-identity-file')).toHaveText('from-bak.gimoza');
        expect(readFileSync(older).equals(olderBytes)).toBe(true);
        // 世代の世代（入れ子の .bak）も作らない。
        expect(readdirSync(workDir).some((n) => n.startsWith(`${olderName!}.bak.`))).toBe(false);

        await fileMenu(page, 'file.open');
        await expectRestoredFrom(page, 'direct.gimoza');
        expect(existsSync(older)).toBe(true);
        expect(readFileSync(older).equals(olderBytes)).toBe(true);
      } finally {
        await app.close();
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('V14 (b): 壊れたファイルを開くと修復ダイアログが出て、直し方が 1 つの行は選ばずに［修復して読み込む］だけで開ける', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-8d-repair-'));
    const good = join(workDir, 'good.gimoza');
    const broken = join(workDir, 'broken.gimoza');
    try {
      const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: good } });
      try {
        await commitOneFace(page);
        await enterEditMode(page);
        await saveAndWaitForNewBackup(page, good);

        // 同じ地物の歴史を 2 本にして、形式は正しいが中身が矛盾するファイルを作る。
        const entries = unzipSync(readFileSync(good));
        const manifest = JSON.parse(strFromU8(entries['manifest.json']!)) as {
          histories: unknown[];
        };
        manifest.histories.push(manifest.histories[0]);
        entries['manifest.json'] = strToU8(JSON.stringify(manifest));
        writeFileSync(broken, zipSync(entries));

        // 読み込みは修復ダイアログの回答を待つので、完了を待たずに始める。失敗しても未処理の拒否で本当の原因が隠れない
        // よう、結果を値として受け取る。
        const pending = loadProject(page, broken).then(
          (outcome) => outcome,
          (error: unknown) => `error: ${String(error)}`,
        );
        const dialog = page.getByTestId('repair-dialog');
        await expect(dialog).toBeVisible();
        // 直し方が 1 つの行には、ラジオボタンが無い。
        await expect(page.getByTestId('repair-fix-0')).toContainText('修復内容');
        await expect(page.getByTestId('repair-row-0').getByRole('radio')).toHaveCount(0);
        await expect(page.getByTestId('repair-row-0')).toContainText('の歴史');
        await expect(dialog).not.toContainText('名称不明');
        // 直し方が 2 つ以上ある行（重複のせいで連鎖して出る行）は、最初の方法が選ばれている。
        const groups = dialog.locator('fieldset.repair-row__options');
        await expect(dialog.getByRole('radio', { checked: true })).toHaveCount(await groups.count());
        await expect(dialog).not.toContainText(/childIds|parentId|f-\d+-\d+/);
        await expect(page.getByTestId('repair-apply')).toBeEnabled();
        await page.getByTestId('repair-apply').click();
        expect(await pending).toBe('loaded');
        await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
        await expect(page.getByTestId('app-identity-file')).toHaveText('broken.gimoza');
      } finally {
        await app.close();
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  test('V12 の④: 設定 →「保存とバックアップ」で間隔と世代数を変えると、世代数が保存に効き、再起動しても残る', { annotation: FRESH_LAUNCH }, async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'tmap-e2e-8d-settings-'));
    const target = join(workDir, 'gens.gimoza');
    try {
      {
        const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
        try {
          await openSettings(page);
          await page.getByTestId('settings-tab-backup').click();
          const interval = page.getByTestId('settings-backup-interval');
          await expect(interval).toHaveValue('5');
          await expect(page.getByTestId('settings-backup-generations')).toHaveValue('10');
          // 保存先がまだ無いため、どのファイルの世代かを表示できない（「無い」とは表示しない）。
          await expect(page.getByTestId('settings-backup-generation-count')).toContainText(
            '開いているファイルがありません',
          );
          await interval.fill('10');
          await page.getByTestId('settings-backup-generations').fill('2');
          await page.getByTestId('settings-backup-apply').click();
          await expect(page.getByTestId('backup-shrink')).toContainText(
            '次に保存したファイルで、新しい上限',
          );
          await page.getByTestId('backup-shrink-confirm').click();
          await expect(page.getByTestId('settings-backup-applied')).toBeVisible();
          await page.getByTestId('settings-cancel').click();

          await commitOneFace(page);
          await enterEditMode(page);
          await saveAndWaitForNewBackup(page, target);
          await renameProject(page, '2 回目');
          await saveAndWaitForNewBackup(page, target);
          await renameProject(page, '3 回目');
          await saveAndWaitForNewBackup(page, target);
          // 保存は新しい世代を作ってから古いものを間引くので、一時的に 3 個になる。間引きが終わるのを待って数える。
          await expect.poll(() => backupsIn(workDir, 'gens.gimoza')).toHaveLength(2);
        } finally {
          await app.close();
        }
      }
      {
        const { app, page } = await launchApp();
        try {
          await openSettings(page);
          await page.getByTestId('settings-tab-backup').click();
          await expect(page.getByTestId('settings-backup-interval')).toHaveValue('10');
          await expect(page.getByTestId('settings-backup-generations')).toHaveValue('2');
          await page.getByTestId('settings-cancel').click();
          // 同じワーカーの検査は userData を共有しているので、既定へ戻す。
          await applyBackupSettings(page, '5', '10');
        } finally {
          await app.close();
        }
      }
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
});
