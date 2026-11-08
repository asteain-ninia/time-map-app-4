// 未保存の印の基準（最後に書いた中身）が、保存ファイルに載る中身の全部を見ているか
// （2026-11-08 の 3 回目のバグ狩り 1-5 の GPT の審査）。
//
// 1. 作業のまとまり（束）は保存ファイルに載るのに、取り消しで印を計算し直すときの比較に入って
//    いなかった。束を作ってから地物の改名を取り消すと印が消え、閉じると束が黙って失われた。
// 2. 保存の途中で取り消すと、取り消し先が保存を始める前の基準と同じなので印が消え、そのあと書き
//    終わった中身（取り消す前のもの）を基準にし直さなかった。ディスクは取り消す前の中身のまま、
//    印は無い、という食い違いが残り、自動保存も止まった。書けた中身を基準にし直す
//    （`markProjectWritten`）。

import { describe, expect, it } from 'vitest';

import { createCommandResult } from '../../domain/command/result';
import { asFeatureId, type FeatureId } from '../../domain/ids';
import { BUNDLE_KIND } from '../discovery/index';

import { createSessionStore } from './store';

interface TestDomain {
  readonly tag: string;
}
const f = (s: string): FeatureId => asFeatureId(s);
const edit = createCommandResult({ created: [f('A')] });
const undoResult = createCommandResult({ deleted: [f('A')] });

function store() {
  return createSessionStore<TestDomain>({
    initialDomain: { tag: 'd0' },
    domainEquals: (a, b) => a.tag === b.tag,
  });
}

function bundleOf(ids: readonly string[]) {
  return {
    presetId: 'kana-area',
    label: '仮名',
    kind: BUNDLE_KIND.Expression,
    expression: '付近の領域[0-9]+$',
    members: ids.map((s) => ({ featureId: f(s), baselineName: s, baselineKindLabel: '' })),
    cursor: 0,
    createdAt: '2026-09-05T00:00:00.000Z',
  };
}

describe('未保存の印の基準は、保存ファイルに載る中身の全部を見る', () => {
  it('束を作ったあと地物の編集を取り消しても、印は消えない（束はまだ書いていない）', () => {
    const s = store();
    s.getState().reflectLoadedProject({ tag: 'd0' }, {});
    expect(s.getState().projectDirty).toBe(false);
    s.getState().setBundle(bundleOf(['a']));
    s.getState().applyCommandResult({ tag: 'd1' }, edit);
    s.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
    expect(s.getState().projectDirty).toBe(true);
  });

  it('束を書いたあとなら、編集を取り消すと印は消える', () => {
    const s = store();
    s.getState().reflectLoadedProject({ tag: 'd0' }, {});
    s.getState().setBundle(bundleOf(['a']));
    s.getState().markProjectSaved();
    s.getState().applyCommandResult({ tag: 'd1' }, edit);
    s.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
    expect(s.getState().projectDirty).toBe(false);
  });

  it('保存の途中で取り消した: 書けた中身（取り消す前）を基準にし直し、印を立てる', () => {
    const s = store();
    s.getState().reflectLoadedProject({ tag: 'd0' }, {});
    s.getState().applyCommandResult({ tag: 'd1' }, edit);
    // 保存が d1 を書き始める（書いた中身を控える）。
    const st = s.getState();
    const written = {
      domain: st.domain,
      projectSettings: st.projectSettings,
      appSettings: st.appSettings,
      bundle: st.ledger.bundle,
    };
    // 書き終わる前に取り消して d0 へ戻る ―― 保存を始める前の基準と同じなので、ここでは印が消える。
    s.getState().applyUndoRedoResult({ tag: 'd0' }, undoResult);
    expect(s.getState().projectDirty).toBe(false);
    // 書き終わった。ディスクは d1、いまは d0。
    s.getState().markProjectWritten(written);
    expect(s.getState().projectDirty).toBe(true);
    // やり直して d1 へ戻れば、ディスクと同じなので印は消える。
    s.getState().applyUndoRedoResult({ tag: 'd1' }, edit);
    expect(s.getState().projectDirty).toBe(false);
  });
});
