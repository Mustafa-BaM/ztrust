import {
  CakeSlice, Car, Coffee, Dumbbell, Flower2, Gem, Gift, Laptop, Package, Scissors, Shirt, ShoppingBasket, ShoppingCart,
  Sparkles, Store, UtensilsCrossed, WashingMachine, Waves, Wrench, Zap, type LucideIcon,
} from 'lucide-react'

/** One icon per business profile; used on sign-up, onboarding and the welcome card. */
export const PROFILE_ICON: Record<string, LucideIcon> = {
  restaurant: UtensilsCrossed, cafe: Coffee, quick_service: Zap, bakery: CakeSlice,
  grocery: ShoppingBasket, hypermarket: ShoppingCart, fashion: Shirt, electronics: Laptop, stationery: Gift,
  perfume: Sparkles, jewelry: Gem, florist: Flower2,
  salon: Scissors, spa: Waves, laundry: WashingMachine, car_wash: Car, gym: Dumbbell, repair: Wrench,
  wholesale: Package,
}
export const profileIcon = (key: string | null | undefined) => PROFILE_ICON[key ?? ''] ?? Store

export const FAMILY_LABEL: Record<string, string> = { food: 'Food & drinks', retail: 'Retail', services: 'Services', wholesale: 'Wholesale' }
/** Each family gets its own hue so a business type is recognisable at a glance. */
export const FAMILY_HUE: Record<string, string> = { food: 'food', retail: 'retail', services: 'services', wholesale: 'wholesale' }

export const PROFILE_FAMILY: Record<string, string> = {
  restaurant: 'food', cafe: 'food', quick_service: 'food', bakery: 'food',
  grocery: 'retail', hypermarket: 'retail', fashion: 'retail', electronics: 'retail', stationery: 'retail',
  perfume: 'retail', jewelry: 'retail', florist: 'retail',
  salon: 'services', spa: 'services', laundry: 'services', car_wash: 'services', gym: 'services', repair: 'services',
  wholesale: 'wholesale',
}

/** The promise on the welcome card: what this kind of business gets from day one. */
export const PROFILE_PITCH: Record<string, string> = {
  restaurant: 'Tables, kitchen screens, coursing and delivery — from order to plate.',
  cafe: 'Fast counter service, modifiers, loyalty stamps and a kitchen screen for the bar.',
  quick_service: 'Speed at the counter: combos, kitchen tickets and delivery zones.',
  bakery: 'Daily bakes, pre-orders and expiry tracking in one place.',
  grocery: 'Barcode scanning, weighed items, expiry and reorder alerts.',
  hypermarket: 'High-volume scanning, promotions, stock counts and purchasing.',
  fashion: 'Sizes and colours, exchanges, gift receipts and loyalty.',
  electronics: 'Serials, warranties, quotations and trade accounts.',
  stationery: 'School season lists, printing services and quick scanning.',
  perfume: 'Gift sets, VIP clients and promotions that build loyalty.',
  jewelry: 'High-value items, serials and trusted customer records.',
  florist: 'Bouquets, pre-orders with delivery and greeting cards.',
  salon: 'Appointments, stylist commissions, memberships and online booking.',
  spa: 'Therapist calendar, packages and online booking.',
  laundry: 'Job tickets, ready dates, pick-up and customer credit.',
  car_wash: 'Fast job tickets, packages and memberships.',
  gym: 'Memberships, classes, personal training and attendance.',
  repair: 'Job cards, parts and warranty tracking.',
  wholesale: 'Price lists, credit limits, quotations and delivery notes.',
}

export interface WelcomeStep { id: string; label: string; to: string; feature?: string; perm?: string }

/** A short first-day checklist tailored to the business type. */
export function welcomeSteps(profile: string, has: (f: string) => boolean): WelcomeStep[] {
  const fam = PROFILE_FAMILY[profile] ?? 'retail'
  const steps: WelcomeStep[] = [
    { id: 'catalog', label: fam === 'services' ? 'Review your services and prices' : fam === 'food' ? 'Review your menu and prices' : 'Review your products and prices', to: '/products', perm: 'catalog.manage' },
    { id: 'receipt', label: 'Add your logo and receipt details', to: '/settings?tab=business', perm: 'settings.manage' },
  ]
  if (has('tables')) steps.push({ id: 'tables', label: 'Arrange your tables and floor plan', to: '/settings?tab=tables', perm: 'settings.manage' })
  if (has('kitchen')) steps.push({ id: 'kitchen', label: 'Open the kitchen screen on a tablet', to: '/kds' })
  if (has('appointments')) steps.push({ id: 'booking', label: 'Make staff bookable and share your booking link', to: '/calendar' })
  if (fam === 'retail' || fam === 'wholesale') steps.push({ id: 'stock', label: 'Receive stock and print barcodes', to: '/inventory', perm: 'inventory.receive' })
  steps.push({ id: 'staff', label: 'Invite your team and set their PINs', to: '/settings?tab=staff', perm: 'staff.manage' })
  steps.push({ id: 'sale', label: profile === 'laundry' || profile === 'repair' || profile === 'car_wash' ? 'Open a shift and create your first ticket' : 'Open a shift and make your first sale', to: '/pos', perm: 'sale.create' })
  return steps
}

/** Barcode-first businesses start the till in keyboard mode on a desktop; everyone else gets the touch grid. */
export const SCAN_FIRST = new Set(['grocery', 'hypermarket', 'fashion', 'electronics', 'stationery', 'jewelry', 'wholesale'])
