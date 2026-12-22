import React, { useState } from 'react';
import { Group, MenuRow } from './MenuList';
import { NotificationSetting } from './NotificationSetting';

/** Settings: the houses, the app and the account. */
export function SettingsPage({ onNavigate, onLogout, syncedLabel, onSync }: {
  onNavigate: (tab: string) => void;
  onLogout: () => void;
  syncedLabel: string;
  onSync: () => Promise<void>;
}) {
  const [alerts, setAlerts] = useState(false);
  const [busy, setBusy] = useState(false);
  const sync = async () => {
    setBusy(true);
    try { await onSync(); } finally { setBusy(false); }
  };
  const logout = async () => {
    await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    onLogout();
  };
  return (
    <div className="mx-auto max-w-[560px] px-4 pt-[22px] pb-5">
      <Group title="Your houses">
        <MenuRow icon="home" title="Properties" text="Listings, check-in details, checklists and fees" onClick={() => onNavigate('properties')} />
      </Group>
      <Group title="App">
        <MenuRow icon="bell" title="Alerts" expanded={alerts} onClick={() => setAlerts(!alerts)} />
        {alerts && <div className="p-4 bg-[#F7F7F7]"><NotificationSetting /></div>}
        <MenuRow icon="users" title="Users" onClick={() => onNavigate('users')} />
        <MenuRow icon="wifi" title="Smoobu connection" onClick={() => onNavigate('smoobu')} />
        <MenuRow icon="refresh" title="Update from Smoobu now" text={busy ? 'Updating…' : syncedLabel} busy={busy} onClick={sync} />
      </Group>
      <Group title="Account">
        <MenuRow icon="exit" tone="red" title="Sign out" onClick={logout} />
      </Group>
    </div>);

}
