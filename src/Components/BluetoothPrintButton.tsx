import React, { useState } from 'react';
import { FiBluetooth, FiCheck, FiPrinter } from 'react-icons/fi';
import { forgetPrinter, getSavedRoute, isBluetoothPrintSupported, isRouteAvailable, type PrinterRoute } from '../lib/print/bluetoothPrinter';

const ROUTES: { route: PrinterRoute; title: string; hint: string }[] = [
  { route: 'paired', title: 'Printer paired with this phone', hint: 'Best choice. Pair it in the phone\'s Bluetooth settings first.' },
  { route: 'nearby', title: 'Search for nearby printers', hint: 'For printers that are on but not paired.' },
  { route: 'rawbt', title: 'Use the RawBT app', hint: 'If the others don\'t work. Free on the Play Store.' },
];

interface BluetoothPrintButtonProps {
  /** Progress text while a print runs; null when idle. */
  status: string | null;
  /** Called straight from the tap, so the browser can open its printer picker. */
  onPrint: (route: PrinterRoute) => void;
  /** Replaces the button's look, to match the page it is on. */
  buttonClassName?: string;
}

const DEFAULT_BUTTON = 'w-full bg-white text-gray-700 border border-gray-300 py-2.5 px-4 rounded-sm font-medium hover:bg-gray-50 transition-colors flex items-center justify-center gap-2 disabled:opacity-60';

// At module level so its identity is stable: React then calls it only when the options open.
const scrollIntoView = (el: HTMLDivElement | null) => el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

const availableRoutes = () => ROUTES.filter(r => isRouteAvailable(r.route));

/** How is the printer connected? `selected` marks the current choice, where picking one doesn't print yet. */
const RouteList: React.FC<{ selected?: PrinterRoute; onPick: (route: PrinterRoute) => void }> = ({ selected, onPick }) => {
  const routes = availableRoutes();
  return (
    <div className="rounded-sm border border-gray-200 divide-y divide-gray-200 overflow-hidden text-left">
      {routes.map(({ route, title, hint }) => (
        <button
          key={route}
          type="button"
          onClick={() => onPick(route)}
          aria-pressed={selected ? selected === route : undefined}
          className={`w-full px-3 py-2.5 text-left flex items-center gap-3 ${selected === route ? 'bg-[#e6eeff]' : 'hover:bg-gray-50'}`}
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-gray-800">{title}</span>
            <span className="block text-xs text-gray-500">{hint}</span>
          </span>
          {selected === route && <FiCheck className="shrink-0 text-[#155dfc]" />}
        </button>
      ))}
      {routes.length === 1 && (
        <p className="m-0 px-3 py-2.5 text-xs text-gray-500">To print without an extra app, open this site in Chrome with an https:// address.</p>
      )}
    </div>
  );
};

// Android only: prints to small receipt printers that the phone's print dialog
// doesn't list. Asks how the printer is connected the first time, then
// remembers whichever way printed.
export const BluetoothPrintButton: React.FC<BluetoothPrintButtonProps> = ({ status, onPrint, buttonClassName = DEFAULT_BUTTON }) => {
  const [choosing, setChoosing] = useState(false);
  if (!isBluetoothPrintSupported()) return null;

  const savedRoute = getSavedRoute();

  return (
    <div>
      <button
        onClick={() => {
          if (savedRoute) onPrint(savedRoute);
          else setChoosing(open => !open);
        }}
        disabled={!!status}
        aria-expanded={choosing}
        className={buttonClassName}
      >
        <FiBluetooth /> <span aria-live="polite">{status ?? 'Print to Bluetooth printer'}</span>
      </button>

      {savedRoute && !status && (
        <button
          onClick={() => { forgetPrinter(); setChoosing(true); }}
          className="w-full pt-2 pb-1 text-xs font-medium text-blue-600"
        >
          Change printer
        </button>
      )}

      {choosing && !savedRoute && !status && (
        // Small phones: the options can open below the visible part of the popup
        <div ref={scrollIntoView} className="mt-2"><RouteList onPick={onPrint} /></div>
      )}
    </div>
  );
};

interface PrintWithChoiceProps {
  /** The Bluetooth printer to use, or null for the phone's print dialog. */
  value: PrinterRoute | null;
  onChange: (route: PrinterRoute | null) => void;
}

// Android only: where should a bill print that is saved and printed in one tap?
export const PrintWithChoice: React.FC<PrintWithChoiceProps> = ({ value, onChange }) => {
  const [savedRoute, setSavedRoute] = useState(getSavedRoute);
  if (!isBluetoothPrintSupported()) return null;

  const tabClass = (on: boolean) => `h-11 rounded-sm border text-sm font-medium transition-colors flex items-center justify-center gap-1.5 ${on
    ? 'border-[#155dfc] bg-[#e6eeff] text-[#155dfc]'
    : 'border-[#7a8aa3] bg-white text-[#0f172b] hover:bg-[#f5f7ff]'}`;

  return (
    <div role="group" aria-label="Print with">
      <p className="mt-3 mb-2 text-xs font-medium text-[#45556c]">Print with</p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" aria-pressed={!value} onClick={() => onChange(null)} className={tabClass(!value)}>
          <FiPrinter /> Phone print
        </button>
        <button type="button" aria-pressed={!!value} onClick={() => onChange(value ?? savedRoute ?? availableRoutes()[0].route)} className={tabClass(!!value)}>
          <FiBluetooth /> Bluetooth printer
        </button>
      </div>

      {value && value === savedRoute && (
        <p className="mt-2 mb-0 flex items-center justify-between gap-3 text-xs text-[#45556c]">
          <span className="min-w-0 truncate">{ROUTES.find(r => r.route === savedRoute)?.title}</span>
          <button type="button" onClick={() => { forgetPrinter(); setSavedRoute(null); }} className="shrink-0 py-1 font-medium text-[#155dfc]">
            Change printer
          </button>
        </p>
      )}

      {value && value !== savedRoute && (
        <div className="mt-2"><RouteList selected={value} onPick={onChange} /></div>
      )}
    </div>
  );
};
