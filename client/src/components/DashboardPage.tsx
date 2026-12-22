import React from 'react';
import { TodayPanel } from './TodayPanel';

/**
 * Home: the page around TodayPanel, which explains what is on it.
 *
 * The channel check moved to Rates, where what it finds is put right, and
 * the competitor cards are on Competitors.
 */
export function DashboardPage({ onNavigate, onGoToDay, propertyId = 0, onOpenBooking, onOpenRates }: {
  onNavigate?: (tab: string) => void;
  /** The property picked at the top of Home. */
  propertyId?: number;
  /** Open a booking's sheet, by Smoobu id. */
  onOpenBooking?: (smoobuId: number, toReply?: boolean) => void;
  /** Open the rates of one property. */
  onOpenRates?: (propertyId: number) => void;
  /** Open the calendar on a specific day, with its sheet up. */
  onGoToDay?: (propertyId: number, date: string) => void;
}) {
  return (
    <div className="p-4 lg:px-8 lg:py-6 bg-[#F7F7F7] min-h-full">
      <div className="lg:max-w-[860px]">
        <TodayPanel
          onGoToDay={onGoToDay} onNavigate={onNavigate}
          propertyId={propertyId} onOpenBooking={onOpenBooking} onOpenRates={onOpenRates} />
      </div>
    </div>);

}
