import React, { useState, useEffect, useCallback, useRef } from 'react';
import { CalendarPage, View as CalendarView } from './components/CalendarPage';
import { PARENT, SECTIONS, TabBar } from './components/TabBar';
import { TopNav } from './components/TopNav';
import { BlockSheet } from './components/BlockSheet';
import { StayPage } from './components/StayPage';
import { AppHeader } from './components/AppHeader';
import { DashboardPage } from './components/DashboardPage';
import { BusinessPage } from './components/BusinessPage';
import { SettingsPage } from './components/SettingsPage';
import { AnalyticsPage } from './components/AnalyticsPage';
import { PeriodChoice } from './components/PeriodChoice';
import { ReviewsPage } from './components/ReviewsPage';
import { LoginPage } from './components/LoginPage';
import { InvitePage } from './components/InvitePage';
import { CleanerDashboard } from './components/CleanerDashboard';
import { NotificationGate } from './components/NotificationGate';
import { PeersPage, PeersSection } from './components/PeersPage';
import { NotificationsPanel } from './components/NotificationsPanel';
import { CleanerPage } from './components/CleanerPage';
import { CleanersPage } from './components/CleanersPage';
import { PropertiesPage } from './components/PropertiesPage';
import { UsersPage } from './components/UsersPage';
import { TodoPage } from './components/TodoPage';
import { PricingSection, RatesPage } from './components/RatesPage';
import { DirectBookingPage } from './components/DirectBookingPage';
import { DirectNew } from './components/DirectNew';
import { DirectSetup } from './components/DirectSetup';
import { MoneyPage } from './components/MoneyPage';
import { MoneyCosts } from './components/MoneyCosts';
import { BookingsFilter, BookingsView } from './components/BookingsPage';
import { WebsitePage } from './components/WebsitePage';
import { MessagesPage } from './components/MessagesPage';

/**
 * Which screen a URL means.
 *
 * There is no router here — the visible screen is `activeTab`, which is
 * state, and nothing ever read the address bar. So every notification
 * link landed in the same place: the app booted at Home whatever the
 * link said, and when the app was already open the service worker's
 * navigate() went to the URL it was already on and did nothing visible.
 * That is what "the link does not work" was.
 *
 * The map is also read backwards, to keep the address bar matching the
 * tab. Without that the URL stays wherever the last notification put it,
 * and the next one pointing at the same screen is a no-op again.
 */
const TAB_PATHS: Record<string, string> = {
  home: '/',
  calendar: '/calendar',
  messages: '/messages',
  cleaners: '/cleaners',
  // After its parent, so the address opens the list.
  cleaner: '/cleaners',
  analytics: '/analytics',
  reviews: '/reviews',
  properties: '/properties',
  users: '/users',
  smoobu: '/smoobu',
  todo: '/todo',
  rates: '/rates',
  'rates-limits': '/rates/limits',
  'rates-nights': '/rates/nights',
  'rates-rules': '/rates/rules',
  'rates-fees': '/rates/fees',
  peers: '/peers',
  'peers-prices': '/peers/prices',
  'peers-sales': '/peers/sales',
  'peers-add': '/peers/add',
  direct: '/direct',
  'direct-new': '/direct/new',
  'direct-setup': '/direct/setup',
  business: '/business',
  money: '/money',
  'money-costs': '/money/costs',
  website: '/website',
  settings: '/settings',
};

/**
 * Anything unrecognised means Home.
 *
 * Links written before this existed point at screens that were never
 * tabs — /activity is the main one. They meant "open the app", and Home
 * is what opening the app is.
 */
const tabForPath = (pathname: string) => {
  // "More" became Settings and Business.
  if (pathname === '/more') return 'settings';
  const hit = Object.keys(TAB_PATHS).find((tab) => TAB_PATHS[tab] === pathname);
  return hit || 'home';
};

/**
 * A link to one booking.
 *
 * `/booking/12345`, where the number is Smoobu's id — the one every
 * other table keys on, and the only id the webhook has at the moment it
 * sends the notification. The local row id is not stable: the sync
 * deletes and re-inserts.
 *
 * The point of a notification over a message is that it lands you where
 * you can act on it. "New booking — Hill Top Lodge" used to link to
 * `/`, so it opened the app at Home and left you to go and find the
 * thing it had just told you about.
 */
/**
 * A link to one guest conversation — where a "sent a message" push lands.
 * The number is the Smoobu booking id the conversation hangs off.
 */
const messageIdForPath = (pathname: string): number | null => {
  const m = pathname.match(/^\/messages\/(\d+)$/);
  return m ? Number(m[1]) : null;
};

const bookingIdForPath = (pathname: string): number | null => {
  const m = pathname.match(/^\/booking\/(\d+)$/);
  return m ? Number(m[1]) : null;
};
import { SmoobuConnectionPage } from './components/SmoobuConnectionPage';
import { CleaningDaySheet } from './components/CleaningDaySheet';
import { properties, bookings, Booking, loadCalendarData, cleaningDays, loadCleaningDays, dateKey } from './data/properties';
import { loadDashboardData, setPropertyFilter, setOnDataChanged, lastSyncedAt } from './data/dashboard';
import { setUnauthorizedHandler } from './data/session';
import { AddToHomeScreen } from './components/AddToHomeScreen';
import { relativeTime } from './data/time';
import { Period, year } from './data/analytics';
// A device re-asserts its push subscription on every load — see that
// module for the silence this ends.
import { resyncPush } from './data/push';

// Tabs that scope their content to a single property. The Calendar has its
// own property picker in CalendarHeader; More has nothing to scope.
const SHOWS_PROPERTY_FILTER = new Set(['home', 'calendar', 'analytics', 'reviews', 'messages', 'business', 'money', 'money-costs', 'todo']);

/**
 * The window the cleaning picture is loaded over.
 *
 * A week back and four months on: the grid's range, not the booking
 * window's. Shared rather than written out twice, because a reload over
 * a different range than the first load would silently drop days off
 * the calendar.
 */
function cleaningRange(): [string, string] {
  const from = new Date();
  from.setDate(from.getDate() - 7);
  const to = new Date();
  to.setDate(to.getDate() + 120);
  return [dateKey(from), dateKey(to)];
}

export function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [unread, setUnread] = useState(0);
  // School-term bands: off until asked for.

  /**
   * One answer to an expired session, registered once.
   *
   * Panels used to each shrug at a 401 and keep their empty starting
   * state, so signing out somewhere else left a home screen cheerfully
   * reporting nothing to do and no bookings.
   */
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setIsLoggedIn(false);
      setDataLoaded(false);
    });
    return () => setUnauthorizedHandler(null);
  }, []);
  const [period, setPeriod] = useState<Period>(() => year(new Date().getFullYear()));
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [syncFailed, setSyncFailed] = useState(false);
  // /invite/<token> — read once at mount, before anything else decides
  // what to render.
  const [inviteToken, setInviteToken] = useState<string | null>(() => {
    const m = window.location.pathname.match(/^\/invite\/(.+)$/);
    return m ? decodeURIComponent(m[1]) : null;
  });
  const [userRole, setUserRole] = useState<string>('');
  // Nights picked on the calendar, for a payment link.
  // The house whose monthly costs are being changed from its own page.
  const [costsFor, setCostsFor] = useState(0);
  const [linkFor, setLinkFor] = useState<{ propertyId: number; from: string; to: string } | null>(null);
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  // Set when the day sheet was opened from a bar, which already says
  // which property it is about.
  const [pickedFor, setPickedFor] = useState<{propertyId: number;reason: 'checkout' | 'checkin' | 'other';} | null>(null);
  const [, setCleaningVersion] = useState(0);
  const [authChecked, setAuthChecked] = useState(false);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [activeTab, setActiveTab] = useState(() =>
  messageIdForPath(window.location.pathname) ? 'stay' : tabForPath(window.location.pathname));
  /**
   * The guest whose page is open, and the page it was opened from, which
   * is where back goes and how far down it was.
   */
  const [stay, setStay] = useState<{ id: number; from: string; reply?: boolean; top?: number } | null>(() => {
    const id = messageIdForPath(window.location.pathname);
    return id ? { id, from: 'messages', reply: true } : null;
  });
  const [stayName, setStayName] = useState('');
  /** The cleaner whose page is open; 0 is a new one. */
  const [cleaner, setCleaner] = useState({ id: 0, name: '' });
  const [messagesUnread, setMessagesUnread] = useState(0);
  /**
   * A booking the URL asked for, until the data arrives to resolve it.
   *
   * The bookings are fetched after boot, so a link cannot be acted on
   * at the moment it is read — it is held here and spent once there is
   * something to look it up in.
   */
  const [pendingBookingId, setPendingBookingId] = useState<number | null>(
    () => bookingIdForPath(window.location.pathname)
  );
  // Calendar state (existing)
  const [propertyId, setPropertyId] = useState<number>(0);
  const [calendarView, setCalendarView] = useState<CalendarView>('days');
  const [bookingsView, setBookingsView] = useState<BookingsView>('upcoming');
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null);
  // Property filter lives in the top nav and applies across pages, so
  // switching tabs keeps the selection.
  const [globalPropertyFilter, setGlobalPropertyFilter] = useState<number>(0);
  // Which property the Rates page opens on, when arrived at from a
  // property row rather than from the menu.
  const [ratesProperty, setRatesProperty] = useState<number>(0);
  const [dashboardVersion, setDashboardVersion] = useState(0);

  // Tick every 60s so the "Synced X ago" label stays fresh between data loads
  const [, setClockTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setClockTick((t) => t + 1), 60000);
    return () => clearInterval(id);
  }, []);

  // Subscribe to dashboard data changes for re-renders
  useEffect(() => {
    setOnDataChanged(() => setDashboardVersion((v) => v + 1));
  }, []);

  // Check auth on mount
  useEffect(() => {
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then((res) => {
        if (res.ok) {
          setIsLoggedIn(true);
          return res.json();
        }
      })
      .then((data) => {
        if (data?.role) setUserRole(data.role);
      })
      .catch(() => {})
      .finally(() => setAuthChecked(true));
  }, []);

  /**
   * Sync with Smoobu on opening the app, if the last full sync is stale.
   *
   * "Synced 4h ago" meant the last time somebody pressed the button —
   * opening the app never synced, so the label aged all day. Ten minutes
   * is the threshold: often enough that what you open is current, rare
   * enough that switching back and forth does not hammer Smoobu. Admin
   * only, because the sync endpoint is.
   */
  const [autoSynced, setAutoSynced] = useState(false);
  const [syncing, setSyncing] = useState(false);
  useEffect(() => {
    if (!dataLoaded || autoSynced || userRole !== 'admin') return;
    setAutoSynced(true);
    const age = syncedAt ? Date.now() - new Date(syncedAt).getTime() : Infinity;
    if (age < 10 * 60 * 1000) return;
    setSyncing(true);
    fetch('/api/sync/bookings', { method: 'POST', credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) { setSyncFailed(true); return; }
        setSyncFailed(false);
        await loadData();
        setDashboardVersion((v) => v + 1);
      })
      .catch(() => setSyncFailed(true))
      .finally(() => setSyncing(false));
  }, [dataLoaded, autoSynced, userRole, syncedAt]);

  // Load API data once authenticated
  const loadData = useCallback(async () => {
    await Promise.all([loadCalendarData(), loadDashboardData()]);
    /**
     * Default to the first property, and only while there is no choice.
     *
     * `propertyId` was read from the closure, and this callback has an
     * empty dependency list, so it was captured as 0 at mount and never
     * changed. The guard was therefore always true and every later call
     * reset the calendar to the first property — which this runs twice
     * on sign-in alone, because the effect that calls it depends on
     * both isLoggedIn and userRole and those arrive one after the
     * other. Pressing Refresh did it too.
     *
     * Read through the setter, which sees the current value rather than
     * the one from mount.
     */
    if (properties.length > 0) {
      setPropertyId((current) => current === 0 ? properties[0].id : current);
    }
    setDataLoaded(true);
    setSyncedAt(lastSyncedAt);
  }, []);

  // The unread count on the bell. Polled rather than pushed — a manager
  // has the app open for minutes at a time, and a minute of staleness on
  // a badge costs nothing next to a socket to maintain.
  useEffect(() => {
    if (!isLoggedIn || userRole === 'cleaner') return;
    let alive = true;
    const read = () => {
      fetch('/api/notifications', { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (alive && d) setUnread(d.unread || 0); })
        .catch(() => {});
      /**
       * The Home tab's badge, for every property, on the same minute.
       *
       * It was set only by the Home page itself, so it froze at whatever
       * Home last saw: assign a cleaner from the calendar and the badge
       * still counted that checkout as needing you until Home was opened
       * again. And once Home could be narrowed to one property, a badge
       * fed from Home would have shrunk to that property's count.
       */
      // Guests waiting for an answer. The server asks Smoobu now and then,
      // not every minute.
      fetch('/api/messages/unread', { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (alive && d) setMessagesUnread(d.waiting ?? d.unread ?? 0); })
        .catch(() => {});
    };
    read();
    const t = setInterval(read, 60000);
    return () => { alive = false; clearInterval(t); };
  }, [isLoggedIn, userRole, showNotifications]);

  useEffect(() => {
    // Not for cleaners: every one of these calls is a manager endpoint
    // the server now refuses them, so firing it would only fill their
    // console with 403s and slow their first paint.
    if (isLoggedIn && userRole !== 'cleaner') {
      loadData();
    }
  }, [isLoggedIn, userRole, loadData]);

  /**
   * Tell the server what this device's subscription actually is.
   *
   * For everybody signed in, cleaners included — a cleaner who stops
   * being told about their shifts is the worst version of this.
   *
   * The server's copy can drift out of step with the browser's, and
   * when it does the push service still accepts every message while the
   * handset silently drops it: `sent: 1`, "ready" on the settings
   * screen, and nothing arriving for weeks. Re-asserting it on load is
   * what makes those agree again.
   */
  useEffect(() => {
    if (!isLoggedIn) return;
    resyncPush();
  }, [isLoggedIn]);

  // The cleaning picture — who is free and which checkouts are short.
  //
  // Loaded separately from the rest because it is the only part that
  // changes when a cleaner touches their own calendar, and because the
  // range is the grid's range rather than the booking window's.
  useEffect(() => {
    if (!isLoggedIn || userRole === 'cleaner') return;
    loadCleaningDays(...cleaningRange()).then(() => setCleaningVersion((v) => v + 1));
  }, [isLoggedIn, userRole, dashboardVersion]);

  /**
   * Keep the address bar on the screen you are looking at.
   *
   * replaceState rather than pushState: this is here so a notification
   * pointing at a different screen is a real navigation, not so the back
   * button walks your tab history. An entry per tap would only trap
   * somebody who pressed back expecting to leave.
   *
   * The invite URL carries a token and is not a tab, so it is left alone.
   */
  useEffect(() => {
    if (inviteToken) return;
    // A /booking/123 link is not a tab, and rewriting it to the tab path
    // before the data has arrived would throw the link away unread.
    if (pendingBookingId !== null) return;
    const path = activeTab === 'stay' && stay ? `/messages/${stay.id}` : TAB_PATHS[activeTab] || '/';
    if (window.location.pathname !== path) {
      window.history.replaceState(null, '', path);
    }
  }, [activeTab, stay, inviteToken, pendingBookingId]);

  /**
   * Spend the link once there is data to spend it on.
   *
   * Opens the booking's own sheet over the calendar at its property,
   * which is the screen somebody who tapped "New booking" wants: the
   * stay, and the days around it.
   *
   * A booking that cannot be found — cancelled, or belonging to a
   * property this account cannot see — clears the link and leaves the
   * app where it is rather than holding a sheet open over nothing.
   */
  useEffect(() => {
    if (pendingBookingId === null || !dataLoaded) return;
    const hit = bookings.find((b) => b.smoobuId === pendingBookingId);
    if (hit) {
      setPropertyId(hit.propId);
      setActiveTab('calendar');
      openStay(hit.smoobuId, { from: 'calendar' });
    }
    setPendingBookingId(null);
  }, [pendingBookingId, dataLoaded]);

  /**
   * A page opened from another starts at its top, or at the part it was
   * opened for. That part may still be loading, so it is looked for a while.
   */
  const mainRef = useRef<HTMLElement>(null);
  const anchor = useRef('');
  useEffect(() => {
    if (!PARENT[activeTab] && activeTab !== 'business') return;
    mainRef.current?.scrollTo(0, 0);
    const id = anchor.current;
    anchor.current = '';
    if (!id) return;
    let tries = 0;
    const t = setInterval(() => {
      const el = document.getElementById(id);
      if (el) el.scrollIntoView();
      if (el || ++tries > 50) clearInterval(t);
    }, 100);
    return () => clearInterval(t);
  }, [activeTab]);
  const openStay = (id: number, { reply = false, from = activeTab } = {}) => {
    // Dates that are only blocked have no guest, so no page: a small sheet.
    const hit = bookings.find((b) => b.smoobuId === id);
    if (hit?.type === 'blocked') return setSelectedBooking(hit);
    setStayName('');
    setStay({ id, from, reply, top: mainRef.current?.scrollTop || 0 });
    setActiveTab('stay');
  };
  // Back to where the list was. It may still be loading, so it is tried a while.
  const closeStay = () => {
    const { from = 'messages', top = 0 } = stay || {};
    setActiveTab(from);
    let tries = 0;
    const t = setInterval(() => {
      const el = mainRef.current;
      if (el) el.scrollTop = top;
      if (!el || Math.abs(el.scrollTop - top) < 2 || ++tries > 30) clearInterval(t);
    }, 50);
  };
  const goTo = (tab: string, part = '') => { anchor.current = part; setActiveTab(tab); };

  // Those dates are for the visit they were picked for, not the next one.
  useEffect(() => { if (activeTab !== 'direct-new') setLinkFor(null); }, [activeTab]);
  useEffect(() => { if (activeTab !== 'money-costs') setCostsFor(0); }, [activeTab]);

  const getPageTitle = () => {
    switch (activeTab) {
      case 'calendar':
        return 'Calendar';
      case 'home':
        return 'Home';
      case 'cleaners':
        return 'Cleaners';
      case 'cleaner':
        return cleaner.name || 'New cleaner';
      case 'analytics':
        return 'Analytics';
      case 'reviews':
        return 'Reviews';
      case 'properties':
        return 'Properties';
      case 'users':
        return 'Users';
      case 'smoobu':
        return 'Smoobu connection';
      case 'todo':
        return 'To do';
      case 'rates':
        return 'Pricing';
      case 'peers':
        return 'Pricing';
      case 'rates-limits':
        return 'Pricing limits';
      case 'rates-nights':
        return 'Night by night';
      case 'rates-rules':
        return 'Price rules';
      case 'rates-fees':
        return 'Fees and prices';
      case 'peers-prices':
        return 'Prices compared';
      case 'peers-sales':
        return 'What they sold';
      case 'peers-add':
        return 'What to add';
      case 'direct':
        return 'Direct bookings';
      case 'direct-new':
        return 'New payment link';
      case 'direct-setup':
        return 'Direct setup';
      case 'money':
        return 'Money';
      case 'money-costs':
        return 'Costs';
      case 'website':
        return 'Website';
      case 'messages':
        return 'Messages';
      case 'stay':
        return stayName || 'Guest';
      case 'business':
        return 'Business';
      case 'settings':
        return 'Settings';
      default:
        return '';
    }
  };

  /**
   * When the last full sync finished, held in state.
   *
   * It used to be read straight off the module variable at render time.
   * Nothing re-rendered after a sync — loadData() ends with
   * setDataLoaded(true), and it was already true, so React had no reason
   * to run again — and the header kept the timestamp it drew on load.
   * Pressing Sync appeared to do nothing at all.
   */
  const syncedLabel = syncing ?
  'Updating…' :
  syncFailed ?
  'The last update failed. Tap to try again.' :
  syncedAt ? `Updated ${relativeTime(syncedAt)}` : 'Not updated yet';

  // A failed update has to be told apart from one that worked: Settings
  // says so, and the button to it carries a dot.
  const reloadCleaning = async () => {
    await loadCleaningDays(...cleaningRange());
    setCleaningVersion((v) => v + 1);
  };
  // The cleaning sheet lives on the calendar, so go there.
  const askCleaner = (date: string, pid: number, reason: 'checkout' | 'checkin' | 'other') => {
    setPickedFor({ propertyId: pid, reason });
    setPickedDay(date);
    setPropertyId(pid);
    setActiveTab('calendar');
  };
  const syncNow = async () => {
    setSyncFailed(false);
    const res = await fetch('/api/sync/bookings', { method: 'POST', credentials: 'same-origin' }).catch(() => null);
    if (!res || !res.ok) return setSyncFailed(true);
    await loadData();
  };
  const headerButtons = {
    hasNotifications: unread > 0,
    onOpenNotifications: () => setShowNotifications(true),
    onOpenSettings: () => setActiveTab('settings'),
    syncFailed,
  };
  // Prices are per house, so these pages always show one: the one picked
  // there, else the one picked at the top of the app, else the first.
  const pricing = activeTab.startsWith('rates') || activeTab.startsWith('peers');
  const pricingHouse = properties.find((p) => p.id === ratesProperty) || properties.find((p) => p.id === globalPropertyFilter) || properties[0];
  const propertyChoice = pricing ? (pricingHouse && {
    properties: properties.map((p) => ({ id: p.id, name: p.name })),
    selected: pricingHouse.id, one: true,
    onChange: setRatesProperty,
  }) : SHOWS_PROPERTY_FILTER.has(activeTab) ? {
    properties: properties.map((p) => ({ id: p.id, name: p.name })),
    selected: globalPropertyFilter,
    onChange: (id: number) => { setGlobalPropertyFilter(id); setPropertyFilter(id); setRatesProperty(0); },
  } : undefined;
  // Analytics picks the house and the time together, in one place.
  const thisYear = new Date().getFullYear();
  const booked = bookings.map((b) => b.checkIn.getFullYear());
  const periodChoice = activeTab === 'analytics' ?
  <PeriodChoice
    houses={properties} house={globalPropertyFilter} onHouse={(id) => propertyChoice?.onChange(id)}
    period={period} onPeriod={setPeriod}
    years={[thisYear + 1, ...Array.from({ length: 6 }, (_, i) => thisYear - i)].filter((y) => y === thisYear || booked.includes(y))} /> :
  undefined;
  const parent = PARENT[activeTab];
  // A guest's page belongs to the one it was opened from.
  const section = activeTab === 'stay' ? stay?.from || 'messages' : activeTab;
  const back = activeTab === 'stay' ? {
    label: SECTIONS.find((s) => s.id === section)?.label || 'Back', onClick: closeStay,
  } : parent ? {
    label: parent === 'settings' ? 'Settings' : parent === 'rates' ? 'Pricing' : parent === 'peers' ? 'Competitors' : parent === 'direct' ? 'Direct bookings' : parent === 'money' ? 'Money' : parent === 'cleaners' ? 'Cleaners' : SECTIONS.find((s) => s.id === parent)?.label || 'Back',
    onClick: () => setActiveTab(parent),
  } : undefined;

  /**
   * Show a spinner while checking auth or loading data.
   *
   * Not for cleaners, and the omission is the whole of it. `dataLoaded`
   * is set by loadData(), which is deliberately never called for a
   * cleaner because every call in it is a manager endpoint the server
   * refuses them. So the flag stayed false for the rest of the session
   * and this gate — sitting above the branch that hands them their own
   * app — spun forever. Signing in with a PIN worked, returned 200, and
   * then showed a spinner and nothing else.
   *
   * The condition is the same one the effect uses, stated the same way,
   * so the two cannot drift apart again.
   */
  if (!authChecked || (isLoggedIn && userRole !== 'cleaner' && !dataLoaded)) {
    return (
      <div className="min-h-screen bg-[#F7F7F7] flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-[#FF385C] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // An invitation has to render before the login gate — its whole purpose
  // is to admit somebody who cannot sign in yet. There is no router here,
  // so the path is read directly; redeeming it clears the URL.
  if (inviteToken && !isLoggedIn) {
    return (
      <InvitePage
        token={inviteToken}
        onDone={() => { setInviteToken(null); setIsLoggedIn(true); }} />);
  }

  if (!isLoggedIn) {
    return (
      <LoginPage
        onLogin={(role) => {
          if (role) setUserRole(role);
          setIsLoggedIn(true);
        }} />);

  }

  // A cleaner gets the cleaner's app, not the manager's.
  //
  // There was no branch here at all: a cleaner who signed in was handed
  // the full manager UI, and the API answered its requests — revenue,
  // guest names, other cleaners' rates. The server now refuses those, so
  // without this the same screen would render as a wall of failures.
  if (userRole === 'cleaner') {
    const signOut = async () => {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      window.location.href = '/';
    };
    // Push is how a cleaner hears about work, so it comes first.
    return (
      <NotificationGate onSignOut={signOut}>
        <CleanerDashboard onSignOut={signOut} />
      </NotificationGate>);
  }
  return (
    <div className="flex flex-col h-screen overflow-hidden bg-[#F7F7F7] font-sans text-[#222222] antialiased">
      <TopNav
        {...headerButtons}
        activeTab={section}
        onTabChange={setActiveTab}
        messagesBadge={messagesUnread}
        back={back}
        propertyFilter={activeTab === 'analytics' ? undefined : propertyChoice} />
      <AppHeader
        {...headerButtons}
        title={getPageTitle()}
        back={back}
        // The calendar needs the height, and has this behind its own button.
        propertyFilter={activeTab === 'calendar' || activeTab === 'analytics' ? undefined : propertyChoice}>
        {periodChoice}
        {activeTab === 'calendar' && calendarView === 'bookings' && <BookingsFilter view={bookingsView} onChange={setBookingsView} />}
      </AppHeader>

      <main ref={mainRef} className="flex-1 overflow-y-auto overflow-x-hidden pb-[64px] lg:pb-0">
        <div className="mx-auto w-full max-w-[1280px]">
        {activeTab === 'home' &&
        <DashboardPage
          key={dashboardVersion}
          onNavigate={setActiveTab}
          propertyId={globalPropertyFilter}
          onOpenRates={(id) => { setRatesProperty(id); setActiveTab('rates'); }}
          onOpenBooking={(id, reply) => openStay(id, { reply })}
          onGoToDay={(pid, date) => {
            // Straight to the day the item is about, with the sheet open.
            // "Assign" used to drop you on a tab and leave you to find it.
            setPropertyId(pid);
            setPickedFor(null);
            setPickedDay(date);
            setActiveTab('calendar');
          }} />
        }

        {activeTab === 'calendar' && dataLoaded &&
        <CalendarPage
          view={calendarView}
          onView={setCalendarView}
          bookingsView={bookingsView}
          onBookingsView={setBookingsView}
          properties={properties}
          bookings={bookings}
          propertyId={globalPropertyFilter}
          onPropertyChange={(id) => { setGlobalPropertyFilter(id); setPropertyFilter(id); setRatesProperty(0); }}
          cleaningDays={cleaningDays}
          onBookingClick={(b) => openStay(b.smoobuId)}
          onOpenBooking={(id) => openStay(id)}
          onDayClick={(iso, pid) => { setPropertyId(pid); setPickedFor(null); setPickedDay(iso); }}
          onChanged={async () => {
            await loadCalendarData();
            setCleaningVersion((v) => v + 1);
          }}
          onPaymentLink={(pid, from, to) => { setLinkFor({ propertyId: pid, from, to }); setActiveTab('direct-new'); }} />
        }

        {activeTab === 'cleaners' &&
        <CleanersPage onOpen={(id, name = '') => { setCleaner({ id, name }); setActiveTab('cleaner'); }} onChanged={reloadCleaning} />}
        {activeTab === 'cleaner' &&
        <CleanerPage
          key={cleaner.id} id={cleaner.id} houses={properties} onChanged={reloadCleaning}
          onSaved={(id, name) => setCleaner({ id, name })} onGone={() => setActiveTab('cleaners')} />
        }
        {activeTab === 'business' &&
        <BusinessPage
          propertyId={globalPropertyFilter}
          houses={properties}
          isAdmin={userRole === 'admin'}
          onNavigate={setActiveTab}
          onOpenReviews={() => setActiveTab('reviews')} />
        }
        {activeTab === 'analytics' &&
        <>
            <div className="hidden lg:block mx-auto max-w-[560px] px-4 pt-[22px]">{periodChoice}</div>
            <AnalyticsPage propertyId={globalPropertyFilter} period={period} houses={properties} />
          </>
        }
        {activeTab === 'reviews' && <ReviewsPage propertyId={globalPropertyFilter} houses={properties} />}
        {activeTab === 'properties' &&
        <PropertiesPage
          isAdmin={userRole === 'admin'}
          onOpenFees={(id) => { setRatesProperty(id); setActiveTab('rates-fees'); }}
          onEditCosts={(id) => { setCostsFor(id); goTo('money-costs', 'monthly-costs'); }}
          onChanged={loadCalendarData} />
        }
        {activeTab === 'users' && <UsersPage isAdmin={userRole === 'admin'} houses={properties.map((p) => ({ id: p.id, name: p.name }))} />}
        {activeTab === 'todo' && <TodoPage propertyId={globalPropertyFilter} houses={properties} />}
        {activeTab.startsWith('rates') && pricingHouse &&
        <RatesPage
          key={`${pricingHouse.id}:${activeTab}`}
          house={pricingHouse}
          section={activeTab as PricingSection}
          onNavigate={goTo}
          onChanged={async () => {
            await loadCalendarData();
            setCleaningVersion((v) => v + 1);
          }}
          onPaymentLink={(pid, from, to) => { setLinkFor({ propertyId: pid, from, to }); setActiveTab('direct-new'); }} />
        }
        {activeTab.startsWith('peers') && pricingHouse &&
        <PeersPage house={pricingHouse} section={activeTab as PeersSection} isAdmin={userRole === 'admin'} onNavigate={goTo} />
        }
        {activeTab === 'money' && <MoneyPage propertyId={globalPropertyFilter} onOpen={goTo} />}
        {activeTab === 'money-costs' && <MoneyCosts propertyId={globalPropertyFilter} houses={properties} isAdmin={userRole === 'admin'} monthlyFor={costsFor || undefined} />}
        {activeTab === 'website' && <WebsitePage />}
        {activeTab === 'direct' && <DirectBookingPage isAdmin={userRole === 'admin'} onOpen={goTo} />}
        {activeTab === 'direct-new' && <DirectNew houses={properties} start={linkFor || { propertyId: globalPropertyFilter }} />}
        {activeTab === 'direct-setup' && userRole === 'admin' && <DirectSetup />}
        {activeTab === 'messages' &&
        <MessagesPage
          onOpen={(id) => openStay(id, { reply: true })}
          onWaiting={setMessagesUnread}
          propertyId={globalPropertyFilter} />
        }
        {activeTab === 'stay' && stay && dataLoaded &&
        <StayPage
          key={stay.id} id={stay.id} toReply={stay.reply} onName={setStayName}
          booking={bookings.find((b) => b.smoobuId === stay.id)}
          onAnswered={() => setMessagesUnread((n) => Math.max(0, n - 1))}
          // A longer stay or a cancellation changes the calendar, Home and
          // the cleaning picture. Re-read them under the page.
          onChanged={async () => {
            await Promise.all([loadCalendarData(), loadCleaningDays(...cleaningRange())]);
            setCleaningVersion((v) => v + 1);
          }} />
        }
        {activeTab === 'smoobu' && <SmoobuConnectionPage isAdmin={userRole === 'admin'} onChanged={loadData} />}
        {activeTab === 'settings' &&
        <SettingsPage
          onNavigate={setActiveTab}
          syncedLabel={syncedLabel}
          onSync={syncNow}
          onLogout={() => { setIsLoggedIn(false); setDataLoaded(false); }} />
        }
        </div>
      </main>

      <TabBar activeTab={section} onTabChange={setActiveTab} messagesBadge={messagesUnread} />
      <AddToHomeScreen />

      {activeTab === 'calendar' && pickedDay &&
      <CleaningDaySheet
        date={pickedDay}
        day={cleaningDays[pickedDay]}
        propertyId={pickedFor ? pickedFor.propertyId : propertyId}
        propertyName={properties.find((p) => p.id === (pickedFor ? pickedFor.propertyId : propertyId))?.name || ''}
        lockProperty={!!pickedFor}
        initialReason={pickedFor ? pickedFor.reason : 'checkout'}
        onClose={() => { setPickedDay(null); setPickedFor(null); }}
        onAssigned={() => {
          setPickedDay(null);
          setPickedFor(null);
          setDashboardVersion((v) => v + 1);
        }}
        /**
         * A rate that changed, rather than a cleaner who was sent.
         *
         * Sending somebody is finished business, so that closes the sheet.
         * Changing a price is not: you set it, you want to see it, and you
         * may well set the next night too. So this reloads the rates and
         * leaves the sheet where it is.
         *
         * Bumping dashboardVersion was not enough on its own — that
         * re-renders the page but re-reads nothing, so the calendar went
         * on drawing the price it had loaded and the new one appeared
         * only after a sync.
         */
        onRatesChanged={async () => {
          await loadCalendarData();
          setCleaningVersion((v) => v + 1);
          setDashboardVersion((v) => v + 1);
        }}
        /**
         * Somebody's day changed. Same reasoning as a rate: you are
         * still looking at the day, so the sheet stays open and the
         * cleaning picture is re-read underneath it.
         */
        onAvailabilityChanged={async () => {
          await loadCleaningDays(...cleaningRange());
          setCleaningVersion((v) => v + 1);
        }} />
      }

      <BlockSheet
        booking={selectedBooking}
        onClose={() => setSelectedBooking(null)}
        onRequestCleaner={(date, pid) => { setSelectedBooking(null); askCleaner(date, pid, 'other'); }} />
    {showNotifications &&
      <NotificationsPanel
        onClose={() => setShowNotifications(false)}
        onRead={() => setUnread(0)}
        // The same map the address bar uses, so a link means the same
        // screen whether it arrives by push or is tapped in the panel.
        onOpenLink={(link) => {
          const id = messageIdForPath(link);
          const booking = bookingIdForPath(link);
          if (id) openStay(id, { reply: true });else
          if (booking) setPendingBookingId(booking);else
          setActiveTab(tabForPath(link));
        }} />
      }

    </div>);

}
