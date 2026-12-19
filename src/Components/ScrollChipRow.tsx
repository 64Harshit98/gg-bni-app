import React, { useCallback, useEffect, useState } from 'react';
import { FiChevronLeft, FiChevronRight } from 'react-icons/fi';
import { useHorizontalWheelScroll } from '../lib/useHorizontalWheelScroll';

interface ScrollChipRowProps {
  children: React.ReactNode;
}

/**
 * Horizontal chip row with hidden native scrollbar.
 * Shows fade + arrow buttons on the side(s) where more chips are available,
 * so users can tell the row is scrollable.
 */
export const ScrollChipRow: React.FC<ScrollChipRowProps> = ({ children }) => {
  const rowRef = useHorizontalWheelScroll<HTMLDivElement>();
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const update = useCallback(() => {
    const el = rowRef.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 4);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, [rowRef]);

  // Re-check after every render (chips can change with category/search); setState bails out if unchanged
  useEffect(() => { update(); });

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [rowRef, update]);

  const scrollByDir = (dir: -1 | 1) => {
    const el = rowRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.7, behavior: 'smooth' });
  };

  const ARROW_BTN =
    'pointer-events-auto grid place-items-center w-7 h-7 rounded-full bg-white border border-[#7a8aa3] text-[#0f172b] shadow-[0_1px_2px_rgba(21,48,140,0.05),0_2px_6px_rgba(21,48,140,0.06)] hover:bg-[#f5f7ff] transition-colors';

  return (
    <div className="relative flex-1 min-w-0">
      <div
        ref={rowRef}
        className="flex items-center gap-1.5 overflow-x-auto overflow-y-hidden py-0.5 cursor-grab active:cursor-grabbing select-none [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </div>

      {canLeft && (
        <div className="pointer-events-none absolute left-0 inset-y-0 w-12 flex items-center justify-start bg-gradient-to-r from-white via-white/90 to-transparent">
          <button type="button" aria-label="Scroll categories left" onClick={() => scrollByDir(-1)} className={ARROW_BTN}>
            <FiChevronLeft size={16} />
          </button>
        </div>
      )}
      {canRight && (
        <div className="pointer-events-none absolute right-0 inset-y-0 w-12 flex items-center justify-end bg-gradient-to-l from-white via-white/90 to-transparent">
          <button type="button" aria-label="Scroll categories right" onClick={() => scrollByDir(1)} className={ARROW_BTN}>
            <FiChevronRight size={16} />
          </button>
        </div>
      )}
    </div>
  );
};