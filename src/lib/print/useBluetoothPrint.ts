import { useCallback, useRef, useState } from 'react';
import { ACTION, State } from '../../enums';
import { generatePdf, type InvoiceData } from '../../UseComponents/pdfGenerator';
import { BluetoothPrintError, HEAD_DOTS, HEAD_DOTS_80, connectBluetoothPrinter, pdfToPrintJob, printWithRawbt, saveRoute, sendPrintJob, type PrinterRoute } from './bluetoothPrinter';

type SetModal = (modal: { message: string; type: State } | null) => void;

/** Same inputs, same bill: compared one by one, like React's effect dependencies. */
const sameInputs = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Prints a bill straight to a 58mm Bluetooth receipt printer, skipping the
 * phone's print dialog. Always the 58mm layout, whatever Bill Settings says.
 * Pair it with <BluetoothPrintButton>.
 */
export const useBluetoothPrint = (setModal: SetModal) => {
    /** Text for the button while a print runs; null when idle. */
    const [bluetoothPrintStatus, setStatus] = useState<string | null>(null);

    // The last bill built, so trying again or another route is instant.
    const built = useRef<{ inputs: unknown[]; job: Promise<Uint8Array> } | null>(null);
    /** Call when the bill is closed: it, or the settings it uses, may change before it is printed again. */
    const forgetBuiltBill = useCallback(() => { built.current = null; }, []);

    const buildOnce = (inputs: unknown[], getBill: () => Promise<InvoiceData | null>): Promise<Uint8Array> => {
        if (built.current && sameInputs(built.current.inputs, inputs)) return built.current.job;
        const job = (async () => {
            const data = await getBill();
            if (!data) throw new Error('Could not prepare PDF data');
            // The pale watermark can't print in black and white
            // 3-inch only when Bill Settings says so; A4/A5/2-inch print on the 58mm layout
            const is80 = data.printFormat === 'THERMAL80';
            const blob = await generatePdf({ ...data, printFormat: is80 ? 'THERMAL80' : 'THERMAL58', enableWatermark: false }, ACTION.BLOB);
            if (!(blob instanceof Blob)) throw new Error('Could not build the bill');
            return pdfToPrintJob(blob, is80 ? HEAD_DOTS_80 : HEAD_DOTS, data.enableWatermark ?? true, !!data.printerAutoCut);
        })();
        const entry = { inputs, job };
        built.current = entry;
        job.catch(() => { if (built.current === entry) built.current = null; });
        return job;
    };

    /**
     * For a tap that saves a bill and then prints it: start connecting right
     * away, as the browser only opens its printer picker during a tap. Pass the
     * result to printOverBluetooth, which reports any connection error.
     */
    const connectAhead = (route: PrinterRoute): Promise<void> | undefined => {
        if (route === 'rawbt' || bluetoothPrintStatus) return undefined; // busy: don't disturb the bill being printed
        const connecting = connectBluetoothPrinter(route);
        connecting.catch(() => undefined);
        return connecting;
    };

    /**
     * Call straight from a tap, before any await, or with a connection started
     * by connectAhead. `inputs` are the values the bill depends on.
     * Resolves to true once the bill has been sent to the printer.
     */
    const printOverBluetooth = async (
        route: PrinterRoute,
        inputs: unknown[],
        getBill: () => Promise<InvoiceData | null>,
        connectingAhead?: Promise<void>,
    ): Promise<boolean> => {
        if (bluetoothPrintStatus) {
            // The button is disabled meanwhile, so this is a bill printed automatically after saving
            setModal({ message: 'The last bill is still printing. Print this one when it is done.', type: State.INFO });
            return false;
        }
        setStatus(route === 'rawbt' ? 'Preparing bill…' : 'Connecting…');
        try {
            const connecting = route === 'rawbt' ? null : connectingAhead ?? connectBluetoothPrinter(route);
            const building = buildOnce(inputs, getBill);
            building.catch(() => undefined); // reported below; avoids an unhandled rejection if connecting fails first

            await connecting;
            setStatus('Preparing bill…');
            const job = await building;
            if (route === 'rawbt') {
                saveRoute(route); // now, so the next tap on the button goes straight to RawBT
                if (!printWithRawbt(job)) {
                    setModal({ message: 'The bill is ready. Tap "Print to Bluetooth printer" to open RawBT.', type: State.INFO });
                }
                return false; // RawBT takes over; we can't see whether it printed
            }
            setStatus('Printing…');
            let shown = 0;
            await sendPrintJob(job, percent => {
                if (percent < shown + 5) return;
                shown = percent;
                setStatus(`Printing ${percent}%`);
            });
            saveRoute(route);
            return true;
        } catch (err) {
            console.error('Bluetooth print failed:', err);
            setModal({
                message: err instanceof BluetoothPrintError ? err.message : 'Failed to print the bill. Please try again.',
                type: State.ERROR,
            });
            return false;
        } finally {
            setStatus(null);
        }
    };

    return { bluetoothPrintStatus, connectAhead, printOverBluetooth, forgetBuiltBill };
};
