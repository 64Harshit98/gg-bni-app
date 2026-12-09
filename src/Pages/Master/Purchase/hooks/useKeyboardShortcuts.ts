import { useEffect, useRef } from 'react';
import { isOverlayOpen } from '../../../../lib/keyboard';

export interface Shortcut {
    keys: string; // e.g. 'alt h'  (badge me "Alt H" dikhta hai)
    run: () => void;
}

export const useKeyboardShortcuts = (shortcuts: Shortcut[]) => {
    const ref = useRef(shortcuts);
    ref.current = shortcuts; // always latest; listener sirf ek baar attach hota hai

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            // Alt + letter: input me type karte waqt bhi chalta hai.
            // e.code use kiya (e.key nahi) kyunki Mac pe Alt+H special character type karta hai.
            if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            if (!/^Key[A-Z]$/.test(e.code)) return;
            if (e.repeat || e.isComposing || isOverlayOpen()) return;

            const letter = e.code.slice(3).toLowerCase();
            const hit = ref.current.find((s) => s.keys.split(' ')[1] === letter);
            if (hit) {
                e.preventDefault();
                hit.run();
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);
};