// 第247 G2: 画像の大きさから補正後の容量を判定し、実際の確認画面で選択肢を確認する。
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { BasemapAspectDialog } from './BasemapAspectDialog';
import { BasemapAspectPromptStore, basemapAspectQuestion } from './basemap-aspect';
import { BASEMAP_ASPECT_STRINGS } from './strings';

afterEach(cleanup);
it.each([[10000,false],[8192,true]] as const)('正方形 %i px の補正可否は2:1に直した寸法で決める', (size,canCorrect)=>{
  const question=basemapAspectQuestion({widthPx:size,heightPx:size})!;
  const store=new BasemapAspectPromptStore();
  void store.ask(question);
  render(<BasemapAspectDialog store={store} onModalChange={undefined} />);
  expect(screen.queryByTestId('basemap-aspect-correct')!==null).toBe(canCorrect);
  expect(screen.getByTestId('basemap-aspect-keep')).toBeInTheDocument();
  expect(screen.getByTestId('basemap-aspect-cancel')).toBeInTheDocument();
  if(!canCorrect) {
    expect(screen.getByTestId('basemap-aspect-dialog')).toHaveTextContent(BASEMAP_ASPECT_STRINGS.explainUncorrectable);
    expect(screen.getByTestId('basemap-aspect-question')).toHaveTextContent('補正すると画像が大きくなりすぎるため、補正できません。');
    expect(screen.getByTestId('basemap-aspect-question')).not.toHaveTextContent('2:1 から大きく離れているため');
  }
});

it('比率だけが補正不可の画像は従来の理由を表示する',()=>{
  const question=basemapAspectQuestion({widthPx:1000,heightPx:100})!;
  const store=new BasemapAspectPromptStore();
  void store.ask(question);
  render(<BasemapAspectDialog store={store} onModalChange={undefined} />);
  expect(screen.queryByTestId('basemap-aspect-correct')).toBeNull();
  expect(screen.getByTestId('basemap-aspect-question')).toHaveTextContent('2:1 から大きく離れているため');
  expect(screen.getByTestId('basemap-aspect-question')).not.toHaveTextContent('補正すると画像が大きくなりすぎるため');
});
