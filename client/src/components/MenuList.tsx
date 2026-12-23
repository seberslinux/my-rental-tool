import React from 'react';
import { Icon, IconName } from './Icon';

/** A titled group of rows, each opening a page. */
export function Group({ title, right, note, children }: { title?: string; right?: React.ReactNode; note?: string; children: React.ReactNode }) {
  return (
    <section className="mb-[22px]">
      {title &&
      <div className="flex justify-between items-baseline gap-3 pb-2">
        <h2 className="text-[15px] font-semibold text-[#222222]">{title}</h2>
        {right && <span className="text-[13px] text-[#666666]">{right}</span>}
      </div>
      }
      <div className="bg-white border border-[#EBEBEB] rounded-[12px] overflow-hidden divide-y divide-[#F0F0F0]">{children}</div>
      {note && <p className="pt-2 text-[13px] leading-[19px] text-[#666666]">{note}</p>}
    </section>);

}

export function MenuRow({ icon, title, text, tone = 'grey', busy = false, onClick, expanded }: {
  icon: IconName; title: string; text?: string; tone?: 'grey' | 'red' | 'blue'; busy?: boolean; onClick: () => void;
  /** For a row that opens in place rather than going somewhere. */
  expanded?: boolean;
}) {
  return (
    <button onClick={onClick} disabled={busy} aria-expanded={expanded} className="w-full text-left flex gap-3 items-center px-4 py-3 text-[#222222] hover:bg-[#FAFAFA]">
      <span className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${tone === 'red' ? 'bg-[#FCEBEB] text-[#A32D2D]' : tone === 'blue' ? 'bg-[#E6F1FB] text-[#14518A]' : 'bg-[#F0F0F0] text-[#5A5A5A]'}`}>
        <Icon name={icon} size={16} className={busy ? 'animate-spin' : ''} />
      </span>
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] leading-[21px] font-medium">{title}</span>
        {text && <span className="block text-[13px] leading-[18px] text-[#666666] mt-0.5">{text}</span>}
      </span>
      <Icon name={expanded ? 'down' : 'right'} size={16} className="text-[#8A8A8A]" />
    </button>);

}
