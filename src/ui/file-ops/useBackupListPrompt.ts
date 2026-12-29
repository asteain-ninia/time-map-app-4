// 控えの一覧を開き、世代ごとの地物数を埋め、選択先を返す。
import { useCallback, useRef, useState } from 'react';
import type { BackupListing, TimeMapApi } from '../../shell/ipc/contract';

/** 世代の一覧の板（並べる一覧 + 選んだ id か null を返す口）。増分 8D。 */
interface PendingBackupList {
  readonly listing: BackupListing;
  readonly resolve: (id: string | null) => void;
}

export function useBackupListPrompt(api: TimeMapApi | null) {
  const [pendingBackupList, setPendingBackupList] = useState<PendingBackupList | null>(null);
  // 増分 8D の手直し: 一覧の地物数は、一覧画面を表示したあとで 1 行ずつ埋める（id → 地物数。
  // 読めなければ null）。`backupListGenRef` は一覧画面の世代番号で、閉じた画面や元のファイルを選び
  // 直した画面に古い地物数を書き込まないようにするためのもの。
  const [backupFeatureCounts, setBackupFeatureCounts] = useState<ReadonlyMap<string, number | null>>(
    () => new Map(),
  );
  const [pickingBackupSource, setPickingBackupSource] = useState(false);
  const backupListGenRef = useRef(0);

  /**
   * 一覧の地物数を 1 行ずつ数えて埋める（増分 8D の手直し）。一覧そのものは中身を読まずに先に
   * 表示されているため、ここで新しい順に 1 つずつメインプロセスへ依頼する。一覧画面が閉じた場合や
   * 一覧が差し替わった（世代番号が進んだ）場合は処理を止める。
   */
  const fillBackupFeatureCounts = useCallback(
    async (listing: BackupListing, gen: number): Promise<void> => {
      if (api === null || listing.basis !== 'file') return;
      for (const entry of listing.entries) {
        if (entry.featureCount !== undefined) continue;
        let count: number | null;
        try {
          count = await api.countBackupFeatures(entry.id);
        } catch {
          count = null;
        }
        if (backupListGenRef.current !== gen) return;
        setBackupFeatureCounts((prev) => new Map(prev).set(entry.id, count));
      }
    },
    [api],
  );

  /** 世代の一覧の板を出し、選ばれた id（やめたら null）を待つ（増分 8D）。 */
  const promptBackupList = useCallback(
    (listing: BackupListing) =>
      new Promise<string | null>((resolve) => {
        backupListGenRef.current += 1;
        const gen = backupListGenRef.current;
        setBackupFeatureCounts(new Map());
        setPickingBackupSource(false);
        setPendingBackupList({
          listing,
          resolve: (id) => {
            backupListGenRef.current += 1;
            setPendingBackupList(null);
            resolve(id);
          },
        });
        void fillBackupFeatureCounts(listing, gen);
      }),
    [fillBackupFeatureCounts],
  );

  /**
   * 基準が無いときの［元のファイルを選択…］（増分 8D の手直し）。メインプロセスの「開く」
   * ダイアログで元のファイルを選択させ、その隣の世代で一覧を差し替える（保存先は変えない）。
   * キャンセルされたらそのままにする。
   */
  const pickBackupSource = useCallback(async (): Promise<void> => {
    if (api === null) return;
    const genAtStart = backupListGenRef.current;
    setPickingBackupSource(true);
    let listing: BackupListing;
    try {
      listing = await api.listBackups({ pickSource: true });
    } catch {
      listing = { basis: 'none' };
    }
    if (backupListGenRef.current !== genAtStart) return; // 選んでいる間に板が閉じた
    backupListGenRef.current += 1;
    const gen = backupListGenRef.current;
    setPickingBackupSource(false);
    setBackupFeatureCounts(new Map());
    setPendingBackupList((prev) => (prev === null ? prev : { ...prev, listing }));
    void fillBackupFeatureCounts(listing, gen);
  }, [api, fillBackupFeatureCounts]);

  return { pendingBackupList, backupFeatureCounts, pickingBackupSource, promptBackupList, pickBackupSource };
}
