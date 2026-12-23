import { tx } from './i18n'
import type { Tenant } from './types'

/** The name the business gave its sales tax (VAT, GST, IVA, Sales tax, …), in the language on screen when it is a known name. */
export const taxLabel = (tenant: Pick<Tenant, 'settings'> | null | undefined): string => tx(tenant?.settings?.tax_label || 'VAT')
