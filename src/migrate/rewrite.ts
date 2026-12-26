import { TABLE, openArchive, type ClothRecord } from '../garment/clothArchive';
import { STORAGE_KEY, type Settings } from '../settings';

/** 就地改写已保存的设置，change 返回是否有改动 */
export async function rewriteSettings(change: (settings: Settings) => boolean): Promise<void> {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  const settings: Settings = JSON.parse(raw);
  if (change(settings)) localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

/** 就地改写全部布形存档，change 返回是否有改动，没有改动的不写回 */
export async function rewriteCloths(change: (record: ClothRecord) => boolean): Promise<void> {
  const db = await openArchive();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(TABLE, 'readwrite');
    const cursors = tx.objectStore(TABLE).openCursor();
    cursors.onsuccess = () => {
      const cursor = cursors.result;
      if (!cursor) return;
      if (change(cursor.value)) cursor.update(cursor.value);
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
