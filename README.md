# My Rental Tool

A web app for managing short-term rental properties, built for hosts who use **Smoobu** to manage bookings across platforms like Airbnb, Booking.com, and Vrbo.

## What It Does

My Rental Tool brings together everything you need to run your rental business in one place:

- **Bookings Dashboard** — See all your bookings across properties in a calendar view, synced automatically from Smoobu
- **Revenue Analytics** — Track gross and net revenue per property, per platform, with commission, bank charges, and VAT broken down
- **Cleaner Management** — Assign cleaners to properties, manage availability schedules, and auto-assign cleaning jobs based on checkouts
- **Cleaner Portal** — Cleaners get their own PIN-based login to see their upcoming jobs
- **Pricing** — Rate plans and strategies you preview before they reach Smoobu, plus optional automatic pricing against the market, chosen per property
- **Guest Messaging** — Read and answer guest conversations, with drafted replies and summaries; balance reminders for deposit bookings
- **Maintenance Tracking** — Log and track maintenance issues per property
- **Inventory Management** — Track supplies and consumables across properties
- **Multi-User Access** — Role-based access (admin, property manager, cleaner) so each user only sees what's relevant to them

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | React 18, TypeScript, Vite, Tailwind CSS |
| Backend | Node.js, Express 5 |
| Database | PostgreSQL |
| Hosting | Railway (auto-deploys on merge) |
| Booking Data | Smoobu API + webhooks |
| Messaging | WhatsApp Business API |
| Charts | Recharts |

## Quick Start

```bash
# Clone the repo
git clone https://github.com/seberslinux/my-rental-tool.git
cd my-rental-tool

# Install everything
npm run setup

# Start the app (runs frontend + backend together)
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) in your browser.

> You'll need access to the Railway project for database connectivity. See the [Contributing Guide](CONTRIBUTING.md) for full setup instructions.

## Automated Features

The app runs scheduled tasks in the background:

| Time (SAST) | Task |
|---|---|
| 05:00 | Auto-assign cleaners for upcoming checkouts |
| 06:00 | Channel health check: are the listings still priced and on sale (only red findings are sent) |
| 06:00 Mondays | Refresh the listings' reviews |
| 07:15 | Snapshot competitor listings (each one weekly) |
| 07:30 | Re-measure competitor cleaning fees (each one weekly) |
| 08:00 | Advance notice of cleaning jobs, 1 and 7 days ahead |
| 08:00, 15:00, 22:00 | Check competitors on Airbnb for new bookings |
| 09:00 | Chase cleaning requests nobody has answered |
| 09:00 | Balance reminders to guests who booked with a deposit |
| 09:30 Mondays | Last week's competitor sales, one summary per property |
| 10:30 | Automatic pricing, only for properties with a mode chosen |
| Every 15 min | Cleaning job reminders (1 hour before start) |

The schedules live in `src/cron/jobs.js` and are written in UTC (SAST − 2).

The older pricing engine and the scheduled check-in and checkout messages
do not run; `src/cron/jobs.js` records why. Guests get those messages from
Smoobu's own templates.

## Comparing prices

Every price the app and its MCP tools compare is `comparable_gross_nightly`:
what a guest pays on Airbnb per night, cleaning included and spread over the
stay (2 nights unless stated), excluding Airbnb's guest service fee.

```
comparable_gross_nightly = base_nightly × (1 + channel_markup) + cleaning_fee / stay_nights
```

Each night's marked-up rate is rounded up to the rand, as Airbnb does. For our
own bookings it is Smoobu's gross ÷ nights. Prices come with labelled fields:
`base_nightly`, `channel_nightly`, `cleaning_per_night`,
`comparable_gross_nightly`, `stay_nights` and `basis` (what the number is).
Only compare `comparable_gross_nightly` with `comparable_gross_nightly`.
The one place this is worked out is `src/pricing/comparable.js`, which also
records what Airbnb quotes and Smoobu gross actually contain (VAT included).

## API Endpoints

All endpoints under `/api` require authentication. Public endpoints:

- `POST /webhook` — Smoobu webhook for real-time booking updates
- `GET /ical/:id` — iCal feed per property

Key authenticated endpoints:

| Endpoint | Description |
|---|---|
| `POST /api/sync/properties` | Sync properties from Smoobu |
| `POST /api/sync/bookings` | Sync bookings + auto-assign cleaners |
| `GET /api/bookings` | List bookings (filtered by user access) |
| `GET /api/dashboard/stats` | Dashboard stats (occupancy, gaps, upcoming jobs) |
| `GET/PUT /api/properties/:id` | Property settings and commission config |
| `GET/POST /api/cleaners` | Cleaner management |
| `GET /api/analytics/*` | Revenue and financial analytics |
| `POST /api/pricing/run` | Manually trigger the pricing engine |

## Contributing

We welcome contributions! Whether you're fixing a bug, adding a feature, or improving documentation, check out our **[Contributing Guide](CONTRIBUTING.md)** for everything you need to get started — including step-by-step setup instructions, coding style, Git workflow, and how to submit a pull request.

The contributing guide is written to be accessible to everyone, even if you're new to coding.

## License

ISC
