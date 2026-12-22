import React, { useCallback, useEffect, useState } from 'react';
import { apiGet, Unauthorized } from '../data/session';
import { Icon } from './Icon';
import { Group } from './MenuList';
import type { Analysis } from './PeerAnalysis';
import { FeatureProps, PeerFeatures } from './PeerFeatures';
import { PeersPrices } from './PeersPrices';
import { PeersSales } from './PeersSales';
import { PeerSummaryRow, PositionChart } from './PeersSummary';
import { BTN, NOTE, PAGE, PricingTabs, Row, Stats, cash, count, date, monthOf, send } from './PricingParts';
import { PropertyPeers, Run, shortName } from './peersShared';

/**
 * Where one house stands against the listings it competes with.
 *
 * Read from Airbnb three times a day. A night counts as taken when Airbnb
 * no longer offers it, for us and for them alike, so blocked nights count
 * too. The answer and what to do about it are here; the figures behind it
 * are one tap below.
 */

export type PeersSection = 'peers' | 'peers-prices' | 'peers-sales' | 'peers-add';
type Suggestion = Analysis['suggestions'][number];

const FIRST = ['hot_week', 'price_up', 'price_down', 'lead', 'leader', 'leader_price'];
function inWords(s: Suggestion, c: string): [string, string] {
  if (s.week && s.kind === 'hot_week') return [`Week of ${date(s.week)} is selling`, `They sold ${count(s.nights || 0, 'night')} there in 7 days. You have ${s.open} open: hold or raise.`];
  if (s.week && s.kind === 'price_up') return [`Week of ${date(s.week)}: room to raise`, `They sold at about ${cash(s.theirs, c)} a night. You ask ${cash(s.yours, c)}.`];
  if (s.week && s.kind === 'price_down') return [`Week of ${date(s.week)}: you are high`, `You ask ${cash(s.yours, c)}. They sold at about ${cash(s.theirs, c)}.`];
  const title = s.kind === 'lead' ? 'What guests are booking now' : s.kind === 'leader' ? 'The house to learn from' : s.kind === 'leader_price' ? 'What the most expensive get' : 'Worth knowing';
  return [title, s.text.replace(/(\d) (?=\d{3}\b)/g, '$1,').replace(/ — /g, ': ')];
}

const readAt = (iso: string) => {
  const d = new Date(iso);
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `Read ${d.toDateString() === new Date().toDateString() ? 'today' : date(iso)}, ${time}`;
};

export function PeersPage({ house, section, isAdmin, onNavigate }: {
  house: { id: number; name: string }; section: PeersSection; isAdmin: boolean; onNavigate: (tab: string, anchor?: string) => void;
}) {
  const [data, setData] = useState<{ properties: PropertyPeers[]; summary?: PeerSummaryRow[]; last_run: Run | null } | null>(null);
  const [analysis, setAnalysis] = useState<Analysis[]>([]);
  const [features, setFeatures] = useState<FeatureProps[]>([]);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState('');
  const [said, setSaid] = useState('');

  const load = useCallback(async () => {
    try {
      const [d, a, f] = await Promise.all([
        apiGet<NonNullable<typeof data>>('/api/peers'),
        apiGet<{ properties: Analysis[] }>('/api/peers/analysis').catch(() => ({ properties: [] })),
        apiGet<{ properties: FeatureProps[] }>('/api/peers/features').catch(() => ({ properties: [] }))]);
      setAnalysis(a.properties); setFeatures(f.properties); setData(d); setFailed(false);
    } catch (e) {
      if (!(e instanceof Unauthorized)) setFailed(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const tabs = section === 'peers' && <PricingTabs value="peers" onChange={onNavigate} />;
  if (failed && !data) return <div className={PAGE}>{tabs}<p className={NOTE}>Could not load the competitors. <button onClick={load} className="font-semibold text-[#D91C45]">Try again</button></p></div>;
  if (!data) return <div className={PAGE}>{tabs}<p className={NOTE}>Loading…</p></div>;

  const p = data.properties.find((x) => x.id === house.id);
  const a = analysis.find((x) => x.id === house.id);
  const f = features.find((x) => x.id === house.id);
  const run = data.last_run;
  if (!p) return <div className={PAGE}>{tabs}<p className={NOTE}>No competitors are being followed for {house.name} yet.</p></div>;
  if (section === 'peers-prices') return <PeersPrices p={p} a={a} />;
  if (section === 'peers-sales') return <PeersSales p={p} a={a} />;
  if (section === 'peers-add') return <PeerFeatures p={f} isAdmin={isAdmin} />;

  const row = (data.summary || []).find((r) => r.id === house.id);
  const w = (days: number) => row?.windows.find((x) => x.days === days);
  const near = w(30), far = w(90);
  const star = row?.benchmark_name ? shortName(row.benchmark_name) : null;
  const say = (n: number | null | undefined) => n == null ? '–' : `${n}%`;
  const tips = [...(a?.suggestions || [])].sort((x, y) => FIRST.indexOf(x.kind) - FIRST.indexOf(y.kind));
  // One of each kind first, so three price rises do not hide the rest.
  const top = [...new Set(tips.map((t) => t.kind))].slice(0, 3).map((k) => tips.find((t) => t.kind === k)!);
  const shown = all ? [...top, ...tips.filter((t) => !top.includes(t))] : top;

  const start = async (what: string, url: string, started: string) => {
    setBusy(what); setSaid('');
    const r = await send(url, 'POST');
    if (!r.error && what === 'run') await load();
    setBusy('');
    setSaid(r.error || started);
  };
  const download = async () => {
    setBusy('pdf'); setSaid('');
    try {
      // Loaded on the tap: the PDF library is large and most visits never print.
      const { peersPdf } = await import('./peersPdf');
      const stamp = new Date().toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
      await peersPdf({ properties: [p], analysis, features, summary: data.summary || [], run, filename: `Competitors - ${p.name} - ${stamp}.pdf` });
    } catch (err) {
      console.error('PDF failed:', err);
      setSaid('Could not make the PDF.');
    }
    setBusy('');
  };

  return (
    <div className={PAGE}>
      {tabs}
      <Group title="Where you stand" right={run ? readAt(run.finished_at) : 'Not read yet'}
      note={run && run.listings_failed ? `${count(run.listings_failed, 'listing')} could not be read this time.` : undefined}>
        <Stats items={[
        { value: say(near?.own), label: 'you, next 30 days' },
        { value: say(near?.median), label: 'typical competitor' },
        ...(star ? [{ value: say(near?.benchmark), label: star }] : [])]} />
        {row && <PositionChart row={row} />}
        {far && <Row title="Next 90 days" lines={[`You ${say(far.own)}, typical ${say(far.median)}${star ? `, ${star} ${say(far.benchmark)}` : ''}`]} />}
      </Group>

      {shown.length > 0 &&
      <Group title="What to do">
          {shown.map((s, i) => {
          const [title, text] = inWords(s, p.currency || 'ZAR');
          return <Row key={i} title={title} lines={[text]} icon={<span className="w-8 h-8 rounded-full bg-[#E6F1FB] text-[#14518A] flex items-center justify-center shrink-0"><Icon name="spark" size={17} /></span>} />;
        })}
          {!all && tips.length > shown.length && <Row title={`Show all ${tips.length} suggestions`} onClick={() => setAll(true)} />}
        </Group>
      }

      <Group title="Look closer">
        <Row title="Same stay, side by side" lines={['Your price against every house']} onClick={() => onNavigate('peers-prices')} />
        <Row title="What they sold" lines={[a && a.total.bookings ? `${count(a.total.bookings, 'booking')}${a.since ? ` since ${date(a.since)}` : ''}` : 'Nothing seen yet']} onClick={() => onNavigate('peers-sales')} />
        <Row title="Months ahead" lines={[p.months.length ? `Who is filling up, ${monthOf(p.months[0])} to ${monthOf(p.months[p.months.length - 1])}` : '']} onClick={() => onNavigate('peers-prices', 'months')} />
        <Row title="What to add to your house" lines={['Features and review scores']} onClick={() => onNavigate('peers-add')} />
      </Group>

      <div className="flex flex-wrap gap-2 -mt-2">
        {isAdmin && <button disabled={busy !== ''} onClick={() => start('prices', '/api/peers/prices', 'Reading prices now. It takes about an hour.')} className={BTN}>Read prices now</button>}
        <button disabled={busy !== ''} onClick={download} className={BTN}>{busy === 'pdf' ? 'Making the PDF…' : 'Download PDF'}</button>
        {isAdmin && <button disabled={busy !== ''} onClick={() => start('run', '/api/peers/run', 'Calendars read.')} className={BTN}>{busy === 'run' ? 'Reading…' : 'Read calendars now'}</button>}
        {isAdmin && <button disabled={busy !== ''} onClick={() => start('cleaning', '/api/peers/cleaning', 'Reading cleaning fees now. It takes a few minutes.')} className={BTN}>Read cleaning fees</button>}
      </div>
      {said && <p role="status" className={`${NOTE} mt-2`}>{said}</p>}
    </div>);

}
