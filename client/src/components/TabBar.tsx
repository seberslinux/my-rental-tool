import React from 'react';
import { Icon, IconName } from './Icon';

/** The four places everything lives. Used by the phone bar and the wide menu. */
export const SECTIONS: { id: string; label: string; icon: IconName }[] = [
{ id: 'home', label: 'Home', icon: 'home' },
{ id: 'calendar', label: 'Calendar', icon: 'cal' },
{ id: 'messages', label: 'Messages', icon: 'msg' },
{ id: 'business', label: 'Business', icon: 'chart' }];

/** The page each one opens from, and so where "back" goes. */
export const PARENT: Record<string, string> = {
  cleaners: 'home', cleaner: 'cleaners', todo: 'home', settings: 'home',
  'rates-limits': 'rates', 'rates-nights': 'rates', 'rates-rules': 'rates', 'rates-fees': 'rates',
  'peers-prices': 'peers', 'peers-sales': 'peers', 'peers-add': 'peers',
  'direct-new': 'direct', 'direct-setup': 'direct', 'money-costs': 'money',
  rates: 'business', peers: 'business', direct: 'business', website: 'business', money: 'business', analytics: 'business', reviews: 'business',
  properties: 'settings', users: 'settings', smoobu: 'settings',
};
/** Which of the four is lit. Settings belongs to none of them. */
export const sectionOf = (tab: string) => {
  let at = tab;
  while (at !== 'settings' && PARENT[at]) at = PARENT[at];
  return at === 'settings' ? '' : at;
};

export function TabBar({ activeTab, onTabChange, messagesBadge = 0 }: {
  activeTab: string;
  onTabChange: (tab: string) => void;
  /** Guests waiting for an answer. */
  messagesBadge?: number;
}) {
  const lit = sectionOf(activeTab);
  return (
    <nav aria-label="Main menu" className="lg:hidden fixed bottom-0 left-0 right-0 h-[64px] pb-safe bg-white border-t border-[#EBEBEB] flex z-50">
      {SECTIONS.map((s) =>
      <button
        key={s.id}
        onClick={() => onTabChange(s.id)}
        aria-current={lit === s.id ? 'page' : undefined}
        className={`relative flex-1 flex flex-col items-center justify-center gap-[3px] text-[12px] ${lit === s.id ? 'text-[#D91C45] font-semibold' : 'text-[#5F5F5F]'}`}>
          <Icon name={s.icon} size={22} stroke={lit === s.id ? 2 : 1.6} />
          {s.label}
          {s.id === 'messages' && messagesBadge > 0 &&
        <span aria-label={`${messagesBadge} waiting for an answer`} className="absolute top-1 left-[calc(50%+5px)] min-w-[16px] h-4 px-1 rounded-full bg-[#C23300] text-white text-[11px] font-bold leading-4 text-center">{messagesBadge}</span>
        }
        </button>
      )}
    </nav>);

}
