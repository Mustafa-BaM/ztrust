import { BookOpenCheck, Languages, ShieldCheck, WifiOff } from 'lucide-react'
import { PROFILE_FAMILY, PROFILE_ICON } from '../lib/business'
import { useT } from '../lib/i18n'
import { Logo } from './ui'

/** Brand panel beside sign-in and onboarding: who it is for, in one look. */
export default function AuthHero({ active }: { active?: string }) {
  const { t } = useT()
  const points = [
    { Icon: WifiOff, text: t('Keeps selling when the internet drops') },
    { Icon: Languages, text: t('Arabic and English, receipts in both') },
    { Icon: BookOpenCheck, text: t('Accounting, stock and payroll built in') },
    { Icon: ShieldCheck, text: t('Approvals and audit trail on every sensitive action') },
  ]
  return (
    <aside className="auth-hero" aria-hidden={false}>
      <div className="auth-hero-brand"><Logo size={48} tile /><div><b className="wordmark">Z Trust</b><span className="kufi">زد ترست</span></div></div>
      <h2>{t('One system for every kind of business.')}</h2>
      <p>{t('Restaurants, shops, salons, laundries and wholesalers — Z Trust shapes itself around the way you work.')}</p>
      <ul className="hero-icons" aria-label={t('Business types')}>
        {Object.entries(PROFILE_ICON).map(([k, Icon]) => (
          <li key={k} className={`fam-${PROFILE_FAMILY[k]} ${active === k ? 'on' : ''}`}><Icon size={20} aria-hidden="true" /></li>))}
      </ul>
      <ul className="hero-points">{points.map(({ Icon, text }) => <li key={text}><Icon size={18} aria-hidden="true" /> {text}</li>)}</ul>
    </aside>
  )
}
