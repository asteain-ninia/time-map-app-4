// B586: 点情報・線情報は通常表示色と選択表示色だけで描く。変更しても地図に反映されない境界色・自動配色は欄を
// 出さず、通常表示色・選択表示色は編集でき、記録と詳細パネルにも無用な許可を残さない。App を丸ごと描いて確かめる。
//
//   npx vitest run src/ui/app-point-line-color-b586.test.tsx

import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { createLineFeature, createPointFeature } from '../domain/feature';
import { asVertexId } from '../domain/ids';
import { serialize } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { buildCommittedFeatures } from './map/committed-features';
import { PROPERTY_STRINGS, STYLE_STRINGS } from './property/messages';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => {
  vi.restoreAllMocks();
});

const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const V = [asVertexId('v0'), asVertexId('v1')] as const;
const VERTICES = [createVertex(V[0], { lon: 0, lat: 0 }), createVertex(V[1], { lon: 5, lat: 5 })];
const FACE = leafTile('x', 10, 10, 10, 10);
const RECORDS = {
  点情報: { feature: createPointFeature(fid('x'), createBasicAttributes('甲', 0, 0), pointLineColorOf(COLOR), V[0]), vertices: VERTICES.slice(0, 1) },
  線情報: { feature: createLineFeature(fid('x'), createBasicAttributes('甲', 0, 0), pointLineColorOf(COLOR), V), vertices: VERTICES },
  面情報: { feature: withName(FACE.feature, '甲'), vertices: FACE.vertices },
} as const;

async function open(kind: keyof typeof RECORDS): Promise<AppBench> {
  const { feature, vertices } = RECORDS[kind];
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(),
    histories: [history('x', [{ year: 1000, features: [feature], vertices }])],
  });
  await app.moveTo(1200);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('x')));
  return app;
}

describe('B586: 地図に反映されない色の項目は、編集できる状態で表示しない', () => {
  it.each(['点情報', '線情報'] as const)('%s: 反映されない欄は出さず、変えた通常表示色で地図に描く', async (kind) => {
    const app = await open(kind);
    for (const label of [PROPERTY_STRINGS.borderColorLabel, STYLE_STRINGS.autoColorLabel]) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
    expect(screen.queryByText(PROPERTY_STRINGS.colorSectionTitle)).toBeNull();
    expect(app.has('auto-color-notice')).toBe(false);
    expect(screen.getByTestId('style-section').querySelectorAll('select')).toHaveLength(kind === '点情報' ? 2 : 0);
    if (kind === '点情報') {
      expect(screen.getByLabelText(STYLE_STRINGS.pointIconLabel)).toBeEnabled();
      expect(screen.getByLabelText(STYLE_STRINGS.pointSizeLabel)).toBeEnabled();
    }
    const fill = screen.getByLabelText(STYLE_STRINGS.fillColorLabel);
    expect(fill).toBeEnabled();
    fireEvent.change(fill, { target: { value: '#ff0000' } });
    const selected = screen.getByLabelText(STYLE_STRINGS.selectedColorLabel);
    expect(selected).toBeEnabled();
    fireEvent.change(selected, {target:{value:'#00ff00'}});
    await app.click('save-button');
    const { domain, displayControl } = app.store.getState();
    const drawn = buildCommittedFeatures(domain, timePointYear(1200), null, displayControl);
    expect(drawn.map((f) => f.style.fill)).toEqual(['#ff0000']);
    expect(drawn.map((f) => f.style.selectedColor)).toEqual(['#00ff00']);
    const records = domain.histories.flatMap(h=>h.series.entries.flatMap(e=>e.anchor.snapshot.features));
    expect(records.some(f=>f.color.fillColor==='#ff0000' && f.color.selectedColor==='#00ff00')).toBe(true);
    await app.click('open-detail-button');
    const panel=screen.getByTestId('detail-panel-fill-color').closest('section')!;
    expect(panel).toHaveTextContent('#ff0000');
    expect(panel).toHaveTextContent('#00ff00');
    expect.soft(panel).not.toHaveTextContent(PROPERTY_STRINGS.autoColorLabel);
    expect.soft(records.every(f=> !('autoColorEnabled' in f.color))).toBe(true);
    expect.soft(serialize(domain).histories.flatMap(h=>h.entries.flatMap(e=>e.anchor.snapshot.features))
      .every(f=> !('autoColorEnabled' in f.color))).toBe(true);
  });

  it.each([
    ['point', [[10, 10]]],
    ['line', [[10,10],[30,10]]],
  ] as const)('%s: 自動配色を既定で許可する設定でも、新しく作る地物に許可が付かない',async(kind,points)=>{
    const app=await mountApp(latestStore,buildEmptyProject());
    expect(app.store.getState().domain.settings.autoColorDefault).toBe(true);
    await app.moveTo(1500);
    await app.click('mode-view');
    await app.click(`tool-add.${kind}`);
    for(const [x,y] of points)await app.tap('add-input-layer',x,y);
    await app.click('add-complete');
    fireEvent.change(screen.getByTestId('add-name'),{target:{value:'新しい地物'}});
    await app.click('add-save');
    expect(app.has('add-property-form')).toBe(false);
    const domain=app.store.getState().domain;
    const features=domain.histories.flatMap(h=>h.series.entries.flatMap(e=>e.anchor.snapshot.features));
    expect(features).toHaveLength(1);
    expect(features[0]?.kind).toBe(kind);
    expect(features[0]?.color).toEqual({fillColor:'#90caf9',fillOpacity:0.7,selectedColor:'#ffb300',selectedOpacity:1});
    expect(serialize(domain).histories[0]?.entries[0]?.anchor.snapshot.features[0]?.color).toEqual(features[0]?.color);
  });

  it('面情報でも使用パレットの欄を外し、境界色と自動配色の欄を残す（B892）', async () => {
    await open('面情報');
    for (const label of [PROPERTY_STRINGS.borderColorLabel, STYLE_STRINGS.autoColorLabel]) {
      expect(screen.getByLabelText(label)).toBeEnabled();
    }
    expect(screen.getByTestId('style-section').querySelectorAll('select')).toHaveLength(0);
  });
});
