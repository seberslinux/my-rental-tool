const { pool, getOne } = require('./database');

async function runMigrations() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS properties (
      id SERIAL PRIMARY KEY,
      smoobu_id INTEGER UNIQUE NOT NULL,
      name TEXT NOT NULL,
      address TEXT DEFAULT '',
      cleaning_hours_required REAL DEFAULT 2.5,
      base_price REAL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS cleaners (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS cleaner_properties (
      cleaner_id INTEGER NOT NULL,
      property_id INTEGER NOT NULL,
      PRIMARY KEY (cleaner_id, property_id),
      FOREIGN KEY (cleaner_id) REFERENCES cleaners(id) ON DELETE CASCADE,
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cleaner_availability (
      id SERIAL PRIMARY KEY,
      cleaner_id INTEGER NOT NULL,
      day_of_week INTEGER NOT NULL CHECK(day_of_week BETWEEN 0 AND 6),
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      FOREIGN KEY (cleaner_id) REFERENCES cleaners(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cleaner_availability_overrides (
      id SERIAL PRIMARY KEY,
      cleaner_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      available INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (cleaner_id) REFERENCES cleaners(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cleaning_jobs (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL,
      cleaner_id INTEGER,
      booking_id INTEGER,
      cleaning_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'confirmed', 'completed')),
      notified INTEGER NOT NULL DEFAULT 0,
      reminder_sent INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
      FOREIGN KEY (cleaner_id) REFERENCES cleaners(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS blocked_dates (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      reason TEXT DEFAULT '',
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id SERIAL PRIMARY KEY,
      smoobu_id INTEGER UNIQUE NOT NULL,
      property_id INTEGER NOT NULL,
      guest_name TEXT DEFAULT '',
      check_in TEXT NOT NULL,
      check_out TEXT NOT NULL,
      platform TEXT DEFAULT '',
      total_price REAL DEFAULT 0,
      status TEXT DEFAULT 'confirmed',
      num_guests INTEGER DEFAULT 1,
      created_at TEXT DEFAULT '',
      lead_time_days INTEGER DEFAULT 0,
      length_of_stay INTEGER DEFAULT 1,
      price_per_night REAL DEFAULT 0,
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS daily_rates (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL,
      date TEXT NOT NULL,
      price REAL DEFAULT 0,
      min_stay INTEGER DEFAULT 1,
      available INTEGER DEFAULT 1,
      fetched_at TEXT DEFAULT NOW(),
      UNIQUE(property_id, date),
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL,
      booking_id INTEGER,
      platform TEXT DEFAULT '',
      guest_name TEXT DEFAULT '',
      rating REAL,
      comment TEXT DEFAULT '',
      review_date TEXT NOT NULL,
      response TEXT DEFAULT '',
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
      FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      amount REAL NOT NULL,
      description TEXT DEFAULT '',
      expense_date TEXT NOT NULL,
      receipt_path TEXT DEFAULT '',
      recurring INTEGER DEFAULT 0,
      recurring_frequency TEXT DEFAULT '',
      created_at TEXT DEFAULT NOW(),
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS expense_categories (
      id SERIAL PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      is_default INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS property_costs (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL,
      category_id INTEGER NOT NULL,
      monthly_amount REAL DEFAULT 0,
      is_variable INTEGER DEFAULT 0,
      UNIQUE(property_id, category_id),
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
      FOREIGN KEY (category_id) REFERENCES expense_categories(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS competitors (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      platform TEXT DEFAULT '',
      listing_url TEXT DEFAULT '',
      listing_id TEXT DEFAULT '',
      bedrooms INTEGER DEFAULT 0,
      location TEXT DEFAULT '',
      avg_nightly_rate REAL DEFAULT 0,
      estimated_occupancy REAL DEFAULT 0,
      review_score REAL DEFAULT 0,
      last_updated TEXT DEFAULT '',
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS csv_keyword_mappings (
      id SERIAL PRIMARY KEY,
      keyword TEXT NOT NULL,
      category_id INTEGER NOT NULL,
      FOREIGN KEY (category_id) REFERENCES expense_categories(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS cleaner_payments (
      id SERIAL PRIMARY KEY,
      cleaner_id INTEGER NOT NULL,
      month TEXT NOT NULL,
      amount REAL NOT NULL,
      paid_at TEXT,
      payment_method TEXT,
      notes TEXT,
      FOREIGN KEY (cleaner_id) REFERENCES cleaners(id)
    );

    CREATE TABLE IF NOT EXISTS maintenance_issues (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      category TEXT DEFAULT 'General',
      status TEXT DEFAULT 'open',
      priority TEXT DEFAULT 'medium',
      reported_date TEXT NOT NULL,
      resolved_date TEXT,
      cost REAL DEFAULT 0,
      assigned_to TEXT,
      FOREIGN KEY (property_id) REFERENCES properties(id)
    );

    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'cleaner' CHECK(role IN ('admin','property_manager','cleaner')),
      google_id TEXT UNIQUE,
      avatar_url TEXT DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT NOW(),
      updated_at TEXT DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS user_property_access (
      user_id INTEGER NOT NULL,
      property_id INTEGER NOT NULL,
      PRIMARY KEY (user_id, property_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      sender_id INTEGER NOT NULL,
      recipient_id INTEGER,
      subject TEXT DEFAULT '',
      body TEXT NOT NULL,
      read INTEGER DEFAULT 0,
      created_at TEXT DEFAULT NOW(),
      FOREIGN KEY (sender_id) REFERENCES users(id),
      FOREIGN KEY (recipient_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS inventory_checklists (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL,
      item_name TEXT NOT NULL,
      category TEXT DEFAULT 'General',
      expected_quantity INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS inventory_checks (
      id SERIAL PRIMARY KEY,
      checklist_item_id INTEGER NOT NULL,
      cleaning_job_id INTEGER NOT NULL,
      actual_quantity INTEGER DEFAULT 0,
      status TEXT DEFAULT 'ok' CHECK(status IN ('ok','low','missing','damaged')),
      notes TEXT DEFAULT '',
      checked_at TEXT DEFAULT NOW(),
      FOREIGN KEY (checklist_item_id) REFERENCES inventory_checklists(id) ON DELETE CASCADE,
      FOREIGN KEY (cleaning_job_id) REFERENCES cleaning_jobs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS shopping_list (
      id SERIAL PRIMARY KEY,
      property_id INTEGER,
      item_name TEXT NOT NULL,
      quantity INTEGER DEFAULT 1,
      unit TEXT DEFAULT '',
      added_by INTEGER NOT NULL,
      status TEXT DEFAULT 'needed' CHECK(status IN ('needed','purchased')),
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT NOW(),
      purchased_at TEXT,
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
      FOREIGN KEY (added_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS cleaner_notification_prefs (
      id SERIAL PRIMARY KEY,
      cleaner_id INTEGER NOT NULL UNIQUE,
      whatsapp_enabled INTEGER DEFAULT 1,
      notify_7_days INTEGER DEFAULT 1,
      notify_1_day INTEGER DEFAULT 1,
      notify_2_hours INTEGER DEFAULT 1,
      FOREIGN KEY (cleaner_id) REFERENCES cleaners(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ical_tokens (
      id SERIAL PRIMARY KEY,
      cleaner_id INTEGER NOT NULL UNIQUE,
      token TEXT NOT NULL UNIQUE,
      created_at TEXT DEFAULT NOW(),
      FOREIGN KEY (cleaner_id) REFERENCES cleaners(id) ON DELETE CASCADE
    );

    -- A cleaner may put an item on the shopping list.
    --
    -- added_by is a foreign key to users, and a cleaner signing in with a
    -- PIN has no user row — so the endpoint refused them outright:
    -- "Shopping list not available for PIN-auth cleaners". The person who
    -- runs out of bin liners is precisely the person standing in the
    -- kitchen. Either column may be null; exactly one is set.
    ALTER TABLE shopping_list ALTER COLUMN added_by DROP NOT NULL;
    ALTER TABLE shopping_list ADD COLUMN IF NOT EXISTS added_by_cleaner_id INTEGER
      REFERENCES cleaners(id) ON DELETE SET NULL;

    -- When the cleaner arrived and when they finished.
    --
    -- cleaning_jobs carried a status and no times at all, so nothing
    -- recorded when a property was actually turned over or how long it
    -- took — the two facts that tell you whether the next check-in is
    -- safe and whether an hourly rate matches the work.
    -- Why somebody is going, when it is not simply the turnover.
    --
    -- Cleaning jobs were created only by assignment, which runs off a
    -- checkout, so a job always meant "a guest has left". A manager
    -- cannot use the calendar to send somebody in to prepare for an
    -- arrival, or for a deep clean between seasons, without a way to say
    -- which of those it is. Null keeps the old meaning: the turnover.
    -- When we last chased an unanswered request, so chasing it again
    -- tomorrow does not turn into a message every hour.
    -- An item that only matters for one stay.
    --
    -- The list is per property, which is right for towels and coffee
    -- pods. It is wrong for "the cot is out for this family" or "count
    -- the wine glasses, the last lot broke two" — things true of one
    -- booking and nonsense on every other. Null means it applies to
    -- every clean, which is what every existing row is.
    --
    -- Holds a Smoobu id, matching cleaning_jobs.booking_id, so the link
    -- survives the delete-and-reinsert that syncing does.
    ALTER TABLE inventory_checklists ADD COLUMN IF NOT EXISTS booking_id INTEGER;

    -- A manager saying "it is clean" — or "it is not".
    --
    -- The same kind of fact as a cleaner tapping Finished: the property
    -- was clean at a moment in time. Kept beside the jobs rather than as
    -- a status column, so there is one answer to "is it clean" rather
    -- than a stored one drifting from the jobs that produced it.
    ALTER TABLE properties ADD COLUMN IF NOT EXISTS marked_clean_at TIMESTAMPTZ;
    ALTER TABLE properties ADD COLUMN IF NOT EXISTS marked_dirty_at TIMESTAMPTZ;
    ALTER TABLE properties ADD COLUMN IF NOT EXISTS marked_clean_by TEXT;

    -- How long a clean lasts here before the next arrival wants a
    -- freshen. Null falls back to the app-wide default.
    ALTER TABLE properties ADD COLUMN IF NOT EXISTS clean_fresh_nights INTEGER;

    -- Who the manager would rather send, per property. Lower comes first;
    -- everybody defaults to 0, which is the arbitrary order this had
    -- before — whoever the database happened to return.
    ALTER TABLE cleaner_properties ADD COLUMN IF NOT EXISTS priority INTEGER NOT NULL DEFAULT 0;

    -- The Smoobu reservation a block created, so it can be lifted again.
    -- unblockDates() has existed since the beginning and could never be
    -- called: nothing recorded what to cancel.
    ALTER TABLE blocked_dates ADD COLUMN IF NOT EXISTS smoobu_reservation_id INTEGER;
    ALTER TABLE blocked_dates ADD COLUMN IF NOT EXISTS end_date TEXT;
    ALTER TABLE blocked_dates ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ;

    ALTER TABLE cleaning_jobs ADD COLUMN IF NOT EXISTS answer_chased_at TIMESTAMPTZ;
    ALTER TABLE cleaning_jobs ADD COLUMN IF NOT EXISTS reason TEXT;
    ALTER TABLE cleaning_jobs ADD COLUMN IF NOT EXISTS note TEXT;
    ALTER TABLE cleaning_jobs ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
    ALTER TABLE cleaning_jobs ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;

    -- How each person wants to hear about things.
    --
    -- In-app is the baseline and cannot be switched off: the feed is the
    -- record, and a record you can opt out of is not one. WhatsApp is
    -- opt-in per person, because a channel somebody did not ask for is
    -- the fastest way to have them mute it.
    ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_whatsapp INTEGER NOT NULL DEFAULT 0;

    -- Every notification the app decides to send, and what became of it.
    --
    -- Four call sites used to reach for whatsapp.sendMessage directly and
    -- swallow the error. That is why all fourteen cleaning jobs in
    -- production read notified = 0 while the app reported them assigned:
    -- the sends had been failing since the access token expired and
    -- nothing anywhere said so.
    --
    -- A row is written whether or not delivery is attempted, so the
    -- record of what happened does not depend on the channel working.
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      event TEXT NOT NULL,
      -- Who it is about, for filtering a feed.
      property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
      cleaner_id INTEGER REFERENCES cleaners(id) ON DELETE SET NULL,
      job_id INTEGER,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      -- Where the message takes you. A notification that lands you on the
      -- screen where you can act beats one you have to go and find.
      link TEXT,
      -- 'info' lands in the feed only; 'attention' also goes out.
      severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info','attention')),
      channel TEXT NOT NULL DEFAULT 'in_app',
      -- 'skipped' means we chose not to send, not that sending failed.
      delivery TEXT NOT NULL DEFAULT 'skipped'
        CHECK (delivery IN ('skipped','sent','failed')),
      delivery_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      read_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications (created_at DESC);

    -- Explicit, because a column added inside CREATE TABLE IF NOT EXISTS
    -- reaches only databases that did not have the table yet. Any
    -- environment created between the table landing and the column being
    -- added would silently never get it, and the failure appears far
    -- from the cause.
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS link TEXT;

    -- Who a notification is for, which is not the same as who it is about.
    --
    -- cleaner_id already says who a row concerns, and most rows that carry
    -- one are written *for the owner* — "Jane started cleaning Hill Top
    -- Lodge" is about Jane and for whoever is running the place. Building
    -- the cleaner's feed on cleaner_id alone would hand her every one of
    -- those, including the ones reporting on her.
    --
    -- So the audience is recorded explicitly. Existing rows default to
    -- 'owner', which is what every row written before this was.
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'owner';

    -- The facts behind the sentence.
    --
    -- "Nobody can clean The loft on Fri, 14 Aug — the first day somebody
    -- is free is Mon, 17 Aug" contains everything needed to block those
    -- nights, and none of it in a form a button can use. A message that
    -- tells you to do something and cannot do it is a worse message than
    -- one that says nothing.
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS meta JSONB;

    -- Cleared by the person who read it. A feed that only grows is a feed
    -- people stop opening.
    ALTER TABLE notifications ADD COLUMN IF NOT EXISTS dismissed_at TIMESTAMPTZ;

    -- One-time invitations that let a cleaner set their own PIN.
    --
    -- The owner decides who gets access; the cleaner decides how they get
    -- in. Storing a PIN the owner chose meant the owner held the
    -- cleaner's credential, and since PINs are hashed they could never be
    -- read back either, so a forgotten one could only be overwritten.
    --
    -- Separate from ical_tokens, which is a permanent per-cleaner feed
    -- key with no expiry and no single-use semantics. An invitation is
    -- the opposite of that on both counts.
    CREATE TABLE IF NOT EXISTS cleaner_invites (
      id SERIAL PRIMARY KEY,
      cleaner_id INTEGER NOT NULL,
      token TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_by INTEGER,
      FOREIGN KEY (cleaner_id) REFERENCES cleaners(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_cleaner_invites_cleaner
      ON cleaner_invites (cleaner_id);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS exchange_rates (
      id SERIAL PRIMARY KEY,
      base_currency TEXT NOT NULL DEFAULT 'EUR',
      target_currency TEXT NOT NULL,
      rate REAL NOT NULL,
      rate_date TEXT NOT NULL,
      fetched_at TEXT DEFAULT NOW(),
      UNIQUE(base_currency, target_currency, rate_date)
    );

    -- Public holidays fetched from Nager.Date, cached per country-year.
    -- A whole year is fetched at once, so the presence of any row for a
    -- (country, year) means that year is fully cached — see
    -- services/holidays-store.js.
    CREATE TABLE IF NOT EXISTS holidays (
      id SERIAL PRIMARY KEY,
      country TEXT NOT NULL,
      year INTEGER NOT NULL,
      date TEXT NOT NULL,
      name TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'api',
      fetched_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(country, date, name)
    );

    -- School holidays are ranges, not days: Germany's summer break runs
    -- weeks, and it is the window that moves long-haul bookings. The date
    -- column holds the start; end_date is null for a single-day public
    -- holiday.
    ALTER TABLE holidays ADD COLUMN IF NOT EXISTS end_date TEXT;
    -- 'public' affects local operations; 'school' signals inbound demand.
    ALTER TABLE holidays ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'public';
    -- How many states/regions observe it. German school holidays are
    -- staggered deliberately, so "16 states" is part of reading the range.
    ALTER TABLE holidays ADD COLUMN IF NOT EXISTS regions INTEGER DEFAULT 0;

    CREATE INDEX IF NOT EXISTS holidays_country_year_idx ON holidays (country, year);
  `);

  // One row per category per property. A plan is small and read whole,
  // so a row each keeps it editable without a JSON blob nobody can query.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rate_plans (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
      -- long_weekend | public_holiday | school_holiday | weekend | weekday
      category TEXT NOT NULL,
      price REAL NOT NULL,
      min_stay INTEGER,
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(property_id, category)
    );
  `);

  // Which algorithms are switched on for a property, and how they are set.
  //
  // A row per strategy rather than a blob, for the same reason the plan
  // above is a row per category: it stays queryable, and turning one off
  // is a row rather than a rewrite. The parameters themselves are JSON
  // because each strategy declares its own and the set differs per
  // strategy — the catalogue in rate-strategies.js is what says which
  // keys are meaningful, and it validates them on the way in.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS rate_strategies (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
      strategy TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      params JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE(property_id, strategy)
    );
  `);

  // One row per device, not per person: a cleaner with a phone and a
  // tablet should be told on both. The endpoint is unique because that
  // is what the push service issues, and re-subscribing the same device
  // must update the row rather than accumulate dead ones.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      cleaner_id INTEGER REFERENCES cleaners(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Seed default settings
  await pool.query(`
    INSERT INTO app_settings (key, value) VALUES ('display_currency', 'ZAR')
    ON CONFLICT (key) DO NOTHING
  `);

  // Add columns to existing tables if missing (PG-compatible approach)
  const alterColumns = async (table, columns) => {
    for (const [col, type] of columns) {
      try {
        await pool.query(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
      } catch (e) {
        // Column already exists, ignore (PG error code 42701)
      }
    }
  };

  await alterColumns('bookings', [
    ['created_at', "TEXT DEFAULT ''"],
    ['lead_time_days', 'INTEGER DEFAULT 0'],
    ['length_of_stay', 'INTEGER DEFAULT 1'],
    ['price_per_night', 'REAL DEFAULT 0'],
    ['special_requirements', "TEXT DEFAULT ''"],
    ['commission', 'REAL DEFAULT 0'],
    ['language', "TEXT DEFAULT ''"],
    ['children', 'INTEGER DEFAULT 0'],
    // The complete Smoobu payload, verbatim. Mapped columns above exist for
    // querying; this exists so nothing is ever lost. Smoobu's API only
    // serves a limited window, so a field we did not think to map today
    // cannot be fetched again later — but it can be backfilled from here.
    ['raw_payload', 'JSONB'],
    ['guest_country', "TEXT DEFAULT ''"],
    ['currency', "TEXT DEFAULT 'ZAR'"],
    ['modified_at', "TEXT DEFAULT ''"],
  ]);

  await alterColumns('properties', [
    ['airbnb_url', "TEXT DEFAULT ''"],
    ['airbnb_id', "TEXT DEFAULT ''"],
    ['booking_url', "TEXT DEFAULT ''"],
    ['booking_id_ext', "TEXT DEFAULT ''"],
    ['vrbo_url', "TEXT DEFAULT ''"],
    ['vrbo_id', "TEXT DEFAULT ''"],
    ['commission_airbnb', 'REAL DEFAULT 18'],
    ['commission_booking', 'REAL DEFAULT 15'],
    ['commission_vrbo', 'REAL DEFAULT 8'],
    // What the channel adds on top for the guest, as a percentage.
    //
    // Deliberately not the commission columns above, which are the other
    // direction: those come out of what you receive. Airbnb's split fee
    // is both at once — a few percent off the host and a larger fee added
    // to the guest — so one number cannot express it, and overloading the
    // commission field would silently change every net revenue figure
    // that already reads it.
    //
    // Zero by default, because a channel that shows the guest exactly the
    // rate you set is the common case and the honest starting point.
    ['guest_markup_airbnb', 'REAL DEFAULT 0'],
    ['guest_markup_booking', 'REAL DEFAULT 0'],
    ['guest_markup_vrbo', 'REAL DEFAULT 0'],
    /**
     * The nightly rate this listing must never go under, and never go
     * over, in rand.
     *
     * Not a price and not a strategy — a pair of tripwires for the
     * health check. A base of R90 on The loft sold Booking.com nights
     * for R113 for four months and nothing anywhere said so, because
     * nothing knew what "too cheap" meant for that flat. This is where
     * somebody says.
     *
     * Zero means not set, which the check reports as unchecked rather
     * than as passing. A default floor would be a number nobody chose
     * governing an alert they would learn to ignore.
     */
    ['price_floor', 'REAL DEFAULT 0'],
    ['price_ceiling', 'REAL DEFAULT 0'],
    ['bank_charge_airbnb', 'REAL DEFAULT 0'],
    ['bank_charge_booking', 'REAL DEFAULT 2.1'],
    ['bank_charge_vrbo', 'REAL DEFAULT 0'],
    ['vat_rate', 'REAL DEFAULT 0'],
    ['vat_airbnb', 'REAL DEFAULT 0'],
    ['vat_booking', 'REAL DEFAULT 0'],
    ['vat_vrbo', 'REAL DEFAULT 0'],
    ['property_type', "TEXT DEFAULT 'apartment'"],
    ['bedrooms', 'INTEGER DEFAULT 1'],
    ['bathrooms', 'INTEGER DEFAULT 1'],
    ['max_guests', 'INTEGER DEFAULT 2'],
    ['location', "TEXT DEFAULT ''"],
    ['neighbourhood', "TEXT DEFAULT ''"],
    ['wifi_network', "TEXT DEFAULT ''"],
    ['wifi_password', "TEXT DEFAULT ''"],
    ['access_code', "TEXT DEFAULT ''"],
    ['checkin_instructions', "TEXT DEFAULT ''"],
    ['checkout_instructions', "TEXT DEFAULT ''"],
    ['supply_checklist', "TEXT DEFAULT ''"],
    ['emergency_contact', "TEXT DEFAULT ''"],
    ['base_currency', "TEXT DEFAULT 'ZAR'"],
    ['check_in_time', "TEXT DEFAULT '15:00'"],
    ['check_out_time', "TEXT DEFAULT '10:00'"],
  ]);

  await alterColumns('cleaners', [
    ['hourly_rate', 'REAL DEFAULT 0'],
    ['flat_rate', 'REAL DEFAULT 0'],
    ['rate_type', "TEXT DEFAULT 'hourly'"],
    ['notes', "TEXT DEFAULT ''"],
    ['pin', 'TEXT'],
  ]);

  // Who reported it used to be kept in assigned_to, which left nowhere to
  // say who fixes it. Every new row gets a reported_by, so a row without
  // one is from before and is moved over once.
  await alterColumns('maintenance_issues', [
    ['reported_by', 'TEXT'],
    ['due_date', "TEXT DEFAULT ''"],
  ]);
  await pool.query(`
    UPDATE maintenance_issues m SET
      reported_by = CASE WHEN c.id IS NULL THEN '' ELSE m.assigned_to END,
      assigned_to = CASE WHEN c.id IS NULL THEN m.assigned_to ELSE '' END
    FROM maintenance_issues x LEFT JOIN LATERAL (SELECT id FROM cleaners WHERE TRIM(name) = TRIM(x.assigned_to) LIMIT 1) c ON TRUE
    WHERE x.id = m.id AND m.reported_by IS NULL
  `);

  await alterColumns('inventory_checklists', [
    ['item_type', "TEXT DEFAULT 'task'"],
  ]);

  await alterColumns('users', [
    ['phone', "TEXT DEFAULT ''"],
  ]);

  await alterColumns('expenses', [
    ['currency', "TEXT DEFAULT 'ZAR'"],
  ]);

  await alterColumns('reviews', [
    ['sentiment', "TEXT DEFAULT ''"],
    ['external_id', "TEXT DEFAULT ''"],
    ['language', "TEXT DEFAULT ''"],
  ]);

  // Multi-tenant support: encrypted API keys on users
  await alterColumns('users', [
    ['smoobu_api_key_encrypted', "TEXT DEFAULT ''"],
    ['smoobu_api_key_iv', "TEXT DEFAULT ''"],
  ]);

  // Multi-tenant support: owner tracking on properties
  await alterColumns('properties', [
    ['owner_user_id', 'INTEGER DEFAULT NULL'],
  ]);

  // Multi-tenant support: user_properties junction table
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_properties (
      user_id INTEGER NOT NULL,
      property_id INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'viewer',
      created_at TEXT DEFAULT NOW(),
      PRIMARY KEY (user_id, property_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
    )
  `);

  // Multi-tenant support: migrate existing user_property_access rows
  await pool.query(`
    INSERT INTO user_properties (user_id, property_id, role)
    SELECT user_id, property_id, 'manager' FROM user_property_access
    ON CONFLICT (user_id, property_id) DO NOTHING
  `);

  // The cleaning_jobs status CHECK lives here and nowhere else.
  //
  // 'declined' lets a cleaner say no: without it the only way to refuse
  // was silence, and a job left at 'pending' is indistinguishable from
  // one nobody has read, so an owner never knows to reassign it.
  // 'in_progress' is set when they check in.
  //
  // Editing this in a second place does not work — it is rebuilt here on
  // every boot, so an earlier ALTER in the schema block above is simply
  // overwritten a few hundred lines later. That is exactly what happened
  // on the first attempt, and the tests caught it.
  try {
    await pool.query("ALTER TABLE cleaning_jobs DROP CONSTRAINT IF EXISTS cleaning_jobs_status_check");
    await pool.query(
      "ALTER TABLE cleaning_jobs ADD CONSTRAINT cleaning_jobs_status_check " +
      "CHECK(status IN ('pending', 'confirmed', 'declined', 'in_progress', 'completed', 'ready'))"
    );
  } catch (e) { /* constraint already updated */ }

  // Unique index for review deduplication
  try {
    await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_external ON reviews(property_id, external_id)");
  } catch (e) { /* index already exists */ }

  // Insert default expense categories if the table is empty
  const catCount = await getOne('SELECT COUNT(*) as c FROM expense_categories');
  if (parseInt(catCount.c) === 0) {
    const cats = ['Cleaning','Electricity','Water','Supplies','Gardening','Repair & Maintenance','Improvements','Platform Fees','Insurance','Mortgage/Bond','Other'];
    for (const c of cats) {
      await pool.query('INSERT INTO expense_categories (name, is_default) VALUES ($1, 1)', [c]);
    }
  }

  // Bootstrap admin user from env vars
  if (process.env.ADMIN_EMAIL) {
    const bcrypt = require('bcrypt');
    const userCount = await getOne('SELECT COUNT(*) as c FROM users');
    if (parseInt(userCount.c) === 0) {
      const hash = process.env.ADMIN_PASSWORD
        ? bcrypt.hashSync(process.env.ADMIN_PASSWORD, 10)
        : null;
      await pool.query(
        'INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, $4)',
        [process.env.ADMIN_EMAIL, hash, process.env.ADMIN_NAME || 'Admin', 'admin']
      );
      console.log(`Admin user bootstrapped: ${process.env.ADMIN_EMAIL}`);
    } else {
      const envAdmin = await getOne('SELECT id FROM users WHERE email = $1', [process.env.ADMIN_EMAIL]);
      if (!envAdmin) {
        const firstAdmin = await getOne("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
        if (firstAdmin) {
          const hash = process.env.ADMIN_PASSWORD
            ? bcrypt.hashSync(process.env.ADMIN_PASSWORD, 10)
            : null;
          await pool.query(
            'UPDATE users SET email = $1, password_hash = $2, name = $3, updated_at = NOW() WHERE id = $4',
            [process.env.ADMIN_EMAIL, hash, process.env.ADMIN_NAME || 'Admin', firstAdmin.id]
          );
          console.log(`Admin user updated to: ${process.env.ADMIN_EMAIL}`);
        }
      }
    }
  }

  // Migrate cleaning_jobs.booking_id from bookings.id to bookings.smoobu_id
  // This allows bookings to be deleted and re-inserted without breaking the link
  try {
    await pool.query(`
      UPDATE cleaning_jobs cj
      SET booking_id = b.smoobu_id
      FROM bookings b
      WHERE cj.booking_id = b.id
        AND cj.booking_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM bookings b2 WHERE b2.smoobu_id = cj.booking_id)
    `);
  } catch (e) { /* already migrated or no rows */ }

  // One *live* job per cleaner per property per day, enforced by the
  // database.
  //
  // The route refuses a repeat, but a check-then-insert loses a race, and
  // rows created before that check existed are still there. Two identical
  // jobs showed up as the same person listed twice on one day, in the
  // manager's sheet and in the cleaner's own app.
  //
  // Finished, declined and cancelled work is all excluded. A clean that
  // is done is history: sending the same person back that afternoon is a
  // real second job, not a duplicate, and the double-booking detector has
  // always treated it that way. Saying no and being asked again is
  // likewise a sequence, not a repeat.
  try {
    // Only ever collapses two rows that are both still waiting to happen.
    // Anything started or finished is a record of real work and survives.
    await pool.query(`
      DELETE FROM cleaning_jobs a
       USING cleaning_jobs b
       WHERE a.property_id = b.property_id
         AND a.cleaning_date = b.cleaning_date
         AND a.cleaner_id = b.cleaner_id
         AND a.cleaner_id IS NOT NULL
         AND a.id > b.id
         AND a.status IN ('pending','confirmed')
         AND b.status IN ('pending','confirmed')
         AND a.started_at IS NULL AND a.completed_at IS NULL
         AND b.started_at IS NULL AND b.completed_at IS NULL
    `);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS cleaning_jobs_one_live_per_cleaner_day
        ON cleaning_jobs (property_id, cleaning_date, cleaner_id)
        WHERE cleaner_id IS NOT NULL AND status IN ('pending','confirmed')
    `);
    await pool.query('DROP INDEX IF EXISTS cleaning_jobs_one_per_cleaner_day');
  } catch (e) {
    console.error(`Could not enforce one live job per cleaner per day: ${e.message}`);
  }

  /**
   * The last health check per listing.
   *
   * One row per property, overwritten each run. There is no history
   * here on purpose: the question is "is anything wrong now", and a
   * table of every morning's answer for two flats would be a log nobody
   * reads growing forever. If a trend ever matters it can be built from
   * the notifications, which are kept.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS channel_health (
      property_id INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
      ran_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status TEXT NOT NULL,
      report JSONB NOT NULL
    )
  `);

  /**
   * Put the nights back on bookings that arrived by webhook.
   *
   * The webhook's insert never listed `length_of_stay` or
   * `price_per_night`, so they took their column defaults of 1 and 0.
   * Every booking that came in by push is recorded as a one-night stay
   * whatever its dates — ten- and eleven-night stays among them — and
   * `length_of_stay || 1` is the night count in seven places across
   * analytics as well as in revenue's pro-rata split.
   *
   * Both are derived from columns that are already correct, so they can
   * simply be recomputed. Only rows that disagree are touched, which
   * makes this a no-op on every run after the first.
   */
  try {
    const { rowCount } = await pool.query(`
      UPDATE bookings SET
        length_of_stay = GREATEST(1, (check_out::date - check_in::date)),
        price_per_night = ROUND((total_price / GREATEST(1, (check_out::date - check_in::date)))::numeric, 2)
      WHERE check_in ~ '^\\d{4}-\\d{2}-\\d{2}'
        AND check_out ~ '^\\d{4}-\\d{2}-\\d{2}'
        AND length_of_stay IS DISTINCT FROM GREATEST(1, (check_out::date - check_in::date))
    `);
    if (rowCount > 0) console.log(`Recomputed nights on ${rowCount} booking(s).`);
  } catch (e) {
    console.error(`Could not recompute booking nights: ${e.message}`);
  }

  /**
   * What somebody has taken off the front page.
   *
   * One row per item, shared by everybody who runs these properties —
   * a leak Stephan has read is not news to Patti either, and a finding
   * he has decided to live with should not reach her phone each morning.
   *
   * `severity` is what it was when put away. A finding that later gets
   * worse is a different fact and comes back.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dismissed_needs (
      key TEXT PRIMARY KEY,
      severity TEXT NOT NULL DEFAULT 'attention',
      dismissed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  /**
   * Which conversations have a message nobody here has read.
   *
   * Smoobu reports one unread total for the whole account and nothing
   * per thread, so the per-conversation answer is kept here: the
   * newMessage webhook records the latest guest message, and opening the
   * conversation records how far it has been read.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guest_message_state (
      booking_smoobu_id BIGINT PRIMARY KEY,
      property_id INTEGER REFERENCES properties(id) ON DELETE CASCADE,
      last_guest_message_id BIGINT,
      last_guest_at TIMESTAMPTZ,
      read_through_id BIGINT,
      read_at TIMESTAMPTZ
    )
  `);

  /**
   * Competitors on Airbnb, read two to three times a day.
   *
   * `peer_calendar` holds the latest state of every night, which is all
   * the diff needs: a night that was open last time and is taken now is
   * a sale (or a block — `peer_stays.kind` says which it looked like).
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS peer_listings (
      id SERIAL PRIMARY KEY,
      airbnb_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      bedrooms INTEGER,
      property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
      is_own BOOLEAN NOT NULL DEFAULT FALSE,
      is_benchmark BOOLEAN NOT NULL DEFAULT FALSE,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS peer_calendar (
      listing_id INTEGER NOT NULL REFERENCES peer_listings(id) ON DELETE CASCADE,
      date DATE NOT NULL,
      available BOOLEAN NOT NULL,
      min_nights INTEGER,
      checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (listing_id, date)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS peer_stays (
      id SERIAL PRIMARY KEY,
      listing_id INTEGER NOT NULL REFERENCES peer_listings(id) ON DELETE CASCADE,
      check_in DATE NOT NULL,
      check_out DATE NOT NULL,
      nights INTEGER NOT NULL,
      kind TEXT NOT NULL,
      lead_days INTEGER,
      detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reversed_at TIMESTAMPTZ
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_peer_stays_detected ON peer_stays (detected_at DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS peer_runs (
      id SERIAL PRIMARY KEY,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      finished_at TIMESTAMPTZ,
      listings_ok INTEGER NOT NULL DEFAULT 0,
      listings_failed INTEGER NOT NULL DEFAULT 0,
      stays_found INTEGER NOT NULL DEFAULT 0,
      error TEXT
    )
  `);

  /**
   * What each listing asks for a few fixed stays: the next eight Friday
   * weekends and eight Monday weekday stays, quoted once a day. One row
   * per stay, overwritten — the latest asking price is what a sale the
   * next reading finds most likely went for, which is why `peer_stays`
   * carries it too.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS peer_prices (
      listing_id INTEGER NOT NULL REFERENCES peer_listings(id) ON DELETE CASCADE,
      check_in DATE NOT NULL,
      nights INTEGER NOT NULL,
      kind TEXT NOT NULL,
      nightly INTEGER NOT NULL,
      total INTEGER,
      quoted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (listing_id, check_in, nights)
    )
  `);
  await pool.query(`ALTER TABLE peer_stays ADD COLUMN IF NOT EXISTS nightly INTEGER`);
  // How many guests a competitor's price is quoted for. Two suits a cottage;
  // a 14-guest villa is compared on what a group of twelve would pay.
  await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS peer_guests INTEGER DEFAULT 2`);

  /**
   * The competitor history: append-only, never updated, never deleted.
   *
   * `peer_calendar` and `peer_prices` hold only the latest state, which is
   * all the daily check needs, and each reading overwrote the one before.
   * The value of watching a market is the record of how it moved, so every
   * change of a night, every quote and a weekly picture of every listing
   * is kept here for good.
   */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS peer_calendar_changes (
      id BIGSERIAL PRIMARY KEY,
      listing_id INTEGER NOT NULL REFERENCES peer_listings(id) ON DELETE CASCADE,
      date DATE NOT NULL,
      available BOOLEAN NOT NULL,
      min_nights INTEGER,
      baseline BOOLEAN NOT NULL DEFAULT FALSE,
      seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_peer_calendar_changes ON peer_calendar_changes (listing_id, date, seen_at)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS peer_price_history (
      id BIGSERIAL PRIMARY KEY,
      listing_id INTEGER NOT NULL REFERENCES peer_listings(id) ON DELETE CASCADE,
      check_in DATE NOT NULL,
      nights INTEGER NOT NULL,
      kind TEXT NOT NULL,
      guests INTEGER,
      currency TEXT,
      nightly INTEGER NOT NULL,
      total INTEGER,
      quoted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_peer_price_history ON peer_price_history (listing_id, check_in, quoted_at)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS peer_listing_snapshots (
      id BIGSERIAL PRIMARY KEY,
      listing_id INTEGER NOT NULL REFERENCES peer_listings(id) ON DELETE CASCADE,
      taken_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      title TEXT,
      property_type TEXT,
      rating REAL,
      reviews INTEGER,
      guests INTEGER,
      bedrooms INTEGER,
      beds INTEGER,
      baths REAL,
      superhost BOOLEAN,
      guest_favorite BOOLEAN,
      photos INTEGER,
      category_ratings JSONB,
      amenities JSONB
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_peer_listing_snapshots ON peer_listing_snapshots (listing_id, taken_at DESC)`);

  // Automatic pricing: one row of settings per property, off until a mode
  // is chosen, and every price it ever sent, kept for good.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS auto_pricing (
      property_id INTEGER PRIMARY KEY REFERENCES properties(id) ON DELETE CASCADE,
      mode TEXT NOT NULL DEFAULT 'off',
      floor REAL,
      ceiling REAL,
      max_step REAL NOT NULL DEFAULT 15,
      horizon INTEGER NOT NULL DEFAULT 180,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS price_changes (
      id BIGSERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      old_price REAL,
      new_price REAL NOT NULL,
      mode TEXT,
      market REAL,
      fullness INTEGER,
      chance REAL,
      source TEXT NOT NULL DEFAULT 'auto',
      changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_price_changes ON price_changes (property_id, changed_at DESC)`);
  // Each listing's cleaning fee, measured weekly from three quotes and
  // kept for good, with the totals behind it.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS peer_cleaning_fees (
      id BIGSERIAL PRIMARY KEY,
      listing_id INTEGER NOT NULL REFERENCES peer_listings(id) ON DELETE CASCADE,
      measured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      check_in DATE NOT NULL,
      nights INTEGER NOT NULL,
      total_first REAL,
      total_second REAL,
      total_both REAL,
      fee REAL,
      note TEXT
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_peer_cleaning_fees ON peer_cleaning_fees (listing_id, measured_at DESC)`);
  // What each channel keeps, per property — the one source of every fee.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS channel_fees (
      property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      commission REAL NOT NULL DEFAULT 0,
      vat_on_commission REAL NOT NULL DEFAULT 0,
      bank_charges REAL NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (property_id, channel)
    )
  `);
  // Fees change over time (a programme joined, a rate renegotiated): each
  // row applies from its date, and a booking takes the row in force on the
  // day it was made. Rows from before dates existed apply from the start.
  await pool.query(`ALTER TABLE channel_fees ADD COLUMN IF NOT EXISTS valid_from DATE NOT NULL DEFAULT '2000-01-01'`);
  await pool.query(`
    DO $$ BEGIN
      IF (SELECT COUNT(*) FROM information_schema.key_column_usage
           WHERE constraint_name = 'channel_fees_pkey' AND table_name = 'channel_fees') = 2 THEN
        ALTER TABLE channel_fees DROP CONSTRAINT channel_fees_pkey;
        ALTER TABLE channel_fees ADD PRIMARY KEY (property_id, channel, valid_from);
      END IF;
    END $$;
  `);
  // A floor per month, where set; the general floor covers the rest.
  await pool.query(`ALTER TABLE auto_pricing ADD COLUMN IF NOT EXISTS floors JSONB NOT NULL DEFAULT '{}'::jsonb`);

  // What was already gathered becomes the start of the record, once.
  await pool.query(`
    INSERT INTO peer_price_history (listing_id, check_in, nights, kind, nightly, total, quoted_at)
    SELECT listing_id, check_in, nights, kind, nightly, total, quoted_at FROM peer_prices
     WHERE NOT EXISTS (SELECT 1 FROM peer_price_history)
  `);
  await pool.query(`
    INSERT INTO peer_calendar_changes (listing_id, date, available, min_nights, baseline, seen_at)
    SELECT listing_id, date, available, min_nights, TRUE, checked_at FROM peer_calendar
     WHERE NOT EXISTS (SELECT 1 FROM peer_calendar_changes)
  `);

  // The agreed set. Re-run on every boot so a property that arrives from
  // Smoobu after the first boot still gets its competitors attached; a
  // listing someone has since reassigned or switched off is left alone.
  for (const p of require('./peer-seed')) {
    await pool.query(
      `INSERT INTO peer_listings (airbnb_id, name, bedrooms, property_id, is_own, is_benchmark)
       VALUES ($1, $2, $3, (SELECT id FROM properties WHERE lower(name) = lower($4) ORDER BY id LIMIT 1), $5, $6)
       ON CONFLICT (airbnb_id) DO UPDATE SET
         property_id = COALESCE(peer_listings.property_id, EXCLUDED.property_id)`,
      [p.id, p.name, p.bedrooms, p.property, Boolean(p.own), Boolean(p.benchmark)]
    );
  }

  // Direct bookings paid through a link: what was offered, to whom, and
  // where the payment and the Smoobu booking stand. Amounts in cents, as
  // the payment provider counts them.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payment_links (
      id SERIAL PRIMARY KEY,
      token TEXT NOT NULL UNIQUE,
      property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
      check_in DATE NOT NULL,
      check_out DATE NOT NULL,
      adults INTEGER NOT NULL DEFAULT 2,
      children INTEGER NOT NULL DEFAULT 0,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL,
      phone TEXT,
      amount_cents INTEGER NOT NULL,
      airbnb_cents INTEGER,
      currency TEXT NOT NULL DEFAULT 'ZAR',
      note TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      expires_at TIMESTAMPTZ NOT NULL,
      paystack_reference TEXT UNIQUE,
      authorization_url TEXT,
      paid_at TIMESTAMPTZ,
      smoobu_reservation_id BIGINT,
      error TEXT,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // Each property is paid into its own Paystack account (the Loft into
  // one owner's, the Lodge into the joint one): its secret key, encrypted
  // like the Smoobu key, and a name for whose account it is.
  await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS paystack_key_encrypted TEXT`);
  await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS paystack_key_iv TEXT`);
  await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS paystack_account_name TEXT`);

  // Booking on the website: whether a property takes bookings there, its
  // address (/book/<slug>) and the terms a guest agrees to before paying.
  // A link made by the website is marked as such.
  await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS public_booking BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS booking_slug TEXT`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS properties_booking_slug ON properties (booking_slug) WHERE booking_slug IS NOT NULL`);
  await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS booking_terms TEXT`);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'owner'`);

  // A deposit now, the balance later (see services/payment-links). `plan`
  // is 'full' or 'deposit'; amount_cents stays the whole stay. The balance
  // is its own Paystack payment, with its own reference; balance_reminded
  // is how far the reminders have got (1 a week before, 2 three days
  // before, 3 on the day, 4 the owner told it is overdue).
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'full'`);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS deposit_cents INTEGER`);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS balance_due DATE`);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS balance_reference TEXT`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS payment_links_balance_reference ON payment_links (balance_reference) WHERE balance_reference IS NOT NULL`);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS balance_authorization_url TEXT`);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS balance_paid_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS balance_reminded INTEGER NOT NULL DEFAULT 0`);

  // Discount codes for returning guests, emailed with a link to the
  // booking page (services/discount-codes). A payment link records the
  // code it was made with and the rands it took off.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS discount_codes (
      id SERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      label TEXT,
      percent INTEGER NOT NULL DEFAULT 10 CHECK (percent BETWEEN 1 AND 50),
      max_uses INTEGER NOT NULL DEFAULT 1,
      expires_on DATE NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS discount_code_id INTEGER REFERENCES discount_codes(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS discount_cents INTEGER`);

  // Claude (MCP): the apps that registered to sign in, and the tokens
  // they hold for a person — kept as hashes, never the tokens themselves.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mcp_clients (
      client_id TEXT PRIMARY KEY,
      info JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mcp_tokens (
      token_hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
      client_id TEXT NOT NULL REFERENCES mcp_clients(client_id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scopes TEXT,
      resource TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS mcp_tokens_user ON mcp_tokens (user_id)`);

  // Claude's summary of a guest conversation, kept until a newer message
  // arrives: through_message_id is the last message it read.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS message_summaries (
      booking_smoobu_id BIGINT PRIMARY KEY,
      through_message_id BIGINT,
      summary TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // How a website guest heard of the house, if they said; and what the
  // host adds to a stay that Smoobu does not carry: a phone number for
  // WhatsApp, and where the guest came from. Keyed by Smoobu's id, since
  // the sync deletes and re-inserts booking rows.
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS heard_from TEXT`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS booking_extras (
      booking_smoobu_id BIGINT PRIMARY KEY,
      phone TEXT,
      lead_source TEXT,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // The website's visitor counter (src/services/site-analytics.js). No
  // cookies and no IP addresses: a visitor is a hash with a salt that
  // changes daily and is deleted after two days.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_salts (
      day DATE PRIMARY KEY,
      salt TEXT NOT NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS site_events (
      id BIGSERIAL PRIMARY KEY,
      at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      day DATE NOT NULL,
      kind TEXT NOT NULL,
      path TEXT,
      house TEXT,
      visitor TEXT NOT NULL,
      source TEXT,
      medium TEXT,
      campaign TEXT,
      referrer_host TEXT
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS site_events_day ON site_events (day, kind)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS site_events_visitor ON site_events (visitor, day)`);
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS visit_source TEXT`);
  // What kind of visitor: phone/tablet/desktop, the browser's language, the IP's country.
  await pool.query(`ALTER TABLE site_events ADD COLUMN IF NOT EXISTS device TEXT`);
  await pool.query(`ALTER TABLE site_events ADD COLUMN IF NOT EXISTS lang TEXT`);
  await pool.query(`ALTER TABLE site_events ADD COLUMN IF NOT EXISTS country TEXT`);

  // A stay that was extended (src/services/stay-extensions.js). Smoobu
  // cannot move a booking's dates, so the extra nights are a booking of
  // their own; this is what says the two are one stay.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS booking_extensions (
      extension_smoobu_id BIGINT PRIMARY KEY,
      parent_smoobu_id BIGINT NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS booking_extensions_parent ON booking_extensions (parent_smoobu_id)`);
  // A payment link that pays for an extension carries the stay it extends.
  await pool.query(`ALTER TABLE payment_links ADD COLUMN IF NOT EXISTS extends_smoobu_id BIGINT`);

  // What Claude last said about earning more (src/services/revenue-advice.js),
  // one answer per set of properties, with the figures it was shown.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS revenue_advice (
      scope TEXT PRIMARY KEY,
      advice TEXT NOT NULL,
      question TEXT,
      facts JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // Claude's few sentences on Home, one a day per set of properties
  // (src/services/home-summary.js), with the figures it was shown.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS home_summaries (
      scope TEXT PRIMARY KEY,
      day TEXT NOT NULL,
      headline TEXT NOT NULL,
      body TEXT NOT NULL,
      facts JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      seen_at TIMESTAMPTZ
    )
  `);
  // The last message the host said needs no answer.
  await pool.query(`ALTER TABLE guest_message_state ADD COLUMN IF NOT EXISTS settled_message_id BIGINT`);
  // The last message the host said does need one, though it did not look it.
  await pool.query(`ALTER TABLE guest_message_state ADD COLUMN IF NOT EXISTS wanted_message_id BIGINT`);

  // The next-booking offer Smoobu's automated messages insert: one row,
  // the shared code behind it and what each house was last sent.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS return_offer (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      code_id INTEGER REFERENCES discount_codes(id) ON DELETE SET NULL,
      percent INTEGER NOT NULL,
      text TEXT NOT NULL,
      applied JSONB,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  // Long-stay discounts, as the Airbnb listing gives them: a week or
  // more, and four weeks or more, off the nightly rates.
  await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS weekly_discount_percent INTEGER NOT NULL DEFAULT 10`);
  await pool.query(`ALTER TABLE properties ADD COLUMN IF NOT EXISTS monthly_discount_percent INTEGER NOT NULL DEFAULT 20`);

  // Which reviews the website shows: 'show' puts one first, 'hide' keeps it
  // off, empty leaves it to the rule in services/public-reviews. A direct
  // guest's review may only go there if they agreed.
  await pool.query(`ALTER TABLE reviews ADD COLUMN IF NOT EXISTS website TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE reviews ADD COLUMN IF NOT EXISTS may_publish BOOLEAN NOT NULL DEFAULT TRUE`);
  // What guests write on their thank-you page (/book/<slug>/thanks). Anybody
  // with the link can write here, so it waits in its own table until the
  // host has read it: nothing counts as a review before that.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guest_reviews (
      id SERIAL PRIMARY KEY,
      property_id INTEGER NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment TEXT NOT NULL,
      may_publish BOOLEAN NOT NULL DEFAULT FALSE,
      language TEXT NOT NULL DEFAULT 'en',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // The review a to-do came from, so it is not added twice.
  await pool.query(`ALTER TABLE maintenance_issues ADD COLUMN IF NOT EXISTS review_id INTEGER REFERENCES reviews(id) ON DELETE SET NULL`);

  console.log('Database migrations complete.');
}

module.exports = { runMigrations };
