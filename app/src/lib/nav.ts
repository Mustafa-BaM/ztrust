import { BarChart3, Bike, BookOpenCheck, Boxes, CalendarClock, CalendarDays, ChefHat, ClipboardList, Clock3, CreditCard, FileSignature, Fingerprint, IdCard, LayoutDashboard, ListTodo, Lock, Package, Receipt, Settings, ShoppingBag, Tag, Truck, Users, type LucideIcon } from 'lucide-react'
import { useSession } from './session'

export interface NavItem { to: string; label: string; icon: LucideIcon; group: 'sell' | 'stock' | 'insight' | 'admin'; keys?: string; /** part of a higher package: the link opens Subscription */ locked?: boolean }
export const LockIcon = Lock
export const NAV_GROUPS: Record<NavItem['group'], string> = { sell: 'Sell & serve', stock: 'Catalogue & stock', insight: 'Insight & finance', admin: 'Team & settings' }

/** The screens this user may open, for the sidebar and the command palette. */
export function useNav(): NavItem[] {
  const s = useSession()
  const any = (...p: string[]) => p.some((x) => s.can(x))
  // Free sells only: the screens a manager works with start at Starter
  const paid = (perm: string) => !s.needsPlan('perm', perm)
  const isDriver = Boolean((s.member as { is_driver?: boolean } | null)?.is_driver)
  // paying suppliers alone (Starter) is not the books: the screen is then called Expenses, beside the locked Accounting
  const books = any('finance.view', 'finance.journal') || (s.can('payables.pay') && !s.needsPlan('perm', 'finance.view'))
  const all: (NavItem & { show: boolean })[] = [
    { to: '/pos', label: 'Sell', icon: ShoppingBag, group: 'sell', keys: 'pos till cashier بيع كاشير', show: s.can('sale.create') },
    { to: '/shift', label: 'Shift', icon: Clock3, group: 'sell', keys: 'drawer cash وردية', show: s.can('sale.create') },
    { to: '/sales', label: 'Sales', icon: Receipt, group: 'sell', keys: 'invoices refunds فواتير مبيعات', show: any('sale.create', 'reports.all') },
    { to: '/quotes', label: 'Quotations & orders', icon: FileSignature, group: 'sell', keys: 'quotation sales order delivery note عرض سعر أمر بيع تسليم', show: s.has('quotations') && s.can('sale.create') },
    { to: '/customers', label: 'Customers', icon: Users, group: 'sell', keys: 'clients عملاء', show: any('sale.create', 'customers.manage') },
    { to: '/calendar', label: 'Calendar', icon: CalendarDays, group: 'sell', keys: 'appointments booking مواعيد', show: s.has('appointments') && s.can('sale.create') },
    { to: '/reservations', label: 'Reservations', icon: CalendarClock, group: 'sell', keys: 'tables waitlist حجوزات', show: s.has('reservations') && s.can('sale.create') },
    { to: '/orders', label: 'Orders', icon: ClipboardList, group: 'sell', keys: 'job cards preorders تذاكر طلبات', show: (s.has('job_cards') || s.has('preorders')) && s.can('sale.create') },
    { to: '/deliveries', label: 'Deliveries', icon: Bike, group: 'sell', keys: 'drivers توصيل', show: s.has('own_delivery') && (s.can('sale.create') || isDriver) },
    { to: '/tasks', label: 'Tasks', icon: ListTodo, group: 'sell', keys: 'todo follow up reminders مهام متابعة', show: paid('reports.all') },
    { to: '/kds', label: 'Kitchen', icon: ChefHat, group: 'sell', keys: 'kds مطبخ', show: s.can('kds.view') && s.has('kitchen') },
    { to: '/products', label: 'Products', icon: Package, group: 'stock', keys: 'items catalogue منتجات أصناف', show: any('catalog.manage', 'inventory.view', 'sale.create') },
    { to: '/inventory', label: 'Inventory', icon: Boxes, group: 'stock', keys: 'stock count expiry مخزون جرد', show: paid('inventory.view') && any('inventory.view', 'inventory.adjust', 'catalog.manage') },
    { to: '/purchasing', label: 'Purchasing', icon: Truck, group: 'stock', keys: 'suppliers po مشتريات موردين', show: s.has('purchasing') && any('suppliers.manage', 'purchase.create', 'purchase.approve', 'inventory.receive') },
    { to: '/promotions', label: 'Promotions', icon: Tag, group: 'stock', keys: 'offers coupons عروض', show: s.has('promotions') && s.can('catalog.manage') },
    { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'insight', keys: 'kpi لوحة', show: paid('reports.all') && any('sale.create', 'reports.all', 'inventory.view', 'finance.view') },
    { to: '/reports', label: 'Reports', icon: BarChart3, group: 'insight', keys: 'تقارير', show: s.can('reports.all') },
    { to: '/accounting', label: books ? 'Accounting' : 'Expenses', icon: books ? BookOpenCheck : Receipt, group: 'insight', keys: 'ledger journal محاسبة قيود', show: any('finance.view', 'finance.journal', 'expenses.create', 'payables.pay') },
    { to: '/hr', label: 'HR & payroll', icon: IdCard, group: 'admin', keys: 'employees salaries leave رواتب موظفين إجازات', show: any('hr.manage', 'payroll.run') },
    { to: '/attendance', label: 'Attendance', icon: Fingerprint, group: 'admin', keys: 'clock حضور', show: s.has('attendance') },
    { to: '/subscription', label: 'Subscription', icon: CreditCard, group: 'admin', keys: 'plan billing upgrade package اشتراك باقة ترقية', show: s.role === 'owner' },
    { to: '/settings', label: 'Settings', icon: Settings, group: 'admin', keys: 'إعدادات', show: s.role === 'owner' || any('staff.manage', 'settings.manage') },
  ]
  // the owner sees what a higher package would open, so the way to it is one tap
  const owner = s.role === 'owner'
  const upsell = (want: string, kind: 'feature' | 'perm', key: string, label: string, icon: LucideIcon, group: NavItem['group']) => {
    // a module of another kind of business is not offered here
    const mine = kind === 'perm' || ['purchasing', 'promotions'].includes(key) || Boolean(s.tenant?.features?.[key])
    if (owner && mine && s.needsPlan(kind, key)) all.push({ to: `/subscription?for=${want}`, label, icon, group, locked: true, show: true })
  }
  upsell('kitchen', 'feature', 'kitchen', 'Kitchen', ChefHat, 'sell')
  upsell('appointments', 'feature', 'appointments', 'Calendar', CalendarDays, 'sell')
  upsell('job_cards', 'feature', 'job_cards', 'Orders', ClipboardList, 'sell')
  upsell('tasks', 'perm', 'reports.all', 'Tasks', ListTodo, 'sell')
  upsell('inventory', 'perm', 'inventory.view', 'Inventory', Boxes, 'stock')
  upsell('dashboard', 'perm', 'reports.all', 'Dashboard', LayoutDashboard, 'insight')
  upsell('reports', 'perm', 'reports.all', 'Reports', BarChart3, 'insight')
  upsell('purchasing', 'feature', 'purchasing', 'Purchasing', Truck, 'stock')
  upsell('promotions', 'feature', 'promotions', 'Promotions', Tag, 'stock')
  upsell('accounting', 'perm', 'finance.view', 'Accounting', BookOpenCheck, 'insight')
  upsell('payroll', 'perm', 'hr.manage', 'HR & payroll', IdCard, 'admin')
  return all.filter((x) => x.show)
}
