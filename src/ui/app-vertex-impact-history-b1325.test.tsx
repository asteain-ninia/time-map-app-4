import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, runLabeledMenuCommand, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { featureByIdAt } from './live-lookup';
import type { VertexId } from '../domain/ids';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function face(app: AppBench) {
  const s=app.store.getState();
  const f=featureByIdAt(s.domain,s.currentTime,fid('c'));
  return f?.kind==='leaf'?f:undefined;
}
function count(app: AppBench) { return face(app)?.shape.rings[0]!.vertexIds.length; }
async function setup() {
  const c=leafTile('c',50,0,20,20);
  const app=await mountApp(latestStore,{...buildEmptyProject(),histories:[
    history('c',[{year:1000,features:[c.feature],vertices:c.vertices}]),
  ]});
  await app.moveTo(1000);await app.click('mode-view');
  act(()=>app.store.getState().setActiveFeature(fid('c')));await app.flush();
  await app.click('tool-edit.vertex');
  const ids=face(app)!.shape.rings[0]!.vertexIds;
  await app.drag([50,10],[49,10]);
  expect(count(app)).toBe(5);
  return {app,selected:[ids[0]!,ids[2]!]};
}
async function ask(app: AppBench,selected: readonly VertexId[]) {
  act(()=>app.store.getState().replaceVertexSelection(fid('c'),selected));await app.flush();
  await app.key('Delete',{code:'Delete'});
  expect(app.has('vertex-delete-impact')).toBe(true);
}
describe('B1325 元に戻す・やり直し後の頂点削除の影響確認',()=>{
  it.each(['undo','redo'] as const)('%s で残る角の数が変われば古い承認では削除しない',async kind=>{
    const {app,selected}=await setup();
    if(kind==='redo')await runLabeledMenuCommand(app,'edit',COMMAND_ID.EditUndo);
    await ask(app,selected);
    const shown=app.text('vertex-delete-impact');
    if(kind==='undo')expect(shown).toContain(PROPERTY_STRINGS.vertexDeleteLineSurvives);
    else expect(shown).toContain(PROPERTY_STRINGS.vertexDeleteLineBelowThreshold('この年'));
    await runLabeledMenuCommand(app,'edit',kind==='undo'?COMMAND_ID.EditUndo:COMMAND_ID.EditRedo);
    const after=root(app);
    expect(count(app)).toBe(kind==='undo'?4:5);
    expect(app.text('vertex-delete-impact')).toBe(shown);
    const undo=app.text('app-can-undo'),redo=app.text('app-can-redo');
    await app.click('vertex-delete-impact-confirm');
    expect(root(app)).toBe(after);
    expect(app.text('app-can-undo')).toBe(undo);
    expect(app.text('app-can-redo')).toBe(redo);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    expect(screen.queryByTestId('vertex-delete-impact')).not.toBeInTheDocument();
    await ask(app,selected);
    if(kind==='undo')expect(app.text('vertex-delete-impact')).toContain(PROPERTY_STRINGS.vertexDeleteLineBelowThreshold('この年'));
    else expect(app.text('vertex-delete-impact')).toContain(PROPERTY_STRINGS.vertexDeleteLineSurvives);
    await app.click('vertex-delete-impact-confirm');
    expect(count(app)).toBe(kind==='undo'?undefined:3);
  });
  it('変化が無ければ確認どおり3頂点の面が残る',async()=>{
    const {app,selected}=await setup();
    await ask(app,selected);
    expect(app.text('vertex-delete-impact')).toContain(PROPERTY_STRINGS.vertexDeleteLineSurvives);
    await app.click('vertex-delete-impact-confirm');
    expect(count(app)).toBe(3);
  });
});
const root=(app:AppBench)=>app.store.getState().domain;
