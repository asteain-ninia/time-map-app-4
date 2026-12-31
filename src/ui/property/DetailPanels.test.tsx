// U32: detail-panel drag / multiple / layering / plain-text 作業メモ tests (FR-99 /
// FR-98, 受け入れ基準 3, 教訓 5.8 / 5.14).

/// <reference types="@testing-library/jest-dom" />

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import {
  createAggregateFeature,
  createPointFeature,
  createLineFeature,
  withReferenceName,
  type Feature,
} from '../../domain/feature';
import { asFeatureId, asVertexId, type FeatureId } from '../../domain/ids';
import { OUTLINE_KIND } from '../../domain/world-ring/circling-shape';

import type { FeatureLookup } from './contracts';
import type { DetailValues } from './derived-values';
import { DetailPanels } from './DetailPanels';
import {
  type DetailPanelsState,
  openPanel,
  panelIdFor,
} from './detail-panels';
import { PROPERTY_STRINGS, PROPERTY_TEXT, formatAreaKm2, formatLengthKm } from './messages';
import { OUTLINE_STRINGS } from './outline-strings';

const color = createColorInfo(true, '#111111', '#222222', '#333333');
const NO_VALUES: DetailValues = {
  lifetimeLabel: undefined, parentName: undefined, areaKm2: undefined, lengthKm: undefined, outline: undefined, originLines: [],
};
const fA = asFeatureId('A');
const fB = asFeatureId('B');

function feat(id: FeatureId, name: string): Feature {
  return createPointFeature(id, createBasicAttributes(name, 1, 2), pointLineColorOf(color), asVertexId(`${id}-v`));
}

const featureLookup: FeatureLookup = {
  featureAt: (id) => (id === fA ? feat(fA, '城A') : id === fB ? feat(fB, '城B') : null),
};

function twoOpen(): DetailPanelsState {
  let s = openPanel({ panels: [] }, fA, { x: 50, y: 50 });
  s = openPanel(s, fB, { x: 50, y: 50 });
  return s;
}

describe('DetailPanels — 複数同時 / 個別ドラッグ / 個別閉じ (FR-99)', () => {
  it('renders a panel per open feature with cascaded positions', () => {
    render(
      <DetailPanels
        state={twoOpen()}
        featureLookup={featureLookup}
        detailDocumentOf={() => ''}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId(`panel-${panelIdFor(fA)}`)).toBeInTheDocument();
    expect(screen.getByTestId(`panel-${panelIdFor(fB)}`)).toBeInTheDocument();
  });

  it('種別 row shows the Japanese kind label, never the English enum 生値 (task (1))', () => {
    // 実機報告「種別: aggregate って何?」— a 集約 feature must read「集約地物」, not "aggregate".
    const aggId = asFeatureId('AGG');
    const aggLookup: FeatureLookup = {
      featureAt: (id) =>
        id === aggId
          ? createAggregateFeature(aggId, createBasicAttributes('連邦', 1, 2), color)
          : null,
    };
    render(
      <DetailPanels
        state={openPanel({ panels: [] }, aggId, { x: 40, y: 40 })}
        featureLookup={aggLookup}
        detailDocumentOf={() => ''}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText('集約地物')).toBeInTheDocument();
    expect(screen.queryByText('aggregate')).toBeNull();
  });

  it('点の見た目を詳細にも表示し、線・面にはその欄を出さない', () => {
    const lineId = asFeatureId('line');
    const aggregateId = asFeatureId('aggregate');
    const point = createPointFeature(fA, createBasicAttributes('A', 1, 2), pointLineColorOf(color), asVertexId('point-v'), {
      pointIcon: 'double-circle', pointSize: 'large',
    });
    const line = createLineFeature(lineId, point.attributes, pointLineColorOf(color), [asVertexId('a'), asVertexId('b')]);
    const aggregate = createAggregateFeature(aggregateId, point.attributes, color);
    const features = [point, line, aggregate, feat(fB, 'B')];
    const state = features.reduce((s, f) => openPanel(s, f.id, { x: 40, y: 40 }), { panels: [] } as DetailPanelsState);
    render(<DetailPanels state={state} featureLookup={{ featureAt: id => features.find(f => f.id === id) ?? null }}
      detailDocumentOf={() => ''} onClose={() => {}} />);
    expect(screen.getAllByTestId('detail-panel-point-icon').map(e => e.textContent)).toEqual(['二重丸', '丸']);
    expect(screen.getAllByTestId('detail-panel-point-size').map(e => e.textContent)).toEqual(['大', '中']);
  });

  it('名前が内部 id と同じ地物は、見出しと名前の行に内部 id を出さない', () => {
    const lookup: FeatureLookup = { featureAt: (id) => (id === fA ? feat(fA, 'A') : null) };
    render(
      <DetailPanels
        state={openPanel({ panels: [] }, fA, { x: 40, y: 40 })}
        featureLookup={lookup}
        detailDocumentOf={() => ''}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId(`panel-${panelIdFor(fA)}`)).toHaveTextContent(PROPERTY_STRINGS.unnamedFeature);
    expect(screen.getByTestId(`panel-header-${panelIdFor(fA)}`)).not.toHaveTextContent('詳細: A');
  });

  it('drags one panel by its header without moving the other (教訓 5.8)', () => {
    render(
      <DetailPanels
        state={twoOpen()}
        featureLookup={featureLookup}
        detailDocumentOf={() => ''}
        onClose={() => {}}
      />,
    );
    const panelA = screen.getByTestId(`panel-${panelIdFor(fA)}`);
    const headerA = screen.getByTestId(`panel-header-${panelIdFor(fA)}`);
    const beforeB = screen.getByTestId(`panel-${panelIdFor(fB)}`).style.left;

    fireEvent.pointerDown(headerA, { clientX: 50, clientY: 50 });
    fireEvent.pointerMove(window, { clientX: 120, clientY: 90 });
    fireEvent.pointerUp(window);

    expect(panelA.style.left).toBe('120px');
    // The other panel is untouched.
    expect(screen.getByTestId(`panel-${panelIdFor(fB)}`).style.left).toBe(beforeB);
  });

  it('a press on a back panel brings it to the front (教訓 5.14: 入力層)', () => {
    render(
      <DetailPanels
        state={twoOpen()}
        featureLookup={featureLookup}
        detailDocumentOf={() => ''}
        onClose={() => {}}
      />,
    );
    const panelA = screen.getByTestId(`panel-${panelIdFor(fA)}`);
    const panelB = screen.getByTestId(`panel-${panelIdFor(fB)}`);
    // B opened last → front-most initially (higher z-index).
    const zA0 = Number(panelA.style.zIndex);
    const zB0 = Number(panelB.style.zIndex);
    expect(zB0).toBeGreaterThan(zA0);

    // Press A → A becomes front-most.
    fireEvent.pointerDown(panelA, { clientX: 0, clientY: 0 });
    expect(Number(panelA.style.zIndex)).toBeGreaterThan(Number(panelB.style.zIndex));
  });

  it('closing one panel reports its id to onClose', () => {
    const onClose = vi.fn();
    render(
      <DetailPanels
        state={twoOpen()}
        featureLookup={featureLookup}
        detailDocumentOf={() => ''}
        onClose={onClose}
      />,
    );
    const headerA = screen.getByTestId(`panel-header-${panelIdFor(fA)}`);
    fireEvent.click(headerA.querySelector('button')!);
    expect(onClose).toHaveBeenCalledWith(panelIdFor(fA));
  });

  it('shows all attributes and the作業メモ as plain text (書式を解釈しない)', () => {
    render(
      <DetailPanels
        state={openPanel({ panels: [] }, fA, { x: 0, y: 0 })}
        featureLookup={featureLookup}
        detailDocumentOf={() => '**重要**な城\n[行く](feature:B)'}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId(`detail-panel-${fA}`)).toBeInTheDocument();
    const memo = screen.getByTestId('detail-panel-memo');
    expect(memo.textContent).toBe('**重要**な城\n[行く](feature:B)');
    expect(memo.querySelector('strong')).toBeNull();
    expect(memo.querySelector('a')).toBeNull();
  });

  it('shows the参照名 row (名前だけ。無ければ「（なし）」)', () => {
    const named: FeatureLookup = {
      featureAt: (id) =>
        id === fA ? withReferenceName(feat(fA, '城A'), '出界百科: 城A') : id === fB ? feat(fB, '城B') : null,
    };
    render(
      <DetailPanels
        state={twoOpen()}
        featureLookup={named}
        detailDocumentOf={() => ''}
        onClose={() => {}}
      />,
    );
    const rows = screen.getAllByTestId('detail-panel-reference-name');
    expect(rows.map((r) => r.textContent)).toEqual([
      '出界百科: 城A',
      PROPERTY_STRINGS.referenceNameNone,
    ]);
  });

  it('shows the empty notice when the feature has no作業メモ', () => {
    render(
      <DetailPanels
        state={openPanel({ panels: [] }, fA, { x: 0, y: 0 })}
        featureLookup={featureLookup}
        detailDocumentOf={() => ''}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId('detail-panel-memo-empty')).toHaveTextContent(
      PROPERTY_STRINGS.detailDocEmpty,
    );
  });
});

// 詳細のパネルの「開始年・終了年」と「種別」は、右サイドバーと同じ参照元（錨の存続期間・種別ラベル）から
// 表示する。飾りの属性の年や、地物の内部の種類は出さない。
describe('DetailPanels — 存続期間と種別は右の欄と同じ真実源（4 回目の 1-7）', () => {
  const faceId = asFeatureId('F');
  const lookupWith = (kindLabel: string | undefined): FeatureLookup => ({
    featureAt: (id) => {
      if (id !== faceId) return null;
      const base = createPointFeature(
        faceId,
        createBasicAttributes('アルラーク国', 0, 9999),
        pointLineColorOf(color),
        asVertexId('F-v'),
      );
      return kindLabel === undefined ? base : { ...base, kindLabel };
    },
  });
  const renderPanel = (
    kindLabel: string | undefined,
    lifetimeLabel?: string,
  ): void => {
    render(
      <DetailPanels
        state={openPanel({ panels: [] }, faceId, { x: 40, y: 40 })}
        featureLookup={lookupWith(kindLabel)}
        detailDocumentOf={() => ''}
        onClose={() => {}}
        {...(lifetimeLabel === undefined ? {} : { valuesOf: () => ({ ...NO_VALUES, lifetimeLabel }) })}
      />,
    );
  };

  it('「続く」に錨の存続期間を出し、飾りの属性（0 年・9999 年）は出さない', () => {
    renderPanel('海岸線まで国境界', '0年 → 3000年');
    expect(screen.getByTestId('detail-panel-existence')).toHaveTextContent('0年 → 3000年');
    expect(screen.queryByText(PROPERTY_STRINGS.endYearLabel)).toBeNull();
    expect(screen.queryByText(/9999/)).toBeNull();
  });

  it('「種別」は利用者が付けた種別ラベルを出す（無ければ「なし」）', () => {
    renderPanel('海岸線まで国境界', '0年 → 継続中');
    expect(screen.getByTestId('detail-panel-kind-label')).toHaveTextContent('海岸線まで国境界');
  });

  it('種別ラベルが無いときは「なし」', () => {
    renderPanel(undefined, '0年 → 継続中');
    expect(screen.getByTestId('detail-panel-kind-label')).toHaveTextContent(
      PROPERTY_TEXT.detailKindNone,
    );
  });
});

describe('DetailPanels — 右サイドバーと同じ項目を出す（FR-99・B891）', () => {
  const open = openPanel({ panels: [] }, fA, { x: 40, y: 40 });
  const show = (values: Partial<DetailValues>, opacity: readonly [number, number] = [0.7, 1]): void => {
    const shaded = createColorInfo(true, '#111111', '#222222', '#333333', ...opacity);
    const feature = createPointFeature(fA, createBasicAttributes('城A', 1, 2), pointLineColorOf(shaded), asVertexId('A-v'));
    render(
      <DetailPanels
        state={open}
        featureLookup={{ featureAt: () => feature }}
        detailDocumentOf={() => ''}
        onClose={() => {}}
        valuesOf={() => ({ ...NO_VALUES, ...values })}
      />,
    );
  };

  it('塗り色と選択時色に、不透明度を添える', () => {
    show({}, [0.7, 0.45]);
    expect(screen.getByTestId('detail-panel-fill-color')).toHaveTextContent('#111111（不透明度 0.7）');
    expect(screen.getByTestId('detail-panel-selected-color')).toHaveTextContent('#222222（不透明度 0.45）');
  });

  it.each([
    ['点情報', createPointFeature(fA, createBasicAttributes('甲', 1, 2), pointLineColorOf(color), asVertexId('a')), false],
    ['線情報', createLineFeature(fA, createBasicAttributes('甲', 1, 2), pointLineColorOf(color), [asVertexId('a'), asVertexId('b')]), false],
    ['面情報', createAggregateFeature(fA, createBasicAttributes('甲', 1, 2), color), true],
  ] as const)('%s: 境界色と自動配色の行は、面情報にだけ出す（B586）', (_, feature, shown) => {
    render(<DetailPanels state={open} featureLookup={{ featureAt: () => feature }} detailDocumentOf={() => ''}
      onClose={() => {}} valuesOf={() => NO_VALUES} />);
    expect(screen.queryByText(PROPERTY_STRINGS.borderColorLabel) !== null).toBe(shown);
    expect(screen.queryByText(PROPERTY_STRINGS.autoColorLabel) !== null).toBe(shown);
    expect(screen.getByTestId('detail-panel-fill-color')).toBeInTheDocument();
    expect(screen.getByTestId('detail-panel-selected-color')).toBeInTheDocument();
  });

  it('上位領域の名前を出し、最上位なら「最上位」と出す', () => {
    show({ parentName: '連邦' });
    expect(screen.getByTestId('detail-panel-parent')).toHaveTextContent('連邦');
    cleanup();
    show({ parentName: null });
    expect(screen.getByTestId('detail-panel-parent')).toHaveTextContent(PROPERTY_STRINGS.parentNone);
  });

  it('面積・長さ・輪郭・分割と結合を右サイドバーと同じ表記で出し、値の無い行は出さない', () => {
    show({ areaKm2: 1234.5, outline: { kind: OUTLINE_KIND.MapFrame }, originLines: ['1500年に「B」から分割'] });
    expect(screen.getByTestId('detail-panel-area')).toHaveTextContent(formatAreaKm2(1234.5));
    expect(screen.getByTestId('detail-panel-outline')).toHaveTextContent(OUTLINE_STRINGS.mapFrame);
    expect(screen.getByTestId('detail-panel-origin')).toHaveTextContent('1500年に「B」から分割');
    expect(screen.queryByTestId('detail-panel-length')).toBeNull();
    cleanup();
    show({ lengthKm: 678.9 });
    expect(screen.getByTestId('detail-panel-length')).toHaveTextContent(formatLengthKm(678.9));
    for (const absent of ['area', 'outline', 'origin']) expect(screen.queryByTestId(`detail-panel-${absent}`)).toBeNull();
  });

  it('地球の大きさの設定が変わったら、開いたままのパネルを描き直す', () => {
    const store = createStore(() => ({ currentTime: 1, domain: 1, projectSettings: { size: 1 } }));
    render(
      <DetailPanels
        state={open}
        featureLookup={featureLookup}
        detailDocumentOf={() => ''}
        onClose={() => {}}
        liveStore={store}
        valuesOf={() => ({ ...NO_VALUES, areaKm2: store.getState().projectSettings.size })}
      />,
    );
    act(() => { store.setState({ projectSettings: { size: 2 } }); });
    expect(screen.getByTestId('detail-panel-area')).toHaveTextContent(formatAreaKm2(2));
  });
});
