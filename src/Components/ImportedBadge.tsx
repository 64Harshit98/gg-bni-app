import React from 'react';

/** True when a report record (sale / purchase / expense) came from an Excel/CSV import. */
export const isImportedRecord = (record: unknown): boolean =>
  !!(record as { isImported?: boolean } | null)?.isImported;

export const ImportedBadge: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span
    className={`inline-block whitespace-nowrap rounded-sm bg-blue-50 px-1.5 py-0.5 align-middle text-[10px] font-semibold uppercase tracking-wide text-blue-700 ${className}`}
  >
    Imported
  </span>
);

export default ImportedBadge;