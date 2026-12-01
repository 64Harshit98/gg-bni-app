export const OVERLAY_SELECTOR =
    '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], .fixed.inset-0';

export const isVisible = (el: Element): boolean => {
    if (el.getClientRects().length === 0) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.opacity !== '0' && s.display !== 'none';
};

export const isEditable = (el: Element | null): boolean =>
    !!el &&
    (el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        (el as HTMLElement).isContentEditable);

// Real modal popups only (not listboxes/menus that sit on a page all the time)
const MODAL_SELECTOR = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], .fixed.inset-0';

const coversScreen = (el: Element): boolean => {
  const r = el.getBoundingClientRect();
  return r.width >= window.innerWidth * 0.9 && r.height >= window.innerHeight * 0.9;
};

export const findBlockingOverlay = (): Element | undefined =>
  Array.from(document.querySelectorAll(MODAL_SELECTOR)).find((el) => {
    if (!isVisible(el)) return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    if (getComputedStyle(el).pointerEvents === 'none') return false;
    // role="dialog" panels are small; the backdrop (.fixed.inset-0) must cover the screen
    return el.matches('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') || coversScreen(el);
  });

export const isOverlayOpen = (): boolean => !!findBlockingOverlay();