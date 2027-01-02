// Excel export is for paid plans: a free (Enterprise Lite) or expired shop downloads PDF only.
import { useAuth } from '../context/auth-context';
import { isLitePlan } from '../constants/freePlan';

export function useExcelLocked(): boolean {
  const { currentUser } = useAuth();
  const sub = (currentUser as { Subscription?: { pack?: string; isActive?: boolean } } | null)?.Subscription;
  if (!sub) return false;
  return isLitePlan(String(sub.pack || '')) || sub.isActive === false;
}
