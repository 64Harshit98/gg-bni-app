// "Your partner: Name" on the support pages, for shops that came through a Sellar Saathi partner
// (companies.owner, set by the server). Shows nothing for Sellar's own shops.
import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { Handshake } from 'lucide-react';
import { useAuth } from '../context/auth-context';
import { db } from '../lib/Firebase';

export default function YourPartner({ tone = 'blue' }: { tone?: 'blue' | 'orange' }) {
  const { currentUser } = useAuth();
  const companyId = (currentUser as { companyId?: string } | null)?.companyId;
  const [name, setName] = useState('');

  useEffect(() => {
    if (!companyId) return;
    let live = true;
    getDoc(doc(db, 'companies', companyId))
      .then((s) => {
        const owner = (s.data()?.owner || {}) as { type?: string; agentName?: string };
        if (live) setName(owner.type === 'agent' ? owner.agentName || '' : '');
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, [companyId]);

  if (!name) return null;
  const frame = tone === 'orange' ? 'border-[#f6e1d0] bg-[#fff8f2]' : 'border-[#dfe6fb] bg-[#f5f7ff]';
  return (
    <div className={`flex items-center gap-3 rounded-sm border px-3 py-2.5 ${frame}`}>
      <span className="inline-grid h-8 w-8 flex-none place-items-center rounded-sm bg-[#efe7fd] text-[#7c3aed]">
        <Handshake className="h-[18px] w-[18px]" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <span className="block text-[11px] font-semibold uppercase leading-4 tracking-[.08em] text-[#5b6b86]">Your partner</span>
        <span className="block break-words font-medium text-[#0f172b]">{name}</span>
      </div>
    </div>
  );
}
