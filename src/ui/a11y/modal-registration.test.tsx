// 「板が出ているのに鍵盤の持ち主が板でない」を総当たりで防ぐ検査
//（司令塔の決定 (13)。教訓 5.75 の実効化。反証 3-1・3-2 / Fable #1 の再発防止）。
//
// 増分 7 で足した板 5 枚が `modalOwnsKeyboard` にまるごと書き漏れていた。人手で
// OR 鎖へ書き足す形だと必ず漏れるので、
//   1. 板の部品は自分で名乗る（{@link useModalRegistration}）、
//   2. **板を出しているすべての場所**が名乗る口を渡しているかを、ここで機械的に見る、
// の 2 段にする。2 の走査は「新しい板を足したのに配線を忘れた」をその場で落とす。

import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

import { readSourceText } from '../../test-support/read-source-text';
import { BulkKindLabelDialog } from '../property/BulkKindLabelDialog';
import { BackupListDialog } from '../file-ops/BackupListDialog';
import { PreSaveConfirmDialog } from '../file-ops/PreSaveConfirmDialog';
import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';

/** 名乗る口を持つ「本物の板」の部品名。足したらここへ書く（走査の母集合）。 */
const MODAL_COMPONENTS = [
  'ImpactConfirmDialog',
  'BulkKindLabelDialog',
  'ReparentOptionsDialog',
  'DeleteConfirmDialog',
  // 項目 6: 時刻レールの右クリック（開いているあいだ鍵盤の持ち主は `modal`）。
  'RailContextMenu',
  // 増分 8D: バックアップから開く（世代の一覧）。
  'BackupListDialog',
  // 増分 8E（G-10）: 背景地図の縦横比を聞く板。
  'BasemapAspectDialog',
  // 本体の増分 7（手直し 2 回目）: 保存の前の確認の板（台帳 #27。本体の取り込みで足した）。
  'PreSaveConfirmDialog',
  // 右サイドバーの入力を捨てる前の確認（器は `ImpactConfirmDialog`）。
  'PropertyDraftConfirm',
  'AnchorEditDialog',
] as const;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, out);
      continue;
    }
    if (!name.endsWith('.tsx')) continue;
    if (name.endsWith('.test.tsx')) continue;
    out.push(full);
  }
  return out;
}

/** `<Name ... />` / `<Name ...>` の 1 個ぶんの開始タグを切り出す（入れ子は数えない）。 */
function openingTags(source: string, component: string): string[] {
  const tags: string[] = [];
  const marker = `<${component}`;
  let from = 0;
  for (;;) {
    const at = source.indexOf(marker, from);
    if (at < 0) break;
    const next = source[at + marker.length];
    if (next !== undefined && /[A-Za-z0-9_]/.test(next)) {
      from = at + marker.length;
      continue;
    }
    let depth = 0;
    let end = at;
    for (let i = at; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      else if (ch === '>' && depth === 0) {
        end = i;
        break;
      }
    }
    tags.push(source.slice(at, end + 1));
    from = end + 1;
  }
  return tags;
}

describe('板の登録 — 出している場所は必ず名乗る口を渡す（決定 (13)）', () => {
  it('useModalRegistration を呼ぶ部品は、全部この一覧にある', () => {
    const callers = sourceFiles('src').flatMap((file) =>
      readSourceText(file).includes('useModalRegistration(') ? [basename(file, '.tsx')] : [],
    );
    expect(callers).toContain('ImpactConfirmDialog');
    expect(callers.filter((name) => !(MODAL_COMPONENTS as readonly string[]).includes(name))).toEqual([]);
  });

  it.each(MODAL_COMPONENTS)('%s を出すすべての場所が onModalChange を渡す', (component) => {
    const offenders: string[] = [];
    for (const file of sourceFiles('src')) {
      const source = readSourceText(file);
      for (const tag of openingTags(source, component)) {
        if (tag.includes('onModalChange') || tag.includes('onImpactModalChange')) continue;
        offenders.push(`${file}: ${tag.slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

/**
 * **板ではないが鍵盤の持ち主を名乗る一時部品**（`popover` を名乗る。増分 8A）。名乗る口の
 * 名前は `onOpenChange`（`shell/use-dismissable` が開閉を報せる）。地図の上に出る候補一覧が
 * 名乗り漏れると、一覧が出ているのに Ctrl+Z などが背後の地図へ抜ける。
 */
const POPOVER_COMPONENTS = ['VertexCandidateList'] as const;

describe('一時部品の登録 — 出している場所は必ず名乗る口を渡す（増分 8A）', () => {
  it.each(POPOVER_COMPONENTS)('%s を出すすべての場所が onOpenChange を渡す', (component) => {
    const offenders: string[] = [];
    let found = 0;
    for (const file of sourceFiles('src')) {
      const source = readSourceText(file);
      for (const tag of openingTags(source, component)) {
        found += 1;
        if (tag.includes('onOpenChange')) continue;
        offenders.push(`${file}: ${tag.slice(0, 80)}`);
      }
    }
    // 走査が空振りしていない（出している場所が 1 つは見つかる）。
    expect(found).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});

describe('板の登録 — 部品は出ている間だけ名乗る', () => {
  it('ImpactConfirmDialog は出たら名乗り、外れたら取り消す', () => {
    const onModalChange = vi.fn();
    const view = render(
      <ImpactConfirmDialog
        testIdPrefix="probe"
        title="試し"
        groups={[]}
        confirmLabel="消す"
        cancelLabel="キャンセル"
        onConfirm={() => undefined}
        onCancel={() => undefined}
        onModalChange={onModalChange}
      />,
    );
    expect(onModalChange).toHaveBeenCalledWith(true);
    view.unmount();
    expect(onModalChange).toHaveBeenLastCalledWith(false);
  });

  it('BulkKindLabelDialog は出たら名乗り、外れたら取り消す', () => {
    const onModalChange = vi.fn();
    const view = render(
      <BulkKindLabelDialog
        count={3}
        onConfirm={() => undefined}
        onCancel={() => undefined}
        onModalChange={onModalChange}
      />,
    );
    expect(onModalChange).toHaveBeenCalledWith(true);
    view.unmount();
    expect(onModalChange).toHaveBeenLastCalledWith(false);
  });

  it('BackupListDialog は出たら名乗り、外れたら取り消す（増分 8D）', () => {
    const onModalChange = vi.fn();
    const view = render(
      <BackupListDialog
        listing={{ basis: 'none' }}
        onChoose={() => undefined}
        onModalChange={onModalChange}
      />,
    );
    expect(onModalChange).toHaveBeenCalledWith(true);
    view.unmount();
    expect(onModalChange).toHaveBeenLastCalledWith(false);
  });

  it('PreSaveConfirmDialog は出たら名乗り、外れたら取り消す（本体の取り込みで足した）', () => {
    const onModalChange = vi.fn();
    const view = render(
      <PreSaveConfirmDialog
        lines={['南ケナ州（1200年）']}
        onDecide={() => undefined}
        onModalChange={onModalChange}
      />,
    );
    expect(onModalChange).toHaveBeenCalledWith(true);
    view.unmount();
    expect(onModalChange).toHaveBeenLastCalledWith(false);
  });

  it('口を渡さない宿主では何も起きない（単体試験が壊れない）', () => {
    expect(() =>
      render(
        <ImpactConfirmDialog
          testIdPrefix="probe2"
          title="試し"
          groups={[]}
          confirmLabel="消す"
          cancelLabel="キャンセル"
          onConfirm={() => undefined}
          onCancel={() => undefined}
        />,
      ),
    ).not.toThrow();
  });
});
