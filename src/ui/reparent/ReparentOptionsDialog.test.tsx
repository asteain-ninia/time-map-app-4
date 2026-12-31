import { parentExisting } from '../../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import {
  applyAffiliationProposal,
  toAffiliationEditProposal,
} from '../../domain/editing/apply-affiliation-proposal';
import { existingSliceAt } from '../../domain/hierarchy/existence';
import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { withChosenParentId } from '../../domain/feature';
import { createIdGeneratorState } from '../../domain/id-generator';
import { checkConsistency } from '../../domain/persistence/consistency';
import { parentAbsenceNotice } from '../shell/parent-absence-notice';

// U28 — 3 択の作業ダイアログの検査（増分 7 の中身 1・2・4・9・11）。
//
// ここで固定するのは 5 つ。
//   1. **3 択がある**（既存から選ぶ／新しく作る／最上位へ）。
//   2. **新しい親は台帳と同じツリーから選ぶ**（773 件の素のプルダウンをやめた）。
//      選べない候補は理由つきで灰色になる。
//   3. **分け残し（直轄領）の名前を確定前に上書きできる**（G-4 / FR-37 must）。
//   4. **予告文**が件数と行き先を言う（V6・V7・V8）。
//   5. **用語集の 7 操作名**が説明文に出る（N-31 / 設計書 §H.1）。

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PARENT_DECISION, type ParentDecision } from '../../domain/affiliation/index';
import { aggregate, history, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import {
  B191_ABSENT_YEAR,
  B191_CHILD,
  B191_RETURNED_YEAR,
  b191Root,
} from '../../domain/hierarchy/fixtures-b191';
import { asFeatureId, type FeatureId } from '../../domain/ids';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';

import { REPARENT_CHOICE, ReparentOptionsDialog } from './ReparentOptionsDialog';
import { PREVIEW_DIRECT_DOMAIN_NAME, type ReparentCommitOptions } from './preview-decision';
import { REPARENT_STRINGS } from './strings';

/** 集約地物 1 件（子 2 件）＋独立した面 1 件。親候補の木が 2 段になる。 */
function world(): readonly Feature[] {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const b = leafTile('b', 10, 0, 10, 10, 'agg');
  const lone = leafTile('lone', 40, 0, 10, 10);
  return [aggregate('agg'), a.feature, b.feature, lone.feature];
}

function mount(
  over: Partial<React.ComponentProps<typeof ReparentOptionsDialog>> = {},
): { onConfirm: ReturnType<typeof vi.fn>; unmount: () => void } {
  const onConfirm = vi.fn();
  const utils = render(
    <ReparentOptionsDialog
      at={timePointYear(1200)}
      features={world()}
      plan={{ movedIds: [asFeatureId('lone')], dropped: [] }}
      initialChoice={REPARENT_CHOICE.Existing}
      initialParentId={null}
      eligibility={() => null}
      message={null}
      committing={false}
      onConfirm={onConfirm}
      onCancel={() => {}}
      {...over}
    />,
  );
  return { onConfirm, unmount: utils.unmount };
}

describe('ReparentOptionsDialog — 3 択（増分 7 の中身 1）', () => {
  it('3 つの枝が並ぶ（FR-46 must の入口がここに揃う）', () => {
    mount();
    expect(screen.getByTestId('reparent-parent-existing')).toBeInTheDocument();
    expect(screen.getByTestId('reparent-parent-create')).toBeInTheDocument();
    expect(screen.getByTestId('reparent-parent-none')).toBeInTheDocument();
  });

  it('用語集の 7 操作名が説明文に出る（N-31 / 設計書 §H.1。ラベルにはしない）', () => {
    mount();
    const text = screen.getByTestId('reparent-options-parent').textContent ?? '';
    for (const word of ['割譲', '帰属', '直轄化', '連邦化', '自治化', '独立']) {
      expect(text).toContain(word);
    }
    // 7 つ目（解体）は 3 択に入らない操作なので、行き先だけを書く。
    const note = screen.getByTestId('reparent-dismantle-note').textContent ?? '';
    expect(note).toContain('解体');
    // B139: 実際の入口の名前で案内する（素性欄のボタンと右クリックの項目）。
    expect(note).toContain('で終了する');
    expect(note).toContain('すべての年から削除');
    expect(note).not.toContain('素性欄から行います');
  });

  it('開く枝は呼び出し側が決める（押した部品と枝が 1 本の線でつながる）', () => {
    mount({ initialChoice: REPARENT_CHOICE.Create });
    expect(screen.getByTestId('reparent-parent-create')).toBeChecked();
    expect(screen.getByTestId('reparent-parent-create-name')).toBeInTheDocument();
  });
});

describe('ReparentOptionsDialog — 地図で上位領域を選択してあれば、一覧を閉じておく（B592）', () => {
  it('選択中の上位領域と［一覧から選択］だけを出し、そのまま確定できる', () => {
    const { onConfirm } = mount({ initialParentId: asFeatureId('agg') });
    expect(screen.queryByTestId('reparent-parent-existing-pick-tree')).not.toBeInTheDocument();
    expect(screen.getByTestId('reparent-parent-picked')).toHaveTextContent(/選択中の上位領域: agg-agg（.+）/);
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(onConfirm.mock.calls[0]![0]).toEqual({ kind: PARENT_DECISION.Existing, parentId: 'agg' });
  });

  it('［一覧から選択］で一覧が開き、絞り込みの欄へフォーカスが移る。選び直した先で確定する', () => {
    const { onConfirm } = mount({
      initialParentId: asFeatureId('agg'), plan: { movedIds: [asFeatureId('a')], dropped: [] },
    });
    fireEvent.click(screen.getByTestId('reparent-parent-open-list'));
    expect(screen.queryByTestId('reparent-parent-picked')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByTestId('reparent-parent-existing-pick-filter'));
    expect(screen.getByTestId('reparent-parent-existing-pick-item-agg')).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-item-lone'));
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(onConfirm.mock.calls[0]![0]).toEqual({ kind: PARENT_DECISION.Existing, parentId: 'lone' });
  });

  it('ほかの方法に切り替えて戻っても、一覧は閉じたまま', () => {
    mount({ initialParentId: asFeatureId('agg') });
    fireEvent.click(screen.getByTestId('reparent-parent-none'));
    expect(screen.queryByTestId('reparent-parent-picked')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('reparent-parent-existing'));
    expect(screen.getByTestId('reparent-parent-picked')).toBeInTheDocument();
    expect(screen.queryByTestId('reparent-parent-existing-pick-tree')).not.toBeInTheDocument();
  });

  it('一覧を開いた後に、ほかの方法に切り替えて戻っても、絞り込みの欄へフォーカスは移らない', () => {
    mount({ initialParentId: asFeatureId('agg') });
    fireEvent.click(screen.getByTestId('reparent-parent-open-list'));
    fireEvent.click(screen.getByTestId('reparent-parent-none'));
    const existing = screen.getByTestId('reparent-parent-existing');
    existing.focus();
    fireEvent.click(existing);
    expect(screen.getByTestId('reparent-parent-existing-pick-tree')).toBeInTheDocument();
    expect(document.activeElement).toBe(existing);
  });

  it('地図で選択していなければ、一覧を開いて出す', () => {
    mount();
    expect(screen.getByTestId('reparent-parent-existing-pick-tree')).toBeInTheDocument();
    expect(screen.queryByTestId('reparent-parent-picked')).not.toBeInTheDocument();
  });
});

describe('ReparentOptionsDialog — 台帳と同じツリーから親を選ぶ（中身 2）', () => {
  it('候補は階層の木として出る（素のプルダウンではない）', () => {
    mount();
    // 集約地物も候補に出る（FR-48 は集約を親にすることを禁じていない）。
    expect(screen.getByTestId('reparent-parent-existing-pick-item-agg')).toBeInTheDocument();
    expect(screen.getByTestId('reparent-parent-existing-pick-item-lone')).toBeInTheDocument();
    // 木なので、子を持つ行には開閉の三角が付く。
    expect(screen.getByTestId('reparent-parent-existing-pick-expand-agg')).toBeInTheDocument();
  });

  it('B474: 省略される長い親候補名も全文を確認できる', () => {
    const name = 'VeryLongUnbrokenParentName'.repeat(20);
    mount({
      features: world().map((feature) =>
        feature.id === asFeatureId('agg')
          ? { ...feature, attributes: { ...feature.attributes, name } }
          : feature,
      ),
    });
    const row = screen.getByTestId('reparent-parent-existing-pick-item-agg');
    expect(row).toHaveTextContent(name);
    expect(row.querySelector('.parent-tree__name')).toHaveAttribute('title', name);
  });

  it('B474: 同名を見分ける長い親名と種別も全文を確認できる', () => {
    const parentName = 'LongParentName'.repeat(30);
    const kindLabel = 'LongKind'.repeat(30);
    mount({
      features: world().map((feature) => {
        if (feature.id === asFeatureId('agg')) {
          return { ...feature, attributes: { ...feature.attributes, name: parentName } };
        }
        if (feature.id === asFeatureId('a') || feature.id === asFeatureId('lone')) {
          return { ...feature, attributes: { ...feature.attributes, name: '同名' }, kindLabel };
        }
        return feature;
      }),
    });
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-expand-agg'));
    const row = screen.getByTestId('reparent-parent-existing-pick-item-a');
    const qualifier = row.querySelector('.parent-tree__qualifier');
    expect(qualifier).toHaveTextContent(parentName);
    expect(qualifier).toHaveAttribute('title', qualifier?.textContent);
    expect(row.querySelector('.parent-tree__kind')).toHaveAttribute('title', kindLabel);
  });

  it('B474: 選べない同名候補は名前・識別・種別の上でも断る理由を読める', () => {
    const name = '長い同名の候補'.repeat(20);
    const parentName = '長い上位領域'.repeat(20);
    const kindLabel = '長い種別'.repeat(20);
    const reason = '循環します';
    mount({
      features: world().map((feature) => {
        if (feature.id === asFeatureId('agg')) {
          return { ...feature, attributes: { ...feature.attributes, name: parentName } };
        }
        if (feature.id === asFeatureId('a') || feature.id === asFeatureId('lone')) {
          return { ...feature, attributes: { ...feature.attributes, name }, kindLabel };
        }
        return feature;
      }),
      eligibility: (id) => (id === asFeatureId('a') ? reason : null),
    });
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-expand-agg'));
    const row = screen.getByTestId('reparent-parent-existing-pick-item-a');
    expect(row).toBeDisabled();
    const qualifier = row.querySelector('.parent-tree__qualifier');
    expect(qualifier).toHaveTextContent(parentName);
    // 子の title があると祖先の title が隠れる。理由と省略前の全情報を同じ札に載せる。
    expect(row).toHaveAttribute('title', [reason, name, qualifier?.textContent, kindLabel].join('\n'));
    for (const part of ['name', 'qualifier', 'kind']) {
      const span = row.querySelector('.parent-tree__' + part);
      expect(span).toBeInTheDocument();
      expect(span).not.toHaveAttribute('title');
    }
    const selectable = screen.getByTestId('reparent-parent-existing-pick-item-lone');
    expect(selectable).not.toBeDisabled();
    expect(selectable.querySelector('.parent-tree__name')).toHaveAttribute('title', name);
    expect(selectable.querySelector('.parent-tree__kind')).toHaveAttribute('title', kindLabel);
    expect(selectable).not.toHaveAttribute('title');
  });

  it('絞り込みの欄がある（773 件から名前で探せる）', () => {
    mount();
    const filter = screen.getByTestId('reparent-parent-existing-pick-filter');
    fireEvent.change(filter, { target: { value: 'leaf-lone' } });
    expect(screen.queryByTestId('reparent-parent-existing-pick-item-lone')).toBeInTheDocument();
    expect(screen.queryByTestId('reparent-parent-existing-pick-item-b')).not.toBeInTheDocument();
  });

  it('選べない候補は理由つきで灰色になる（押せるのに断られる、をなくす）', () => {
    mount({ eligibility: (id: FeatureId) => (id === asFeatureId('agg') ? '循環します' : null) });
    const agg = screen.getByTestId('reparent-parent-existing-pick-item-agg');
    expect(agg).toBeDisabled();
    expect(agg).toHaveAttribute('title', expect.stringContaining('循環します\nagg-agg'));
    expect(screen.getByTestId('reparent-parent-existing-pick-item-lone')).not.toBeDisabled();
  });

  it('候補を選ぶと確定できる（決定は `parentExisting`）', () => {
    const h = mount();
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-item-agg'));
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
    const decision = h.onConfirm.mock.calls[0]?.[0] as ParentDecision;
    expect(decision.kind).toBe(PARENT_DECISION.Existing);
  });

  it('地図で拾った初期値が使えない相手なら、理由の行を出して確定させない（探索 explore-t2-r1）', () => {
    // ツリーの行は灰色で押せないが、地図で選択した上位領域は初期値としてダイアログへ入ってくる。
    // 以前は理由の行が出ているのに［確定］が押せ、押すと拒否されてダイアログが閉じなかった。
    const h = mount({
      initialParentId: asFeatureId('agg'),
      eligibility: (id: FeatureId) => (id === asFeatureId('agg') ? '循環します' : null),
    });
    expect(screen.getByTestId('reparent-options-ineligible')).toBeInTheDocument();
    const confirm = screen.getByTestId('reparent-options-confirm');
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(h.onConfirm).not.toHaveBeenCalled();
  });

  it('候補を選ぶまでは確定できない（押しても断られるボタンを出さない）', () => {
    mount();
    expect(screen.getByTestId('reparent-options-confirm')).toBeDisabled();
  });
});

describe('ReparentOptionsDialog — 新しい上位領域を作る（G-3 / FR-47）', () => {
  it('名前が空のあいだは確定できない', () => {
    mount({ initialChoice: REPARENT_CHOICE.Create });
    expect(screen.getByTestId('reparent-options-confirm')).toBeDisabled();
  });

  it('名前と種別を入れると `parentCreate` の決定になる（連邦化のルート）', () => {
    const h = mount({ initialChoice: REPARENT_CHOICE.Create });
    fireEvent.change(screen.getByTestId('reparent-parent-create-name'), {
      target: { value: 'エテ連邦' },
    });
    fireEvent.change(screen.getByTestId('reparent-parent-create-kind'), {
      target: { value: '連邦' },
    });
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    const decision = h.onConfirm.mock.calls[0]?.[0] as ParentDecision;
    expect(decision.kind).toBe(PARENT_DECISION.Create);
    if (decision.kind === PARENT_DECISION.Create) {
      expect(decision.spec.name).toBe('エテ連邦');
      expect(decision.spec.kindLabel).toBe('連邦');
      // 最上位に置く（`above` が `none`）＝ 連邦化のルート。
      expect(decision.above.kind).toBe(PARENT_DECISION.None);
    }
  });

  it('「既存の下に置く」を選ぶと、置き場所の木が出る（自治化・帰属）', () => {
    mount({ initialChoice: REPARENT_CHOICE.Create });
    fireEvent.click(screen.getByTestId('reparent-create-terminal-under'));
    expect(screen.getByTestId('reparent-create-terminal-pick-tree')).toBeInTheDocument();
  });
});

describe('ReparentOptionsDialog — 分け残し（直轄領）の名前（G-4 / FR-37 must）', () => {
  it('形を持つ面を親にすると、名前の欄が出て既定名称が下敷きに出る', () => {
    mount({ initialParentId: asFeatureId('lone') });
    const input = screen.getByTestId('reparent-direct-domain-name');
    expect(input).toHaveAttribute('placeholder', 'leaf-lone 直轄領');
    expect(screen.getByTestId('reparent-direct-domain').textContent).toContain(
      REPARENT_STRINGS.affiliationRemainderNotice,
    );
  });

  it('集約地物を親にすると、名前の欄そのものが出ない（分け残しが無いから）', () => {
    mount({ initialParentId: asFeatureId('agg') });
    expect(screen.queryByTestId('reparent-direct-domain')).not.toBeInTheDocument();
  });

  it('打った名前が確定へ渡る（空欄なら渡さない＝既定名称のまま）', () => {
    const h = mount({ initialParentId: asFeatureId('lone') });
    fireEvent.change(screen.getByTestId('reparent-direct-domain-name'), {
      target: { value: '本国' },
    });
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm.mock.calls[0]?.[1]).toEqual({ directDomainNameOverride: '本国' });
  });

  it('親を別の形を持つ面に選び直すと、名前の欄は空（その面の既定名称）に戻り、前に打った名前を渡さない', () => {
    const h = mount({ initialParentId: asFeatureId('lone') });
    fireEvent.change(screen.getByTestId('reparent-direct-domain-name'), { target: { value: '本国' } });
    fireEvent.click(screen.getByTestId('reparent-parent-open-list'));
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-expand-agg'));
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-item-b'));
    const input = screen.getByTestId('reparent-direct-domain-name');
    expect(input).toHaveAttribute('placeholder', 'leaf-b 直轄領');
    expect(input).toHaveProperty('value', '');
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm.mock.calls[0]?.[1]).toEqual({});
  });

  it('空欄のままなら上書きを渡さない（既定名称「<元名> 直轄領」のまま）', () => {
    const h = mount({ initialParentId: asFeatureId('lone') });
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm.mock.calls[0]?.[1]).toEqual({});
  });
});

// B219: 行き先がほかの年に持つ直轄領を確定時に再利用するとき、名前を空欄にするとその直轄領の名前になり、入力した
// 名前はこの年からの改名になる（所有者の答え 2026-11-22）。
describe('ReparentOptionsDialog — ほかの年の直轄領を使い回す（B219）', () => {
  const reused = { reusedDirectDomainName: (id: FeatureId) => (id === asFeatureId('lone') ? '王領' : undefined) };

  it('空欄の名前はほかの年の直轄領の名前で、予告は新しい末端と言わない', () => {
    mount({ initialParentId: asFeatureId('lone'), ...reused });
    expect(screen.getByTestId('reparent-direct-domain-name')).toHaveAttribute('placeholder', '王領');
    expect(screen.getByTestId('reparent-direct-domain').textContent).toBe(
      REPARENT_STRINGS.directDomainHeading + REPARENT_STRINGS.affiliationRemainderNotice,
    );
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).toContain(REPARENT_STRINGS.affiliationRemainderPreview('leaf-lone', '王領', true));
    expect(preview).not.toContain('新しい末端');
  });

  it.each([
    ['年ちょうど', timePointYear(1200), 'この年'],
    ['月日つき', timePointYearMonthDay(1200, 7, 1), '1200年7月1日'],
  ])('確定を試して残りの領域が生じないと分かれば、直轄領ができるとは言わない（B469）: %s', async (_label, at, thisTime) => {
    mount({
      at,
      initialParentId: asFeatureId('lone'),
      recordPreview: () => ({ records: () => [], outcome: { directDomainOwners: new Set<FeatureId>(), directDomainNamePeriods: new Map(), removedRecords: new Map(), lines: [] } }),
    });
    await waitFor(() =>
      expect(screen.getByTestId('reparent-preview').textContent).toContain(
        `「leaf-lone」は形を持たない集約地物に変更されます。${thisTime}には、残りの領域は生じません。`,
      ),
    );
    expect(screen.getByTestId('reparent-preview').textContent).not.toContain('直轄領になり');
  });

  it('名前を打つと、分け残しができる場合の名前として予告し、確定へ渡す', () => {
    const h = mount({ initialParentId: asFeatureId('lone'), ...reused });
    fireEvent.change(screen.getByTestId('reparent-direct-domain-name'), { target: { value: '新王領' } });
    expect(screen.getByTestId('reparent-preview').textContent).toContain(
      REPARENT_STRINGS.affiliationRemainderPreview('leaf-lone', '新王領', true),
    );
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm.mock.calls[0]?.[1]).toEqual({ directDomainNameOverride: '新王領' });
  });

  it('同じ名前を打っても、改名とは予告しない', () => {
    mount({ initialParentId: asFeatureId('lone'), ...reused });
    fireEvent.change(screen.getByTestId('reparent-direct-domain-name'), { target: { value: '王領' } });
    expect(screen.getByTestId('reparent-preview').textContent).toContain(
      REPARENT_STRINGS.affiliationRemainderPreview('leaf-lone', '王領', true),
    );
  });

  it('使い回す直轄領が無ければ、今までどおり既定名称の新しい末端', () => {
    mount({ initialParentId: asFeatureId('lone'), reusedDirectDomainName: () => undefined });
    expect(screen.getByTestId('reparent-direct-domain-name')).toHaveAttribute('placeholder', 'leaf-lone 直轄領');
    expect(screen.getByTestId('reparent-preview').textContent).toContain(
      REPARENT_STRINGS.affiliationRemainderPreview('leaf-lone', 'leaf-lone 直轄領', false),
    );
  });
});

describe('ReparentOptionsDialog — 予告文と洗い直し（中身 2b / V6・V7・V8）', () => {
  it('件数と行き先を言う（「3 件をまとめて『エテ連邦』の下に入れます」の形）', () => {
    mount({
      features: [...world(), aggregate('union'), leafTile('u', 60, 0, 10, 10, 'union').feature],
      plan: {
        movedIds: [asFeatureId('a'), asFeatureId('b'), asFeatureId('lone')],
        dropped: [],
      },
      initialParentId: asFeatureId('union'),
    });
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).toContain('3 件');
    expect(preview).toContain('agg-union');
  });

  it('差分を試していない検査台では、どの年の記録が増えるかを推測しない（B466）', () => {
    mount({ initialParentId: asFeatureId('agg') });
    expect(screen.getByTestId('reparent-preview').textContent).not.toContain('1200年の記録');
    expect(screen.getByTestId('reparent-preview').textContent).toContain('Ctrl+Z');
  });

  it('集約地物は、下位領域ごと移ると言う（FR-48）。集約地物が消えるとは言わない', () => {
    mount({ plan: { movedIds: [asFeatureId('agg')], dropped: [] }, initialParentId: asFeatureId('lone') });
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).toContain(REPARENT_STRINGS.previewMovesWhole('agg-agg', 2));
    expect(preview).not.toContain('存在しなくなります');
  });

  it('一緒に選んだ集約地物の下位領域は、まとめて 1 行で言う', () => {
    mount({
      plan: {
        movedIds: [asFeatureId('agg')],
        dropped: ['a', 'b'].map((id) => ({
          featureId: asFeatureId(id),
          reason: 'under-selected' as const,
          underId: asFeatureId('agg'),
        })),
      },
      initialParentId: asFeatureId('lone'),
    });
    expect(screen.getByTestId('reparent-preview').textContent).toContain(
      '「leaf-a」ほか 1 件は、同時に選択した「agg-agg」の下位領域のため、「agg-agg」と一緒に移動します。',
    );
  });

  it('外した対象は件数と理由を言う（黙って落とさない）', () => {
    mount({
      plan: {
        movedIds: [asFeatureId('lone')],
        dropped: [{ featureId: asFeatureId('ghost'), reason: 'missing' }],
      },
      initialParentId: asFeatureId('agg'),
    });
    expect(screen.getByTestId('reparent-preview').textContent).toContain(
      '1 件は、表示中の年に存在しないため対象から除外しました',
    );
  });

  it('すでに行き先に居る地物しか無ければ、理由だけを言って確定できない', () => {
    mount({
      plan: { movedIds: [asFeatureId('a')], dropped: [] },
      initialParentId: asFeatureId('agg'),
    });
    const names = new Map(world().map((f) => [String(f.id), f.attributes.name]));
    expect(screen.getByTestId('reparent-preview').textContent).toBe(
      `「${names.get('a')!}」はすでに「${names.get('agg')!}」の下位領域です。`,
    );
    expect(screen.getByTestId('reparent-options-confirm')).toBeDisabled();
  });

  it('すでに行き先に居る地物と居ない地物が混ざれば、移す件数だけを数えて確定できる', () => {
    mount({
      plan: { movedIds: [asFeatureId('a'), asFeatureId('lone')], dropped: [] },
      initialParentId: asFeatureId('agg'),
    });
    const text = screen.getByTestId('reparent-preview').textContent;
    expect(text).toContain('はすでに「');
    expect(text).toContain('1 件をまとめて');
    expect(screen.getByTestId('reparent-options-confirm')).toBeEnabled();
  });

  it('対象が 0 件なら確定できない', () => {
    mount({
      plan: { movedIds: [], dropped: [] },
      initialParentId: asFeatureId('agg'),
    });
    expect(screen.getByTestId('reparent-options-confirm')).toBeDisabled();
  });
});

describe('ReparentOptionsDialog — 進行表示と断り（中身 9 / 拒否理由）', () => {
  it('確定中は進行表示が出て、ボタンが押せない（二重に適用させない）', () => {
    mount({ initialParentId: asFeatureId('agg'), committing: true });
    expect(screen.getByTestId('reparent-commit-progress').textContent).toBe(
      REPARENT_STRINGS.committing,
    );
    expect(screen.getByTestId('reparent-options-confirm')).toBeDisabled();
  });

  it('断りの理由が板の中に出る（G-23 の出口）', () => {
    mount({ message: '循環参照になります。' });
    expect(screen.getByTestId('reparent-options-message').textContent).toBe(
      '循環参照になります。',
    );
  });
});

describe('ReparentOptionsDialog — 親が後の年に居なくなる予告（B146）', () => {
  it('選んだ上位領域について予告が返れば、予告文に出る。返らなければ出ない', () => {
    const notice = vi.fn((parentId: FeatureId) =>
      parentId === asFeatureId('agg') ? '上位領域「agg-agg」は1600年に終わるので、その年から最上位になります' : null,
    );
    const { unmount } = mount({ initialParentId: asFeatureId('agg'), parentAbsenceNotice: notice });
    expect(notice).toHaveBeenCalledWith(asFeatureId('agg'), [asFeatureId('lone')]);
    expect(screen.getByTestId('reparent-preview').textContent).toContain('その年から最上位になります');
    unmount();
    mount({ initialParentId: asFeatureId('a'), parentAbsenceNotice: notice });
    expect(screen.getByTestId('reparent-preview').textContent).not.toContain('最上位になります');
  });

  it.each(['other-parent', 'chosen-top-level', 'both-return'] as const)(
    'B395: 親の再出現と、後の所属の選び直しは別に扱う (%s)', (mode) => {
      const base = b191Root();
      const child = leafTile('T', 40, 10, 10, 10);
      const support = leafTile('S', 60, 10, 10, 10, 'Q');
      const p = asFeatureId('P');
      const q = asFeatureId('Q');
      const at = timePointYear(1300);
      const ended = timePointYearMonthDay(1500, 6, 17);
      const back = timePointYearMonthDay(1600, 6, 18);
      const move = withChosenParentId(child.feature, mode === 'other-parent' ? q : undefined);
      const root = { ...base, histories: [
        ...base.histories.map((h) => h.featureId !== p ? h : { ...h, series: { entries: h.series.entries.map(
          (e, i) => i === 0 ? { ...e, end: ended } : { ...e, start: back },
        ) } }),
        history('T', [
          { year: 1000, features: [child.feature], vertices: child.vertices },
          ...(mode === 'both-return' ? [] : [{ year: 1450, features: [move], vertices: child.vertices }]),
        ]),
        history('S', [{ year: 1000, features: [support.feature], vertices: support.vertices }]),
        history('Q', [
          { year: 1000, features: [aggregate('Q')], vertices: [] },
          ...(mode === 'other-parent' ? [{ year: 1450, features: [aggregate('Q')], vertices: [] }] : []),
        ]),
      ] };
      expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
      const cal = getCalendar('gregorian');
      const slice = effectiveStateAt(root, at, cal);
      const movedIds = [asFeatureId('D'), asFeatureId('T')];
      const cancelled = vi.fn();
      const h = mount({
        onCancel: cancelled,
        features: slice.features,
        plan: { movedIds, dropped: [] },
        initialParentId: p,
        parentAbsenceNotice: (id, ids) => parentAbsenceNotice(root.histories, id, '上位の国', at, ids, cal),
      });
      const text = screen.getByTestId('reparent-preview').textContent;
      expect(text).toContain('1500年6月17日も所属先にこの上位領域を指定している地物は最上位になります');
      expect(text).toContain('1600年6月18日に上位領域が再び存在するため');
      const cancel = screen.getByTestId('reparent-options-cancel');
      fireEvent.click(cancel);
      expect(cancelled).toHaveBeenCalledTimes(1);
      expect(h.onConfirm).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('reparent-options-confirm'));
      expect(h.onConfirm).toHaveBeenCalledTimes(1);
      const decision = h.onConfirm.mock.calls[0]?.[0] as ParentDecision;
      expect(decision).toEqual(parentExisting(p));
      const built = buildAffiliationProposalForTargets(slice.features, movedIds, decision, {
        idState: createIdGeneratorState(), now: () => 1, vertexStore: slice.store,
      });
      if (built.status !== 'proposal') throw new Error(built.status);
      const actual = applyAffiliationProposal(root, toAffiliationEditProposal(built.proposal, at), cal);
      const parentsAt = (time: typeof back | typeof at) => {
        const after = effectiveStateAt(actual, time, cal).features;
        return movedIds.map((id) => after.find((f) => f.id === id)?.parentId);
      };
      expect(parentsAt(at)).toEqual([p, p]);
      const present = existingSliceAt(actual.histories, ended, cal).features;
      const ids = new Set(present.map((f) => f.id));
      const endingParents = movedIds.map((id) => {
        const feature = present.find((f) => f.id === id);
        if (feature === undefined) throw new Error(String(id));
        return effectiveParentId(feature, ids);
      });
      expect(endingParents).toEqual([undefined, mode === 'other-parent' ? q : undefined]);
      expect(parentsAt(back)).toEqual([p, mode === 'other-parent' ? q : mode === 'chosen-top-level' ? undefined : p]);
      expect(checkConsistency(actual, cal).inconsistencies).toEqual([]);
      expect(text).toContain('1600年6月18日も所属先にこの上位領域を指定している地物はその下位領域になります');
    },
  );

  it('「最上位へ」の枝では予告を呼ばない', () => {
    const notice = vi.fn(() => '予告');
    mount({ initialChoice: REPARENT_CHOICE.None, initialParentId: asFeatureId('agg'), parentAbsenceNotice: notice });
    expect(notice).not.toHaveBeenCalled();
  });
});

describe('ReparentOptionsDialog — 後の記録への引き継ぎの予告（B160）', () => {
  it('どの枝でも行き先を渡して予告を呼び、返った文を予告文に出す', () => {
    const notice = vi.fn(() => ['移動する地物の、より新しい記録（3400年）にも変更後の所属を適用します。']);
    const { unmount } = mount({ initialParentId: asFeatureId('agg'), carryNotice: notice });
    expect(notice).toHaveBeenCalledWith({ kind: 'existing', parentId: asFeatureId('agg') }, [asFeatureId('lone')], expect.any(Array), 'stop');
    expect(screen.getByTestId('reparent-preview').textContent).toContain('3400年）にも変更後の所属を適用します');
    unmount();
    notice.mockClear();
    const none = mount({ initialChoice: REPARENT_CHOICE.None, carryNotice: notice });
    expect(notice).toHaveBeenCalledWith({ kind: 'top' }, [asFeatureId('lone')], expect.any(Array), 'stop');
    none.unmount();
    notice.mockClear();
    mount({ initialChoice: REPARENT_CHOICE.Create, carryNotice: notice });
    // 名前が空でも構造上の行き先は決まる。名前を入れるときは引き継ぎを数え直さない。
    expect(notice).toHaveBeenCalledWith({ kind: 'created' }, [asFeatureId('lone')], expect.any(Array), 'stop');
    notice.mockClear();
    fireEvent.change(screen.getByTestId('reparent-parent-create-name'), { target: { value: '南部州' } });
    expect(notice).not.toHaveBeenCalled();
    // 新しく作る上位領域を既存の上位領域の下に置くなら、その配置先も渡す（より新しい年の輪を確認するのに
    // 使う）。
    notice.mockClear();
    fireEvent.click(screen.getByTestId('reparent-create-terminal-under'));
    fireEvent.click(screen.getByTestId('reparent-create-terminal-pick-item-agg'));
    expect(notice).toHaveBeenLastCalledWith({ kind: 'created', underId: asFeatureId('agg') }, [asFeatureId('lone')], expect.any(Array), 'stop');
    // 名前を打ち直しても、行き先が同じなら数え直さない。
    notice.mockClear();
    fireEvent.change(screen.getByTestId('reparent-parent-create-name'), { target: { value: '南部' } });
    expect(notice).not.toHaveBeenCalled();
  });

  it('既存の上位領域を選んでいないあいだは呼ばない', () => {
    const notice = vi.fn(() => ['予告']);
    mount({ carryNotice: notice });
    expect(notice).not.toHaveBeenCalled();
  });
});

describe('ReparentOptionsDialog — 自動で消える集約地物の予告（B229 の審査）', () => {
  /** 国 agg（州 a・b）、下位領域の無い集約地物 hollow、独立した面 lone。 */
  function worldWithHollow(): readonly Feature[] {
    return [...world(), aggregate('hollow')];
  }

  it('下位領域を全て失う集約地物だけを表示し、もともと下位領域を持たない集約地物は表示しない（記録を変更しない）', () => {
    mount({
      features: worldWithHollow(),
      plan: { movedIds: [asFeatureId('a'), asFeatureId('b')], dropped: [] },
      initialParentId: asFeatureId('lone'),
    });
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).toContain(REPARENT_STRINGS.previewAutoRemoved('agg-agg', 'この年'));
    expect(preview).not.toContain('agg-hollow');
  });

  it('もともと下位領域を持たない集約地物を行き先に選べば、消えるとは言わない', () => {
    mount({
      features: worldWithHollow(),
      plan: { movedIds: [asFeatureId('lone')], dropped: [] },
      initialParentId: asFeatureId('hollow'),
    });
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).not.toContain('存在しなくなります');
  });
});

// 問 2 の段 Q2-11a: 記録はあるが下位領域がなく、その年に存在しない集約地物も、行き先の候補に出す（所有者の答え
// 2026-12-11「出す。地図に居ないことが分かる添え書きを付ける」）。
describe('ReparentOptionsDialog — その年に存在しない集約地物を行き先に選ぶ（問 2）', () => {
  const existing = world();
  /**
   * その年の記録の断面: 存在する地物（板に渡すのと同じもの）に、下位領域の無い集約地物 2 つを足したもの。`gone-inner` は
   * `gone` の下。
   */
  const recorded = (): readonly Feature[] => [
    aggregate('gone'),
    ...existing,
    aggregate('gone-inner', 'gone'),
  ];

  it('候補の木に添え書き付きで出る。存在する地物の行には添え書きが付かない', () => {
    mount({ features: existing, recordedFeatures: recorded() });
    const row = screen.getByTestId('reparent-parent-existing-pick-item-gone');
    expect(row).not.toBeDisabled();
    expect(screen.getByTestId('reparent-parent-existing-pick-absent-gone').textContent).toBe(
      REPARENT_STRINGS.absentDestinationNote('この年'),
    );
    expect(screen.queryByTestId('reparent-parent-existing-pick-absent-agg')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reparent-parent-existing-pick-absent-lone')).not.toBeInTheDocument();
  });

  it('選ぶと確定でき、予告は「確定するとこの年から存在する」と言う', () => {
    const h = mount({ features: existing, recordedFeatures: recorded() });
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-item-gone'));
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).toContain(REPARENT_STRINGS.previewInto(1, 'agg-gone'));
    expect(preview).toContain(REPARENT_STRINGS.previewAbsentDestination('agg-gone', 'この年'));
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm.mock.calls[0]?.[0]).toEqual({ kind: PARENT_DECISION.Existing, parentId: asFeatureId('gone') });
  });

  it('選んでいない存在しない集約地物を、「自動で消える」と言わない（確定はその記録に触らない）', () => {
    mount({ features: existing, recordedFeatures: recorded() });
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-item-gone'));
    expect(screen.getByTestId('reparent-preview').textContent).not.toContain('存在しなくなります');
    // 存在する地物を行き先に選んでも同じ。
    fireEvent.click(screen.getByTestId('reparent-parent-existing-pick-item-agg'));
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).not.toContain('存在しなくなります');
    expect(preview).not.toContain(REPARENT_STRINGS.previewAbsentDestination('agg-agg', 'この年'));
  });

  it('新しく作る上位領域の置き場の木にも出て、選ぶと予告が言う', () => {
    mount({ features: existing, recordedFeatures: recorded(), initialChoice: REPARENT_CHOICE.Create });
    fireEvent.change(screen.getByTestId('reparent-parent-create-name'), { target: { value: '南部州' } });
    fireEvent.click(screen.getByTestId('reparent-create-terminal-under'));
    expect(screen.getByTestId('reparent-create-terminal-pick-absent-gone')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('reparent-create-terminal-pick-item-gone'));
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).toContain(REPARENT_STRINGS.previewAbsentDestination('agg-gone', 'この年'));
  });

  it('候補として選べない存在しない集約地物は、理由の行を出して確定させない', () => {
    const h = mount({
      recordedFeatures: recorded(),
      initialParentId: asFeatureId('gone'),
      eligibility: (id: FeatureId) => (id === asFeatureId('gone') ? '循環します' : null),
    });
    expect(screen.getByTestId('reparent-options-ineligible').textContent).toBe(
      REPARENT_STRINGS.previewIneligible('agg-gone', '循環します'),
    );
    // 移せないので、移すとも、存在し始めるとも言わない（B469）。
    expect(screen.getByTestId('reparent-preview').textContent).toBe('');
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm).not.toHaveBeenCalled();
  });
});

// B191: 上位領域がその年に存在しないとき、その下位領域は最上位として扱う。確定処理はその年に存在しない
// 上位領域に記録を追加しないため、予告表示にも「元の上位領域」は含めない。
describe('ReparentOptionsDialog — その年に存在しない上位領域（B191）', () => {
  const featuresIn = (year: number) =>
    effectiveStateAt(b191Root(), timePointYear(year), getCalendar('gregorian')).features;
  const previewAt = (year: number): string => {
    mount({
      features: featuresIn(year),
      plan: { movedIds: [B191_CHILD], dropped: [] },
      initialChoice: REPARENT_CHOICE.None,
    });
    return screen.getByTestId('reparent-preview').textContent ?? '';
  };

  it('上位領域が存在しない年は根を試さず「元の上位領域」の錨が増えると言わない', () => {
    expect(previewAt(B191_ABSENT_YEAR)).not.toContain('記録が、');
  });

  it('上位領域が戻った年でも、根を試さず錨が増えると言わない', () => {
    expect(previewAt(B191_RETURNED_YEAR)).not.toContain('記録が、');
  });
});

// B432: その年の候補に居ない行き先でも、予告の名前を空にしない（記録から引く）。
describe('ReparentOptionsDialog — 候補に居ない行き先の名前（B432）', () => {
  it('選べない理由の文に、記録から引いた名前が出る', () => {
    mount({
      initialParentId: asFeatureId('gone'),
      eligibility: () => 'その年には居ません',
      recordedNameOf: (id) => (id === asFeatureId('gone') ? '記録の名' : undefined),
    });
    const text = document.body.textContent ?? '';
    expect(text).toContain('記録の名');
    expect(text).not.toContain('「」');
  });
});

// B432・仮決定 74: その年に居て名前の無い地物は、一覧・地図と同じく id で呼ぶ（「」にしない・行を消さない）。
describe('ReparentOptionsDialog — その年に居て名前の無い地物（B432）', () => {
  it('すでに下位領域の予告と行き先の行が、空の名前ではなく id で出る', () => {
    const nameless = (f: Feature): Feature => ({ ...f, attributes: { ...f.attributes, name: '' } });
    mount({
      features: world().map(nameless),
      plan: { movedIds: [asFeatureId('a')], dropped: [] },
      initialParentId: asFeatureId('agg'),
      // 記録には別年の名前がある形でも、その年に居る地物は id で呼ぶ。
      recordedNameOf: () => '別年の名',
    });
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).toContain('「a」はすでに「agg」の下位領域です。');
    expect(preview).not.toContain('「」');
    expect(preview).not.toContain('別年の名');
  });

  it('名前の無い行き先へ移す行が出る', () => {
    const nameless = (f: Feature): Feature => ({ ...f, attributes: { ...f.attributes, name: '' } });
    mount({
      features: world().map(nameless),
      plan: { movedIds: [asFeatureId('lone')], dropped: [] },
      initialParentId: asFeatureId('agg'),
    });
    const preview = screen.getByTestId('reparent-preview').textContent ?? '';
    expect(preview).toContain(REPARENT_STRINGS.previewInto(1, 'agg'));
    // 一覧の行も、空の名前ではなく id で出る。
    fireEvent.click(screen.getByTestId('reparent-parent-open-list'));
    expect(screen.getByTestId('reparent-parent-existing-pick-item-agg').textContent).toContain('agg');
    expect(screen.getByTestId('reparent-parent-existing-pick-item-lone').textContent).toContain('lone');
  });
});

describe('ReparentOptionsDialog — 居ない期間の後の所属の選択（B389）', () => {
  it('越える所があるときだけ選択を出し、既定は止める側で、選んだ値を確定へ渡す', () => {
    const h = mount({
      initialParentId: asFeatureId('agg'),
      absenceCrossingNotice: () => ['「lone」は2100年から居なくなり、2300年から再び存在します。'],
    });
    expect(screen.getByTestId('reparent-absence-crossing')).toBeInTheDocument();
    expect(screen.getByTestId('reparent-absence-stop')).toBeChecked();
    fireEvent.click(screen.getByTestId('reparent-absence-carry'));
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm.mock.calls[0]?.[1]).toEqual({ carryAcrossAbsence: 'carry' });
  });

  it('越える所が無ければ選択を出さず、確定にも値を載せない', () => {
    const h = mount({ initialParentId: asFeatureId('agg'), absenceCrossingNotice: () => [] });
    expect(screen.queryByTestId('reparent-absence-crossing')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm.mock.calls[0]?.[1]).toEqual({});
  });
});

describe('B466: 試しの確定が新しい決定に追い付くまで', () => {
  it('選択を変えたら古い差分を表示せず、次の差分を読むまで確定を止める', async () => {
    const preview = vi.fn((decision: ParentDecision) => [decision.kind === 'none' ? '新しい差分' : '前の差分']);
    const h=mount({initialParentId:asFeatureId('agg'),recordPreview:preview});
    const confirm=screen.getByTestId('reparent-options-confirm');
    expect(confirm).toBeDisabled();
    await waitFor(()=>expect(confirm).not.toBeDisabled());
    expect(screen.getByTestId('reparent-preview')).toHaveTextContent('前の差分');
    fireEvent.click(screen.getByTestId('reparent-parent-none'));
    expect(screen.getByTestId('reparent-preview')).not.toHaveTextContent('前の差分');
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(h.onConfirm).not.toHaveBeenCalled();
    await waitFor(()=>expect(confirm).not.toBeDisabled());
    expect(screen.getByTestId('reparent-preview')).toHaveTextContent('新しい差分');
    fireEvent.click(confirm);
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
  });
  it('Q25: 名前と種別の打鍵ごとには増減の試しをやり直さない',async()=>{
    const preview=vi.fn(()=>['記録の差分']);
    const h=mount({initialChoice:REPARENT_CHOICE.Create,recordPreview:preview});
    const name=screen.getByTestId('reparent-parent-create-name');
    const kind=screen.getByTestId('reparent-parent-create-kind');
    fireEvent.change(name,{target:{value:'新'}});
    await waitFor(()=>expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    const calls=preview.mock.calls.length;
    for(const value of ['新領','新領域','新領域国']){
      fireEvent.change(name,{target:{value}});
      await act(async()=>{await new Promise(resolve=>setTimeout(resolve,280));});
      expect(preview).toHaveBeenCalledTimes(calls);
    }
    fireEvent.change(kind,{target:{value:'連邦'}});
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,280));});
    expect(preview).toHaveBeenCalledTimes(calls);
    fireEvent.click(screen.getByTestId('reparent-options-confirm'));
    expect(h.onConfirm.mock.calls[0]?.[0]).toMatchObject({kind:'create',spec:{name:'新領域国',kindLabel:'連邦'}});
  });

  it('B466: 名前の区分が変わったときだけ試し直し、通常の打鍵では増やさない',async()=>{
    const preview=vi.fn<(decision:ParentDecision,options:ReparentCommitOptions)=>readonly string[]>(()=>['記録の差分']);
    const absence=vi.fn(()=>null);
    const h=mount({initialParentId:asFeatureId('a'),recordPreview:preview,parentAbsenceNotice:absence,
      reusedDirectDomainNames:()=>new Set(['旧領'])});
    const confirm=screen.getByTestId('reparent-options-confirm');
    await waitFor(()=>expect(confirm).not.toBeDisabled());
    const field=screen.getByTestId('reparent-direct-domain-name');
    expect(preview.mock.calls[0]?.[1].directDomainNameOverride).toBeUndefined();
    for(const [value,count,override] of [
      ['領',2,PREVIEW_DIRECT_DOMAIN_NAME],
      ['直轄領',2,PREVIEW_DIRECT_DOMAIN_NAME],
      ['国の土地',2,PREVIEW_DIRECT_DOMAIN_NAME],
      ['',3,undefined],
      ['旧領',4,'旧領'],
      ['最終',5,PREVIEW_DIRECT_DOMAIN_NAME],
      ['最終名',5,PREVIEW_DIRECT_DOMAIN_NAME],
    ] as const){
      fireEvent.change(field,{target:{value}});
      await act(async()=>{await new Promise(resolve=>setTimeout(resolve,220));});
      expect(preview).toHaveBeenCalledTimes(count);
      expect(preview.mock.calls[count-1]?.[1].directDomainNameOverride).toBe(override);
      expect(absence).toHaveBeenCalledTimes(1);
    }
    fireEvent.click(confirm);
    expect(h.onConfirm.mock.calls[0]?.[1]).toMatchObject({directDomainNameOverride:'最終名'});
    expect(h.onConfirm.mock.calls[0]?.[1].directDomainPreviewKey).toBe(preview.mock.calls[4]?.[1].directDomainPreviewKey);
  });
  it('Q25: 試しが投げても確かめられなかったことを示して確定の経路を保つ',async()=>{
    const h=mount({initialParentId:asFeatureId('agg'),recordPreview:()=>{throw new Error('preview');}});
    const confirm=screen.getByTestId('reparent-options-confirm');
    await waitFor(()=>expect(confirm).not.toBeDisabled());
    expect(screen.getByTestId('reparent-preview')).toHaveTextContent(REPARENT_STRINGS.previewRecordsUnavailable);
    fireEvent.click(confirm);
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
  });
  it('B663: 試しが重なりの解決で止まるときは、次に重なりの解決へ進むことを表示する', async () => {
    const h=mount({initialParentId:asFeatureId('agg'),recordPreview:()=>({settledLines:[]})});
    const confirm=screen.getByTestId('reparent-options-confirm');
    await waitFor(()=>expect(confirm).not.toBeDisabled());
    const preview=screen.getByTestId('reparent-preview');
    expect(preview).toHaveTextContent(REPARENT_STRINGS.previewRecordsNeedOverlapResolution);
    expect(preview).not.toHaveTextContent(REPARENT_STRINGS.previewRecordsUnavailable);
    expect(preview).not.toHaveTextContent(REPARENT_STRINGS.previewRecordsUnchanged);
    fireEvent.click(confirm);
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
  });
  it('試しが拒否されたときは増減しないと断定せず、既存の拒否の入口を保つ', async () => {
    const h=mount({initialParentId:asFeatureId('agg'),recordPreview:()=>null});
    const confirm=screen.getByTestId('reparent-options-confirm');
    await waitFor(()=>expect(confirm).not.toBeDisabled());
    expect(screen.getByTestId('reparent-preview')).toHaveTextContent(REPARENT_STRINGS.previewRecordsUnavailable);
    expect(screen.getByTestId('reparent-preview')).not.toHaveTextContent(REPARENT_STRINGS.previewRecordsUnchanged);
    fireEvent.click(confirm);
    expect(h.onConfirm).toHaveBeenCalledTimes(1);
  });
});

describe('B1300: 現在選んでいる枝の行き先だけを検査する', () => {
  it.each(['independent', 'create-top'] as const)('置き場が不適格になっても %s へ入れ替えて確定できる', (next) => {
    const features = world();
    const onConfirm = vi.fn();
    const dialog = (invalid: boolean) => <ReparentOptionsDialog
      at={timePointYear(1200)}
      features={features}
      plan={{ movedIds: [asFeatureId('a')], dropped: [] }}
      initialChoice={REPARENT_CHOICE.Create}
      initialParentId={null}
      eligibility={(id) => invalid && id === asFeatureId('agg') ? '循環します' : null}
      message={null}
      committing={false}
      onConfirm={onConfirm}
      onCancel={() => {}}
    />;
    const { rerender } = render(dialog(false));
    fireEvent.change(screen.getByTestId('reparent-parent-create-name'), { target: { value: '新設' } });
    fireEvent.click(screen.getByTestId('reparent-create-terminal-under'));
    fireEvent.click(screen.getByTestId('reparent-create-terminal-pick-item-agg'));
    const confirm = screen.getByTestId('reparent-options-confirm');
    expect(confirm).toBeEnabled();
    rerender(dialog(true));
    expect(screen.getByTestId('reparent-options-ineligible')).toHaveTextContent('循環します');
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByTestId(next === 'independent' ? 'reparent-parent-none' : 'reparent-create-terminal-top'));
    expect(screen.queryByTestId('reparent-options-ineligible')).toBeNull();
    expect(confirm).toBeEnabled();
    // 戻れば同じ不適格な置き場が選ばれており、確定できないことも確認する。
    if (next === 'independent') fireEvent.click(screen.getByTestId('reparent-parent-create'));
    else fireEvent.click(screen.getByTestId('reparent-create-terminal-under'));
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByTestId(next === 'independent' ? 'reparent-parent-none' : 'reparent-create-terminal-top'));
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm.mock.calls[0]?.[0]).toMatchObject(next === 'independent'
      ? { kind: PARENT_DECISION.None }
      : { kind: PARENT_DECISION.Create, spec: { name: '新設' }, above: { kind: PARENT_DECISION.None } });
  });
});
