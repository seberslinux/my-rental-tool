import { useCallback, useEffect, useState } from 'react';
import { apiGet, Unauthorized } from '../data/session';

/** What the server works out for automatic pricing, for one house. */
export type Choice = 'occupancy' | 'balanced' | 'revenue';
export interface Night {
  date: string; kind: string; current: number | null; current_chance?: number | null; competitors: number; floor?: number | null; skip?: string;
  lead?: number; market?: number; ours_total?: number | null; fullness?: number;
  recommended?: Record<Choice, { rate: number; chance: number }>; target: number | null;
}
export interface AutoSettings { mode: 'off' | Choice; floor: number | null; floors: Record<number, number>; ceiling: number | null; max_step: number; horizon: number }
export interface AutoData {
  modes: { key: Choice; label: string }[];
  settings: AutoSettings; currency: string;
  conversion: { markup: number; cleaning: number; stay: number; competitors_cleaning: number | null; competitors_measured: number };
  totals: Record<'current' | Choice, { nights: number; money: number }>;
  open_nights: number; priced_nights: number; nights: Night[];
  changes: { date: string; old_price: number | null; new_price: number; mode: string; fullness: number | null; changed_at: string }[];
}

export function useAutoPricing(propertyId: number) {
  const [data, setData] = useState<AutoData | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await apiGet<AutoData>(`/api/properties/${propertyId}/auto-pricing`));
      setFailed(false);
    } catch (e) {
      if (!(e instanceof Unauthorized)) setFailed(true);
    }
  }, [propertyId]);
  useEffect(() => { load(); }, [load]);
  return { data, failed, load };
}

export const hasLowest = (s: AutoSettings) => Boolean(s.floor) || [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].every((m) => s.floors[m]);

/** The morning run is at 08:30 UTC; said in the reader's own time. */
export const RUN_TIME = (() => { const d = new Date(Date.UTC(2026, 0, 1, 8, 30)); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; })();
