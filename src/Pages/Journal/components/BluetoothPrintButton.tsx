import React, { useState } from 'react';
import { FiBluetooth } from 'react-icons/fi';
import { forgetPrinter, getSavedRoute, isBluetoothPrintSupported, isRouteAvailable, type PrinterRoute } from '../../../lib/print/bluetoothPrinter';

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
}

// Android only: prints to small receipt printers that the phone's print dialog
// doesn't list. Asks how the printer is connected the first time, then
// remembers whichever way printed.
export const BluetoothPrintButton: React.FC<BluetoothPrintButtonProps> = ({ status, onPrint }) => {
  const [choosing, setChoosing] = useState(false);
  if (!isBluetoothPrintSupported()) return null;

  const savedRoute = getSavedRoute();
  const available = ROUTES.filter(r => isRouteAvailable(r.route));

  return (
    <div>
      <button
        onClick={() => {
          if (savedRoute) onPrint(savedRoute);
          else setChoosing(open => !open);
        }}
        disabled={!!status}
        aria-expanded={choosing}
        className="w-full bg-white text-gray-700 border border-gray-300 py-2.5 px-4 rounded-sm font-medium hover:bg-gray-50 transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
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
        <div className="mt-2 rounded-sm border border-gray-200 divide-y divide-gray-200 overflow-hidden">
          {available.map(({ route, title, hint }) => (
            <button key={route} onClick={() => onPrint(route)} className="w-full px-3 py-2.5 text-left hover:bg-gray-50">
              <span className="block text-sm font-medium text-gray-800">{title}</span>
              <span className="block text-xs text-gray-500">{hint}</span>
            </button>
          ))}
          {available.length === 1 && (
            <p className="px-3 py-2.5 text-xs text-gray-500">To print without an extra app, open this site in Chrome with an https:// address.</p>
          )}
        </div>
      )}
    </div>
  );
};
