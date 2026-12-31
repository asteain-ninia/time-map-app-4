// UI layer (U31 / 素性欄): 削除の影響を **文にする**ところの検査（設計書 §A.3 /
// 増分 7 の中身 6）。
//
// ドメイン側（`domain/deletion/impact.test.ts`・`cascade.test.ts`）は「数え上げが実際の結果と
// 一致するか」を見る。こちらは「その数が **画面の文**になるか」を見る ―― 群の並び、名前の
// 畳み方、断りの理由の出方である。

import { describe, expect, it } from 'vitest';

import {
  DELETE_REJECT,
  DELETE_VERDICT,
  REMAINING_SIDE,
  type DeletionCascade,
  type DeletionImpact,
} from '../../domain/deletion/index';
import { asFeatureId, type FeatureId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';

import { buildDeleteImpactView, summarizeNames } from './delete-impact';
import { PROPERTY_STRINGS } from './messages';

const NAMES: Readonly<Record<string, string>> = {
  a: 'アアウェン州',
  b: '南ケナ州',
  c: '第三の州',
  agg: 'デーレ共和国',
};

function nameOf(id: FeatureId): string | null {
  return NAMES[id as unknown as string] ?? null;
}

function impactOf(over: Partial<DeletionImpact>): DeletionImpact {
  return {
    ownAnchorStarts: [timePointYear(0), timePointYear(1200)],
    soleVertexCount: 0,
    ownsShape: false,
    promotedChildIds: [],
    verdict: { kind: DELETE_VERDICT.Allowed },
    ...over,
  };
}

function cascadeOf(over: Partial<DeletionCascade>): DeletionCascade {
  return { autoRemovedIds: [], droppedDirectDomains: [], partlyRemoved: [], ...over };
}

/** 一緒に居なくなる集約地物が無く、命令を構築できた形を既定にして文を組む。 */
function viewOf(input: {
  readonly impact: DeletionImpact;
  readonly cascade?: DeletionCascade | null;
  readonly targetName: string;
  readonly nameOf: (featureId: FeatureId) => string | null;
}): ReturnType<typeof buildDeleteImpactView> {
  return buildDeleteImpactView({ cascade: cascadeOf({}), ...input });
}

describe('summarizeNames — 長い一覧を「A・B ほか n 件」に畳む', () => {
  it('0 件なら空文字', () => {
    expect(summarizeNames([])).toBe('');
  });

  it('2 件までは全部出す', () => {
    expect(summarizeNames(['A', 'B'])).toBe('A・B');
  });

  it('3 件以上は先頭 2 件＋残りの件数', () => {
    expect(summarizeNames(['A', 'B', 'C', 'D'])).toBe('A・B ほか 2 件');
  });

  it('引用符付きの名前を区切りなしに並べても省略件数の表記は共通', () => {
    expect(summarizeNames(['「A」', '「B」', '「C」'], 2, 3, '')).toBe('「A」「B」 ほか 1 件');
  });

  it('名前が先頭 2 件だけでも、残りの件数は全体の数から出す', () => {
    expect(summarizeNames(['A', 'B'], 2, 5)).toBe('A・B ほか 3 件');
  });
});

describe('buildDeleteImpactView — 影響の一覧の文（設計書 §A.3 の文面）', () => {
  it('見出しに対象の名前を入れる', () => {
    const view = viewOf({
      impact: impactOf({}),
      targetName: 'デーレ共和国',
      nameOf,
    });
    expect(view.title).toContain('デーレ共和国');
    expect(view.title).toContain('すべての年から削除します');
  });

  it('集約地物では「頂点 0 個（自分の形を持ちません）」と言う', () => {
    const view = viewOf({
      impact: impactOf({ ownsShape: false }),
      targetName: 'デーレ共和国',
      nameOf,
    });
    const vertices = view.groups.find((g) => g.testId === 'vertices');
    expect(vertices?.lines.some((l) => l.includes('独自の形を持ちません'))).toBe(true);
  });

  it('形を持つ地物では「一緒に消える頂点」を別の群に出す（決定 (5)・B40）', () => {
    const view = viewOf({
      impact: impactOf({ ownsShape: true, soleVertexCount: 601 }),
      targetName: 'バアカ',
      nameOf,
    });
    // 記録の行とは別の群で言う。
    const gone = view.groups.find((g) => g.testId === 'gone');
    expect(gone?.lines.some((l) => l.includes('601'))).toBe(false);
    const vertices = view.groups.find((g) => g.testId === 'vertices');
    expect(vertices?.lines.some((l) => l.includes('601'))).toBe(true);
    expect(vertices?.lines.some((l) => l.includes('同時に削除されます'))).toBe(true);
    // 消えると言いながら「残ります」と言わない（B40 の直しの前の文）。
    expect(vertices?.lines.some((l) => l.includes('残ります'))).toBe(false);
  });

  it('共有している頂点しか使っていなければ「頂点は残ります」と言う（決定 (5)）', () => {
    const view = viewOf({
      impact: impactOf({ ownsShape: true, soleVertexCount: 0 }),
      targetName: 'バアカ',
      nameOf,
    });
    const vertices = view.groups.find((g) => g.testId === 'vertices');
    expect(vertices?.lines.some((l) => l.includes('頂点は残ります'))).toBe(true);
  });

  it('錨の年を並べる（どの年の記録が消えるのかが読める）', () => {
    const view = viewOf({
      impact: impactOf({ ownAnchorStarts: [timePointYear(0), timePointYear(1200)] }),
      targetName: 'デーレ共和国',
      nameOf,
    });
    const gone = view.groups.find((g) => g.testId === 'gone');
    expect(gone?.lines[0]).toContain('0年');
    expect(gone?.lines[0]).toContain('1200年');
  });

  it('自分の歴史を持たない地物では、親が持っていることを言う', () => {
    const view = viewOf({
      impact: impactOf({ ownAnchorStarts: [] }),
      targetName: '南ケナ州',
      nameOf,
    });
    const gone = view.groups.find((g) => g.testId === 'gone');
    expect(gone?.lines[0]).toContain('上位領域の記録に含まれています');
  });

  it('最上位へ移る下位領域を、件数と名前で出す（設計書 §A.3 の 60 州の文）', () => {
    const view = viewOf({
      impact: impactOf({
        promotedChildIds: [asFeatureId('a'), asFeatureId('b'), asFeatureId('c')],
      }),
      targetName: 'デーレ共和国',
      nameOf,
    });
    const ref = view.groups.find((g) => g.testId === 'referenced');
    expect(ref?.lines[0]).toContain('3 件');
    expect(ref?.lines[0]).toContain('アアウェン州・南ケナ州 ほか 1 件');
    expect(ref?.lines[0]).toContain('は、この地物の下位領域である年だけ、最上位になります');
  });

  it('下位領域が居なければ、その群は行を持たない（器が空の見出しを出さない）', () => {
    const view = viewOf({
      impact: impactOf({ promotedChildIds: [] }),
      targetName: 'バアカ',
      nameOf,
    });
    expect(view.groups.find((g) => g.testId === 'referenced')?.lines).toEqual([]);
  });

  it('自動で消える地物が無いときは「なし」と言い切る（沈黙しない）', () => {
    const view = viewOf({
      impact: impactOf({}),
      targetName: 'デーレ共和国',
      nameOf,
    });
    expect(view.groups.find((g) => g.testId === 'auto')?.lines[0]).toContain('なし');
  });

  it('自動で消える地物があれば件数と名前を出す（FR-41 の連鎖消滅）', () => {
    const view = viewOf({
      impact: impactOf({}),
      cascade: cascadeOf({ autoRemovedIds: [asFeatureId('agg')] }),
      targetName: 'アアウェン州',
      nameOf,
    });
    const auto = view.groups.find((g) => g.testId === 'auto');
    expect(auto?.lines[0]).toContain('1 件');
    expect(auto?.lines[0]).toContain('デーレ共和国');
  });

  it('自動で消える地物と一緒に直轄領の記録も消えるなら、その年を出す', () => {
    const view = viewOf({
      impact: impactOf({}),
      cascade: cascadeOf({
        autoRemovedIds: [asFeatureId('agg')],
        droppedDirectDomains: [{
          featureId: asFeatureId('agg'),
          years: [{ start: timePointYear(1000), end: timePointYear(1250) }, { start: timePointYear(1400), end: null }],
        }],
      }),
      targetName: 'アアウェン州',
      nameOf,
    });
    expect(view.groups.find((g) => g.testId === 'auto')?.lines).toEqual([
      PROPERTY_STRINGS.impactAutoRemoved(1, 'デーレ共和国'),
      PROPERTY_STRINGS.impactAutoRemovedDomainRecords('デーレ共和国', '1000年から1250年まで、1400年以降'),
    ]);
  });

  it('一部の年からだけ消える集約地物は「自動で消える」と言わず、古い年の記録が残ると言う（手直し 3 回目 / 再検証 #3）', () => {
    const view = viewOf({
      impact: impactOf({}),
      cascade: cascadeOf({ partlyRemoved: [{ featureId: asFeatureId('agg'), remains: REMAINING_SIDE.Older }] }),
      targetName: 'アアウェン州',
      nameOf,
    });
    const auto = view.groups.find((g) => g.testId === 'auto');
    expect(auto?.lines).toEqual([
      '1 件（デーレ共和国）は、下位領域がすべてなくなる年から存在しなくなります（それより古い年の記録は残ります）',
    ]);
  });

  it('残る年が新しい側だけ・両側のときは、残る年に合う文で言う（B484）', () => {
    const lineFor = (remains: (typeof REMAINING_SIDE)[keyof typeof REMAINING_SIDE]): string | undefined =>
      viewOf({
        impact: impactOf({}),
        cascade: cascadeOf({ partlyRemoved: [{ featureId: asFeatureId('agg'), remains }] }),
        targetName: 'アアウェン州',
        nameOf,
      }).groups.find((g) => g.testId === 'auto')?.lines.join('\n');
    expect(lineFor(REMAINING_SIDE.Newer)).toBe(
      '1 件（デーレ共和国）は、下位領域がすべてなくなる年だけ存在しなくなります（それより新しい年の記録は残ります）',
    );
    expect(lineFor(REMAINING_SIDE.Both)).toBe(
      '1 件（デーレ共和国）は、下位領域がすべてなくなる年だけ存在しなくなります（ほかの年の記録は残ります）',
    );
  });

  it('残る年の側が違う集約地物は、側ごとに行を分けて数える（B484）', () => {
    const view = viewOf({
      impact: impactOf({}),
      cascade: cascadeOf({
        partlyRemoved: [
          { featureId: asFeatureId('a'), remains: REMAINING_SIDE.Newer },
          { featureId: asFeatureId('agg'), remains: REMAINING_SIDE.Older },
          { featureId: asFeatureId('b'), remains: REMAINING_SIDE.Newer },
          { featureId: asFeatureId('c'), remains: REMAINING_SIDE.Both },
        ],
      }),
      targetName: 'アアウェン州',
      nameOf,
    });
    expect(view.groups.find((g) => g.testId === 'auto')?.lines).toEqual([
      '1 件（デーレ共和国）は、下位領域がすべてなくなる年から存在しなくなります（それより古い年の記録は残ります）',
      '2 件（アアウェン州・南ケナ州）は、下位領域がすべてなくなる年だけ存在しなくなります（それより新しい年の記録は残ります）',
      '1 件（第三の州）は、下位領域がすべてなくなる年だけ存在しなくなります（ほかの年の記録は残ります）',
    ]);
  });

  it('再編できない見込みは「気をつけること」として出す。**実行は止めない**（裁定 (あ)）', () => {
    const view = viewOf({
      impact: impactOf({
        verdict: {
          kind: DELETE_VERDICT.Rejected,
          reason: DELETE_REJECT.ReorganizationImpossible,
        },
      }),
      targetName: 'デーレ共和国',
      nameOf,
    });
    // 裁定一覧 A の 2026-09-03 は「削除＝錨を全部消し、子は昇格」＝ **掃除して消す**。
    // 判定は警告として出すが、ボタンは押せる。
    expect(view.blockedReason).toBeNull();
    // 止めない判定は「消せますが、…」と言い切る（司令塔の決定 (7)）。
    expect(view.groups.find((g) => g.testId === 'caution')?.lines[0]).toContain('削除できますが');
  });

  it('消せるときは「気をつけること」の行が無い（空の見出しを出さない）', () => {
    const view = viewOf({
      impact: impactOf({}),
      targetName: 'デーレ共和国',
      nameOf,
    });
    expect(view.blockedReason).toBeNull();
    expect(view.groups.find((g) => g.testId === 'caution')?.lines).toEqual([]);
  });

  it('削除の命令を構築できない記録では、一緒に消えるものの群を出さず、実行は止めない（B293・B295）', () => {
    const view = viewOf({ impact: impactOf({}), cascade: null, targetName: 'デーレ共和国', nameOf });
    expect(view.blockedReason).toBeNull();
    expect(view.groups.find((g) => g.testId === 'auto')?.lines).toEqual([]);
  });

  it('取り消せることを注記に出す（FR-73）', () => {
    const view = viewOf({
      impact: impactOf({}),
      targetName: 'デーレ共和国',
      nameOf,
    });
    expect(view.note).toContain('Ctrl+Z');
  });

  it('名前が引けない地物も名前のない地物として一覧に数える（内部 id を画面に出さない＝U-1）', () => {
    const view = viewOf({
      impact: impactOf({ promotedChildIds: [asFeatureId('a'), asFeatureId('unknown-id')] }),
      targetName: 'デーレ共和国',
      nameOf,
    });
    const ref = view.groups.find((g) => g.testId === 'referenced');
    expect(ref?.lines[0]).toContain('2 件');
    expect(ref?.lines[0]).not.toContain('unknown-id');
    expect(ref?.lines[0]).toContain('アアウェン州・名前のない地物');
  });
});

describe('名前のない地物の見出し（B142）', () => {
  it('名前が空なら「「」を…」にせず、「名前のない地物を全部の年から消します」と言う', () => {
    const view = viewOf({ impact: impactOf({}), targetName: '', nameOf });
    expect(view.title).toBe('名前のない地物をすべての年から削除します');
    expect(view.title).not.toContain('「」');
  });

  it('空白だけの名前も名前のない地物として呼ぶ', () => {
    const view = viewOf({ impact: impactOf({}), targetName: '  ', nameOf });
    expect(view.title).toBe('名前のない地物をすべての年から削除します');
  });
});

it('名前が引けない地物も、自動消滅・一部消滅の一覧および省略件数に含める', () => {
  const view = viewOf({
    impact: impactOf({}),
    cascade: cascadeOf({
      autoRemovedIds: [asFeatureId('u1'), asFeatureId('u2'), asFeatureId('u3')],
      partlyRemoved: [asFeatureId('a'), asFeatureId('u4')].map((featureId) => ({ featureId, remains: REMAINING_SIDE.Older })),
    }),
    targetName: 'デーレ共和国',
    nameOf,
  });
  const lines = view.groups.find((g) => g.testId === 'auto')?.lines;
  expect(lines?.[0]).toContain('3 件（名前のない地物・名前のない地物 ほか 1 件）');
  expect(lines?.[1]).toContain('2 件（アアウェン州・名前のない地物）');
});

describe('buildDeleteImpactView — 名前は先頭 2 件だけ引く', () => {
  it('最上位へ移るもの・一緒に消えるもの・一部の年から消えるもののどれも先頭 2 件だけ', () => {
    const asked: string[] = [];
    const ids = (prefix: string) => [0, 1, 2, 3].map((i) => asFeatureId(`${prefix}${String(i)}`));
    const view = viewOf({
      impact: impactOf({ promotedChildIds: ids('p') }),
      cascade: cascadeOf({
        autoRemovedIds: ids('a'),
        partlyRemoved: ids('q').map((featureId) => ({ featureId, remains: REMAINING_SIDE.Older })),
      }),
      targetName: 'デーレ共和国',
      nameOf: (id) => { asked.push(String(id)); return `名前${String(id)}`; },
    });
    expect(asked).toEqual(['p0', 'p1', 'a0', 'a1', 'q0', 'q1']);
    const lines = view.groups.flatMap((g) => g.lines).join('\n');
    expect(lines).toContain('ほか 2 件');
  });
});
