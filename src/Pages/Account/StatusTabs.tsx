export interface StatusTab<K extends string> {
  key: K;
  label: string;
  count?: number | string;
  alert?: boolean; // count red dikhta hai jab kuch attention chahiye
}

export function StatusTabs<K extends string>({ items, value, onChange }: {
  items: StatusTab<K>[];
  value: K;
  onChange: (k: K) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="tablist">
      {items.map(i => {
        const on = i.key === value;
        return (
          <button key={i.key} role="tab" aria-selected={on} onClick={() => onChange(i.key)}
                        className={`px-4 py-2 rounded-full text-sm font-semibold border whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${on ? 'bg-blue-50 border-blue-600 text-blue-700 shadow-sm' : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-50'}`}>
            {i.label}
            {i.count !== undefined && (
              <span className={`ml-1.5 ${i.alert ? 'text-red-600' : on ? 'text-blue-700' : 'text-gray-500'}`}>{i.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}