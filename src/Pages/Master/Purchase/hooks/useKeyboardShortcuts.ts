import { useEffect, useRef } from 'react';
import { isEditable, isOverlayOpen } from '../../../../lib/keyboard';

export interface Shortcut {
    keys: string; // e.g. 'g h'
    run: () => void;
}

const SEQUENCE_TIMEOUT = 1000; // ms allowed between the two keys

export const useKeyboardShortcuts = (shortcuts: Shortcut[]) => {
    const ref = useRef(shortcuts);
    ref.current = shortcuts; // always the latest; listener is attached only once

    useEffect(() => {
        let buffer: string[] = [];
        let timer: number | undefined;
        const reset = () => {
            buffer = [];
            window.clearTimeout(timer);
        };

        const onKeyDown = (e: KeyboardEvent) => {
            // Alt + letter: works even while typing in an input.
            // e.code (not e.key) because on Mac Alt+H types a special character.
            if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && /^Key[A-Z]$/.test(e.code)) {
                if (e.repeat || e.isComposing || isOverlayOpen()) return;
                const letter = e.code.slice(3).toLowerCase();
                const hit = ref.current.find((s) => s.keys.split(' ')[1] === letter);
                if (hit) {
                    e.preventDefault();
                    reset();
                    hit.run();
                }
                return;
            }

            if (e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;

            // Esc in a field (no popup open): leave the field so G/A shortcuts work again
            if (e.key === 'Escape' && isEditable(e.target as Element) && !isOverlayOpen()) {
                (e.target as HTMLElement).blur();
                return;
            }

            if (e.key.length !== 1) return; // ignore Shift, Esc, arrows...
            if (isEditable(e.target as Element) || isOverlayOpen()) {
                reset();
                return;
            }

            const key = e.key.toLowerCase();
            buffer.push(key);
            window.clearTimeout(timer);
            timer = window.setTimeout(reset, SEQUENCE_TIMEOUT);

            const typed = buffer.join(' ');

            const hit = ref.current.find((s) => s.keys === typed);
            if (hit) {
                e.preventDefault();
                reset();
                hit.run();
                return;
            }

            // Not a valid prefix: restart from this key if it can start a sequence
            if (!ref.current.some((s) => s.keys.startsWith(typed + ' '))) {
                buffer = [key];
                if (!ref.current.some((s) => s.keys.startsWith(key + ' '))) reset();
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            reset();
        };
    }, []);
};