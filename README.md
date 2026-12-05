# Training Tracker

Training calendar and log for multiple events (IRONMAN Florida 2026 and beyond).
Static page + two Vercel functions; data is saved per event in Upstash Redis.

## Deploy on Vercel

1. Import this GitHub repo into Vercel (Framework preset: **Other**, no build command).
2. **Storage → Marketplace → Upstash (Redis)** → create a free database and connect it
   to the project. This adds `KV_REST_API_URL` / `KV_REST_API_TOKEN` automatically.
3. **Settings → Environment Variables** → add `EDIT_PASSCODE` (your edit password).
4. Redeploy so the new variables take effect.

Anyone with the link can view; editing needs the passcode (sidebar → **Unlock**,
remembered per device).

## Moving existing data in

The **⚙** menu (top right, next to the countdown) works on the event you're viewing:

- **Export** – PDF report + Excel + raw JSON for that event.
- **Import** – pick an export's `*-raw-data.json` (or the export `.zip`). It shows
  what's in the file, then replaces that event's training with it.

To move from the old GitHub Pages site: export there, then on the Vercel site
open IRONMAN Florida 2026 → ⚙ → Import and choose that file (you'll be asked to
unlock).

## Race website

Edit an event (✎ in the sidebar) and fill in **Race website**; the event title
in the top left then links to it in a new tab.

## Goal time

Set **Goal time** on the event (✎ in the sidebar, or ✎ Edit on the Goal box). It's
`hh:mm` for races of an hour or more and `mm:ss` for shorter ones (e.g. 5K, 1K swim);
**Other** events pick the format. The goal shows in a box beside Race Projections.

## Personal run plans

A file in `plans/` attaches a full plan to the running event with the same race
date (`plans/marathon-2027-03-14.js` → the 3/14/2027 marathon). Set that event's
**Training starts** to the plan's start date so the weeks line up.

Each run lists its segments (time or distance at an effort: easy, steady,
marathon pace, threshold, 5K …). `run-plan.js` turns them into the known
number, an estimate of the other one and a target average HR, using paces from
a fitness level that moves from the plan's starting fitness to the goal by
three weeks out. Logged runs shift it up or down.

Sessions tagged **★ KEY** ask for the main set's average pace (and HR); **♥ HR**
long runs ask for average heart rate; the 5K-pace test also takes a race result.
The Race Projections box is then computed: each logged result becomes a
marathon-equivalent, weighted by how much it says (race > marathon-pace work >
threshold > 5K/10K reps > pace-at-HR > whole-run average) and by recency, with
an endurance discount for short efforts at modest mileage. It shows a range
that narrows as evidence builds; **ⓘ How** lists what it's based on.

## Garmin workouts (via Intervals.icu)

Runs from a personal plan can go to your watch as structured workouts with pace
targets. Intervals.icu (free) sits in between and pushes the next 7 days to
Garmin Connect.

1. Intervals.icu → Settings: link Garmin Connect and tick **Upload planned
   workouts**; set your **Run threshold pace** (without it, pace targets are
   dropped on the way to Garmin); under **Developer Settings** generate an API key.
2. Vercel → Settings → Environment Variables: add `INTERVALS_API_KEY` (and
   `INTERVALS_ATHLETE_ID` only if `0` doesn't work), then redeploy.

While unlocked, the page sends the next 14 days of runs whenever something in
that window changes (paces, a moved or deleted session, a new day); **⚙ → Send
workouts to Garmin** forces it.

## Calendar feed

**⚙ → Calendar link** copies a subscription URL (`/api/calendar?event=<id>`) for
that event. Add it in Google Calendar (Other calendars **+** → From URL) or Apple
Calendar. Each session is an all-day event with the workout text; logged ones get
a ✓. Whenever you edit (while unlocked), the page uploads a copy of the schedule.
Google picks up changes on its own schedule, usually within a day.

## Local development

```sh
npm install
npm run dev        # http://localhost:3000, passcode "dev", in-memory storage
```

Opening `ironman-training-calendar.html` directly from disk also works; it then
saves to the browser only.

## Files

- `ironman-training-calendar.html` – the app (IMFL 2026 coached plan + event layer)
- `app-shell.js` – event sidebar, cloud sync, passcode lock, ⚙ menu, import
- `training-export.js` – Export button (JSON + PDF report + Excel)
- `run-plan.js`, `plans/` – personal run plans with pace + heart-rate estimates
- `api/state.js`, `api/auth.js` – storage + passcode check
- `api/calendar.js` – calendar feed (`.ics`)
- `api/intervals.js` – sends planned runs to Intervals.icu (→ Garmin)
