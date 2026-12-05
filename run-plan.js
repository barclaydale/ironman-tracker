// ── Personal run plans (plans/*.js) ──
// Turns a plan's run segments into the numbers each session shows: the known
// number (time or distance), an estimate of the other one, and a target average
// heart rate. Paces come from a fitness level (Jack Daniels' VDOT) that moves
// from the plan's starting fitness to the goal by peak week, then shifts up or
// down by how your logged runs actually compare. Loaded before the main script;
// everything here is called lazily once EVENT, completions etc. exist.

// m: fraction of marathon-pace speed; race: pace you could race that distance
// at; plus: seconds per mile slower than marathon pace. hr: avg bpm range,
// from the IMFL zones (Z1 104–134, Z2 135–150, Z3 151–165, Z4 166–181).
const RP_EFFORTS = {
  shuffle: { label: 'Walk / shuffle', m: 0.55, hr: [112, 125] },
  jog: { label: 'Easy jog', m: 0.72, hr: [125, 135] },
  rec: { label: 'Recovery', m: 0.76, hr: [125, 135] },
  easy: { label: 'Easy · Z2', m: 0.81, hr: [135, 145] },
  mod: { label: 'Easy-mod · upper Z2', m: 0.86, hr: [143, 150] },
  steady: { label: 'Steady · 90–95% MP', m: 0.925, hr: [148, 155] },
  float: { label: 'Float · MP + 30s/km', plus: 48, hr: [148, 156] },
  M: { label: 'Marathon pace', race: 42195, hr: [153, 160] },
  MHM: { label: 'Marathon–half effort', mix: ['M', 'HM'], hr: [156, 163] },
  HM: { label: 'Half-marathon pace', race: 21097.5, hr: [160, 166] },
  T: { label: 'Threshold', race: 15000, hr: [163, 170] },
  '10k': { label: '10K pace', race: 10000, hr: [166, 173] },
  '5k': { label: '5K pace', race: 5000, hr: [170, 177] },
  '3k': { label: '3K pace', race: 3000, hr: [174, 180] },
  mile: { label: 'Mile pace', race: 1609.34, hr: [176, 183] },
};
const RP_PACE_ROWS = ['easy', 'mod', 'steady', 'M', 'HM', 'T', '10k', '5k'];
const RP_HILLY = 0.96; // hills cost ~4% of flat speed at the same effort
const RP_MILE = 1609.34;

// Daniels & Gilbert: oxygen cost of running at v m/min, and the share of VO2max
// you can hold for t minutes. VDOT = cost / share.
function rpVo2(v) {
  return -4.6 + 0.182258 * v + 0.000104 * v * v;
}
function rpShare(t) {
  return 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
}
function rpVdot(meters, minutes) {
  return rpVo2(meters / minutes) / rpShare(minutes);
}
function rpBisect(f, lo, hi) {
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
// Race time (min) for a distance at a given VDOT; VDOT falls as time grows
function rpRaceMinutes(vdot, meters) {
  return rpBisect((t) => rpVdot(meters, t) - vdot, meters / 600, meters / 40);
}
// Speed in m/min for an effort at a VDOT (cached: the calendar asks a lot)
const rpSpeedCache = new Map();
function rpSpeed(effort, vdot) {
  const key = effort + '@' + vdot.toFixed(4);
  if (!rpSpeedCache.has(key)) rpSpeedCache.set(key, rpSpeedCalc(effort, vdot));
  return rpSpeedCache.get(key);
}
function rpSpeedCalc(effort, vdot) {
  const e = RP_EFFORTS[effort] || RP_EFFORTS.easy;
  if (e.race) return e.race / rpRaceMinutes(vdot, e.race);
  const m = rpSpeed('M', vdot);
  if (e.m) return e.m * m;
  if (e.plus) return RP_MILE / (RP_MILE / m + e.plus / 60);
  return e.mix.reduce((s, k) => s + rpSpeed(k, vdot), 0) / e.mix.length;
}
function rpFmtPace(speed) {
  const secs = Math.round((RP_MILE / speed) * 60);
  return Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0') + '/mi';
}
function rpFmtMin(min) {
  const m = Math.round(min);
  return m < 60 ? m + ' min' : Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
}
function rpFmtMi(meters) {
  return (meters / RP_MILE).toFixed(1) + ' mi';
}

// ── The plan for this event ──
function findRunPlan() {
  if (EVENT_TYPE.group !== 'Running') return null;
  return (window.RUN_PLANS || []).find((p) => p.raceDate === EVENT.raceDate) || null;
}
function rpMarathonVdot(hmm) {
  const [h, m] = String(hmm).split(':').map(Number);
  return rpVdot(42195, h * 60 + m);
}
function rpGoalVdot(plan) {
  // The event's own goal wins when it's a marathon time
  const goal = EVENT.type === 'marathon' && GOAL && GOAL_FMT === 'hm' ? GOAL : plan.goal;
  return rpMarathonVdot(goal);
}
// Planned fitness on a date: start → goal by three weeks out, then held
function rpPlannedVdot(plan, date) {
  const v0 = rpMarathonVdot(plan.startMarathon);
  const v1 = rpGoalVdot(plan);
  const span = (new Date(addDays(plan.raceDate, -21)) - new Date(plan.startDate)) / 864e5;
  const f = Math.min(1, Math.max(0, (new Date(date) - new Date(plan.startDate)) / 864e5 / span));
  return v0 + (v1 - v0) * f;
}

// ── Segments → time, distance, heart rate ──
function rpSegMinutes(seg, speed) {
  const [amt, unit] = seg;
  if (unit === 'min') return amt;
  if (unit === 'sec') return amt / 60;
  if (unit === 'km') return (amt * 1000) / speed;
  if (unit === 'mi') return (amt * RP_MILE) / speed;
  return 0;
}
function rpHrMid(effort, minutes) {
  const e = RP_EFFORTS[effort] || RP_EFFORTS.easy;
  // Heart rate lags short reps: anything under 2 min counts as upper Z2
  const hr = minutes < 2 && (e.race || e.mix) ? RP_EFFORTS.mod.hr : e.hr;
  return (hr[0] + hr[1]) / 2;
}
function rpFlatten(segs) {
  const out = [];
  segs.forEach((s) => (Array.isArray(s) ? out.push(s) : s.s.forEach((x) => out.push(...Array(s.x).fill(x)))));
  return out;
}
function rpKnownMeters(known) {
  return known.km ? known.km * 1000 : known.mi ? known.mi * RP_MILE : null;
}
// Evaluates a session at a VDOT: total minutes, meters and average heart rate
function rpEvaluate(s, vdot) {
  let min = 0,
    meters = 0,
    hrMin = 0,
    fill = null;
  rpFlatten(s.segs).forEach((seg) => {
    if (seg[1] === 'fill') return (fill = seg);
    const speed = rpSpeed(seg[2], vdot) * (seg[3] ? RP_HILLY : 1);
    const t = rpSegMinutes(seg, speed);
    min += t;
    meters += t * speed;
    hrMin += rpHrMid(seg[2], t) * t;
  });
  if (fill) {
    const speed = rpSpeed(fill[2], vdot);
    const knownM = rpKnownMeters(s.known);
    const t = Math.max(0, knownM ? (knownM - meters) / speed : s.known.min - min);
    min += t;
    meters += t * speed;
    hrMin += rpHrMid(fill[2], t) * t;
  }
  return { min, meters, hr: min ? hrMin / min : 0 };
}

// ── Calibration from logged runs ──
// Each logged run (distance + time) implies the VDOT that would have produced
// that average pace for that session's mix of efforts. The gap to the planned
// VDOT on that day, averaged over recent runs (newest weighted most, shrunk
// toward zero while there are few), shifts every future estimate.
let rpCalCache = { key: '', cal: null };
// How much a run says about fitness: easy pace is loose (0.4), paced work is tight (1)
function rpSignal(segs) {
  let all = 0,
    quality = 0;
  rpFlatten(segs).forEach(([amt, unit, effort]) => {
    const min = unit === 'min' ? amt : unit === 'sec' ? amt / 60 : unit === 'fill' ? 0 : amt * 5; // km/mi ≈ 5 min each
    all += min;
    if (!RP_EFFORTS[effort].m || effort === 'steady') quality += min;
  });
  return 0.4 + 0.6 * (all ? quality / all : 0);
}
function rpCalibration() {
  const plan = RUN_PLAN;
  const logged = [];
  PLAN.forEach((s) => {
    const c = completions[s.id];
    if (s.type === 'run' && s.segs && c && c.distance > 0 && c.duration > 0)
      logged.push({ s, date: effectiveDate(s), mi: c.distance, min: c.duration, w: rpSignal(s.segs) });
  });
  // Runs added by hand count as easy runs, at a lower weight still
  Object.values(customWorkouts).forEach((w) => {
    if (w.type === 'run' && w.done && w.distance > 0 && w.duration > 0 && w.date >= plan.startDate)
      logged.push({ s: { segs: [[w.duration, 'min', 'easy']] }, date: w.date, mi: w.distance, min: w.duration, w: 0.3 });
  });
  const key = logged.map((l) => [l.date, l.mi, l.min].join()).join('|') + plan.startMarathon + GOAL;
  if (rpCalCache.key === key) return rpCalCache.cal;
  const pts = logged
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, 8)
    .map((l) => {
      const actual = (l.mi * RP_MILE) / l.min;
      const s = { segs: l.s.segs, known: { min: l.min } }; // not {...l.s}: its getters call back in here
      const implied = rpBisect((v) => actual - rpEvaluate(s, v).meters / rpEvaluate(s, v).min, 20, 85);
      return { delta: implied - rpPlannedVdot(plan, l.date), w: l.w, implied };
    });
  let sum = 0,
    wsum = 0;
  pts.forEach((p, i) => {
    const w = p.w * Math.pow(0.85, i);
    sum += p.delta * w;
    wsum += w;
  });
  // Shrink toward the plan while evidence is thin (total weight under ~3 workouts)
  const offset = wsum ? (sum / wsum) * (wsum / (wsum + 2)) : 0;
  const cal = { offset: Math.max(-8, Math.min(8, offset)), runs: pts.length };
  rpCalCache = { key, cal };
  return cal;
}
function rpVdotOn(date) {
  return rpPlannedVdot(RUN_PLAN, date) + rpCalibration().offset;
}

// ── Building the site's PLAN / phases from the plan file ──
function rpSessionId(s, n) {
  return 'mp-' + s.d + '-' + s.t + (n > 1 ? '-' + n : '');
}
function buildRunPlan(plan) {
  const seen = {};
  const out = [];
  plan.sessions.forEach((src) => {
    const off = Math.round((new Date(src.d + 'T12:00:00') - new Date(EVENT.startDate + 'T12:00:00')) / 864e5);
    if (off < 0) return; // before this event's training start
    const k = src.d + src.t;
    seen[k] = (seen[k] || 0) + 1;
    const ph = rpPhaseFor(plan, src.d);
    const s = {
      ...src,
      id: rpSessionId(src, seen[k]),
      week: Math.floor(off / 7) + 1,
      dayName: DAYS[off % 7],
      date: src.d,
      type: src.t,
      phase: ph.index + 1,
      phaseName: ph.name,
      phaseColor: ph.color,
      unit: src.t === 'run' ? 'mi' : '',
    };
    if (src.t === 'run') {
      Object.defineProperties(s, {
        summary1: { get: () => rpCardLine(s), enumerable: true },
        summary2: { get: () => s.sub || '', enumerable: true },
        detail: { get: () => rpRunDetail(s), enumerable: true },
        targetDuration: { get: () => Math.round(rpEstimate(s).min), enumerable: true },
        targetDistance: { get: () => +(rpEstimate(s).meters / RP_MILE).toFixed(1), enumerable: true },
      });
    } else {
      Object.assign(s, { summary1: src.min ? src.min + ' min' : '', summary2: '', detail: rpTextDetail(src), targetDuration: src.min || null, targetDistance: null });
    }
    out.push(s);
  });
  const race = genericPlan()[0];
  Object.defineProperty(race, 'detail', { get: () => rpRaceDetail(plan), enumerable: true });
  out.push(race);
  return out;
}
function rpPhaseFor(plan, date) {
  let index = 0;
  plan.phases.forEach((p, i) => {
    if (p.from <= date) index = i;
  });
  return { index, ...plan.phases[index] };
}
function runPlanPhases(plan) {
  const weekOf = (date) => Math.floor(Math.round((new Date(date + 'T12:00:00') - new Date(EVENT.startDate + 'T12:00:00')) / 864e5) / 7) + 1;
  const phases = plan.phases.map((p, i) => ({ phase: i + 1, name: p.name, color: p.color, weeks: [] }));
  for (let w = 1; w <= TRAINING_WEEKS; w++) phases[rpPhaseFor(plan, addDays(EVENT.startDate, (w - 1) * 7 + 6)).index].weeks.push(w);
  phases[phases.length - 1].weeks.push('race');
  return phases.filter((p) => p.weeks.length);
}
// Cumulative planned run miles at the end of each week, for Training Totals and the charts
function runPlanTargets() {
  const rows = [null];
  let cum = 0;
  for (let w = 1; w <= TRAINING_WEEKS; w++) {
    PLAN.forEach((s) => {
      if (s.type === 'run' && s.week === w && !deletedSessions.has(s.id)) cum += rpEstimate(s).meters / RP_MILE;
    });
    rows.push({ swim: 0, bike: 0, run: +cum.toFixed(1) });
  }
  return rows;
}

// ── What each run shows ──
function rpEstimate(s) {
  return rpEvaluate(s, rpVdotOn(effectiveDate(s)));
}
function rpKnownText(s) {
  if (s.known.min) return s.rng || rpFmtMin(s.known.min);
  return s.known.mi ? s.known.mi + ' mi' : (s.known.km / 1.609344).toFixed(1) + ' mi (' + s.known.km + ' km)';
}
function rpEstText(s, est) {
  return s.known.min ? '≈' + rpFmtMi(est.meters) : '≈' + rpFmtMin(est.min);
}
function rpCardLine(s) {
  const est = rpEstimate(s);
  return `${rpKnownText(s)} · ${rpEstText(s, est)} · ~${Math.round(est.hr)} bpm`;
}
function rpSegLabel(seg, vdot) {
  const [amt, unit, effort, hilly] = seg;
  const e = RP_EFFORTS[effort] || RP_EFFORTS.easy;
  const amount = unit === 'fill' ? 'rest of the run' : unit === 'sec' ? amt + 's' : unit === 'min' ? rpFmtMin(amt) : amt + ' ' + unit;
  const pace = rpFmtPace(rpSpeed(effort, vdot) * (hilly ? RP_HILLY : 1));
  return `<span class="i-desc">${esc(amount)} · ${esc(e.label)}${hilly ? ' (hilly)' : ''}</span><span class="z-tag">${pace} · ${e.hr[0]}–${e.hr[1]} bpm</span>`;
}
function rpSegRows(segs, vdot) {
  return segs
    .map((s) =>
      Array.isArray(s)
        ? `<div class="i-row">${rpSegLabel(s, vdot)}</div>`
        : `<div class="rp-rep"><div class="rp-rep-x">${s.x} ×</div>${s.s.map((x) => `<div class="i-row">${rpSegLabel(x, vdot)}</div>`).join('')}</div>`,
    )
    .join('');
}
function rpParas(text) {
  return String(text || '')
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>')}</p>`)
    .join('');
}
function rpPaceTable(vdot) {
  return RP_PACE_ROWS.map((k) => `<span>${esc(RP_EFFORTS[k].label)}</span><b>${rpFmtPace(rpSpeed(k, vdot))}</b>`).join('');
}
function rpCalNote() {
  const cal = rpCalibration();
  return cal.runs
    ? `Calibrated from your last ${cal.runs} logged run${cal.runs > 1 ? 's' : ''}: you're running ${Math.abs(cal.offset) < 0.3 ? 'right on plan' : cal.offset > 0 ? 'ahead of plan' : 'a bit behind plan'}.`
    : `No logged runs yet, so this assumes ${esc(RUN_PLAN.startMarathon)}-marathon fitness now, building to ${esc(GOAL || RUN_PLAN.goal)} by peak week. Log distance + time to calibrate it.`;
}
function rpRunDetail(s) {
  const vdot = rpVdotOn(effectiveDate(s));
  const est = rpEvaluate(s, vdot);
  const chips = [rpKnownText(s), rpEstText(s, est) + ' est.', 'Avg HR ~' + Math.round(est.hr) + ' bpm'];
  return (
    chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('') +
    `<div class="t-block"><div class="t-lbl">PACE GUIDE · ${esc(fmtEventDate(effectiveDate(s), { month: 'short', day: 'numeric' }))}</div><div class="t-body">${rpSegRows(s.segs, vdot)}</div></div>` +
    `<div class="t-block"><div class="t-lbl">COACH NOTES</div><div class="t-body">${rpParas(s.coach)}</div></div>` +
    (s.steps ? `<div class="t-block"><div class="t-lbl">TRAININGPEAKS STEPS</div><div class="t-body"><p>${esc(s.steps)}</p></div></div>` : '') +
    `<div class="rp-paces"><div class="rp-paces-h">Your paces for this day</div><div class="rp-paces-g">${rpPaceTable(vdot)}</div><div class="rp-paces-n">${rpCalNote()}</div></div>`
  );
}
function rpTextDetail(src) {
  return (src.min ? `<span class="chip">${src.min} min</span>` : '') + `<div class="t-block"><div class="t-body">${rpParas(src.coach)}</div></div>`;
}
function rpRaceDetail(plan) {
  const vdot = rpVdotOn(plan.raceDate);
  const pred = rpRaceMinutes(vdot, 42195);
  const h = Math.floor(pred / 60),
    m = Math.floor(pred % 60),
    sec = Math.round((pred % 1) * 60);
  const goal = GOAL || plan.goal;
  return (
    `<span class="chip">26.2 mi</span><span class="chip">Goal ${esc(goal)} · ${rpFmtPace(42195 / goalMinutesFor(goal))}</span>` +
    `<span class="chip">Model predicts ${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}</span>` +
    `<div class="t-block"><div class="t-lbl">RACE PLAN</div><div class="t-body">${rpParas(plan.raceCoach)}</div></div>` +
    `<div class="rp-paces"><div class="rp-paces-h">Predicted paces on race day</div><div class="rp-paces-g">${rpPaceTable(vdot)}</div><div class="rp-paces-n">${rpCalNote()}</div></div>`
  );
}
function goalMinutesFor(hmm) {
  const [h, m] = String(hmm).split(':').map(Number);
  return h * 60 + m;
}
