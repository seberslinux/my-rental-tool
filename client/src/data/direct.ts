import { useCallback, useEffect, useRef, useState } from 'react';
import { cash, shortDate } from '../components/PricingParts';
import { apiGet, Unauthorized } from './session';

/**
 * Direct bookings, as /api/payment-links sends them.
 *
 * Each house is paid into its own Paystack account (the Loft into one
 * owner's, the Lodge into the joint one). An admin connects each with its
 * secret key, which is stored encrypted and never shown again.
 */

export interface Quote {
  nights: number; rates: number; cleaning: number; airbnb_markup: number;
  airbnb_total: number; direct_total: number; discount_percent: number;
  available: boolean; taken: string[]; unpriced: string[]; min_stay: number | null; below_min_stay: boolean;
}
export interface Account { property_id: number; name: string; connected: boolean; mode: 'test' | 'live' | null; account_name: string | null }
export interface Site { property_id: number; enabled: boolean; slug: string; terms: string; weekly_discount: number; monthly_discount: number; paystack: boolean }
export interface PayLink {
  id: number; token: string; property_id: number; property_name?: string;
  check_in: string; check_out: string; adults: number; children: number;
  first_name: string; last_name: string; email: string; phone: string | null;
  amount: number; airbnb: number | null; status: string; error: string | null;
  smoobu_reservation_id: number | null; source?: string;
  plan?: 'full' | 'deposit'; deposit?: number | null; balance?: number | null; balance_due?: string | null;
  balance_paid_at?: string | null; balance_open?: boolean;
}
export interface Direct { links: PayLink[]; accounts: Account[]; website: Site[]; booking_base_url: string | null }

export interface Code { id: number; code: string; label: string | null; percent: number; max_uses: number; expires_on: string; active: boolean; uses: number }
export interface Offer {
  placeholder: string;
  parts?: { link: string; code: string };
  default_text: string;
  offer: { percent: number; text: string; code: { code: string; uses: number; max_uses: number; expires_on: string; usable: boolean } | null } | null;
  houses: { property_id: number; name: string; in_smoobu: boolean; message: string | null }[];
  failed?: string[];
}

export const today = () => new Date().toISOString().slice(0, 10);

/** Something the page reads, with a way to read it again. */
export function useLoad<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  // A slow answer to an earlier question must not replace a newer one.
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!url) return;
    const mine = ++asked.current;
    setFailed(false);
    try {
      const got = await apiGet<T>(url);
      if (mine === asked.current) setData(got);
    } catch (e) { if (mine === asked.current && !(e instanceof Unauthorized)) setFailed(true); }
  }, [url]);
  useEffect(() => { load(); }, [load]);
  return { data, setData, failed, load };
}
export const useDirect = () => useLoad<Direct>('/api/payment-links');

/** Guests go to the booking address when there is one, kept apart from the app. */
export const baseOf = (d: Direct | null) => d?.booking_base_url || window.location.origin;
export const payUrl = (base: string, l: PayLink) => `${base}/pay/${l.token}`;

/** A South African mobile number as WhatsApp wants it: 082… becomes 2782…. */
const waNumber = (phone: string | null) => {
  const d = (phone || '').replace(/\D/g, '');
  return d.startsWith('0') ? `27${d.slice(1)}` : d;
};
const message = (base: string, l: PayLink, house: string) =>
  `Hi ${l.first_name}, here is your booking for ${house}, ${shortDate(l.check_in)} to ${shortDate(l.check_out)}: ${cash(l.amount)} in total. ` +
  `You can pay securely here: ${payUrl(base, l)}`;
export const whatsApp = (base: string, l: PayLink, house: string) => `https://wa.me/${waNumber(l.phone)}?text=${encodeURIComponent(message(base, l, house))}`;
export const mail = (base: string, l: PayLink, house: string) =>
  `mailto:${l.email}?subject=${encodeURIComponent(`Your booking at ${house}`)}&body=${encodeURIComponent(message(base, l, house))}`;
