/** What the competitors sold, added up, and what we sold beside it. */

export interface Period {
  bookings: number; nights: number; revenue: number | null; estimated: boolean;
  avg_nightly: number | null; median_lead_days: number | null; avg_stay: number | null;
  top_listing: { name: string; nights: number } | null;
}
export interface Sale { name: string; own?: boolean; leader?: boolean; channel?: string | null; check_in: string; check_out: string; nights: number; lead_days: number | null; nightly: number | null; estimated: boolean; revenue: number | null; }
interface Week extends Period { week: string; you?: Period; sales: Sale[]; }
interface Month extends Period { month: string; you?: Period; }
interface Season extends Period { season: string; you?: Period; }
export interface ListingRow extends Period { name: string; is_benchmark: boolean; is_leader?: boolean; is_own?: boolean; }
export interface Analysis {
  id: number; name: string; currency: string; since: string | null; total: Period; you?: Period;
  weeks: Week[]; months: Month[]; seasons: Season[]; listings: ListingRow[];
  leaders: (ListingRow & { asking: number | null })[];
  suggestions: { kind: string; text: string; week?: string; open?: number; nights?: number; theirs?: number; yours?: number }[];
}

export const ESTIMATE_NOTE =
  "Prices a night are what the guest pays, cleaning spread over the stay, excl. Airbnb's guest service fee: competitors' from their last Airbnb quote, yours from Smoobu. Only Airbnb and Booking.com stays under 28 nights are compared; direct bookings and month-long stays are left out. * Estimated from the competitor's quote nearest in date where the sold nights were not quoted. A price leader asks more than twice the competitors' median: it counts in every list but not in the per-night averages or the suggestions.";
