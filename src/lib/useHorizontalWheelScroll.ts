import { useEffect, useRef } from 'react';

// Mouse wheel (vertical) ko horizontal scroll me badalta hai + click-drag scroll.
// Touchpad (deltaX) ko as-is chhodta hai.
export function useHorizontalWheelScroll<T extends HTMLElement>() {
    const ref = useRef<T>(null);

    useEffect(() => {
        const el = ref.current;
        if (!el) return;

        const onWheel = (e: WheelEvent) => {
            if (el.scrollWidth <= el.clientWidth) return;       // overflow nahi hai
            if (Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return; // touchpad: browser sambhal lega
            e.preventDefault();
            el.scrollLeft += e.deltaY;
        };

        let down = false, startX = 0, startLeft = 0, moved = false;
        const onDown = (e: MouseEvent) => {
            if (e.button !== 0) return;
            down = true; moved = false;
            startX = e.pageX; startLeft = el.scrollLeft;
        };
        const onMove = (e: MouseEvent) => {
            if (!down) return;
            const dx = e.pageX - startX;
            if (Math.abs(dx) > 4) moved = true;
            el.scrollLeft = startLeft - dx;
        };
        const onUp = () => { down = false; };
        // drag ke baad chip ka accidental click rok do
        const onClickCapture = (e: MouseEvent) => {
            if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; }
        };

        el.addEventListener('wheel', onWheel, { passive: false });
        el.addEventListener('mousedown', onDown);
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        el.addEventListener('click', onClickCapture, true);
        return () => {
            el.removeEventListener('wheel', onWheel);
            el.removeEventListener('mousedown', onDown);
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
            el.removeEventListener('click', onClickCapture, true);
        };
    }, []);

    return ref;
}