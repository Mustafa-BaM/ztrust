import { Lock } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useT } from '../lib/i18n'
import { useSession } from '../lib/session'

/** An action that starts at a higher package: the owner is led to the package that opens it, anyone else sees nothing. */
export function PlanLock({ want, label, className = 'button ghost small' }: { want: string; label: string; className?: string }) {
  const { t } = useT()
  const s = useSession()
  return s.role === 'owner' ? <Link className={className} data-lock={want} to={`/subscription?for=${want}`} title={t('This is part of a higher package. Upgrade in Subscription to use it.')}><Lock size={13} aria-hidden="true" />{t(label)}</Link> : null
}
