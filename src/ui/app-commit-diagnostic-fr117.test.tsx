import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import * as proposal from '../domain/editing/apply-proposal';
import { AnchorEditParentRefusedError } from '../domain/editing/apply-anchor-edit';
import { INTERNAL_ERROR_MESSAGE } from '../domain/internal-error-messages';
import type { DiagnosticLogRecord } from '../shell/ipc/contract';
import { mountApp } from './fixtures-app-bench';
import { COMMAND_ID } from './shell/commands';
import { latestStore } from './fixtures-store-capture';
import { buildEmptyProject } from './file-ops/save-context';
import { PROPERTY_STRINGS } from './property/messages';

vi.mock('./state/store', async (load) => (await import('./fixtures-store-capture')).captureStores(await load()));
afterEach(() => vi.restoreAllMocks());

it.each(['unexpected', 'known'] as const)('FR-117: 確定時の例外 %s を区別する', async (kind) => {
  const tile = leafTile('A', 0, 0, 20, 20);
  const project = { ...buildEmptyProject(), histories: [history('A', [{year: 1000, features: [tile.feature], vertices: tile.vertices}])] };
  const log: DiagnosticLogRecord[] = [];
  const app = await mountApp(latestStore, project, ({ api }) => {
    Object.assign(api, { appendLog: async (record: DiagnosticLogRecord) => { log.push(record); } });
  });
  await app.moveTo(1000);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('A')));
  await app.flush();
  const before = app.store.getState().domain;
  const originalMessage = 'FR117 test exception 57';
  const error = kind === 'unexpected' ? new Error(originalMessage) : new AnchorEditParentRefusedError('所属先が存在しません。');
  const fail = vi.spyOn(proposal, 'applyEditProposal').mockImplementationOnce(() => { throw error; });
  const name = screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
  act(() => fireEvent.change(name, { target: { value: '書き直す名前' } }));
  await app.click('save-button');
  expect(fail).toHaveBeenCalled();
  expect(app.store.getState().domain).toBe(before);
  expect(name).toHaveValue('書き直す名前');
  const notice = screen.getByTestId('save-message');
  const errors = log.filter(r => r.level === 'error');
  if (kind === 'unexpected') {
    expect(notice).toHaveTextContent(INTERNAL_ERROR_MESSAGE);
    expect(notice).not.toHaveTextContent(originalMessage);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.context?.cause).toContain(originalMessage);
    expect(errors[0]?.context?.cause).toContain('Error:');
    expect(errors[0]?.context?.contextTime).toContain('1000');
    await app.click('menu-help');
    act(() => fireEvent.click(document.querySelector(`[data-command="${COMMAND_ID.HelpDiagnostics}"]`)!));
    await app.flush();
    const matching = screen.getAllByTestId('diagnostics-log-entry').filter(row => row.textContent?.includes(originalMessage));
    expect(matching).toHaveLength(1);
    expect(matching[0]).toHaveTextContent(INTERNAL_ERROR_MESSAGE);
  } else {
    expect(notice).toHaveTextContent(error.message);
    expect(notice).not.toHaveTextContent(INTERNAL_ERROR_MESSAGE);
    expect(errors).toEqual([]);
  }
});
