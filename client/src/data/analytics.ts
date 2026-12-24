import { apiGet } from './session';

/** What /api/analytics/data sends, as far as the Analytics page reads it. */
export interface MonthTotal { month: string; total: number; paid: number; booked: number; deductions: number; bookings: number; nights: number; priced_nights: number }
export type Highlight =
| { kind: 'month'; month: string; total: number; last_year: number; change_pct: number }
| { kind: 'quiet'; from: string; to: string; total: number; change_pct: number | null; occupancy: number }
| { kind: 'arrivals'; days: number[]; count: number; of: number };

export interface AnalyticsData {
  display_currency: string;
  summary: {
    total_revenue: number; total_deductions: number; net_revenue: number;
    total_bookings: number; total_nights: number; avg_adr: number; avg_los: number; avg_booking: number; avg_lead_time: number;
    properties_count: number; price_unknown: { bookings: number };
  };
  prior_summary: null | {
    total_revenue: number; net_revenue: number; total_bookings: number; avg_adr: number; avg_los: number; avg_occupancy: number;
    so_far: { this_year: number; last_year: number } | null;
    revenue_timeline: { month: string; total: number; deductions: number; bookings: number; nights: number }[];
  };
  revenue_timeline: MonthTotal[];
  revenue_by_property: { property_id: number; property: string; total: number; bookings: number; nights: number; adr: number | null; avg_los: number; top_platform?: string }[];
  channel_stats: { channel: string; revenue: number; bookings: number; nights: number; adr: number; avg_los: number; avg_lead_time: number; price_unknown: number }[];
  occupancy_timeline: { property_id: number; month: string; nights: number; days_in_month: number; occupancy_rate: number }[];
  dow_stats: { day: number; bookings_starting: number }[];
  checkout_dow_stats: { day: number; count: number }[];
  los_distribution: { nights: string; count: number }[];
  lead_time_distribution: { bucket: string; count: number; avg_ppn: number }[];
  hour_distribution: { hour: number; count: number }[];
  cancellations_by_channel: { channel: string; total: number; cancelled: number; rate: number }[];
  /** The months ahead: booked now, and what they are likely to end on. */
  predictions: {
    month: string; nights: number; booked_nights: number; booked_nights_without_a_price: number; booked_revenue: number; booked_net: number;
    expected_nights: number; expected_revenue: number; expected_net: number; has_history: boolean; own_pct: number | null; similar_pct: number | null;
  }[];
  top_revenue_periods: { start: string; end: string; revenue: number; bookings: number; nights: number; adr: number }[];
  long_stays: { check_in: string; check_out: string; channel: string }[];
  highlights: Highlight[];
  guest_demographics: {
    countries_known: number; languages_known: number;
    top_countries: { country: string; count: number }[];
    top_languages: { language: string; count: number }[];
  };
}

/** Whole months, both ends included. */
export interface Period { id: string; label: string; from: string; to: string }

const key = (y: number, m: number) => { const d = new Date(Date.UTC(y, m, 1)); return d.toISOString().slice(0, 7); };
export const year = (y: number): Period => ({ id: String(y), label: String(y), from: `${y}-01`, to: `${y}-12` });
export const lastMonths = (n: number): Period => {
  const now = new Date();
  return { id: `last${n}`, label: `last ${n} months`, from: key(now.getFullYear(), now.getMonth() - n + 1), to: key(now.getFullYear(), now.getMonth()) };
};

/** "2026-01" … "2026-12", in order. */
export function monthsIn(p: Period): string[] {
  const out: string[] = [];
  let [y, m] = p.from.split('-').map(Number);
  for (let k = p.from; k <= p.to && out.length < 60; k = key(y, m - 1)) { out.push(k); m += 1; if (m > 12) { m = 1; y += 1; } }
  return out;
}
export const yearBefore = (k: string) => `${Number(k.slice(0, 4)) - 1}${k.slice(4)}`;

const query = (propertyId: number, extra: Record<string, string> = {}) =>
  new URLSearchParams({ ...extra, ...(propertyId ? { property_id: String(propertyId) } : {}) }).toString();

export const loadAnalytics = (propertyId: number, p: Period) => apiGet<AnalyticsData>(`/api/analytics/data?${query(propertyId, { from: p.from, to: p.to })}`);
export const csvUrl = (propertyId: number) => `/api/analytics/export-csv?${query(propertyId)}`;

export interface Review {
  id: number; property_id: number; property_name: string; platform: string; guest_name: string;
  rating: number | null; comment: string; review_date: string; response: string;
  /** '' leaves it to the website's own rule: the newest five-star ones. */
  website: '' | 'show' | 'hide'; may_publish: boolean; has_website: boolean; on_website: boolean; in_todo: boolean;
}
/** What direct guests wrote and nobody has read yet, and the page where they write it. */
export interface GuestReviews {
  waiting: { id: number; property_id: number; property_name: string; name: string; rating: number; comment: string; may_publish: boolean; date: string }[];
  base_url: string | null; pages: { property_id: number; name: string; path: string }[];
}
export const loadReviews = (propertyId: number) => apiGet<Review[]>(`/api/analytics/reviews?${query(propertyId)}`);
