import React, { useState, useSyncExternalStore } from 'react';
import { RefreshCw } from 'lucide-react';
import { hasUnsavedWork, isUpdateReady, reloadForUpdate, subscribeUpdate } from '../lib/appUpdate';

// Small pill shown once a newer build is deployed (see lib/appUpdate.ts). The
// app also reloads by itself at a safe moment; this lets the user do it now.
const AppUpdateBanner: React.FC = () => {
  const ready = useSyncExternalStore(subscribeUpdate, isUpdateReady);
  const [note, setNote] = useState<string | null>(null);
  if (!ready) return null;

  const reload = async () => {
    if (hasUnsavedWork() && !window.confirm('You have a bill in progress. Reload now and lose what is not saved?')) return;
    setNote('Updating…');
    const done = await reloadForUpdate();
    if (!done) setNote('Still saving your last changes — try again in a moment.');
  };

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[9999] max-w-[calc(100vw-32px)]" role="status">
      <div className="flex items-center gap-3 rounded-full bg-gray-900 text-white text-sm shadow-lg pl-4 pr-1.5 py-1.5">
        <span className="truncate">{note ?? 'A new version of the app is ready'}</span>
        <button
          onClick={reload}
          className="inline-flex items-center gap-1.5 shrink-0 rounded-full bg-white text-gray-900 font-semibold px-3 py-1 hover:bg-gray-100"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Reload
        </button>
      </div>
    </div>
  );
};

export default AppUpdateBanner;
