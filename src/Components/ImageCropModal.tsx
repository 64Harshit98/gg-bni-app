import React, { useEffect, useRef, useState } from 'react';
import { FiCrop, FiImage, FiX } from 'react-icons/fi';

interface Props {
  file: File | null;
  onUse: (file: File) => void; // original or cropped
  onCancel: () => void;
}

type Rect = { x: number; y: number; w: number; h: number }; // fractions of the image (0–1)
type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const MIN = 0.08;
const FULL: Rect = { x: 0.05, y: 0.05, w: 0.9, h: 0.9 };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const HANDLES: { id: Handle; cls: string }[] = [
  { id: 'nw', cls: '-top-2 -left-2 cursor-nwse-resize' },
  { id: 'n', cls: '-top-2 left-1/2 -translate-x-1/2 cursor-ns-resize' },
  { id: 'ne', cls: '-top-2 -right-2 cursor-nesw-resize' },
  { id: 'e', cls: 'top-1/2 -right-2 -translate-y-1/2 cursor-ew-resize' },
  { id: 'se', cls: '-bottom-2 -right-2 cursor-nwse-resize' },
  { id: 's', cls: '-bottom-2 left-1/2 -translate-x-1/2 cursor-ns-resize' },
  { id: 'sw', cls: '-bottom-2 -left-2 cursor-nesw-resize' },
  { id: 'w', cls: 'top-1/2 -left-2 -translate-y-1/2 cursor-ew-resize' },
];

export const ImageCropModal: React.FC<Props> = ({ file, onUse, onCancel }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [step, setStep] = useState<'ask' | 'crop'>('ask');
  const [rect, setRect] = useState<Rect>(FULL);
  const [busy, setBusy] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ h: Handle; sx: number; sy: number; start: Rect } | null>(null);

  useEffect(() => {
    if (!file) { setUrl(null); return; }
    const u = URL.createObjectURL(file);
    setUrl(u);
    setStep('ask');
    setRect(FULL);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  if (!file || !url) return null;

  const onDown = (h: Handle) => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { h, sx: e.clientX, sy: e.clientY, start: rect };
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const box = imgRef.current?.getBoundingClientRect();
    if (!d || !box) return;
    const dx = (e.clientX - d.sx) / box.width;
    const dy = (e.clientY - d.sy) / box.height;
    const s = d.start;
    let { x, y, w, h } = s;

    if (d.h === 'move') {
      x = clamp(s.x + dx, 0, 1 - s.w);
      y = clamp(s.y + dy, 0, 1 - s.h);
    } else {
      if (d.h.includes('w')) { x = clamp(s.x + dx, 0, s.x + s.w - MIN); w = s.x + s.w - x; }
      if (d.h.includes('e')) { w = clamp(s.w + dx, MIN, 1 - s.x); }
      if (d.h.includes('n')) { y = clamp(s.y + dy, 0, s.y + s.h - MIN); h = s.y + s.h - y; }
      if (d.h.includes('s')) { h = clamp(s.h + dy, MIN, 1 - s.y); }
    }
    setRect({ x, y, w, h });
  };

  const onUp = () => { drag.current = null; };

  const applyCrop = () => {
    const img = imgRef.current;
    if (!img) return;
    setBusy(true);
    const sw = Math.round(rect.w * img.naturalWidth);
    const sh = Math.round(rect.h * img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) { setBusy(false); onUse(file); return; }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, sw, sh);
    ctx.drawImage(img, rect.x * img.naturalWidth, rect.y * img.naturalHeight, sw, sh, 0, 0, sw, sh);
    canvas.toBlob(
      (blob) => {
        setBusy(false);
        if (!blob) { onUse(file); return; }
        onUse(new File([blob], `bill-cropped-${Date.now()}.jpg`, { type: 'image/jpeg' }));
      },
      'image/jpeg',
      0.95,
    );
  };

  const overlay = 'fixed inset-0 z-[2100] flex items-end sm:items-center justify-center bg-[rgba(2,6,24,0.55)] sm:p-4';

  // ── Step 1: ask ──
  if (step === 'ask') {
    return (
      <div className={overlay}>
        <div className="w-full sm:max-w-sm bg-[#ffffff] text-[#0f172b] rounded-t-[20px] sm:rounded-sm border border-[#dfe6fb] p-5 [box-shadow:0_10px_28px_rgba(21,48,140,0.14),0_2px_6px_rgba(21,48,140,0.08)]">
          <h3 className="m-0 text-lg font-semibold">Crop the bill image?</h3>
          <p className="mt-1 mb-3 text-sm text-[#45556c]">
            Cropping out the background and keeping just the item table helps the scan read it more accurately.
          </p>
          <div className="mb-4 flex justify-center rounded-sm border border-[#dfe6fb] bg-[#f5f7ff] p-2">
            <img src={url} alt="Selected bill" className="max-h-40 max-w-full object-contain" />
          </div>
          <div className="flex flex-col gap-2">
            <button type="button" onClick={() => setStep('crop')}
              className="inline-flex items-center justify-center gap-2 h-11 rounded-sm bg-[#155dfc] text-white text-sm font-medium hover:bg-[#1447e6] transition-colors">
              <FiCrop size={16} /> Crop image
            </button>
            <button type="button" onClick={() => onUse(file)}
              className="inline-flex items-center justify-center gap-2 h-11 rounded-sm bg-[#ffffff] border border-[#7a8aa3] text-[#0f172b] text-sm font-medium hover:bg-[#f5f7ff] transition-colors">
              <FiImage size={16} /> Use full image
            </button>
            <button type="button" onClick={onCancel}
              className="h-10 rounded-sm text-[13px] font-medium text-[#45556c] hover:bg-[#f5f7ff] transition-colors">
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Step 2: crop ──
  return (
    <div className={overlay}>
      <div className="w-full sm:max-w-2xl bg-[#ffffff] text-[#0f172b] rounded-t-[20px] sm:rounded-sm border border-[#dfe6fb] p-4 flex flex-col gap-3 max-h-[95dvh]">
        <div className="flex items-center justify-between">
          <h3 className="m-0 text-base font-semibold">Drag to select the bill area</h3>
          <button type="button" onClick={onCancel} aria-label="Close"
            className="inline-flex items-center justify-center w-9 h-9 rounded-sm text-[#45556c] hover:bg-[#f5f7ff]">
            <FiX size={18} />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex items-center justify-center overflow-hidden rounded-sm bg-[#0f172b]/5 p-3">
          <div className="relative inline-block select-none touch-none overflow-hidden"
            onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
            <img ref={imgRef} src={url} alt="Bill to crop" draggable={false}
              className="block max-h-[60dvh] max-w-full object-contain" />
            {/* Crop box: the huge box-shadow dims everything outside it */}
            <div
              onPointerDown={onDown('move')}
              className="absolute border-2 border-[#155dfc] cursor-move [box-shadow:0_0_0_9999px_rgba(2,6,24,0.5)]"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`,
              }}
            >
              {HANDLES.map(({ id, cls }) => (
                <span key={id} onPointerDown={onDown(id)}
                  className={`absolute w-4 h-4 rounded-full bg-white border-2 border-[#155dfc] ${cls}`} />
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap justify-between gap-2">
          <button type="button" onClick={() => setRect(FULL)}
            className="h-10 px-4 rounded-sm text-sm font-medium text-[#45556c] hover:bg-[#f5f7ff]">
            Reset
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={() => setStep('ask')}
              className="h-10 px-4 rounded-sm bg-[#ffffff] border border-[#7a8aa3] text-sm font-medium hover:bg-[#f5f7ff]">
              Back
            </button>
            <button type="button" onClick={applyCrop} disabled={busy}
              className="h-10 px-4 rounded-sm bg-[#155dfc] text-white text-sm font-medium hover:bg-[#1447e6] disabled:opacity-[.45]">
              {busy ? 'Cropping…' : 'Crop & scan'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ImageCropModal;