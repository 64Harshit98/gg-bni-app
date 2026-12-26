import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { FiX } from 'react-icons/fi';
import { CONVERSION_UNITS, alternateUnitsFor, suggestedRate, validateUnitConversion, isSmallerAlt, rateToInput, inputToRate, type UnitConversion } from '../constants/models';

interface Props {
  baseUnit: string;
  value: UnitConversion | null;
  theme?: 'blue' | 'orange';
  onSave: (c: UnitConversion | null) => void;
  onClose: () => void;
}

export const UnitConversionModal: React.FC<Props> = ({ baseUnit, value, theme = 'blue', onSave, onClose }) => {
  const primary = theme === 'orange' ? '#c2410c' : '#155dfc';
  const [secondary, setSecondary] = useState(value?.secondaryUnit ?? '');
   const [rateStr, setRateStr] = useState(value ? String(rateToInput(baseUnit, value)) : '');
  const [error, setError] = useState<string | null>(null);

  const options = alternateUnitsFor(baseUnit);

  const onSecondaryChange = (v: string) => {
    setSecondary(v);
    setError(null);
    // standard rate is filled in for you (e.g. 1 ltr = 1000 ml); you can still change it
        const std = v ? suggestedRate(baseUnit, v) : null;
    setRateStr(std ? String(rateToInput(baseUnit, { secondaryUnit: v, rate: std })) : '');
  };

  const handleSave = () => {
    const conv: UnitConversion = { secondaryUnit: secondary, rate: inputToRate(baseUnit, secondary, parseFloat(rateStr)) };
    const err = validateUnitConversion(baseUnit, conv);
    if (err) { setError(err); return; }
    onSave(conv);
  };

  const selectCls = 'h-10 w-full rounded-sm border border-[#7a8aa3] bg-white px-2 text-sm text-[#0f172b] outline-none focus:ring-2';

  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-end justify-center bg-[#020618]/50 p-0 md:items-center md:p-4"
      onClick={(e) => { e.stopPropagation(); onClose(); }}
    >
      <div
        className="w-full max-w-md overflow-hidden rounded-t-sm bg-white shadow-[0_10px_28px_rgba(21,48,140,0.14)] md:rounded-sm"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Alternate unit"
      >
        <div className="flex items-center justify-between border-b border-[#dfe6fb] px-4 py-3">
          <h3 className="m-0 text-base font-semibold text-[#0f172b]">Alternate unit</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-sm text-[#45556c] hover:bg-[#f5f7ff]">
            <FiX size={18} />
          </button>
        </div>

        <div className="grid gap-4 p-4">
          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: primary }}>Base unit</span>
              <select value={baseUnit} disabled className={`${selectCls} bg-[#f5f7ff] opacity-80`}>
                {CONVERSION_UNITS.concat(CONVERSION_UNITS.some(u => u.value === baseUnit) ? [] : [{ value: baseUnit, label: baseUnit }])
                  .map(u => <option key={u.value} value={u.value}>{u.label}</option>)}
              </select>
            </label>
            <label className="grid gap-1">
              <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: primary }}>Alternate unit</span>
              <select value={secondary} onChange={(e) => onSecondaryChange(e.target.value)} className={selectCls}>
                <option value="">Select</option>
                {options.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}
              </select>
            </label>
          </div>

          {secondary && (
            <div className="grid gap-1">
              <div className="text-sm font-medium text-[#0f172b]">Conversion rate</div>
              <div className="flex items-center gap-2 text-sm text-[#0f172b]">
                <span>1 {isSmallerAlt(baseUnit, secondary) ? baseUnit : secondary} =</span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={rateStr}
                  onWheel={(e) => (e.target as HTMLInputElement).blur()}
                  onChange={(e) => { setRateStr(e.target.value); setError(null); }}
                  placeholder="0"
                  className="h-9 w-28 rounded-sm border border-[#7a8aa3] bg-white px-2 text-sm outline-none"
                />
               <span>{isSmallerAlt(baseUnit, secondary) ? secondary : baseUnit}</span>
              </div>
            </div>
          )}

          {options.length === 0 && (
            <p className="m-0 text-xs font-medium text-[#bb4d00]">
              No alternate unit is available for {baseUnit}. Use a smaller base unit (pcs, gm, ml, cm) to add one.
            </p>
          )}
          <p className="m-0 text-xs text-[#5b6b86]">
            Stock is always counted in {baseUnit}. This does not change your current stock.
          </p>
          {error && <p className="m-0 text-xs font-medium text-[#d5000c]">{error}</p>}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[#dfe6fb] px-4 py-3">
          {value ? (
            <button type="button" onClick={() => onSave(null)} className="text-xs font-semibold text-[#d5000c] hover:underline">
              Remove conversion
            </button>
          ) : <span />}
          <button
            type="button"
            onClick={handleSave}
            className="h-10 rounded-sm px-5 text-sm font-medium text-white"
            style={{ background: primary }}
          >
            Save
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};