// src/UseComponents/BarcodeScanner.tsx

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
    Html5Qrcode,
    Html5QrcodeScannerState,
    Html5QrcodeSupportedFormats,
} from 'html5-qrcode';

/**
 * What the parent tells the scanner about a scanned code. Only used in
 * `continuous` mode to fill the running list inside the camera overlay.
 * Returning nothing counts as "added" with the raw code as the label.
 */
export type ScanOutcome =
    | { status: 'added'; label: string }
    | { status: 'not_found' | 'error'; message: string };

interface BarcodeScannerProps {
    isOpen: boolean;
    onClose: () => void;
    onScanSuccess: (decodedText: string) => ScanOutcome | void | Promise<ScanOutcome | void>;
    /**
     * Keep the camera open after a successful scan so many items can be scanned
     * in one go. The parent closes the scanner (via `isOpen`) when the user taps
     * Done. Default false: stop after the first scan.
     */
        continuous?: boolean;
    qrboxWidth?: number;
    qrboxHeight?: number;
    /** Tailwind z-index class for the overlay. Default z-[1000]; pass a higher one when opened over a sheet. */
    zIndexClass?: string;
}

interface ScanLogEntry {
    code: string;
    ok: boolean;
    text: string;
    count: number;
}

// Only what we actually scan: our own printed labels (QR / CODE_128) and retail
// barcodes (EAN / UPC). Every extra format is tried on every frame by ZXing.
const FORMATS = [
    Html5QrcodeSupportedFormats.QR_CODE,
    Html5QrcodeSupportedFormats.CODE_128,
    Html5QrcodeSupportedFormats.CODE_39,
    Html5QrcodeSupportedFormats.ITF,
    Html5QrcodeSupportedFormats.EAN_13,
    Html5QrcodeSupportedFormats.EAN_8,
    Html5QrcodeSupportedFormats.UPC_A,
    Html5QrcodeSupportedFormats.UPC_E,
];

// Wait between decode attempts. The library adds this AFTER each decode
// finishes, so 25 fps = 40ms idle. On iOS the JS decoder itself is the slow
// part, so a shorter idle gap means noticeably more attempts per second.
const FPS = 25;
// Zoom the camera starts at on every device. Small barcodes must fill the
// scan box, and at 1x most phones cannot focus that close. At 2x the phone
// stays far enough back to focus while the barcode still fills the box.
const START_ZOOM = 2;
// Codes are accepted on the first read. ZXing / BarcodeDetector already verify
// the EAN/UPC check digit, and requiring two identical reads made slow decoders
// (iOS has no native BarcodeDetector) miss most scans.
// Continuous mode: the same code is not added again until it has been out of
// view for this long, and at least REPEAT_MIN_MS has passed. Prevents one
// barcode held in front of the camera from being added on every frame.
const REPEAT_GAP_MS = 1000;
const REPEAT_MIN_MS = 1500;

const zoomTarget = (range: { min: number; max: number }) =>
    Math.min(range.max, Math.max(range.min, START_ZOOM));

const safeStop = async (scanner: Html5Qrcode) => {
    try {
        const state = scanner.getState();
        if (state === Html5QrcodeScannerState.SCANNING || state === Html5QrcodeScannerState.PAUSED) {
            await scanner.stop();
        }
    } catch (err) {
        console.error('Failed to stop scanner cleanly:', err);
    }
    try {
        scanner.clear();
    } catch {
        /* element already gone */
    }
};

let audioCtx: AudioContext | null = null;
const beep = (ok: boolean) => {
    try {
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctx) return;
        audioCtx = audioCtx || new Ctx();
        const ctx = audioCtx!;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = ok ? 1800 : 400;
        gain.gain.value = 0.08;
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + (ok ? 0.08 : 0.2));
    } catch {
        /* audio not available */
    }
    try {
        navigator.vibrate?.(ok ? 60 : [80, 60, 80]);
    } catch {
        /* vibrate not available */
    }
};

const BarcodeScanner: React.FC<BarcodeScannerProps> = ({
    isOpen,
    onClose,
    onScanSuccess,
       continuous = false,
    qrboxWidth,
    qrboxHeight,
    zIndexClass = 'z-[1000]',
}) => {
    const containerId = 'barcode-scanner-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [log, setLog] = useState<ScanLogEntry[]>([]);
    const [flash, setFlash] = useState<'ok' | 'bad' | null>(null);
    const [torchSupported, setTorchSupported] = useState(false);
    const [torchOn, setTorchOn] = useState(false);
    const [zoomRange, setZoomRange] = useState<{ min: number; max: number } | null>(null);
    const [zoomed, setZoomed] = useState(false);

    // The parent's handler is a new function on every render. Keep it in a ref
    // so the camera effect does NOT restart every time the parent re-renders
    // (which is what happened before: each cart update stopped and restarted
    // the camera, which is slow and loses focus).
    const onScanRef = useRef(onScanSuccess);
    onScanRef.current = onScanSuccess;
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    const continuousRef = useRef(continuous);
    continuousRef.current = continuous;

    const scannerRef = useRef<Html5Qrcode | null>(null);
    // Serialises start/stop so a quick close+reopen (or React StrictMode's
    // double effect) never has two camera sessions on the same element.
    const lifecycleRef = useRef<Promise<void>>(Promise.resolve());

    const totalScanned = log.reduce((sum, e) => sum + (e.ok ? e.count : 0), 0);

    const flashFor = useCallback((kind: 'ok' | 'bad') => {
        setFlash(kind);
        window.setTimeout(() => setFlash(null), 250);
    }, []);

    useEffect(() => {
        if (!isOpen) return;

        let cancelled = false;
        setErrorMessage(null);
        setLog([]);
        setTorchOn(false);
        setTorchSupported(false);
        setZoomRange(null);
        setZoomed(false);

        // Per-session decode state
        let lastAccepted: { code: string; acceptedAt: number; lastSeenAt: number } | null = null;
        let busy = false;
        let finished = false;

        const accept = async (code: string) => {
            busy = true;
            try {
                let outcome: ScanOutcome | void;
                try {
                    outcome = await onScanRef.current(code);
                } catch (err) {
                    console.error('Scan handler failed:', err);
                    outcome = { status: 'error', message: 'Scan error occurred.' };
                }
                if (cancelled || !continuousRef.current) return;

                const ok = !outcome || outcome.status === 'added';
                const text = !outcome ? code : outcome.status === 'added' ? outcome.label : outcome.message;
                beep(ok);
                flashFor(ok ? 'ok' : 'bad');
                setLog(prev => {
                    const idx = prev.findIndex(e => e.code === code && e.ok === ok);
                    if (idx >= 0 && ok) {
                        const updated = { ...prev[idx], text, count: prev[idx].count + 1 };
                        return [updated, ...prev.slice(0, idx), ...prev.slice(idx + 1)];
                    }
                    return [{ code, ok, text, count: 1 }, ...prev.filter((_, i) => i !== idx)].slice(0, 50);
                });
            } finally {
                busy = false;
            }
        };

        const onDecoded = (decodedText: string) => {
            if (cancelled || finished) return;
            const code = decodedText.trim();
            if (!code) return;
            const now = Date.now();

            // Continuous: same code still in view → just refresh "last seen"
            if (lastAccepted && lastAccepted.code === code) {
                const outOfViewLongEnough = now - lastAccepted.lastSeenAt > REPEAT_GAP_MS;
                const cooledDown = now - lastAccepted.acceptedAt > REPEAT_MIN_MS;
                lastAccepted.lastSeenAt = now;
                if (!(outOfViewLongEnough && cooledDown)) return;
            }
            if (busy) return;

            if (!continuousRef.current) {
                finished = true;
                beep(true);
                // If the parent did not accept the code, allow scanning again after a
                // short pause so the scanner does not stay locked.
                Promise.resolve(onScanRef.current(code))
                    .then(outcome => {
                        if (outcome && outcome.status !== 'added') {
                            window.setTimeout(() => { finished = false; }, 1500);
                        }
                    })
                    .catch(() => {
                        window.setTimeout(() => { finished = false; }, 1500);
                    });
                return;
            }

            lastAccepted = { code, acceptedAt: now, lastSeenAt: now };
            void accept(code);
        };

        const qrbox = qrboxWidth && qrboxHeight
            ? { width: qrboxWidth, height: qrboxHeight }
            // The library decodes a canvas the CSS size of this box: wide gives
            // more pixels per bar; height is kept moderate because the JS
            // decoder (iOS) binarises the whole box on every frame for QR.
            : (vw: number, vh: number) => {
                // Wide box: barcodes are horizontal, so width matters most for decoding.
                const width = Math.max(120, Math.floor(Math.min(vw * 0.95, 600)));
                const height = Math.max(120, Math.floor(Math.min(vh * 0.85, width * 0.5)));
                return { width, height };
            };

        const scanConfig = {
            fps: FPS,
            qrbox,
            disableFlip: true,
            // Request a higher resolution stream so thin bars of small barcodes get
            // more pixels. 4:3 keeps the preview height the same as before.
            videoConstraints: {
                facingMode: 'environment',
                width: { ideal: 1280 },
                height: { ideal: 960 },
            },
        };

        // Reads torch/zoom support and starts at 2x zoom on every device,
        // see START_ZOOM. Focus/resolution are left alone here (changing
        // them after start hurt focus on some phones).
        const afterStart = async (scanner: Html5Qrcode) => {
            try {
                const camCaps = scanner.getRunningTrackCameraCapabilities();
                if (!cancelled) setTorchSupported(camCaps.torchFeature().isSupported());
                const zoom = camCaps.zoomFeature();
                if (!cancelled && zoom.isSupported() && zoom.max() > zoom.min()) {
                    const range = { min: zoom.min(), max: zoom.max() };
                    setZoomRange(range);
                    try {
                        await zoom.apply(zoomTarget(range));
                        if (!cancelled) setZoomed(true);
                    } catch (err) {
                        console.error('Auto zoom failed:', err);
                    }
                }
            } catch {
                /* not supported */
            }
        };

        const start = async () => {
            if (cancelled) return;
            const scanner = new Html5Qrcode(containerId, {
                verbose: false,
                formatsToSupport: FORMATS,
                // Native BarcodeDetector (Android Chrome) is far faster than the
                // JS ZXing decoder; falls back to ZXing elsewhere (e.g. iOS).
                experimentalFeatures: { useBarCodeDetectorIfSupported: true },
            });
            scannerRef.current = scanner;
            try {
                // Default stream (no forced HD): the decoder only sees the
                // scan-box canvas, so HD added per-frame cost without adding
                // detail, and made the portrait preview too tall for the screen.
                await scanner.start({ facingMode: 'environment' }, scanConfig, onDecoded, undefined);
            } catch (err) {
                console.error('Rear camera start failed, trying any camera:', err);
                if (cancelled) return;
                try {
                    await scanner.start({}, scanConfig, onDecoded, undefined);
                } catch (fallbackErr) {
                    console.error('Fallback camera start also failed.', fallbackErr);
                    if (!cancelled) setErrorMessage('Failed to start any camera. Please check permissions.');
                    return;
                }
            }
            if (!cancelled) await afterStart(scanner);
        };

        const run = lifecycleRef.current.then(start).catch(err => console.error(err));

        return () => {
            cancelled = true;
            lifecycleRef.current = run.then(async () => {
                const scanner = scannerRef.current;
                scannerRef.current = null;
                if (scanner) await safeStop(scanner);
            });
        };
    }, [isOpen, containerId, qrboxWidth, qrboxHeight, flashFor]);

    // Escape closes the scanner (desktop / hardware keyboards).
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onCloseRef.current();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isOpen]);

    const toggleTorch = async () => {
        const scanner = scannerRef.current;
        if (!scanner) return;
        try {
            await scanner.getRunningTrackCameraCapabilities().torchFeature().apply(!torchOn);
            setTorchOn(v => !v);
        } catch (err) {
            console.error('Torch toggle failed:', err);
        }
    };

    const toggleZoom = async () => {
        const scanner = scannerRef.current;
        if (!scanner || !zoomRange) return;
        try {
            // 2x lets the phone stay far enough away to focus on small printed labels.
            const target = zoomed ? zoomRange.min : zoomTarget(zoomRange);
            await scanner.getRunningTrackCameraCapabilities().zoomFeature().apply(target);
            setZoomed(v => !v);
        } catch (err) {
            console.error('Zoom toggle failed:', err);
        }
    };

    if (!isOpen) {
        return null;
    }

    const flashRing = flash === 'ok' ? 'ring-4 ring-green-400' : flash === 'bad' ? 'ring-4 ring-red-500' : 'ring-0';

    // Portal to <body> with a z-index above the app shell: the mobile header and
    // bottom nav in MainLayout are z-[150], and they were covering the top bar
    // and the Close/Done button of the scanner (which was only z-50), leaving
    // no way to close the camera.
    return createPortal(
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Barcode scanner"
                        className={`fixed inset-0 bg-black ${zIndexClass} flex flex-col items-center px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]`}
        >
            <div className="w-full max-w-md flex items-center justify-between gap-2 text-white mb-3 shrink-0">
                <p className="text-sm font-semibold truncate">
                    {continuous
                        ? totalScanned > 0
                            ? `${totalScanned} item${totalScanned === 1 ? '' : 's'} scanned`
                            : 'Scan items one after another'
                        : 'Point the camera at a barcode'}
                </p>
                <div className="flex items-center gap-2 shrink-0">
                    {zoomRange && (
                        <button
                            type="button"
                            onClick={toggleZoom}
                            className={`text-xs font-bold px-3 py-1.5 rounded-full border ${zoomed ? 'bg-white text-black border-white' : 'border-white/60 text-white'}`}
                            aria-pressed={zoomed}
                            aria-label="Toggle zoom"
                        >
                            2x
                        </button>
                    )}
                    {torchSupported && (
                        <button
                            type="button"
                            onClick={toggleTorch}
                            className={`text-xs font-bold px-3 py-1.5 rounded-full border ${torchOn ? 'bg-yellow-300 text-black border-yellow-300' : 'border-white/60 text-white'}`}
                            aria-pressed={torchOn}
                            aria-label="Toggle flashlight"
                        >
                            Light
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={onClose}
                        className="w-9 h-9 flex items-center justify-center rounded-full bg-white/15 text-white text-xl leading-none hover:bg-white/25"
                        aria-label="Close scanner"
                    >
                        ✕
                    </button>
                </div>
            </div>

            {/* Middle scrolls if the camera + list don't fit, so the bottom
                button is never pushed off-screen. */}
            <div className="w-full max-w-md flex-1 min-h-0 overflow-y-auto flex flex-col">
                {errorMessage && (
                    <p className="w-full text-center text-red-200 bg-red-900/60 p-2 rounded-sm mb-3 text-sm">{errorMessage}</p>
                )}

                <div
                    id={containerId}
                    className={`w-full shrink-0 bg-gray-900 rounded-sm overflow-hidden transition-shadow ${flashRing}`}
                ></div>

                {continuous && log.length > 0 && (
                    <ul className="w-full mt-3 space-y-1.5" aria-live="polite">
                        {log.map(entry => (
                            <li
                                key={`${entry.ok ? 'ok' : 'bad'}-${entry.code}`}
                                className={`flex items-center justify-between rounded-sm px-3 py-2 text-sm ${entry.ok ? 'bg-white/10 text-white' : 'bg-red-900/50 text-red-100'}`}
                            >
                                <span className="truncate mr-2">{entry.text}</span>
                                {entry.ok && <span className="shrink-0 font-bold">×{entry.count}</span>}
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <button
                type="button"
                onClick={onClose}
                className={`mt-3 shrink-0 font-bold py-3 px-6 rounded-sm shadow-lg transition w-full max-w-md ${continuous && totalScanned > 0 ? 'bg-green-500 text-white hover:bg-green-600' : 'bg-white text-gray-800 hover:bg-gray-200'}`}
            >
                {continuous ? (totalScanned > 0 ? `Done (${totalScanned})` : 'Close') : 'Close Scanner'}
            </button>
        </div>,
        document.body
    );
};

export default BarcodeScanner;
