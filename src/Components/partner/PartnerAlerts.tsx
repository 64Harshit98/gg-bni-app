import React, { useEffect, useState } from 'react';
import { collection, doc, getDocs, query, serverTimestamp, updateDoc, where } from 'firebase/firestore';
import { FiBell, FiCheck, FiPhone } from 'react-icons/fi';
import { FaWhatsapp } from 'react-icons/fa';
import { db } from '../../lib/Firebase';

interface PartnerAlert {
    id: string;
    companyName: string;
    phone: string;
    message: string;
    createdAt: Date | null;
}

const dayText = (d: Date | null): string => {
    if (!d) return '';
    const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
    return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days} days ago`;
};

const whatsappLink = (phone: string) => `https://wa.me/91${phone.replace(/\D/g, '').slice(-10)}`;

/**
 * "Call now": the partner's shops that are about to need a paid plan, or are
 * downloading their data. Renders nothing when there is no one to call.
 */
const PartnerAlerts: React.FC<{ uid: string }> = ({ uid }) => {
    const [alerts, setAlerts] = useState<PartnerAlert[]>([]);
    const [savingId, setSavingId] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        // firestore.rules lets a partner read only these: their own, still theirs to call.
        getDocs(query(collection(db, 'alerts'), where('assignee', '==', 'agent'), where('agentId', '==', uid)))
            .then(snap => {
                if (!live) return;
                setAlerts(snap.docs
                    .filter(d => d.data().status !== 'done')
                    .map(d => {
                        const x = d.data();
                        return {
                            id: d.id, companyName: x.companyName || 'A shop', phone: x.ownerPhone || '',
                            message: x.message || '', createdAt: x.createdAt?.toDate?.() ?? null,
                        };
                    })
                    .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)));
            })
            .catch(error => console.error('Could not load partner alerts:', error));
        return () => { live = false; };
    }, [uid]);

    const markCalled = async (id: string) => {
        setSavingId(id);
        try {
            await updateDoc(doc(db, 'alerts', id), { status: 'done', doneAt: serverTimestamp() });
            setAlerts(prev => prev.filter(a => a.id !== id));
        } catch (error) {
            console.error('Could not update the alert:', error);
            alert("Couldn't save. Check your internet and try again.");
        } finally {
            setSavingId(null);
        }
    };

    if (alerts.length === 0) return null;

    const btn = 'inline-flex items-center justify-center gap-1.5 min-h-10 px-3 text-sm font-bold rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-green-600';

    return (
        <section aria-labelledby="partner-alerts-title" className="bg-white rounded-sm border border-green-300 shadow-sm">
            <div className="flex items-center gap-2 px-4 sm:px-6 py-4 border-b border-gray-100">
                <span className="p-2 rounded-sm bg-green-100 text-green-700"><FiBell aria-hidden="true" /></span>
                <h2 id="partner-alerts-title" className="text-lg font-bold text-slate-800">Call now ({alerts.length})</h2>
            </div>
            <ul className="divide-y divide-gray-100">
                {alerts.map(a => (
                    <li key={a.id} className="px-4 sm:px-6 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                        <div className="min-w-0 flex-1">
                            <p className="font-bold text-slate-800 break-words">{a.companyName}</p>
                            <p className="text-sm text-slate-600">{a.message}</p>
                            <p className="text-xs text-slate-500 mt-0.5">{[dayText(a.createdAt), a.phone].filter(Boolean).join(' · ')}</p>
                        </div>
                        <div className="flex gap-2 shrink-0">
                            {a.phone && (
                                <>
                                    <a href={`tel:${a.phone}`} className={`${btn} flex-1 sm:flex-none bg-green-700 text-white hover:bg-green-800`}>
                                        <FiPhone size={14} aria-hidden="true" /> Call
                                    </a>
                                    <a href={whatsappLink(a.phone)} target="_blank" rel="noreferrer" aria-label={`WhatsApp ${a.companyName}`}
                                        className={`${btn} bg-green-50 text-green-800 border border-green-200 hover:bg-green-100`}>
                                        <FaWhatsapp size={16} aria-hidden="true" />
                                    </a>
                                </>
                            )}
                            <button type="button" disabled={savingId === a.id} onClick={() => markCalled(a.id)}
                                className={`${btn} border border-gray-300 text-slate-700 hover:bg-gray-50 disabled:opacity-50`}>
                                <FiCheck size={14} aria-hidden="true" /> Called
                            </button>
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    );
};

export default PartnerAlerts;
