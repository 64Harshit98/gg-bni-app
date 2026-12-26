// On-screen preview of a custom-size label. Draws the same boxes as the print
// renderer (renderLabelHtml.ts), scaled from mm to px.

import React, { useEffect, useState } from 'react';
import type { BarcodeFormat } from './labelProfiles';
import { PT_MM, type LabelLayout } from './autoFitLayout';
import { labelLineText, type LabelData } from './renderLabelHtml';
import { CUSTOM_BARCODE_OPTIONS, CUSTOM_QR_OPTIONS, makeBarcodeDataUrl, makeQrDataUrl } from './codeImages';

/** Real QR / barcode images for `value`, regenerated when it or the format changes. */
const useLabelCodeImages = (value: string, format: BarcodeFormat) => {
    const [images, setImages] = useState<{ qr?: string; barcode?: string }>({});
    useEffect(() => {
        let cancelled = false;
        const wantQr = format === 'qr_only' || format === 'both';
        const wantBar = format === 'barcode_only' || format === 'both';
        let barcode: string | undefined;
        if (value && wantBar) {
            try {
                barcode = makeBarcodeDataUrl(value, CUSTOM_BARCODE_OPTIONS);
            } catch (e) {
                console.error('Invalid barcode format', e);
            }
        }
        if (value && wantQr) {
            makeQrDataUrl(value, CUSTOM_QR_OPTIONS)
                .then((qr) => { if (!cancelled) setImages({ qr, barcode }); })
                .catch((e) => { console.error(e); if (!cancelled) setImages({ barcode }); });
        } else {
            setImages({ barcode });
        }
        return () => { cancelled = true; };
    }, [value, format]);
    return images;
};

/** px per mm used for "actual size" on screen (matches the 35 × 35 preset preview). */
const SCREEN_PX_PER_MM = 5.7;

interface AutoLabelPreviewProps {
    layout: LabelLayout;
    data: LabelData;
    format: BarcodeFormat;
    show: { address: boolean; phone: boolean };
    /** The preview shrinks to fit inside this box. */
    maxWidthPx: number;
    maxHeightPx: number;
    className?: string;
}

export const AutoLabelPreview: React.FC<AutoLabelPreviewProps> = ({
    layout, data, format, show, maxWidthPx, maxHeightPx, className = '',
}) => {
    const images = useLabelCodeImages(data.barcode, format);
    const s = Math.min(SCREEN_PX_PER_MM, maxWidthPx / layout.widthMm, maxHeightPx / layout.heightMm);
    const px = (mm: number) => mm * s;

    return (
        <div
            className={`relative shrink-0 overflow-hidden rounded-sm border border-[#cfd6e4] bg-white text-black shadow-[0_6px_20px_rgba(21,48,140,0.12)] ${className}`}
            style={{ width: px(layout.widthMm), height: px(layout.heightMm), fontFamily: 'Arial, Helvetica, sans-serif' }}
            aria-label={`Label preview, ${layout.widthMm} by ${layout.heightMm} mm`}
        >
            {layout.boxes.map((b, i) => {
                const pos: React.CSSProperties = { position: 'absolute', left: px(b.x), top: px(b.y), width: px(b.w), height: px(b.h) };
                if (b.kind === 'qr') {
                    return images.qr
                        ? <img key={i} src={images.qr} alt="" style={{ ...pos, objectFit: 'contain', imageRendering: 'pixelated' }} />
                        : <div key={i} style={{ ...pos, background: '#eef2ff' }} />;
                }
                if (b.kind === 'barcode') {
                    return images.barcode
                        ? <img key={i} src={images.barcode} alt="" style={{ ...pos, objectFit: 'fill', imageRendering: 'pixelated' }} />
                        : <div key={i} style={{ ...pos, background: '#eef2ff' }} />;
                }
                const content = labelLineText(b.line!, data, show);
                const textStyle: React.CSSProperties = {
                    ...pos,
                    fontSize: (b.fontPt ?? 6) * PT_MM * s,
                    lineHeight: `${px(b.h)}px`,
                    fontWeight: b.bold ? 700 : 400,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    textAlign: 'center',
                };
                if ('left' in content) {
                    return (
                        <div key={i} style={{ ...textStyle, display: 'flex', justifyContent: 'space-between', gap: px(1) }}>
                            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'left' }}>{content.left}</span>
                            <span style={{ flexShrink: 0, textAlign: 'right' }}>{content.right}</span>
                        </div>
                    );
                }
                return <div key={i} style={textStyle}>{content.text}</div>;
            })}
        </div>
    );
};
