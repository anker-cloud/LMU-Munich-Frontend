import { X } from 'lucide-react';
import { SCAN_LABELS, type ScanItem, type ScanType } from '../scans';

interface ScanListProps {
  items: ScanItem[];
  onTypeChange: (index: number, type: ScanType) => void;
  onRemove: (index: number) => void;
}

/** The picked scans, each with its type (editable) and a remove button. */
export function ScanList({ items, onTypeChange, onRemove }: ScanListProps) {
  if (items.length === 0) return null;
  return (
    <div className="w-full space-y-2 text-left">
      {items.map(({ file, type }, index) => (
        <div key={`${index}-${file.name}`} className={`rounded-xl border px-3 py-2 ${type ? 'border-blue-100 bg-blue-50/50' : 'border-amber-300 bg-amber-50'}`}>
          <div className="flex items-center gap-2">
            <span title={file.name} className="flex-1 min-w-0 truncate text-xs font-bold text-slate-700">{file.name}</span>
            <select
              aria-label={`Scan type of ${file.name}`}
              value={type}
              onChange={(e) => onTypeChange(index, e.target.value as ScanType)}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500/30"
            >
              <option value="" disabled>Select type</option>
              {(Object.keys(SCAN_LABELS) as ScanType[]).map(t => <option key={t} value={t}>{SCAN_LABELS[t]}</option>)}
            </select>
            <button type="button" aria-label={`Remove ${file.name}`} onClick={() => onRemove(index)} className="p-1 text-slate-400 hover:text-red-600 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          {!type && <p className="mt-1 text-[11px] font-semibold text-amber-800">Is this a T1w or a FLAIR scan? The file name doesn't say.</p>}
        </div>
      ))}
    </div>
  );
}
