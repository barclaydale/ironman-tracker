// ── App shell: event sidebar, cloud sync, passcode lock, event settings (export / upload) ──
// On Vercel the page saves each event to /api/state (Upstash Redis). With no API
// (opened from disk, GitHub Pages) everything keeps working from localStorage.
// Relies on globals from the main script (EVENT, EVENTS, completions, ...).

const PASS_KEY = 'edit-passcode';
const SB_KEY = 'sidebar-open';
const DIRTY_KEY = LS + 'dirty'; // edits on this device not yet saved to the cloud
const shell = { mode: 'connecting', locked: true, saving: false, timer: null, error: '', savedAt: null };

// ── API ──
function shellPass() {
  return localStorage.getItem(PASS_KEY) || '';
}
async function api(path, opts = {}) {
  const res = await fetch('/api/' + path, {
    ...opts,
    headers: {
      'content-type': 'application/json',
      ...(shellPass() ? { 'x-edit-passcode': shellPass() } : {}),
    },
  });
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const body = isJson ? await res.json() : null;
  if (!res.ok || !isJson) {
    if (res.status === 401) {
      localStorage.removeItem(PASS_KEY);
      shell.locked = true;
    }
    const err = new Error((body && body.error) || `HTTP ${res.status}`);
    err.status = isJson ? res.status : 404; // non-JSON means there's no API here
    throw err;
  }
  return body;
}

// ── Event state ──
function eventState() {
  return {
    completions,
    positions,
    customWorkouts,
    deletedSessions: [...deletedSessions],
    projections,
    missed,
  };
}
function writeLocalState(prefix, st) {
  localStorage.setItem(prefix + 'completions', JSON.stringify(st.completions || {}));
  localStorage.setItem(prefix + 'positions', JSON.stringify(st.positions || {}));
  localStorage.setItem(prefix + 'custom', JSON.stringify(st.customWorkouts || {}));
  localStorage.setItem(prefix + 'deleted', JSON.stringify(st.deletedSessions || []));
  if (st.projections) localStorage.setItem(prefix + 'projections', JSON.stringify(st.projections));
  localStorage.setItem(prefix + 'missed', JSON.stringify(st.missed || {}));
}
function applyEventState(st) {
  completions = st.completions || {};
  positions = st.positions || {};
  customWorkouts = st.customWorkouts || {};
  deletedSessions = new Set(st.deletedSessions || []);
  projections = st.projections || JSON.parse(JSON.stringify(PROJ_DEFAULTS));
  missed = st.missed || {};
  writeLocalState(LS, st);
  if (typeof refreshTargets === 'function') refreshTargets();
  if (RUN_PLAN) rpFreezeLogged();
  renderStats();
  renderTodayTomorrow();
  renderCalendar();
  renderProjections();
  renderStickyNav();
  maybeRefreshChart();
}
function saveEventsLocal() {
  localStorage.setItem('events', JSON.stringify(EVENTS));
}

// ── Sync ──
// The dirty flag holds a fresh token per edit, so a save that finishes only clears
// it when nothing changed while it was on its way (a slow phone connection could
// otherwise mark a newer, unsent edit as saved, and a reload would drop it).
function markDirty() {
  localStorage.setItem(DIRTY_KEY, Date.now() + '-' + Math.random().toString(36).slice(2));
}
window.cloudQueueSync = () => {
  markDirty();
  if (shell.mode === 'cloud' && !shell.locked) {
    clearTimeout(shell.timer);
    shell.timer = setTimeout(pushState, 800);
  } else if (shell.mode === 'cloud') askUnlockToSave();
  renderSyncStatus();
};
// A locked device used to keep edits to itself with only a small dot to show for it,
// so ask for the passcode the first time something is saved (once per page load).
let unlockAsked = false;
function askUnlockToSave() {
  if (unlockAsked) return;
  unlockAsked = true;
  unlock(
    'This device is in view-only mode, so that change is only saved on this device. Enter the edit passcode to save it to the cloud (it\'s remembered here after that).',
  ).then((ok) => ok || shellToast('Not saved to the cloud — unlock (☰ menu) to save'));
}
async function pushState() {
  clearTimeout(shell.timer);
  shell.timer = null;
  shell.saving = true;
  renderSyncStatus();
  const sent = localStorage.getItem(DIRTY_KEY);
  try {
    await api('state?event=' + encodeURIComponent(EVENT.id), {
      method: 'PUT',
      body: JSON.stringify({ state: eventState() }),
    });
    if (localStorage.getItem(DIRTY_KEY) === sent) localStorage.removeItem(DIRTY_KEY);
    else if (!shell.timer) shell.timer = setTimeout(pushState, 800); // newer edit still to send
    shell.savedAt = new Date();
    shell.error = '';
    pushCalendar();
    syncWorkouts();
  } catch (e) {
    shell.error = e.message;
  } finally {
    shell.saving = false;
    renderSyncStatus();
  }
}
// ── Calendar feed ──
// The schedule copy is stored apart from the event state (it carries the workout
// text, ~70 KB) and only uploaded when it actually changes.
const CAL_SENT_KEY = LS + 'cal-sent';
function hashStr(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return String(h >>> 0);
}
async function pushCalendar() {
  if (shell.mode !== 'cloud' || shell.locked) return;
  const sessions = calendarSnapshot();
  const hash = hashStr(EVENT.id + JSON.stringify(sessions));
  if (localStorage.getItem(CAL_SENT_KEY) === hash) return;
  try {
    await api('calendar?event=' + encodeURIComponent(EVENT.id), { method: 'PUT', body: JSON.stringify({ sessions }) });
    localStorage.setItem(CAL_SENT_KEY, hash);
  } catch (e) {} // the next save tries again
}
function calendarUrl() {
  return location.origin + '/api/calendar?event=' + encodeURIComponent(EVENT.id);
}
function openCalendarModal() {
  if (shell.mode !== 'cloud') {
    const m = shellModal('Calendar link', `<p class="shell-msg">The calendar link needs the online (Vercel) version of the site.</p>`, [
      { label: 'OK', primary: true, onClick: () => m.close() },
    ]);
    return;
  }
  pushCalendar();
  const url = calendarUrl();
  const m = shellModal(
    'Calendar link',
    `<p class="shell-msg">Subscribe to this link to see ${esc(EVENT.name)} in your calendar. It always reflects the latest plan, moved sessions and logged workouts.</p>
     <input class="proj-inp" id="cal-url" readonly value="${esc(url)}" style="margin-top:12px" />
     <ol class="shell-msg cal-steps">
       <li><b>Google Calendar</b> (on a computer): Other calendars <b>+</b> → From URL → paste. Google checks for changes every several hours to a day.</li>
       <li><b>Apple Calendar</b>: File → New Calendar Subscription (Mac), or Settings → Calendar → Accounts → Add Subscribed Calendar (iPhone).</li>
     </ol>`,
    [
      { label: 'Close', onClick: () => m.close() },
      {
        label: 'Copy link',
        primary: true,
        onClick: async () => {
          try {
            await navigator.clipboard.writeText(url);
          } catch (e) {
            const inp = document.getElementById('cal-url');
            inp.select();
            document.execCommand('copy');
          }
          m.close();
          shellToast('Calendar link copied');
        },
      },
    ],
  );
  document.getElementById('cal-url').addEventListener('focus', (e) => e.target.select());
}
// ── Garmin via Intervals.icu ──
// Sends the next two weeks of runs (current paces) to Intervals.icu, which puts
// the next 7 days on the watch. Runs automatically when something in that window
// changed (paces, moves, a new day); ⚙ → Send workouts to Garmin forces it.
const IV_SENT_KEY = LS + 'intervals-sent';
const IV_DAYS = 14;
async function syncWorkouts(force) {
  if (!RUN_PLAN) return;
  if (shell.mode !== 'cloud' || shell.locked) {
    if (force) shellToast(shell.mode === 'cloud' ? 'Unlock editing to send workouts' : 'Garmin sync needs the online (Vercel) site');
    return;
  }
  const { events, remove } = rpIntervalsEvents(localDate(), IV_DAYS);
  const thresholdPace = rpSpeed('T', rpVdotOn(localDate())) / 60; // m/s
  const hash = hashStr(JSON.stringify([events, remove, thresholdPace.toFixed(2)]));
  if (!force && localStorage.getItem(IV_SENT_KEY) === hash) return;
  try {
    const r = await api('intervals', { method: 'POST', body: JSON.stringify({ events, remove, thresholdPace }) });
    localStorage.setItem(IV_SENT_KEY, hash);
    if (r.threshold === 'failed')
      shellToast(`Sent ${r.upserted} runs, but couldn't set your threshold pace — set Run threshold pace in Intervals.icu (${rpFmtPace(thresholdPace * 60)}) or pace targets won't reach the watch`);
    else if (force) shellToast(`Sent ${r.upserted} run${r.upserted === 1 ? '' : 's'} to Intervals.icu → Garmin${r.threshold === 'set' ? ' · threshold pace updated' : ''}`);
  } catch (e) {
    if (force) shellToast('Garmin sync failed: ' + e.message);
  }
}
async function pushEvents() {
  await api('state', { method: 'PUT', body: JSON.stringify({ events: EVENTS }) });
}
// Don't lose a queued save when the tab closes
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden' || !shell.timer) return;
  clearTimeout(shell.timer);
  shell.timer = null;
  fetch('/api/state?event=' + encodeURIComponent(EVENT.id), {
    method: 'PUT',
    keepalive: true,
    headers: { 'content-type': 'application/json', 'x-edit-passcode': shellPass() },
    body: JSON.stringify({ state: eventState() }),
  });
});

function renderSyncStatus() {
  const el = document.getElementById('sb-sync');
  const dot = document.getElementById('sync-dot');
  const btn = document.getElementById('sb-lock-btn');
  const dirty = !!localStorage.getItem(DIRTY_KEY);
  let text, cls;
  if (shell.mode === 'connecting') [text, cls] = ['Connecting…', ''];
  else if (shell.mode === 'local') [text, cls] = ['Saved on this device only (no cloud here)', ''];
  else if (shell.mode === 'error') [text, cls] = ['Cloud unavailable: ' + shell.error, 'error'];
  else if (shell.locked) [text, cls] = [dirty ? 'View only · changes on this device are not saved — unlock to save' : 'View only · unlock to edit', dirty ? 'pending' : ''];
  else if (shell.saving || shell.timer) [text, cls] = ['Saving…', 'pending'];
  else if (shell.error) [text, cls] = ['Save failed: ' + shell.error, 'error'];
  else
    [text, cls] = [
      'Saved to cloud' + (shell.savedAt ? ' · ' + shell.savedAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''),
      'saved',
    ];
  if (el) el.textContent = text;
  if (dot) dot.className = 'sync-dot ' + cls;
  if (btn) {
    btn.style.display = shell.mode === 'cloud' ? '' : 'none';
    btn.innerHTML = shell.locked ? '&#x1F512; Unlock' : '&#x1F513; Lock';
  }
}

async function bootShell() {
  renderSidebar();
  renderSyncStatus();
  if (location.protocol === 'file:') {
    shell.mode = 'local';
    return renderSyncStatus();
  }
  let remote;
  try {
    remote = await api('state');
  } catch (e) {
    shell.mode = e.status === 404 || !e.status ? 'local' : 'error';
    shell.error = e.message;
    return renderSyncStatus();
  }
  shell.mode = 'cloud';
  if (shellPass()) {
    try {
      await api('auth', { method: 'POST', body: JSON.stringify({ passcode: shellPass() }) });
      shell.locked = false;
    } catch (e) {}
  }
  if (remote.events && remote.events.length) {
    const mine = JSON.stringify(EVENTS.find((e) => e.id === EVENT.id));
    EVENTS = remote.events;
    saveEventsLocal();
    renderSidebar();
    const theirs = EVENTS.find((e) => e.id === EVENT.id);
    // This event was edited elsewhere (dates/type change the whole layout)
    if (theirs && JSON.stringify(theirs) !== mine) return location.reload();
    // A link to an event this device hadn't heard of yet
    const linked = (location.hash.match(/event=([^&]+)/) || [])[1];
    if (linked && decodeURIComponent(linked) !== EVENT.id && EVENTS.some((e) => e.id === decodeURIComponent(linked)))
      return location.reload();
  } else if (!shell.locked) {
    await pushEvents().catch(() => {});
  }
  try {
    const doc = await api('state?event=' + encodeURIComponent(EVENT.id));
    if (localStorage.getItem(DIRTY_KEY)) {
      // Unsynced edits made on this device win over the cloud copy
      if (!shell.locked) await pushState();
      else askUnlockToSave();
    } else if (doc.state) applyEventState(doc.state);
    // Date/type edits move sessions without a state save, so check the feed copy too
    pushCalendar();
    syncWorkouts();
  } catch (e) {
    shell.error = e.message;
  }
  renderSyncStatus();
}

// ── Passcode lock ──
function unlock(why) {
  return new Promise((resolve) => {
    const m = shellModal(
      why ? 'Unlock to save' : 'Unlock editing',
      `<p class="shell-msg">${why ? esc(why) : "Enter the edit passcode (the <code>EDIT_PASSCODE</code> set in Vercel). It's remembered on this device."}</p>
       <input class="proj-inp" id="sh-pass" type="password" autocomplete="current-password" style="margin-top:12px" />
       <div class="shell-err" id="sh-err"></div>`,
      [
        { label: 'Cancel', onClick: () => (m.close(), resolve(false)) },
        {
          label: 'Unlock',
          primary: true,
          onClick: async () => {
            const pass = document.getElementById('sh-pass').value;
            try {
              await api('auth', { method: 'POST', body: JSON.stringify({ passcode: pass }) });
              localStorage.setItem(PASS_KEY, pass);
              shell.locked = false;
              shell.error = '';
              m.close();
              await afterUnlock();
              resolve(true);
            } catch (e) {
              document.getElementById('sh-err').textContent =
                e.status === 401 ? 'Wrong passcode' : e.message;
            }
          },
        },
      ],
    );
    const inp = document.getElementById('sh-pass');
    inp.focus();
    inp.addEventListener('keydown', (e) => e.key === 'Enter' && m.root.querySelector('.log-btn').click());
  });
}
async function afterUnlock() {
  renderSyncStatus();
  try {
    const remote = await api('state');
    if (!remote.events || !remote.events.length) await pushEvents();
  } catch (e) {}
  if (localStorage.getItem(DIRTY_KEY)) await pushState();
}
function toggleLock() {
  if (shell.locked) return unlock();
  localStorage.removeItem(PASS_KEY);
  shell.locked = true;
  renderSyncStatus();
}
// Resolves true when edits can be saved (or there's no cloud to save to)
async function ensureEditable() {
  if (shell.mode !== 'cloud' || !shell.locked) return true;
  return unlock();
}

// ── Small modal helper (reuses the projection modal styles) ──
function shellModal(title, bodyHTML, actions, width = 420) {
  const root = document.createElement('div');
  root.className = 'proj-modal-overlay';
  root.innerHTML = `<div class="proj-modal" style="width:min(${width}px,92vw)">
    <div class="proj-modal-hdr"><div style="font-family:var(--oswald);font-size:21px;font-weight:700;letter-spacing:0.04em">${esc(title)}</div>
    <button class="sb-close" aria-label="Close">&#x2715;</button></div>
    <div class="proj-modal-body">${bodyHTML}</div>
    <div class="proj-modal-actions"></div></div>`;
  const close = () => root.remove();
  root.querySelector('.sb-close').onclick = close;
  root.addEventListener('click', (e) => e.target === root && close());
  const bar = root.querySelector('.proj-modal-actions');
  actions.forEach((a) => {
    const b = document.createElement('button');
    b.className = a.primary ? 'log-btn' : 'proj-update-btn';
    if (a.primary) b.style.marginLeft = 'auto';
    if (a.danger) b.style.color = 'var(--run)';
    if (a.id) b.id = a.id;
    if (a.disabled) b.disabled = true;
    b.textContent = a.label;
    b.onclick = a.onClick;
    bar.appendChild(b);
  });
  document.body.appendChild(root);
  return { root, close };
}

// ── Sidebar ──
function toggleSidebar(open) {
  const on = open != null ? open : !document.body.classList.contains('sb-open');
  document.body.classList.toggle('sb-open', on);
  localStorage.setItem(SB_KEY, on ? '1' : '');
}
function renderSidebar() {
  const today = localDate(0);
  const sorted = [...EVENTS].sort((a, b) => (a.raceDate < b.raceDate ? -1 : 1));
  const upcoming = sorted.filter((e) => e.raceDate >= today);
  const past = sorted.filter((e) => e.raceDate < today).reverse();
  const item = (e) => {
    const t = EVENT_TYPES[e.type] || EVENT_TYPES.other;
    const meta = `${fmtEventDate(e.raceDate, { month: 'short', day: 'numeric', year: 'numeric' })} · ${t.label}`;
    return `<div class="sb-item${e.id === EVENT.id ? ' active' : ''}" onclick="switchEvent('${esc(e.id)}')">
      <div class="sb-item-main"><div class="sb-item-name">${esc(e.name)}</div><div class="sb-item-meta">${esc(meta)}</div></div>
      <button class="sb-edit" title="Edit event" onclick="event.stopPropagation();openEventModal('${esc(e.id)}')">&#x270E;</button>
    </div>`;
  };
  document.getElementById('sb-list').innerHTML =
    (upcoming.length ? '<div class="sb-group">Upcoming</div>' + upcoming.map(item).join('') : '') +
    (past.length ? '<div class="sb-group">Past</div>' + past.map(item).join('') : '');
}
function switchEvent(id) {
  if (id === EVENT.id) return toggleSidebar(false);
  localStorage.setItem('active-event', id);
  location.hash = 'event=' + encodeURIComponent(id);
  location.reload();
}

// ── Add / edit events ──
function slugify(str) {
  return (
    String(str)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'event'
  );
}
function openEventModal(id) {
  const ev = id ? EVENTS.find((e) => e.id === id) : null;
  // IMFL's dates and type are baked into its coached plan
  const fixed = ev && ev.id === 'imfl-2026';
  const v = ev || { name: '', type: 'full', raceDate: '', startDate: '', location: '', goal: '' };
  const groups = [...new Set(Object.values(EVENT_TYPES).map((t) => t.group))];
  const typeOpts = groups
    .map(
      (g) =>
        `<optgroup label="${esc(g)}">` +
        Object.entries(EVENT_TYPES)
          .filter(([, t]) => t.group === g)
          .map(([k, t]) => `<option value="${k}"${k === v.type ? ' selected' : ''}>${esc(t.label)}</option>`)
          .join('') +
        '</optgroup>',
    )
    .join('');
  const m = shellModal(
    ev ? 'Edit event' : 'New event',
    `<div class="ev-form">
      <label class="wide">Name<input class="proj-inp" id="ev-name" value="${esc(v.name)}" placeholder="IRONMAN Musselman 2027" /></label>
      <label>Type<select class="proj-inp" id="ev-type"${fixed ? ' disabled' : ''}>${typeOpts}</select></label>
      <label>Race date<input class="proj-inp" id="ev-race" type="date" value="${esc(v.raceDate)}"${fixed ? ' disabled' : ''} /></label>
      <label>Training starts<input class="proj-inp" id="ev-start" type="date" value="${esc(v.startDate)}"${fixed ? ' disabled' : ''} /></label>
      <label>Location<input class="proj-inp" id="ev-loc" value="${esc(v.location || '')}" placeholder="Geneva, NY" /></label>
      <label class="wide"><span id="ev-goal-lbl">Goal time</span><span class="goal-row"><input class="proj-inp" id="ev-goal" inputmode="numeric" autocomplete="off" /><select class="proj-inp" id="ev-goal-fmt" aria-label="Goal time format"><option value="hm">hh:mm</option><option value="ms">mm:ss</option></select></span></label>
      <label class="wide">Race website<input class="proj-inp" id="ev-url" type="url" inputmode="url" value="${esc(v.url || '')}" placeholder="https://www.ironman.com/races/…" /></label>
    </div>
    <div class="shell-err" id="ev-err"></div>`,
    [
      ...(ev && !fixed ? [{ label: 'Delete', danger: true, onClick: () => deleteEvent(ev, m) }] : []),
      { label: 'Cancel', onClick: () => m.close() },
      { label: ev ? 'Save' : 'Create', primary: true, onClick: () => saveEvent(ev, m) },
    ],
  );
  // Suggest a start date from the race date until the user picks one
  const startEl = document.getElementById('ev-start');
  let startTouched = !!v.startDate;
  startEl.addEventListener('input', () => (startTouched = true));
  const suggest = () => {
    const race = document.getElementById('ev-race').value;
    if (startTouched || !race) return;
    startEl.value = addDays(race, -7 * (EVENT_TYPES[document.getElementById('ev-type').value] || EVENT_TYPES.other).weeks);
  };
  document.getElementById('ev-race').addEventListener('input', suggest);
  document.getElementById('ev-type').addEventListener('change', suggest);
  // Goal: h:mm or m:ss depending on the race; 'Other' picks its own format
  const goalEl = document.getElementById('ev-goal');
  const fmtEl = document.getElementById('ev-goal-fmt');
  const typeEl = document.getElementById('ev-type');
  const syncGoalFmt = () => {
    const fmt = goalFormat(typeEl.value, fmtEl.value);
    fmtEl.value = fmt;
    fmtEl.hidden = typeEl.value !== 'other';
    goalEl.placeholder = fmt === 'hm' ? 'hh:mm' : 'mm:ss';
    document.getElementById('ev-goal-lbl').textContent = `Goal time (${goalEl.placeholder})`;
  };
  fmtEl.value = goalFormat(v.type, v.goalFmt);
  goalEl.value = normalizeGoal(v.goal, fmtEl.value);
  syncGoalFmt();
  typeEl.addEventListener('change', syncGoalFmt);
  fmtEl.addEventListener('change', syncGoalFmt);
  // Digits only; the colon goes in before the last two (works on a phone's number pad)
  goalEl.addEventListener('input', () => {
    const d = goalEl.value.replace(/\D/g, '').replace(/^0+(?=\d{3})/, '').slice(0, 4);
    goalEl.value = d.length > 2 ? d.slice(0, -2) + ':' + d.slice(-2) : d;
  });
  document.getElementById('ev-name').focus();
}
async function saveEvent(ev, m) {
  const err = document.getElementById('ev-err');
  const val = (id) => document.getElementById(id).value.trim();
  const next = {
    ...(ev || {}),
    name: val('ev-name'),
    type: val('ev-type'),
    raceDate: val('ev-race'),
    startDate: val('ev-start'),
    location: val('ev-loc'),
    goal: val('ev-goal'),
    goalFmt: val('ev-goal-fmt'),
    url: val('ev-url'),
  };
  const goal = normalizeGoal(next.goal, goalFormat(next.type, next.goalFmt));
  if (next.goal && !goal)
    return (err.textContent = `Goal time should look like ${document.getElementById('ev-goal').placeholder}`);
  next.goal = goal;
  if (!next.goal) delete next.goal;
  if (next.type !== 'other' || !next.goal) delete next.goalFmt;
  if (next.url && !/^[a-z][a-z0-9+.-]*:/i.test(next.url)) next.url = 'https://' + next.url;
  if (next.url && !safeUrl(next.url)) return (err.textContent = "That race website doesn't look like a web address");
  if (!next.url) delete next.url;
  if (!next.name) return (err.textContent = 'Give the event a name');
  if (!next.raceDate || !next.startDate) return (err.textContent = 'Race date and training start are required');
  if (next.startDate >= next.raceDate) return (err.textContent = 'Training has to start before race day');
  if (!(await ensureEditable())) return;
  if (!ev) {
    let id = slugify(next.name),
      n = 2;
    while (EVENTS.some((e) => e.id === id)) id = slugify(next.name) + '-' + n++;
    next.id = id;
  }
  const prevEvents = EVENTS;
  EVENTS = ev ? EVENTS.map((e) => (e.id === ev.id ? next : e)) : [...EVENTS, next];
  try {
    if (shell.mode === 'cloud') await pushEvents();
  } catch (e) {
    EVENTS = prevEvents;
    return (err.textContent = 'Could not save: ' + e.message);
  }
  saveEventsLocal();
  m.close();
  if (!ev) return switchEvent(next.id);
  if (ev.id === EVENT.id) location.reload();
  else renderSidebar();
}
async function deleteEvent(ev, m) {
  if (!confirm(`Delete "${ev.name}" and all of its training data? This can't be undone.`)) return;
  if (!(await ensureEditable())) return;
  const prevEvents = EVENTS;
  EVENTS = EVENTS.filter((e) => e.id !== ev.id);
  try {
    if (shell.mode === 'cloud') {
      await pushEvents();
      await api('state?event=' + encodeURIComponent(ev.id), { method: 'DELETE' });
      await api('calendar?event=' + encodeURIComponent(ev.id), { method: 'DELETE' }).catch(() => {});
    }
  } catch (e) {
    EVENTS = prevEvents;
    return (document.getElementById('ev-err').textContent = 'Could not delete: ' + e.message);
  }
  saveEventsLocal();
  const prefix = lsPrefixFor(ev.id);
  Object.keys(localStorage)
    .filter((k) => k.startsWith(prefix))
    .forEach((k) => localStorage.removeItem(k));
  m.close();
  if (ev.id === EVENT.id) switchEvent((EVENTS.find((e) => e.id === 'imfl-2026') || EVENTS[0]).id);
  else renderSidebar();
}

// ── Gear menu (top row): export or import the event being viewed ──
function toggleGearMenu(open) {
  const pop = document.getElementById('gear-pop');
  const btn = document.getElementById('gear-btn');
  open = open ?? pop.hidden;
  pop.hidden = !open;
  btn.setAttribute('aria-expanded', open);
  if (open) pop.querySelector('button').focus();
}
function gearPick(fn) {
  toggleGearMenu(false);
  fn();
}
document.addEventListener('click', (e) => {
  if (!e.target.closest('#gear-menu')) toggleGearMenu(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !document.getElementById('gear-pop').hidden) {
    toggleGearMenu(false);
    document.getElementById('gear-btn').focus();
  }
});
// Brief confirmation at the bottom of the screen
function shellToast(text) {
  const t = document.createElement('div');
  t.className = 'shell-toast';
  t.setAttribute('role', 'status');
  t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 4000);
}


// ── Log an injury / time off: mark every plan session in a date range at once ──
// Sessions already logged or already marked stay as they are. Optionally brings
// back sessions removed from the calendar in the range and marks them too.
function injuryRangeScan(from, to, reason, restore) {
  const r = { mark: [], restore: [], logged: 0, marked: 0, removed: 0, clear: [] };
  if (!from || !to || from > to) return r;
  PLAN.forEach((s) => {
    if (s.id === 'race-day' || s.type === 'race') return;
    const d = effectiveDate(s);
    if (d < from || d > to) return;
    const m = missed[s.id];
    if (m && m.reason === reason) r.clear.push(s.id);
    const del = deletedSessions.has(s.id);
    if (del && !restore) return void r.removed++;
    if (completions[s.id]) return void r.logged++;
    if (m) return void r.marked++;
    r.mark.push(s.id);
    if (del) r.restore.push(s.id);
  });
  return r;
}
function openInjuryModal() {
  const reasons = ['injury', 'skipped'];
  const m = shellModal(
    'Log injury / time off',
    `<p class="shell-msg">Mark every planned session in a date range at once. Sessions you already logged or marked stay as they are.</p>
    <div class="ev-form" style="margin-top:12px">
      <label>From<input class="proj-inp" id="inj-from" type="date" value="${localDate(-7)}" /></label>
      <label>To<input class="proj-inp" id="inj-to" type="date" value="${localDate(0)}" /></label>
      <label>Reason<select class="proj-inp" id="inj-reason">${reasons
        .map((k) => `<option value="${k}">${esc(MISSED_REASONS[k].label)}</option>`)
        .join('')}</select></label>
      <label>Note<input class="proj-inp" id="inj-note" placeholder="quad" autocomplete="off" /></label>
      <label class="wide" style="flex-direction:row;align-items:center;gap:8px;font-size:13px;color:var(--text);cursor:pointer">
        <input type="checkbox" id="inj-restore" checked style="width:18px;height:18px;margin:0;flex:none" />
        Also bring back sessions removed from the calendar in these dates</label>
    </div>
    <div class="set-preview" id="inj-preview" aria-live="polite"></div>
    <button class="proj-update-btn" id="inj-clear" hidden style="margin-top:10px;width:100%;padding:8px 10px"></button>`,
    [
      { label: 'Cancel', onClick: () => m.close() },
      { label: 'Mark sessions', id: 'inj-apply', primary: true, onClick: () => applyInjuryRange(m) },
    ],
  );
  const $ = (id) => document.getElementById(id);
  const clearBtn = $('inj-clear');
  clearBtn.onclick = () => clearInjuryRange(m);
  const update = () => {
    const v = injuryValues();
    const r = injuryRangeScan(v.from, v.to, v.reason, v.restore);
    const lbl = MISSED_REASONS[v.reason].label;
    const n = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
    let html;
    if (!v.from || !v.to) html = 'Pick both dates.';
    else if (v.from > v.to) html = '<span class="set-warn">The From date is after the To date.</span>';
    else {
      html = r.mark.length
        ? `<strong>${n(r.mark.length, 'session')}</strong> will be marked ${esc(lbl)}` +
          (r.restore.length ? ` (${r.restore.length} brought back from removed)` : '') + '.'
        : 'No sessions to mark in these dates.';
      const stay = [];
      if (r.logged) stay.push(`${r.logged} already logged`);
      if (r.marked) stay.push(`${r.marked} already marked`);
      if (stay.length) html += ` ${stay.join(' and ')} stay${r.logged + r.marked === 1 ? 's' : ''} as ${r.logged + r.marked === 1 ? 'it is' : 'they are'}.`;
      if (r.removed) html += ` ${n(r.removed, 'removed session')} stay${r.removed === 1 ? 's' : ''} removed.`;
    }
    $('inj-preview').innerHTML = html;
    $('inj-apply').disabled = !r.mark.length;
    $('inj-apply').textContent = r.mark.length ? `Mark ${n(r.mark.length, 'session')}` : 'Mark sessions';
    clearBtn.hidden = !r.clear.length;
    clearBtn.textContent = `Clear ${r.clear.length} marked session${r.clear.length === 1 ? '' : 's'} in this range`;
  };
  ['inj-from', 'inj-to', 'inj-reason', 'inj-restore', 'inj-note'].forEach((id) => {
    $(id).addEventListener('input', update);
    $(id).addEventListener('change', update);
  });
  update();
}
function injuryValues() {
  const $ = (id) => document.getElementById(id);
  return {
    from: $('inj-from').value,
    to: $('inj-to').value,
    reason: $('inj-reason').value,
    note: $('inj-note').value.trim(),
    restore: $('inj-restore').checked,
  };
}
function injuryRerender() {
  renderStats();
  renderTodayTomorrow();
  renderCalendar();
  maybeRefreshChart();
}
async function applyInjuryRange(m) {
  if (!(await ensureEditable())) return;
  const v = injuryValues();
  const r = injuryRangeScan(v.from, v.to, v.reason, v.restore);
  if (!r.mark.length) return;
  const at = new Date().toISOString();
  r.mark.forEach((id) => {
    const rec = { reason: v.reason, at };
    if (v.note) rec.note = v.note;
    missed[id] = rec;
  });
  if (r.restore.length) {
    r.restore.forEach((id) => deletedSessions.delete(id));
    saveDeleted();
  }
  saveMissed();
  injuryRerender();
  m.close();
  const k = r.mark.length;
  shellToast(`Marked ${k} session${k === 1 ? '' : 's'} as ${MISSED_REASONS[v.reason].label}`);
}
async function clearInjuryRange(m) {
  if (!(await ensureEditable())) return;
  const v = injuryValues();
  const ids = injuryRangeScan(v.from, v.to, v.reason, v.restore).clear;
  if (!ids.length) return;
  ids.forEach((id) => clearMissed(id, true));
  saveMissed();
  injuryRerender();
  m.close();
  shellToast(`Cleared ${ids.length} ${MISSED_REASONS[v.reason].label} session${ids.length === 1 ? '' : 's'}`);
}
// ── Mark a day: one day's sessions at once, ticking which ones ──
// Sessions not yet logged or marked start ticked; untick any you did. Logged and
// already-marked sessions are listed but locked (change those from the session).
function daySessionsFor(date) {
  return PLAN.filter((s) => s.id !== 'race-day' && effectiveDate(s) === date && !deletedSessions.has(s.id));
}
function dayMarkable(date) {
  return daySessionsFor(date).filter((s) => !completions[s.id] && !missed[s.id]);
}
function openDayMarkModal(date) {
  const sessions = daySessionsFor(date);
  const label = fmtEventDate(date, { weekday: 'short', month: 'short', day: 'numeric' });
  let reason = 'injury';
  const row = (s) => {
    const rec = missed[s.id];
    const locked = !!(completions[s.id] || rec);
    const state = completions[s.id]
      ? '<span class="dm-state done">&#x2713; Logged</span>'
      : rec
        ? `<span class="dm-state" style="color:${MISSED_REASONS[rec.reason].color}">${esc(MISSED_REASONS[rec.reason].label)}</span>`
        : '';
    return `<label class="dm-row${locked ? ' locked' : ''}">
      <input type="checkbox" value="${esc(s.id)}" ${locked ? 'disabled' : 'checked'} />
      ${badge(s.type)}
      <span class="dm-title">${esc(s.title)}</span>${state}
    </label>`;
  };
  const opt = (r, sub) =>
    `<button type="button" class="miss-opt${r === reason ? ' sel' : ''}" data-r="${r}" style="--mc:${MISSED_REASONS[r].color}"><b>${esc(MISSED_REASONS[r].label)}</b><small>${sub}</small></button>`;
  const m = shellModal(
    'Mark ' + label,
    `<p class="shell-msg">Tick the sessions you didn&rsquo;t do. To record doing something else instead, open that session and choose <b>Swapped</b>.</p>
     <div class="dm-list">${sessions.map(row).join('')}</div>
     <div class="miss-opts dm-opts" style="grid-template-columns:1fr 1fr">${opt('injury', 'rest was right')}${opt('skipped', 'could have')}</div>
     <input class="proj-inp" id="dm-note" placeholder="Note (optional), e.g. quad" maxlength="140" autocomplete="off" style="margin-top:10px" />`,
    [
      { label: 'Cancel', onClick: () => m.close() },
      { label: 'Mark', primary: true, id: 'dm-go', onClick: () => applyDayMark(m, reason) },
    ],
  );
  const go = m.root.querySelector('#dm-go');
  const boxes = [...m.root.querySelectorAll('.dm-row input:not(:disabled)')];
  const update = () => {
    const n = boxes.filter((b) => b.checked).length;
    go.disabled = !n;
    go.textContent = n ? `Mark ${n} ${MISSED_REASONS[reason].label}` : 'Mark';
  };
  boxes.forEach((b) => b.addEventListener('change', update));
  m.root.querySelectorAll('.dm-opts .miss-opt').forEach((b) =>
    b.addEventListener('click', () => {
      reason = b.dataset.r;
      m.root.querySelectorAll('.dm-opts .miss-opt').forEach((x) => x.classList.toggle('sel', x === b));
      update();
    }),
  );
  update();
}
async function applyDayMark(m, reason) {
  const ids = [...m.root.querySelectorAll('.dm-row input:checked:not(:disabled)')].map((b) => b.value);
  if (!ids.length || !(await ensureEditable())) return;
  const note = (m.root.querySelector('#dm-note').value || '').trim().slice(0, 140);
  const at = new Date().toISOString();
  ids.forEach((id) => {
    if (completions[id] || missed[id]) return; // logged or marked meanwhile (e.g. on another device)
    missed[id] = note ? { reason, note, at } : { reason, at };
  });
  saveMissed();
  injuryRerender();
  m.close();
  shellToast(`Marked ${ids.length} session${ids.length === 1 ? '' : 's'} as ${MISSED_REASONS[reason].label}`);
}
async function readExportFile(file) {
  if (/\.zip$/i.test(file.name) || /zip/.test(file.type)) {
    await exLoadScript(EX_LIBS.jszip);
    const zip = await JSZip.loadAsync(file);
    const files = Object.values(zip.files).filter((f) => !f.dir && /\.json$/i.test(f.name));
    const entry = files.find((f) => /raw-data\.json$/i.test(f.name)) || files[0];
    if (!entry) throw new Error('No .json export found inside the zip');
    return JSON.parse(await entry.async('string'));
  }
  try {
    return JSON.parse(await file.text());
  } catch (e) {
    throw new Error("That file isn't valid JSON.");
  }
}
function countLogged(st) {
  return (
    Object.keys(st.completions || {}).length +
    Object.values(st.customWorkouts || {}).filter((w) => w.done).length
  );
}
function stateFromRaw(raw) {
  return {
    completions: raw.completions || {},
    positions: raw.positions || {},
    customWorkouts: raw.customWorkouts || {},
    deletedSessions: raw.deletedSessions || [],
    projections: raw.projections,
    missed: raw.missed || {},
  };
}
// Checks the file and describes what uploading it would do, without changing anything
function describeUpload(data) {
  const raw = data && data.raw;
  if (!raw || typeof raw.completions !== 'object')
    throw new Error("This isn't a training export from this site.");
  const when = data.exportedAt ? ` on ${new Date(data.exportedAt).toLocaleDateString()}` : '';
  // Exports name their event; the first export format only had race info (IMFL 2026)
  const from = data.event || (data.race && data.race.date === '2026-11-07' ? DEFAULT_EVENTS[0] : null);
  const other = from && from.id !== EVENT.id;
  return {
    summary: `${other ? from.name : EVENT.name}: ${countLogged(raw)} logged sessions${when}.`,
    warning:
      (other ? `This was exported from “${from.name}”, not the event you're viewing. ` : '') +
      `It will replace all training saved for “${EVENT.name}”.`,
    apply: () => uploadIntoEvent(stateFromRaw(raw)),
  };
}
async function uploadIntoEvent(st) {
  applyEventState(st);
  if (shell.mode === 'cloud') {
    await pushState();
    if (shell.error) throw new Error(shell.error);
  }
  return `Replaced ${EVENT.name} with ${countLogged(st)} logged sessions.`;
}

function openUploadModal() {
  let plan = null;
  const m = shellModal(
    `Import into ${EVENT.name}`,
    `<p class="shell-msg">Choose a file from ⚙ → Export (<code>…-raw-data.json</code> or the
     export <code>.zip</code>). You’ll see what’s in it before anything changes. It replaces all
     training saved for ${esc(EVENT.name)}; your other events aren’t touched.
     <strong>Replacing can’t be undone.</strong></p>
     <label class="set-file"><span>File</span>
       <input type="file" id="up-file" accept=".json,.zip,application/json,application/zip" /></label>
     <div class="set-preview" id="up-preview" hidden></div>
     <p class="shell-err" id="up-err" role="alert"></p>`,
    [
      { label: 'Cancel', onClick: () => m.close() },
      {
        label: 'Replace my data',
        primary: true,
        id: 'up-go',
        disabled: true,
        onClick: async () => {
          if (!plan || !(await ensureEditable())) return;
          const go = document.getElementById('up-go');
          go.disabled = true;
          go.textContent = 'Replacing…';
          try {
            const summary = await plan.apply();
            m.close();
            shellToast(summary);
          } catch (e) {
            document.getElementById('up-err').textContent = 'Upload failed: ' + e.message;
            go.disabled = false;
            go.textContent = 'Replace my data';
          }
        },
      },
    ],
    480,
  );
  document.getElementById('up-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    const prev = document.getElementById('up-preview');
    const err = document.getElementById('up-err');
    const go = document.getElementById('up-go');
    plan = null;
    go.disabled = true;
    prev.hidden = true;
    err.textContent = '';
    if (!file) return;
    try {
      plan = describeUpload(await readExportFile(file));
      prev.innerHTML = `<strong>${esc(file.name)}</strong>: ${esc(plan.summary)}<br><span class="set-warn">${esc(plan.warning)}</span>`;
      prev.hidden = false;
      go.disabled = false;
    } catch (ex) {
      err.textContent = ex.message;
    }
  });
}

if (localStorage.getItem(SB_KEY)) document.body.classList.add('sb-open');
bootShell();
