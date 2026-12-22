import React from 'react';
import { Icon } from './Icon';

export interface HeaderButtonsProps {
  hasNotifications?: boolean;
  onOpenNotifications: () => void;
  onOpenSettings: () => void;
  /** The last update from Smoobu failed: a dot, and the reason in Settings. */
  syncFailed?: boolean;
}
const ROUND = 'relative w-11 h-11 rounded-full border border-[#EBEBEB] bg-white text-[#222222] flex items-center justify-center hover:bg-[#F7F7F7]';
const DOT = 'absolute top-0 right-0 w-2.5 h-2.5 rounded-full bg-[#C23300] border-2 border-white';

export function HeaderButtons({ hasNotifications, onOpenNotifications, onOpenSettings, syncFailed }: HeaderButtonsProps) {
  return (
    <div className="flex gap-2">
      <button onClick={onOpenNotifications} aria-label="Notifications" className={ROUND}>
        <Icon name="bell" />
        {hasNotifications && <span className={DOT} />}
      </button>
      <button onClick={onOpenSettings} aria-label={syncFailed ? 'Settings: the last update from Smoobu failed' : 'Settings'} className={ROUND}>
        <Icon name="gear" />
        {syncFailed && <span className={DOT} />}
      </button>
    </div>);

}

/** The top of every page on a phone. A wide screen has TopNav instead. */
export function AppHeader({ title, back, propertyFilter, children, ...buttons }: HeaderButtonsProps & {
  title: string;
  back?: { label: string; onClick: () => void };
  propertyFilter?: { properties: { id: number; name: string }[]; selected: number; onChange: (id: number) => void; one?: boolean };
  /** A page's own choice, under the title. */
  children?: React.ReactNode;
}) {
  return (
    <div className="lg:hidden bg-white px-4 py-3 border-b border-[#EBEBEB] sticky top-0 z-20">
      {back &&
      <button onClick={back.onClick} className="inline-flex items-center gap-1 min-h-[44px] text-[15px] text-[#D91C45]">
          <Icon name="left" />{back.label}
        </button>
      }
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-[28px] leading-9 font-bold tracking-[-0.5px] text-[#222222]">{title}</h1>
        <HeaderButtons {...buttons} />
      </div>
      {propertyFilter &&
      <div className="mt-2.5 relative">
          <select
          aria-label="Property"
          value={propertyFilter.selected}
          onChange={(e) => propertyFilter.onChange(Number(e.target.value))}
          className="appearance-none w-full h-11 bg-[#F7F7F7] text-[15px] font-medium text-[#222222] rounded-[8px] pl-3 pr-9 border border-[#EBEBEB]">
            {!propertyFilter.one && <option value={0}>All properties</option>}
            {propertyFilter.properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Icon name="down" size={16} className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        </div>
      }
      {children && <div className="mt-2.5">{children}</div>}
    </div>);

}
