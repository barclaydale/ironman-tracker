import { requireEditor } from './_lib/auth.js';

// POST /api/intervals { events: [...], remove: [external_id, ...], thresholdPace? }   (passcode)
// Upserts planned workouts on the athlete's Intervals.icu calendar (matched by
// external_id = the session id) and deletes removed ones. Intervals.icu then
// sends the next 7 days to Garmin Connect. Needs INTERVALS_API_KEY (Intervals.icu
// → Settings → Developer Settings); INTERVALS_ATHLETE_ID is optional (0 = the key's athlete).
// thresholdPace (m/s) keeps the Run threshold pace current: Intervals.icu drops pace
// targets on the way to Garmin when it's unset. Best effort — the endpoint comes
// from a forum post, not the official docs, so a failure never blocks the sync.

const BASE = 'https://intervals.icu/api/v1/athlete/';
const DATE = /^\d{4}-\d{2}-\d{2}T00:00:00$/;
const MAX_EVENTS = 60;

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!requireEditor(req, res)) return;
  const key = process.env.INTERVALS_API_KEY;
  if (!key) return res.status(501).json({ error: 'INTERVALS_API_KEY is not set on the server' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const events = Array.isArray(body.events) ? body.events : [];
  const remove = Array.isArray(body.remove) ? body.remove.filter((x) => typeof x === 'string') : [];
  const ok =
    events.length <= MAX_EVENTS &&
    events.every((e) => e && typeof e.external_id === 'string' && typeof e.name === 'string' && typeof e.description === 'string' && DATE.test(e.start_date_local));
  if (!ok) return res.status(400).json({ error: 'Expected { events: [{ external_id, name, description, start_date_local }] }' });

  const athlete = encodeURIComponent(process.env.INTERVALS_ATHLETE_ID || '0');
  const headers = {
    authorization: 'Basic ' + Buffer.from('API_KEY:' + key).toString('base64'),
    'content-type': 'application/json',
    'user-agent': 'Mozilla/5.0 (training-tracker)', // their Cloudflare challenges bare script user agents
  };
  try {
    let upserted = 0,
      deleted = 0;
    // Threshold first: Garmin exports can happen as soon as the workouts land
    const threshold = body.thresholdPace > 0 ? await syncThreshold(athlete, headers, body.thresholdPace) : 'skipped';
    if (events.length) {
      const r = await fetch(`${BASE}${athlete}/events/bulk?upsert=true`, {
        method: 'POST',
        headers,
        body: JSON.stringify(events.map((e) => ({ category: 'WORKOUT', type: 'Run', ...e }))),
      });
      if (!r.ok) return res.status(502).json({ error: `Intervals.icu said ${r.status}: ${(await r.text()).slice(0, 300)}` });
      upserted = (await r.json()).length;
    }
    if (remove.length) {
      const r = await fetch(`${BASE}${athlete}/events/bulk-delete`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(remove.map((external_id) => ({ external_id }))),
      });
      if (!r.ok) return res.status(502).json({ error: `Intervals.icu said ${r.status} on delete: ${(await r.text()).slice(0, 300)}` });
      deleted = Number(await r.text()) || 0;
    }
    return res.status(200).json({ ok: true, upserted, deleted, threshold });
  } catch (e) {
    return res.status(502).json({ error: 'Could not reach Intervals.icu: ' + e.message });
  }
}

// Sets the Run threshold pace when it's missing or more than 2% off. Returns
// 'set' | 'unchanged' | 'failed'.
async function syncThreshold(athlete, headers, pace) {
  try {
    const r = await fetch(`${BASE}${athlete}/sport-settings`, { headers });
    if (!r.ok) return 'failed';
    const run = (await r.json()).find((x) => (x.types || []).includes('Run'));
    if (!run) return 'failed';
    if (run.threshold_pace > 0 && Math.abs(run.threshold_pace - pace) / pace <= 0.02) return 'unchanged';
    const u = await fetch(`${BASE}${athlete}/sport-settings/${run.id}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ threshold_pace: +pace.toFixed(3) }),
    });
    return u.ok ? 'set' : 'failed';
  } catch (e) {
    return 'failed';
  }
}
