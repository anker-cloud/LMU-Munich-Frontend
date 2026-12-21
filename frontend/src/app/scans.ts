import { useState } from 'react';

// A scan's type decides which upload slot it is sent in (t1w_file or
// flair_file), and with that which model the backend selects.
export type ScanType = 't1w' | 'flair';
export type Scans = Partial<Record<ScanType, File>>;
export interface ScanItem { file: File; type: ScanType | '' }

export const SCAN_LABELS: Record<ScanType, string> = { t1w: 'T1w', flair: 'FLAIR' };

// Shown with every FLAIR result until the FLAIR models have been compared with
// LMU's results on real FLAIR scans. Set to '' once that is done.
export const FLAIR_NOTICE = 'FLAIR results have not been validated yet. Please do not rely on them for a diagnosis.';

const ALLOWED_FORMATS = ['.nii', '.nii.gz', '.zip'];

/**
 * Scan type from the file name, or '' if the name doesn't tell. The user then
 * has to choose: an unclear scan is never assumed to be T1w.
 */
export function detectScanType(fileName: string): ScanType | '' {
  const name = fileName.toUpperCase();
  const hasT1 = /(^|[^A-Z0-9])T1(?![0-9])/.test(name);
  if (/FLAIR|DARK[-_ ]?FLUID|TIRM/.test(name)) return hasT1 ? '' : 'flair';
  return hasT1 || /MP-?RAGE/.test(name) ? 't1w' : '';
}

/** The one or two scans picked in an upload box, with their types. */
export function useScanFiles(initial: Scans = {}) {
  const [items, setItems] = useState<ScanItem[]>(
    (Object.keys(initial) as ScanType[]).flatMap(type => {
      const file = initial[type];
      return file ? [{ file, type }] : [];
    })
  );
  const [error, setError] = useState('');

  const addFiles = (files: FileList | null) => {
    const picked = Array.from(files ?? []);
    if (picked.length === 0) return;
    if (picked.some(f => !ALLOWED_FORMATS.some(ext => f.name.toLowerCase().endsWith(ext)))) {
      setError('*Invalid format. Please upload NIfTI (.nii, .nii.gz) or .zip files only.');
      return;
    }
    if (items.length + picked.length > 2) {
      setError('*At most two scans: one T1w and one FLAIR.');
      return;
    }
    setError('');
    setItems([...items, ...picked.map(file => ({ file, type: detectScanType(file.name) }))]);
  };

  const setType = (index: number, type: ScanType) =>
    setItems(items.map((item, i) => (i === index ? { ...item, type } : item)));

  const remove = (index: number) => {
    setError('');
    setItems(items.filter((_, i) => i !== index));
  };

  const duplicate = items.length === 2 && items[0].type !== '' && items[0].type === items[1].type;
  const ready = items.length > 0 && items.every(item => item.type !== '') && !duplicate;
  const scans: Scans | null = ready
    ? Object.fromEntries(items.map(item => [item.type, item.file]))
    : null;

  return {
    items, addFiles, setType, remove, scans,
    error: error || (duplicate
      ? `*Only one ${SCAN_LABELS[items[0].type as ScanType]} scan can be analysed at a time. Remove one, or correct its type.`
      : ''),
  };
}
