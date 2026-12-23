import React, { useState } from 'react';
import { useLoad } from '../data/direct';
import { Icon } from './Icon';
import { Group } from './MenuList';
import { BTN, BTN_MAIN, Confirm, Field, INPUT, NOTE, PAGE, Row, Said, send } from './PricingParts';

/** Users: who can sign in, what they may do, and in which houses. */

type Role = 'admin' | 'property_manager' | 'cleaner';
interface User { id: number; email: string; name: string; role: Role; avatar_url: string | null; active: number | boolean; created_at: string; property_ids: number[] }
interface House { id: number; name: string }
interface Form { name: string; email: string; role: Role; password: string; property_ids: number[] }

const ROLES: Record<Role, { name: string; text: string }> = {
  admin: { name: 'Admin', text: 'Sees and changes everything, in every house.' },
  property_manager: { name: 'Manager', text: 'Works only with the houses you tick here.' },
  cleaner: { name: 'Cleaner', text: 'Sees only the cleaner’s app.' },
};
const EMPTY: Form = { name: '', email: '', role: 'property_manager', password: '', property_ids: [] };
const joined = (at: string) => {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? '' : `Since ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`;
};

export function UsersPage({ isAdmin, houses }: { isAdmin: boolean; houses: House[] }) {
  const users = useLoad<User[]>(isAdmin ? '/api/users' : null);
  const me = useLoad<{ id: number }>('/api/auth/me');
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const show = (id: number | 'new' | null) => { setOpen(id); setError(''); setDone(''); };
  const act = async (said: string, url: string, method: string, body?: unknown) => {
    setBusy(true); setError(''); setDone('');
    const r = await send(url, method, body);
    if (r.error) { setBusy(false); setError(r.error); return; }
    await users.load();
    setBusy(false); setOpen(null); setDone(said);
  };

  if (!isAdmin) return <div className={PAGE}><p className={NOTE}>Only an admin can see and change who has access.</p></div>;
  if (users.failed) {
    return (
      <div className={`${PAGE} flex items-center gap-3`}>
        <p className={`${NOTE} flex-1`}>Could not read the users just now.</p>
        <button type="button" onClick={users.load} className={BTN}>Try again</button>
      </div>);

  }
  if (!users.data || !me.data) return <div className={PAGE}><p role="status" className={NOTE}>Reading the users…</p></div>;

  const where = (u: User) => {
    if (u.role !== 'property_manager') return '';
    const names = houses.filter((h) => u.property_ids.includes(h.id)).map((h) => h.name);
    return names.length ? `: ${names.join(', ')}` : ', no houses yet';
  };
  const row = (u: User) => {
    const mine = u.id === me.data!.id;
    const on = !!u.active;
    return (
      <Row key={u.id} title={mine ? `${u.name} (you)` : u.name} icon={<Face user={u} />}
      expanded={open === u.id} onClick={() => show(open === u.id ? null : u.id)}
      lines={[u.email, `${ROLES[u.role]?.name || u.role}${where(u)}`, open === u.id && joined(u.created_at)]}>
        {open === u.id && (on ?
        <UserForm key={u.id} start={{ ...EMPTY, name: u.name, email: u.email, role: u.role, property_ids: u.property_ids }}
        houses={houses} mine={mine} busy={busy} error={error} onCancel={() => show(null)}
        onSave={(f) => act('Saved.', `/api/users/${u.id}`, 'PUT', {
          name: f.name.trim(), role: f.role,
          property_ids: f.role === 'property_manager' ? f.property_ids : undefined,
          password: f.password || undefined })}
        onRemove={() => act(`${u.name} can no longer sign in.`, `/api/users/${u.id}`, 'DELETE')} /> :
        <>
            <Said error={error} />
            <button type="button" disabled={busy} onClick={() => act(`${u.name} can sign in again.`, `/api/users/${u.id}`, 'PUT', { active: 1 })} className={BTN}>
              {busy ? 'One moment…' : 'Let back in'}
            </button>
          </>)}
      </Row>);

  };
  const active = users.data.filter((u) => u.active);
  const gone = users.data.filter((u) => !u.active);
  return (
    <div className={PAGE}>
      <Said done={done} />
      <Group title="Can sign in" right={String(active.length)} note="Cleaners who use a PIN are not listed here. You find them under Cleaners.">
        {active.map(row)}
      </Group>
      {open === 'new' ?
      <Group title="Add somebody">
          <div className="p-4">
            <UserForm start={EMPTY} houses={houses} isNew busy={busy} error={error} onCancel={() => show(null)}
          onSave={(f) => act(`${f.name.trim()} can sign in now.`, '/api/users', 'POST', {
            name: f.name.trim(), email: f.email.trim(), role: f.role, password: f.password,
            property_ids: f.role === 'property_manager' ? f.property_ids : undefined })} />
          </div>
        </Group> :
      <button type="button" onClick={() => show('new')} className={`${BTN_MAIN} mb-[22px]`}>Add somebody</button>}
      {gone.length > 0 && <Group title="No longer have access">{gone.map(row)}</Group>}
    </div>);

}

function Face({ user }: { user: User }) {
  const [broken, setBroken] = useState(false);
  if (user.avatar_url && !broken) return <img src={user.avatar_url} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="w-8 h-8 rounded-full shrink-0" />;
  return <span aria-hidden="true" className="w-8 h-8 rounded-full bg-[#F0F0F0] text-[#5A5A5A] text-[14px] font-semibold flex items-center justify-center shrink-0">{(user.name || '?').charAt(0).toUpperCase()}</span>;
}

function UserForm({ start, houses, isNew = false, mine = false, busy, error, onSave, onCancel, onRemove }: {
  start: Form; houses: House[]; isNew?: boolean; mine?: boolean; busy: boolean; error: string;
  onSave: (f: Form) => void; onCancel: () => void; onRemove?: () => void;
}) {
  const [f, setF] = useState(start);
  const [sure, setSure] = useState(false);
  const set = (part: Partial<Form>) => setF((was) => ({ ...was, ...part }));
  const ready = f.name.trim() && (!isNew || (f.email.trim() && f.password));
  if (sure && onRemove) {
    return (
      <>
        <Said error={error} />
        <Confirm title={`Stop ${start.name} from signing in?`} text="It takes effect straight away. You can let them back in later." action="Remove access" busy={busy} onYes={onRemove} onNo={() => setSure(false)} />
      </>);

  }
  return (
    <form className="flex flex-col gap-3.5" onSubmit={(e) => { e.preventDefault(); if (ready && !busy) onSave(f); }}>
      <Said error={error} />
      <Field label="Name"><input value={f.name} autoComplete="off" onChange={(e) => set({ name: e.target.value })} className={INPUT} /></Field>
      {isNew && <Field label="Email"><input type="email" value={f.email} autoComplete="off" onChange={(e) => set({ email: e.target.value })} className={INPUT} /></Field>}
      <div>
        <Field label={isNew ? 'Password' : 'New password'}><input type="password" value={f.password} autoComplete="new-password" onChange={(e) => set({ password: e.target.value })} className={INPUT} /></Field>
        {!isNew && <p className={`${NOTE} mt-1`}>Leave this empty to keep the password as it is.</p>}
      </div>
      {!mine &&
      <div>
          <Field label="What they may do">
            <select value={f.role} onChange={(e) => set({ role: e.target.value as Role })} className={INPUT}>
              {(Object.keys(ROLES) as Role[]).filter((r) => !isNew || r !== 'cleaner').map((r) => <option key={r} value={r}>{ROLES[r].name}</option>)}
            </select>
          </Field>
          <p className={`${NOTE} mt-1`}>{ROLES[f.role]?.text}</p>
        </div>
      }
      {f.role === 'property_manager' &&
      <fieldset>
          <legend className="text-[13px] leading-[17px] text-[#666666] mb-1">Houses</legend>
          {houses.map((h) =>
        <label key={h.id} className="flex items-center gap-3 min-h-[44px] text-[15px] text-[#222222]">
              <input type="checkbox" checked={f.property_ids.includes(h.id)} className="w-5 h-5 accent-[#222222]"
          onChange={(e) => set({ property_ids: e.target.checked ? [...f.property_ids, h.id] : f.property_ids.filter((id) => id !== h.id) })} />
              {h.name}
            </label>
        )}
          {houses.length === 0 && <p className={NOTE}>No houses in the app yet.</p>}
        </fieldset>
      }
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy || !ready} className={BTN_MAIN}>{busy ? 'One moment…' : isNew ? 'Add' : 'Save'}</button>
        <button type="button" disabled={busy} onClick={onCancel} className={BTN}>Cancel</button>
        {onRemove && !mine && <button type="button" disabled={busy} onClick={() => setSure(true)} className={BTN}>Remove access</button>}
      </div>
    </form>);

}
