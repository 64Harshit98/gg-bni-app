// One lead, full page, for partners. Three columns on wide screens, tabs on phones.
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, SearchX } from 'lucide-react';
import { useAuth } from '../../context/auth-context';
import { ROUTES } from '../../constants/routes.constants';
import { useLead, usePartnerProfile } from '../../lib/crm/hooks';
import LeadRecord from '../../Pages/Crm/LeadRecord';
import { EmptyState, SkeletonRows, btnCls, useToast } from '../../Pages/Crm/ui';

export default function PartnerLeadPage() {
  const { leadId = '' } = useParams();
  const { currentUser } = useAuth();
  const uid = currentUser?.uid || '';
  const { lead, loading, error } = useLead(leadId);
  const profile = usePartnerProfile(uid);
  const toast = useToast();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center border-b border-line bg-white px-2 md:px-4">
        <Link to={ROUTES.PARTNER_LEADS} className="inline-flex h-9 items-center gap-1.5 rounded-sm px-2 text-sm text-slate-600 hover:bg-sunken">
          <ArrowLeft size={16} aria-hidden />Leads
        </Link>
      </div>
      {loading ? <SkeletonRows rows={4} />
        : !lead ? (
          <EmptyState icon={SearchX} title="Can't open this lead" body={error || 'It may have moved to Sellar or been removed.'}
            action={<Link className={btnCls('primary')} to={ROUTES.PARTNER_LEADS}>Back to leads</Link>} />
        ) : (
          <div className="min-h-0 flex-1 md:p-4">
            <div className="mx-auto h-full max-w-6xl overflow-hidden border-line md:rounded-sm md:border md:shadow-card">
              <LeadRecord lead={lead} kind="agent" uid={uid} partnerCode={profile?.code} toast={toast.show} wide titleAs="h1" />
            </div>
          </div>
        )}
      {toast.node}
    </div>
  );
}
