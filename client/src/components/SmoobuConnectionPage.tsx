import React, { useState } from 'react';
import { useLoad } from '../data/direct';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { BTN, BTN_MAIN, Confirm, Field, INPUT, NOTE, PAGE, Row, Said, count, send } from './PricingParts';

/** The link to Smoobu, where the bookings and houses come from. */

type Job = 'test' | 'connect' | 'houses' | 'disconnect' | 'reset';

export function SmoobuConnectionPage({ isAdmin = false, onChanged }: { isAdmin?: boolean; onChanged: () => Promise<unknown> }) {
  const state = useLoad<{ connected: boolean; shared: boolean }>('/api/settings/smoobu-key');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState<Job | ''>('');
  const [sure, setSure] = useState<Job | ''>('');
  // The message stands where the button was tapped.
  const [said, setSaid] = useState<{ at: Job | ''; error?: string; done?: string }>({ at: '' });
  const [found, setFound] = useState<{ id: number; name: string }[] | null>(null);

  const act = async (job: Job, url: string, method: string, body: unknown, words: (r: any) => string) => {
    setBusy(job); setSaid({ at: '' }); setFound(null);
    const r = await send(url, method, body);
    if (!r.error && job !== 'test') {
      await state.load();
      if (job === 'houses' || job === 'reset') await onChanged();
    }
    setBusy(''); setSure('');
    setSaid(r.error ? { at: job, error: r.error } : { at: job, done: words(r) });
    return r;
  };
  const tell = (...jobs: Job[]) => jobs.includes(said.at as Job) && <Said error={said.error} done={said.done} />;

  if (state.failed) {
    return (
      <div className={`${PAGE} flex items-center gap-3`}>
        <p className={`${NOTE} flex-1`}>Could not read the connection just now.</p>
        <button type="button" onClick={state.load} className={BTN}>Try again</button>
      </div>);

  }
  if (!state.data) return <div className={PAGE}><p role="status" className={NOTE}>Reading the connection…</p></div>;

  const { connected, shared } = state.data;
  const works = connected || shared;
  return (
    <div className={PAGE}>
      <Group>
        <Row title={works ? 'Connected to Smoobu' : 'Not connected'}
        icon={<span className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${works ? 'bg-[#EAF4F0] text-[#0B5C47]' : 'bg-[#F0F0F0] text-[#5A5A5A]'}`}><Icon name="wifi" size={16} /></span>}
        lines={[connected ? 'Your bookings and houses come from there.' : shared ? 'The app uses the key set up on its server. You do not need to add your own.' : 'Add your key below to bring in your bookings and houses.']}>
          {(works && isAdmin) || connected || said.at === 'connect' || said.at === 'disconnect' ?
          <>
              {tell('connect', 'houses', 'disconnect')}
              {sure === 'disconnect' ?
            <Confirm title="Disconnect Smoobu?" text={shared ? 'Your own key is removed. The app goes on with the key set up on its server.' : 'The app can no longer read or change anything in Smoobu until you connect again.'} action="Disconnect" busy={busy === 'disconnect'}
            onYes={() => act('disconnect', '/api/settings/smoobu-key', 'DELETE', undefined, () => 'Your key is removed.')} onNo={() => setSure('')} /> :
            <div className="flex flex-wrap gap-2">
                  {works && isAdmin &&
              <button type="button" disabled={!!busy} onClick={() => act('houses', '/api/sync/properties', 'POST', undefined, (r) => `${count(r.synced, 'house')} updated.`)} className={BTN}>
                      {busy === 'houses' ? 'One moment…' : 'Update houses'}
                    </button>}
                  {connected && <button type="button" disabled={!!busy} onClick={() => { setSaid({ at: '' }); setSure('disconnect'); }} className={BTN}>Disconnect</button>}
                </div>}
            </> : null}
        </Row>
      </Group>

      {!connected &&
      <Group title={shared ? 'Use your own key instead' : 'Connect'} note="In Smoobu, open Settings, then API, and copy the key there.">
          <form className="p-4 flex flex-col gap-3.5" onSubmit={async (e) => {
          e.preventDefault();
          const r = await act('connect', '/api/settings/smoobu-key', 'PUT', { api_key: key.trim() }, (x) => `Connected. ${count(x.properties_found, 'house')} found.`);
          if (!r.error) setKey('');
        }}>
            {said.error && tell('connect')}
            {tell('test')}
            {found && <ul className={NOTE}>{found.map((p) => <li key={p.id}>{p.name}</li>)}</ul>}
            <Field label="Smoobu API key"><input type="password" autoComplete="off" value={key} onChange={(e) => { setKey(e.target.value); setFound(null); }} className={INPUT} /></Field>
            <div className="flex flex-wrap gap-2">
              <button type="submit" disabled={!key.trim() || !!busy} className={BTN_MAIN}>{busy === 'connect' ? 'One moment…' : 'Connect'}</button>
              <button type="button" disabled={!key.trim() || !!busy} className={BTN} onClick={async () => {
              const r = await act('test', '/api/settings/smoobu-key/test', 'POST', { api_key: key.trim() }, (x) => `This key works. ${count(x.properties_found, 'house')} found.`);
              if (!r.error) setFound(r.properties || []);
            }}>{busy === 'test' ? 'One moment…' : 'Test first'}</button>
            </div>
          </form>
        </Group>
      }

      {works && isAdmin &&
      <Group title="If bookings look wrong">
          <Row title="Load all bookings again" lines={['Replaces the bookings in the app with the ones in Smoobu, from two years ago to six months ahead.']}>
            {tell('reset')}
            {sure === 'reset' ?
          <Confirm title="Load all bookings again?" text="This can take a few minutes. If Smoobu does not answer, nothing changes." action="Load again" busy={busy === 'reset'}
          onYes={() => act('reset', '/api/analytics/reset-and-resync', 'POST', undefined, (r) => `Done. ${count(r.bookings, 'booking')} and ${count(r.properties, 'house')} loaded.`)} onNo={() => setSure('')} /> :
          <button type="button" disabled={!!busy} onClick={() => { setSaid({ at: '' }); setSure('reset'); }} className={BTN}>Load again</button>}
          </Row>
        </Group>
      }
    </div>);

}
