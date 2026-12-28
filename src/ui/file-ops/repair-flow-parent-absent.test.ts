// 読み込みの修復の板: 上位領域にかかわる行の理由と選択肢の文（B191 の段階 2）。
//
// その年に存在しない上位領域を指す記録は、その年は最上位と読むので行に出ない。上位領域が存在しない年の直轄領も、
// その年に存在しないだけなので行に出ない（問 2 の段 Q2-3）。行に出るのは、どの年にも存在しない上位領域を指す記録
// （dangling-parent）と、どの年にも存在しない直轄領（direct-domain-never-exists）。
// 理由の文は `repair-flow.ts` の DETAIL_TEXT（文字列の鍵の表なので、足し忘れても型では落ちない）から引く。
//
//   npx vitest run src/ui/file-ops/repair-flow-parent-absent.test.ts

import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { createLeafFeature } from '../../domain/feature';
import { asFeatureId } from '../../domain/ids';
import {
  INCONSISTENCY,
  NEVER_EXISTS_DETAIL,
  REPAIR_OPTION,
  checkConsistency,
  repairOptionsFor,
  type Inconsistency,
} from '../../domain/persistence/index';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';

import {
  REPAIR_OUTCOME,
  applyChosenRepairs,
  buildRepairRows,
  defaultRepairChoices,
  describeInconsistencyDetail,
  repairOptionText,
} from './repair-flow';
import { REPAIR_DETAIL_TEXT } from './strings';

const row = (detail: string): Inconsistency => ({
  kind: INCONSISTENCY.TreeTopology,
  featureIds: [asFeatureId('D')],
  featureNames: ['王国 直轄領'],
  detail,
});

describe('修復の板: 上位領域にかかわる行', () => {
  it('どの年にも存在しない直轄領の行: 理由の文と、既定の「そのまま残す」', () => {
    const inc = row(NEVER_EXISTS_DETAIL.DirectDomain);
    expect(describeInconsistencyDetail(inc)).toBe(REPAIR_DETAIL_TEXT.directDomainNeverExists);
    const options = repairOptionsFor(inc);
    expect(options.map((o) => o.id)).toEqual([
      REPAIR_OPTION.KeepDirectDomainWithoutParent,
      REPAIR_OPTION.DropTopologyFeature,
    ]);
    expect(repairOptionText(options[0]!, inc)).toContain('そのまま残して読み込みます');
  });

  it('どの年にも存在しない上位領域を指す行: 理由の文がそう言う', () => {
    expect(describeInconsistencyDetail(row('dangling-parent'))).toBe(REPAIR_DETAIL_TEXT.danglingParent);
    expect(REPAIR_DETAIL_TEXT.danglingParent).toBe('上位領域に指定された地物が、どの年にも存在しません。');
  });

  it('どの年にも存在しない直轄領の行を既定のまま押すと、記録を変えずに開き、「そのまま残した」に数える', () => {
    const CAL = getCalendar('gregorian');
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const d = leafTile('D', 10, 0, 10, 10, 'P', [c]);
    if (d.feature.kind !== 'leaf') throw new Error('leaf');
    const dd = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape, {
      parentId: fid('P'),
      directDomain: true,
    });
    const project = {
      histories: [
        { featureId: fid('P'), series: { entries: [{ anchor: anchorOf('anchor-P', [aggregate('P')], []), start: timePointYear(1500), end: null }] } },
        { featureId: fid('C'), series: { entries: [{ anchor: anchorOf('anchor-C', [c.feature], c.vertices), start: timePointYear(1500), end: null }] } },
        { featureId: fid('D'), series: { entries: [{ anchor: anchorOf('anchor-D', [dd], d.vertices), start: timePointYear(1000), end: timePointYear(1400) }] } },
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const rows = buildRepairRows(checkConsistency(project, CAL), { project, calendar: CAL });
    expect(rows.map((r) => r.inconsistency.detail)).toEqual([NEVER_EXISTS_DETAIL.DirectDomain]);
    const applied = applyChosenRepairs(project, rows, defaultRepairChoices(rows), CAL);
    expect(applied.outcome).toBe(REPAIR_OUTCOME.Applied);
    if (applied.outcome !== REPAIR_OUTCOME.Applied) return;
    expect(applied.project).toBe(project);
    expect(applied.kept?.map((k) => k.detail)).toEqual([NEVER_EXISTS_DETAIL.DirectDomain]);
  });
});
