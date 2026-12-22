import React from 'react';
import { HeaderButtons, HeaderButtonsProps } from './AppHeader';
import { Icon } from './Icon';
import { SECTIONS, sectionOf } from './TabBar';

/** The menu on a wide screen: the same four places as the phone's bar. */
export function TopNav({ activeTab, onTabChange, messagesBadge = 0, back, propertyFilter, ...buttons }: HeaderButtonsProps & {
  activeTab: string;
  onTabChange: (tab: string) => void;
  messagesBadge?: number;
  back?: { label: string; onClick: () => void };
  propertyFilter?: { properties: { id: number; name: string }[]; selected: number; onChange: (id: number) => void; one?: boolean };
}) {
  const lit = sectionOf(activeTab);
  return (
    <header className="hidden lg:flex sticky top-0 z-30 h-16 bg-white border-b border-[#EBEBEB] items-center justify-between px-10">
      <div className="flex items-center gap-8">
        <button onClick={() => onTabChange('home')} className="flex items-center gap-2 text-[#D91C45]">
          <Icon name="home" size={24} stroke={2} />
          <span className="text-[18px] font-bold tracking-[-0.3px]">My Rentals</span>
        </button>
        <nav aria-label="Main menu" className="flex items-center gap-1">
          {SECTIONS.map((s) =>
          <button
            key={s.id}
            onClick={() => onTabChange(s.id)}
            aria-current={lit === s.id ? 'page' : undefined}
            className={`h-10 px-3.5 rounded-full text-[14px] font-medium ${lit === s.id ? 'text-[#D91C45] bg-[#FDF0F3]' : 'text-[#5F5F5F] hover:text-[#222222] hover:bg-[#F7F7F7]'}`}>
              {s.label}
              {s.id === 'messages' && messagesBadge > 0 &&
            <span className="ml-1.5 inline-block min-w-[16px] h-4 px-1 rounded-full bg-[#C23300] text-white text-[11px] font-bold leading-4 text-center">{messagesBadge}</span>
            }
            </button>
          )}
        </nav>
        {back &&
        <button onClick={back.onClick} className="inline-flex items-center gap-1 h-10 text-[14px] text-[#D91C45]">
            <Icon name="left" size={16} />{back.label}
          </button>
        }
      </div>
      <div className="flex items-center gap-3">
        {propertyFilter &&
        <div className="relative">
            <select
            aria-label="Property"
            value={propertyFilter.selected}
            onChange={(e) => propertyFilter.onChange(Number(e.target.value))}
            className="appearance-none h-10 bg-[#F7F7F7] text-[14px] font-medium text-[#222222] rounded-[8px] pl-3 pr-8 border border-[#EBEBEB]">
              {!propertyFilter.one && <option value={0}>All properties</option>}
              {propertyFilter.properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <Icon name="down" size={16} className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          </div>
        }
        <HeaderButtons {...buttons} />
      </div>
    </header>);

}
