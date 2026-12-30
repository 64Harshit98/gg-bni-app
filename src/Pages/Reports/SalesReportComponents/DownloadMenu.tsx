import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, Download, FileSpreadsheet, FileText, Lock, Share2 } from 'lucide-react';
import { upgradeHref } from '../../../constants/upgradeFeatures';
import { useExcelLocked } from '../../../lib/exportLock';

interface DownloadMenuProps {
  onExcel: () => void;
  onPdf: () => void;
  // Only the Restock order list shares to WhatsApp; reports export to Excel/PDF only
    onWhatsApp?: () => void;
  variant?: 'button' | 'icon';
  // 'pos' = blue, 'catalogue' = orange
  theme?: 'pos' | 'catalogue';
}

const THEMES = {
  pos: {
    button: 'bg-blue-600 hover:bg-blue-700',
    chip: 'bg-blue-50 text-blue-600',
  },
  catalogue: {
    button: 'bg-[#c2410c] hover:bg-[#9a3412]',
    chip: 'bg-orange-50 text-[#F97316]',
  },
} as const;
export default function DownloadMenu({
  onExcel,
  onPdf,
    onWhatsApp,
  variant = 'button',
  theme = 'pos',
}: DownloadMenuProps) {
  const t = THEMES[theme];
  const navigate = useNavigate();
  // Free and expired shops download PDF only; Excel opens the upgrade screen.
  const excelLocked = useExcelLocked();
  const [isOpen, setIsOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setIsOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isOpen]);

  const options = [
    excelLocked
      ? { label: 'Excel (.xlsx)', hint: 'Paid plans only. Tap to upgrade.', icon: Lock, onClick: () => navigate(upgradeHref('excel')) }
      : { label: 'Excel (.xlsx)', hint: 'All columns, for your CA', icon: FileSpreadsheet, onClick: onExcel },
    { label: 'PDF', hint: 'Print-ready summary + list', icon: FileText, onClick: onPdf },
    ...(onWhatsApp ? [{ label: 'Share on WhatsApp', hint: '', icon: Share2, onClick: onWhatsApp }] : []),
  ];

  return (
    <div ref={ref} className="relative">
      {variant === 'button' ? (
        <button
          onClick={() => setIsOpen((o) => !o)}
                    className={`inline-flex items-center gap-2 rounded-sm px-4 py-2 text-sm font-semibold text-white shadow-sm transition ${t.button}`}
        >
          <Download size={15} />
          Download
          <ChevronDown size={15} className={`transition ${isOpen ? 'rotate-180' : ''}`} />
        </button>
      ) : (
        <button
          onClick={() => setIsOpen((o) => !o)}
          aria-label="Download report"
          className="rounded-sm p-2 text-slate-700 transition hover:bg-slate-200"
        >
          <Download size={20} />
        </button>
      )}

      {isOpen && (
        <div className="absolute right-0 top-full z-30 mt-2 w-60 rounded-sm border border-line bg-white p-1.5 shadow-float">
          {options.map(({ label, hint, icon: Icon, onClick }) => (
            <button
              key={label}
              onClick={() => {
                setIsOpen(false);
                onClick();
              }}
              className="flex w-full items-center gap-3 rounded-sm px-2.5 py-2 text-left transition hover:bg-sunken"
            >
                            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-sm ${t.chip}`}>
                <Icon size={15} />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-medium text-slate-800">{label}</span>
                {hint && <span className="block text-xs text-slate-500">{hint}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
