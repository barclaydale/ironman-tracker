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
  if (min < 60 && Math.abs(min - Math.round(min)) > 0.01) return Math.floor(min) + ':' + String(Math.round((min % 1) * 60)).padStart(2, '0') + ' min';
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
// Every logged result becomes a piece of evidence: the fitness (VDOT) it
// implies on that date, and how much to trust it. Best to worst:
//   race result → main-set pace of a key session (marathon-pace work, threshold,
//   5K/10K reps) → pace at a heart rate on long runs → a run's overall average.
// The gap between that and the planned VDOT on the same day, weighted by trust
// and recency, shifts every estimate and the race projection.
const RP_SET_WEIGHT = { M: 2.5, MHM: 2.2, HM: 2.2, T: 2, '5k': 3, '10k': 1.5, steady: 1.2 };
// Reps with rest run a little quicker than the same effort raced continuously
const RP_REP_ADJ = { '5k': 0.985, '10k': 0.985 };
const RP_SHORT = ['5k', '10k', 'T']; // short-effort evidence overrates marathon endurance
const RP_RACES = [
  { meters: 5000, label: '5K', w: 3.5 },
  { meters: 10000, label: '10K', w: 4 },
  { meters: 21097.5, label: 'Half marathon', w: 5 },
];
const RP_HALF_LIFE = 28; // days: older evidence fades
const rpCalCache = new Map();
// How much a run's overall average says about fitness: easy pace is loose, paced work tighter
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
// Share of marathon-pace speed you run at a given heart rate (from the effort table)
function rpHrFraction(hr) {
  const pts = [
    [130, 0.76],
    [140, 0.81],
    [146.5, 0.86],
    [151.5, 0.925],
    [156.5, 1],
    [163, 1.04],
    [166.5, 1.065],
  ];
  if (hr <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++)
    if (hr <= pts[i][0]) {
      const [h0, f0] = pts[i - 1],
        [h1, f1] = pts[i];
      return f0 + ((f1 - f0) * (hr - h0)) / (h1 - h0);
    }
  return pts[pts.length - 1][1];
}
// Steady runs only (no reps, no race-pace parts): there average HR maps to one effort
function rpContinuous(segs) {
  return segs.every((x) => Array.isArray(x) && (x[1] === 'fill' || (RP_EFFORTS[x[2]] && RP_EFFORTS[x[2]].m)));
}
// VDOT at which an effort's pace equals the given speed (m/min)
function rpVdotForSpeed(effort, speed) {
  return rpBisect((v) => speed - rpSpeed(effort, v), 20, 85);
}
// Heart rate on a key set: hitting the pace below that effort's usual HR means you're
// fitter than the pace alone says (and above it, less fit). Only for efforts long enough
// for HR to settle; 3 bpm of slack for HR lag and zone error; capped, because the
// zones are estimates. ~0.25 VDOT per bpm ≈ half of what the HR→pace table implies.
const RP_HR_EFFORTS = ['steady', 'M', 'MHM', 'HM', 'T', '10k'];
function rpRepHrAdj(effort, hr) {
  if (!(hr >= 60) || !RP_HR_EFFORTS.includes(effort)) return 0;
  const [lo, hi] = RP_EFFORTS[effort].hr;
  if (hr < lo - 3) return Math.min(2, 0.25 * (lo - 3 - hr));
  if (hr > hi + 3) return -Math.min(1.5, 0.25 * (hr - hi - 3));
  return 0;
}
function rpEvidence() {
  const out = [];
  PLAN.forEach((s) => {
    const c = completions[s.id];
    if (s.type !== 'run' || !s.segs || !c) return;
    const date = effectiveDate(s);
    const m = s.measure || {};
    if (c.race) {
      const r = RP_RACES.find((x) => x.meters === c.race.meters) || { label: 'Race', w: 3 };
      out.push({ date, v: rpVdot(c.race.meters, c.race.minutes), w: r.w, short: c.race.meters < 21000, label: `${r.label} race ${fmtDur(c.race.minutes, 'run')}`, s });
    }
    if (c.mainPace > 0 && m.effort) {
      const speed = (RP_MILE / (c.mainPace / 60)) * (RP_REP_ADJ[m.effort] || 1);
      const adj = rpRepHrAdj(m.effort, c.mainHr);
      out.push({
        date,
        v: rpVdotForSpeed(m.effort, speed) + adj,
        w: RP_SET_WEIGHT[m.effort] || 1.5,
        short: RP_SHORT.includes(m.effort),
        label: `${RP_EFFORTS[m.effort].label} ${rpFmtPace(RP_MILE / (c.mainPace / 60))}` + (c.mainHr ? ` at ${c.mainHr} bpm` + (adj ? ` (${adj > 0 ? 'easier' : 'harder'} than expected)` : '') : ''),
        s,
      });
    }
    const hrUsable = c.hr > 0 && c.distance > 0 && c.duration > 0 && rpContinuous(s.segs);
    if (hrUsable) {
      const hilly = rpFlatten(s.segs).some((x) => x[3]);
      const speed = (c.distance * RP_MILE) / c.duration / (hilly ? RP_HILLY : 1);
      out.push({ date, v: rpVdotForSpeed('M', speed / rpHrFraction(c.hr)), w: m.tier === 'hr' ? 0.8 : 0.5, label: `${rpFmtPace((c.distance * RP_MILE) / c.duration)} at ${c.hr} bpm`, s });
    }
    const hasBetter = c.race || c.mainPace > 0 || hrUsable;
    if (!hasBetter && c.distance > 0 && c.duration > 0) {
      const actual = (c.distance * RP_MILE) / c.duration;
      const seg = { segs: s.segs, known: { min: c.duration } }; // not {...s}: its getters call back in here
      const v = rpBisect((x) => actual - rpEvaluate(seg, x).meters / rpEvaluate(seg, x).min, 20, 85);
      out.push({ date, v, w: 0.4 * rpSignal(s.segs), label: `whole-run avg ${rpFmtPace(actual)}`, s });
    }
  });
  // Runs added by hand count as easy runs, at a low weight (a bit more with HR)
  Object.values(customWorkouts).forEach((w) => {
    if (w.type === 'run' && w.done && w.distance > 0 && w.duration > 0 && w.date >= RUN_PLAN.startDate) {
      const actual = (w.distance * RP_MILE) / w.duration;
      if (w.hr > 0) {
        out.push({ date: w.date, v: rpVdotForSpeed('M', actual / rpHrFraction(w.hr)), w: 0.4, label: `added run ${rpFmtPace(actual)} at ${w.hr} bpm`, s: { title: w.title } });
        return;
      }
      const seg = { segs: [[w.duration, 'min', 'easy']], known: { min: w.duration } };
      out.push({ date: w.date, v: rpBisect((x) => actual - rpEvaluate(seg, x).meters / rpEvaluate(seg, x).min, 20, 85), w: 0.3, label: `added run ${rpFmtPace(actual)}`, s: { title: w.title } });
    }
  });
  return out;
}
// asOf: only what had been logged by that date, aged from it (the fitness chart)
function rpCalibration(asOf) {
  const plan = RUN_PLAN;
  const today = asOf || localDate();
  const logKey = PLAN.filter((s) => s.type === 'run' && completions[s.id]).map((s) => s.id + JSON.stringify(completions[s.id]) + effectiveDate(s)).join('|');
  const custKey = Object.values(customWorkouts).filter((w) => w.type === 'run' && w.done).map((w) => [w.date, w.distance, w.duration, w.hr].join()).join('|');
  const key = [logKey, custKey, plan.startMarathon, GOAL, today, !!asOf].join('#');
  if (rpCalCache.has(key)) return rpCalCache.get(key);
  const evidence = asOf ? rpEvidence().filter((p) => p.date <= asOf) : rpEvidence();
  const pts = evidence.map((p) => {
    const age = Math.max(0, (new Date(today) - new Date(p.date)) / 864e5);
    return { ...p, delta: p.v - rpPlannedVdot(plan, p.date), wt: p.w * Math.pow(0.5, age / RP_HALF_LIFE) };
  });
  const wsum = pts.reduce((a, p) => a + p.wt, 0);
  const mean = wsum ? pts.reduce((a, p) => a + p.delta * p.wt, 0) / wsum : 0;
  const spread = wsum ? Math.sqrt(pts.reduce((a, p) => a + p.wt * (p.delta - mean) ** 2, 0) / wsum) : 0;
  const shortShare = wsum ? pts.filter((p) => p.short).reduce((a, p) => a + p.wt, 0) / wsum : 0;
  // Shrink toward the plan while evidence is thin (total weight under ~1 key session)
  const offset = mean * (wsum / (wsum + 2));
  const cal = { offset: Math.max(-8, Math.min(8, offset)), runs: new Set(pts.map((p) => p.s)).size, points: pts, wsum, spread, shortShare };
  if (rpCalCache.size > 60) rpCalCache.clear();
  rpCalCache.set(key, cal);
  return cal;
}

// ── Race projection ──
// Fitness now (planned + offset), plus 70% of the gain the plan still expects
// (training rarely delivers all of it), minus an endurance discount when the
// evidence is mostly short efforts and mileage is modest. The range widens
// with sparse or disagreeing evidence and with time left before the race.
function rpProjection() {
  const plan = RUN_PLAN;
  const cal = rpCalibration();
  const today = localDate();
  const ref = today < plan.startDate ? plan.startDate : today > plan.raceDate ? plan.raceDate : today;
  const vRace = rpPlannedVdot(plan, ref) + cal.offset + 0.7 * (rpPlannedVdot(plan, plan.raceDate) - rpPlannedVdot(plan, ref));
  let peak = 0;
  for (let w = 1; w < PACE_TARGETS.length; w++) if (PACE_TARGETS[w] && PACE_TARGETS[w - 1]) peak = Math.max(peak, PACE_TARGETS[w].run - PACE_TARGETS[w - 1].run);
  const endurance = 1 + cal.shortShare * Math.min(0.04, Math.max(0, (50 - peak) * 0.002));
  const days = Math.max(0, (new Date(plan.raceDate) - new Date(ref)) / 864e5);
  const sigma = Math.sqrt(cal.spread ** 2 / Math.max(1, cal.wsum) + (2.5 / (1 + cal.wsum / 2)) ** 2) + days * 0.012;
  const at = (v) => rpRaceMinutes(v, 42195) * endurance;
  const mid = at(vRace);
  return { mid, lo: Math.min(at(vRace + sigma), mid - 2.5), hi: Math.max(at(vRace - sigma), mid + 2.5), vRace, peak, endurance, cal };
}
// Marathon-equivalent fitness per training week: what the plan expects, what
// your logs said at the end of each week so far, and each logged result
function rpFitnessSeries() {
  const plan = RUN_PLAN;
  const today = localDate();
  const marathon = (v) => rpRaceMinutes(v, 42195);
  const weekOf = (date) => Math.floor(Math.round((new Date(date + 'T12:00:00') - new Date(EVENT.startDate + 'T12:00:00')) / 864e5) / 7) + 1;
  const weeks = [];
  for (let wk = 1; wk <= TRAINING_WEEKS; wk++) {
    const startD = addDays(EVENT.startDate, (wk - 1) * 7);
    const endD = [addDays(startD, 6), plan.raceDate].sort()[0];
    const asOf = [endD, today].sort()[0];
    weeks.push({
      wk,
      plan: marathon(rpPlannedVdot(plan, endD)),
      you: startD <= today ? marathon(rpPlannedVdot(plan, asOf) + rpCalibration(asOf).offset) : null,
      results: [],
    });
  }
  rpCalibration().points.forEach((p) => {
    const w = weeks[weekOf(p.date) - 1];
    if (w) w.results.push({ min: marathon(p.v), w: p.w, label: p.label, title: p.s.title || '' });
  });
  return { weeks, goal: goalMinutesFor(GOAL || plan.goal) };
}
function rpFmtHms(min, secs) {
  const t = Math.round(min * 60),
    h = Math.floor(t / 3600),
    m = Math.floor((t % 3600) / 60);
  return h + ':' + String(m).padStart(2, '0') + (secs ? ':' + String(t % 60).padStart(2, '0') : '');
}
// Fills the Race Projections box from the model instead of the manual numbers
function rpRenderProjection() {
  const pr = rpProjection();
  const conf = Math.round(Math.max(5, Math.min(95, 100 - (pr.hi - pr.lo) * 2.5)));
  ['run', 'total'].forEach((k) => {
    projections[k] = { time: rpFmtHms(pr.mid), conf };
    document.getElementById('proj-' + k).textContent = rpFmtHms(pr.mid);
    document.getElementById('proj-' + k + '-conf').textContent = `(${rpFmtPace(42195 / pr.mid)}) ${rpFmtHms(pr.lo)}–${rpFmtHms(pr.hi)}`;
  });
  // A marathon is one number: show Finish only, no manual Update. Tapping it lists what it's based on.
  const bar = document.querySelector('.proj-bar:not(.goal-bar)');
  bar.querySelector('.proj-bar-item.run').style.display = 'none';
  bar.querySelector('.proj-update-btn').style.display = 'none';
  const fin = bar.querySelector('.proj-bar-item.tot');
  fin.classList.add('rp-proj-tap');
  fin.title = 'What this projection is based on';
  fin.onclick = rpOpenBasis;
}
function rpOpenBasis() {
  const pr = rpProjection();
  const pts = pr.cal.points.slice().sort((a, b) => b.wt - a.wt).slice(0, 12);
  const rows = pts.length
    ? pts
        .map(
          (p) =>
            `<div class="rp-ev"><span>${esc(fmtEventDate(p.date, { month: 'short', day: 'numeric' }))} · ${esc(p.s.title || '')}<br><small>${esc(p.label)}</small></span><b>${rpFmtHms(rpRaceMinutes(p.v, 42195))}</b><i style="width:${Math.min(100, (p.wt / 5) * 100)}%"></i></div>`,
        )
        .join('')
    : '<p class="shell-msg">Nothing logged yet. Log the ★ KEY sessions (main-set pace) and the ♥ long runs (average HR) and this fills in.</p>';
  const m = shellModal(
    'Race projection',
    `<p class="shell-msg"><b>${rpFmtHms(pr.mid, true)}</b> projected (likely ${rpFmtHms(pr.lo)}–${rpFmtHms(pr.hi)}) · goal ${esc(GOAL || RUN_PLAN.goal)}</p>
     <p class="shell-msg">Built from your logged sessions, most trusted first. Each one's marathon equivalent is shown on the right; the bar is how much it counts (recent, key sessions count most). It assumes you'll get about 70% of the fitness the plan still expects to build${pr.endurance > 1.001 ? `, and adds ${((pr.endurance - 1) * 100).toFixed(1)}% because short efforts overrate marathon endurance at ~${Math.round(pr.peak)} mi/week` : ''}.</p>
     <div class="rp-evs">${rows}</div>`,
    [{ label: 'Close', primary: true, onClick: () => m.close() }],
    480,
  );
}

// ── Logging the extra numbers on key sessions ──
function rpTagHTML(s) {
  if (!s.measure) return '';
  return s.measure.tier === 'key'
    ? '<span class="rp-tag key" title="Key session: log the main-set pace — it drives your race projection">&#x2605; KEY</span>'
    : '<span class="rp-tag hr" title="Log your average heart rate — tracks aerobic fitness">&#x2665; HR</span>';
}
// The main set's planned total: { min } for time-based reps, { mi } for distance-based ones
function rpMainPlanned(s) {
  const m = s.measure || {};
  // The block with the most reps at the key effort (so 2 × 30s strides don't count toward 5 × 1k)
  const blocks = s.segs.map((b) => (Array.isArray(b) ? [b] : rpFlatten([b]))).filter((b) => b.some((x) => x[2] === m.effort));
  const size = (b) => {
    const k = b.filter((x) => x[2] === m.effort);
    return k.length * 1000 + k.reduce((a, x) => a + (x[1] === 'sec' ? x[0] / 60 : x[1] === 'min' ? x[0] : x[1] === 'mi' ? x[0] * 8 : x[0] * 5), 0);
  };
  const best = blocks.sort((a, b) => size(b) - size(a))[0] || [];
  const segs = best.filter((x) => x[2] === m.effort);
  if (!segs.length) return {};
  if (segs.every((x) => x[1] === 'min' || x[1] === 'sec')) return { min: segs.reduce((a, x) => a + (x[1] === 'sec' ? x[0] / 60 : x[0]), 0) };
  if (segs.every((x) => x[1] === 'km' || x[1] === 'mi')) return { mi: segs.reduce((a, x) => a + (x[1] === 'mi' ? x[0] : x[0] / 1.609344), 0) };
  return {};
}
function rpMainName(m) {
  const t = m.label.replace(/^the /, '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}
// Log form for a planned run: a small table — whole run, plus the key set when there is
// one — with distance, time and average HR, and the pace worked out as you type.
function rpLogTableHTML(s, saveBtn) {
  const m = s.measure || {};
  const key = m.tier === 'key';
  const num = (id, ph, cls, extra = '') =>
    `<input class="log-input ${cls}" type="number" inputmode="${cls === 'rp-lt-dist' ? 'decimal' : 'numeric'}" min="0" id="${id}" placeholder="${ph}" oninput="rpLogPreview()" ${extra}>`;
  const time = (id, min) => {
    const v = min ? Math.round(min * 60) : 0;
    return `<span class="rp-lt-time">${num(id, 'min', 'rp-lt-min', v ? `value="${Math.floor(v / 60)}"` : '')}<b>:</b>${num(id + '-sec', 'sec', 'rp-lt-sec', `max="59"${v ? ` value="${String(v % 60).padStart(2, '0')}"` : ''}`)}</span>`;
  };
  const dist = (id, mi) => num(id, 'mi', 'rp-lt-dist', `step="0.01"${mi ? ` value="${+mi.toFixed(2)}"` : ''}`);
  const hr = (id) => num(id, 'bpm', 'rp-lt-hr', 'max="220"');
  const row = (name, sub, cells, pid) =>
    `<tr><th scope="row">${name}${sub ? `<small>${sub}</small>` : ''}<small class="rp-lt-pace" id="${pid}"></small></th>${cells}</tr>`;
  let rows = row('Whole run', '', `<td>${dist('m-dist')}</td><td>${time('m-dur')}</td><td>${hr('m-hr')}</td>`, 'm-pace');
  if (key) {
    const plan = rpMainPlanned(s);
    const hrCell = RP_HR_EFFORTS.includes(m.effort) ? hr('m-mhr') : '<span class="rp-lt-na" title="Too short for heart rate to settle">—</span>';
    rows += row(esc(rpMainName(m)), esc(RP_EFFORTS[m.effort].label), `<td>${dist('m-mdist', plan.mi)}</td><td>${time('m-mdur', plan.min)}</td><td>${hrCell}</td>`, 'm-mpace');
  }
  const race = m.race
    ? `<details class="rp-m-race"><summary>Raced a 5K / 10K / half instead?</summary><div class="rp-m-row"><select class="log-input" id="m-race-dist">${RP_RACES.map((r) => `<option value="${r.meters}">${r.label}</option>`).join('')}</select><input class="log-input" type="text" id="m-race-time" placeholder="h:mm:ss or mm:ss"></div></details>`
    : '';
  const hint = key ? `<div class="rp-lt-hint">Key set: from your watch laps (Garmin Connect → Laps). ${rpMainPlanned(s).min ? 'Time is filled in from the plan — add the distance.' : rpMainPlanned(s).mi ? 'Distance is filled in from the plan — add the time.' : ''}</div>` : '';
  return `<table class="rp-lt"><thead><tr><th></th><th>Distance</th><th>Time</th><th>Avg HR</th></tr></thead><tbody>${rows}</tbody></table>${hint}${race}<div class="log-form-row" style="margin-top:10px">${saveBtn}</div>`;
}
function rpLtVal(id) {
  return parseFloat(document.getElementById(id)?.value) || 0;
}
function rpLtSecs(id) {
  return (parseInt(document.getElementById(id)?.value) || 0) * 60 + Math.min(59, parseInt(document.getElementById(id + '-sec')?.value) || 0);
}
// Shows each row's pace as you type
function rpLogPreview() {
  [['m-dist', 'm-dur', 'm-pace'], ['m-mdist', 'm-mdur', 'm-mpace']].forEach(([d, t, out]) => {
    const el = document.getElementById(out);
    if (!el) return;
    const mi = rpLtVal(d), secs = rpLtSecs(t);
    el.textContent = mi > 0 && secs > 0 ? rpMmss(secs / mi) + ' /mi' : '';
  });
}
function rpHrInputHTML() {
  return `<div class="rp-measure"><div class="rp-m-row"><label for="m-hr">Avg heart rate (whole run)</label><span><input class="log-input sec-input" type="number" inputmode="numeric" min="60" max="220" id="m-hr" placeholder="bpm"><span class="log-unit">bpm</span></span></div></div>`;
}
function rpReadMeasure() {
  const out = {};
  const mi = rpLtVal('m-mdist'),
    secs = rpLtSecs('m-mdur');
  if (mi > 0 && secs > 0) Object.assign(out, { mainPace: Math.round(secs / mi), mainDist: +mi.toFixed(2), mainTime: secs });
  const hr = parseInt(document.getElementById('m-hr')?.value) || 0;
  if (hr >= 60 && hr <= 220) out.hr = hr;
  const mhr = parseInt(document.getElementById('m-mhr')?.value) || 0;
  if (mhr >= 60 && mhr <= 220) out.mainHr = mhr;
  const rt = (document.getElementById('m-race-time')?.value || '').trim();
  if (rt) {
    const parts = rt.split(':').map(Number);
    const minutes = parts.length === 3 ? parts[0] * 60 + parts[1] + parts[2] / 60 : parts.length === 2 ? parts[0] + parts[1] / 60 : NaN;
    if (minutes > 0) out.race = { meters: Number(document.getElementById('m-race-dist').value), minutes };
  }
  return out;
}
function rpMeasureText(c) {
  const bits = [];
  if (c.race) bits.push((RP_RACES.find((r) => r.meters === c.race.meters) || { label: 'Race' }).label + ' ' + fmtDur(c.race.minutes, 'run'));
  if (c.mainPace) bits.push('set ' + Math.floor(c.mainPace / 60) + ':' + String(c.mainPace % 60).padStart(2, '0') + '/mi' + (c.mainHr ? ' @ ' + c.mainHr : ''));
  if (c.hr) bits.push(c.hr + ' bpm');
  return bits.length ? ' &middot; ' + bits.join(' &middot; ') : '';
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
// A logged run keeps the fitness its paces were prescribed at (saved with the
// log), so looking back shows the paces you actually trained to
function rpSessionVdot(s) {
  const c = completions[s.id];
  return c && c.vdot ? c.vdot : rpVdotOn(effectiveDate(s));
}
function rpEstimate(s) {
  return rpEvaluate(s, rpSessionVdot(s));
}
// What to save with a new log: the paces this session showed right before it
function rpFreezeFields(s) {
  return s && s.type === 'run' && s.segs ? { vdot: +rpSessionVdot(s).toFixed(3) } : {};
}
// Logs saved before freezing existed: pin them to today's paces, once
function rpFreezeLogged() {
  let changed = false;
  PLAN.forEach((s) => {
    const c = completions[s.id];
    if (s.type === 'run' && s.segs && c && !c.vdot) {
      c.vdot = +rpVdotOn(effectiveDate(s)).toFixed(3);
      changed = true;
    }
  });
  // Straight to this device, not saveCompletions(): that would flag unsynced edits and,
  // on a locked device, stop cloud updates loading. The next real save syncs these too.
  if (changed) localStorage.setItem(LS + 'completions', JSON.stringify(completions));
}
function rpKnownText(s) {
  if (s.known.min) return s.rng || rpFmtMin(s.known.min);
  return s.known.mi ? s.known.mi + ' mi' : (s.known.km / 1.609344).toFixed(1) + ' mi (' + s.known.km + ' km)';
}
function rpEstText(s, est) {
  return s.known.min ? '≈' + rpFmtMi(est.meters) : '≈' + rpFmtMin(Math.round(est.min));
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
    ? `Calibrated from ${cal.runs} logged run${cal.runs > 1 ? 's' : ''}: you're running ${Math.abs(cal.offset) < 0.3 ? 'right on plan' : cal.offset > 0 ? 'ahead of plan' : 'a bit behind plan'}.`
    : `No logged runs yet, so this assumes ${esc(RUN_PLAN.startMarathon)}-marathon fitness now, building to ${esc(GOAL || RUN_PLAN.goal)} by peak week. Log distance + time to calibrate it.`;
}
function rpRunDetail(s) {
  const vdot = rpSessionVdot(s);
  const frozen = !!(completions[s.id] && completions[s.id].vdot);
  const est = rpEvaluate(s, vdot);
  const chips = [rpKnownText(s), rpEstText(s, est) + ' est.', 'Avg HR ~' + Math.round(est.hr) + ' bpm'];
  const m = s.measure;
  const why = !m
    ? ''
    : m.tier === 'key'
      ? `<div class="rp-why">${rpTagHTML(s)} <span>Key session for your race projection. When you log it, fill in the <b>${esc(m.label.replace(/^the /, ''))}</b> row too (from your watch laps)${RP_HR_EFFORTS.includes(m.effort) ? ' — hitting the pace at a lower HR than usual counts as extra fitness' : ''}.${m.race ? ' Raced a 5K/10K/half instead? Log that result — it counts even more.' : ''}</span></div>`
      : `<div class="rp-why">${rpTagHTML(s)} <span>Add your <b>average heart rate</b> when you log this one. Pace at a given heart rate on long runs tracks your aerobic fitness.</span></div>`;
  return (
    why +
    chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('') +
    `<div class="t-block"><div class="t-lbl">PACE GUIDE · ${esc(fmtEventDate(effectiveDate(s), { month: 'short', day: 'numeric' }))}</div><div class="t-body">${rpSegRows(s.segs, vdot)}</div></div>` +
    `<div class="t-block"><div class="t-lbl">COACH NOTES</div><div class="t-body">${rpParas(s.coach)}</div></div>` +
    (s.steps ? `<div class="t-block"><div class="t-lbl">TRAININGPEAKS STEPS</div><div class="t-body"><p>${esc(s.steps)}</p></div></div>` : '') +
    `<div class="rp-paces"><div class="rp-paces-h">${frozen ? 'Your paces when you logged this' : 'Your paces for this day'}</div><div class="rp-paces-g">${rpPaceTable(vdot)}</div><div class="rp-paces-n">${frozen ? 'Saved with your log, so they stay as they were. Clear the log to see today’s paces.' : rpCalNote()}</div></div>`
  );
}
// Lifts as rows with a subheading (Strength, Plyos, Prehab …) wherever the group changes
function rpLiftRows(lifts, row) {
  let g = null;
  return lifts
    .map((l) => {
      const head = l.g && l.g !== g ? `<div class="rp-grp">${esc(l.g)}</div>` : '';
      g = l.g || g;
      return head + row(l);
    })
    .join('');
}
function rpTextDetail(src) {
  const lifts = src.lifts
    ? `<div class="t-block"><div class="t-lbl">EXERCISES</div><div class="t-body">${rpLiftRows(src.lifts, (l) => `<div class="i-row"><span class="i-desc">${esc(l.name)}</span><span class="i-rest">${esc(l.sets)}</span></div>`)}</div></div>`
    : '';
  return (src.min ? `<span class="chip">${src.min} min</span>` : '') + lifts + `<div class="t-block"><div class="t-body">${rpParas(src.coach)}</div></div>`;
}

// ── Strength sessions: a weight per lift ──
// Each lift's last logged weight (by its key), from strength sessions logged before this date
function rpLastLoads(beforeDate, exceptId) {
  const loads = {};
  PLAN.filter((s) => s.lifts && s.id !== exceptId && completions[s.id] && completions[s.id].lifts && effectiveDate(s) <= beforeDate)
    .sort((a, b) => (effectiveDate(a) < effectiveDate(b) ? -1 : 1))
    .forEach((s) => Object.assign(loads, completions[s.id].lifts));
  return loads;
}
function rpLiftFormHTML(s) {
  const last = rpLastLoads(effectiveDate(s), s.id);
  // Only the loaded lifts need a box; the full list is in the session above
  const rows = rpLiftRows(
    s.lifts.filter((l) => l.load),
    (l) =>
        `<div class="rp-lift"><span><b>${esc(l.name)}</b><small>${esc(l.sets)}</small></span><span><input class="log-input sec-input" type="number" inputmode="decimal" min="0" step="2.5" id="lift-${l.k}" value="${last[l.k] != null ? last[l.k] : ''}" placeholder="lb"><span class="log-unit">lb</span></span></div>`,
  );
  const hint =
    '<div class="rp-lift-hint">' +
    (Object.keys(last).length ? 'Filled in from last time — change any you went up on. ' : '') +
    'Leave blank or 0 for bodyweight.</div>';
  return `<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border)"><div class="rp-lifts">${rows}</div>${hint}<div class="log-form-row" style="margin-top:10px"><button class="log-btn" onclick="rpSaveLifts('${s.id}')">&#x2713; Save &amp; complete</button></div></div>`;
}
function rpSaveLifts(sid) {
  const s = PLAN.find((x) => x.id === sid);
  const lifts = {};
  s.lifts.forEach((l) => {
    const v = parseFloat(document.getElementById('lift-' + l.k)?.value);
    if (l.load && v >= 0) lifts[l.k] = v;
  });
  completions[sid] = { done: true, distance: 0, duration: s.min || 0, lifts, loggedAt: new Date().toISOString() };
  saveCompletions();
  renderStats();
  renderTodayTomorrow();
  renderCalendar();
  openModal(sid);
  maybeRefreshChart();
}
function rpLiftDoneText(s, c, short) {
  const loaded = s.lifts.filter((l) => l.load && c.lifts && c.lifts[l.k] != null);
  const parts = loaded.map((l) => `${esc(short ? l.name.replace(/ \(.*\)$/, '') : l.name)} ${c.lifts[l.k] ? c.lifts[l.k] + ' lb' : 'BW'}`);
  return [`${c.duration || s.min} min`, ...parts].join(short ? ' &middot; ' : '<br>');
}
function rpRaceDetail(plan) {
  const pr = rpProjection();
  const vdot = pr.vRace;
  const goal = GOAL || plan.goal;
  return (
    `<span class="chip">26.2 mi</span><span class="chip">Goal ${esc(goal)} · ${rpFmtPace(42195 / goalMinutesFor(goal))}</span>` +
    `<span class="chip">Projected ${rpFmtHms(pr.mid, true)} (${rpFmtHms(pr.lo)}–${rpFmtHms(pr.hi)})</span>` +
    `<div class="t-block"><div class="t-lbl">RACE PLAN</div><div class="t-body">${rpParas(plan.raceCoach)}</div></div>` +
    `<div class="rp-paces"><div class="rp-paces-h">Predicted paces on race day</div><div class="rp-paces-g">${rpPaceTable(vdot)}</div><div class="rp-paces-n">${rpCalNote()}</div></div>`
  );
}
function goalMinutesFor(hmm) {
  const [h, m] = String(hmm).split(':').map(Number);
  return h * 60 + m;
}

// ── Garmin, via Intervals.icu (api/intervals.js) ──
// Each run becomes Intervals.icu workout text with pace ranges from that
// session's paces, e.g. "- 6m 4:56-5:06/km Pace". Pace is written per km (the
// syntax Intervals.icu documents); the watch shows it in your own units.
function rpMmss(secs) {
  const t = Math.round(secs);
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}
function rpPaceRange(effort, vdot, hilly) {
  const p = 1000 / (rpSpeed(effort, vdot) * (hilly ? RP_HILLY : 1)) * 60; // sec/km
  const e = RP_EFFORTS[effort] || RP_EFFORTS.easy;
  // easy-type running gets a wide band so the watch doesn't nag; paced work a tight one
  const [fast, slow] = e.m && effort !== 'steady' ? [p - 15, p + 25] : [p - 5, p + 5];
  return `${rpMmss(fast)}-${rpMmss(slow)}/km Pace`;
}
function rpStepAmount(min, km) {
  if (km != null) return +km.toFixed(2) + 'km';
  return Math.abs(min - Math.round(min)) < 0.01 ? Math.round(min) + 'm' : Math.round(min * 60) + 's';
}
function rpWorkoutText(s) {
  const vdot = rpSessionVdot(s);
  // What's left for a "rest of the run" step once everything else is counted
  let fillMin = 0,
    fillKm = 0;
  if (rpFlatten(s.segs).some((x) => x[1] === 'fill')) {
    let min = 0,
      meters = 0;
    rpFlatten(s.segs).forEach((seg) => {
      if (seg[1] === 'fill') return;
      const speed = rpSpeed(seg[2], vdot) * (seg[3] ? RP_HILLY : 1);
      const t = rpSegMinutes(seg, speed);
      min += t;
      meters += t * speed;
    });
    const knownM = rpKnownMeters(s.known);
    if (knownM) fillKm = Math.max(0, (knownM - meters) / 1000);
    else fillMin = Math.max(0, s.known.min - min);
  }
  const step = (seg) => {
    const [amt, unit, effort, hilly] = seg;
    let amount;
    if (unit === 'fill') {
      if (fillKm < 0.2 && fillMin < 1) return null;
      amount = fillKm ? rpStepAmount(0, fillKm) : rpStepAmount(Math.round(fillMin), null);
    } else if (unit === 'km') amount = rpStepAmount(0, amt);
    else if (unit === 'mi') amount = rpStepAmount(0, amt * 1.609344);
    else amount = rpStepAmount(unit === 'sec' ? amt / 60 : amt, null);
    return `- ${RP_CUES[effort] || 'Run'}${hilly ? ' hills' : ''} ${amount} ${rpPaceRange(effort, vdot, hilly)}`;
  };
  // Warmup = the easy running before the first hard part, Cooldown = the easy running after
  // the last one, Main set = everything between (each repeat block is its own "Main set Nx").
  // In a run with a hard part, easy-mod counts as part of the main set (progressions).
  const hard = (seg) => !Array.isArray(seg) || !RP_EFFORTS[seg[2]].m || seg[2] === 'steady';
  const main = (seg) => hard(seg) || seg[2] === 'mod';
  const first = s.segs.some(hard) ? s.segs.findIndex(main) : -1;
  const last = s.segs.length - 1 - [...s.segs].reverse().findIndex(main);
  const sections = [];
  const section = (title) => sections.push({ title, steps: [] });
  s.segs.forEach((seg, i) => {
    const name = first < 0 ? null : i < first ? 'Warmup' : i > last ? 'Cooldown' : 'Main set';
    if (!Array.isArray(seg)) {
      section(`${name} ${seg.x}x`);
      sections[sections.length - 1].steps.push(...seg.s.map(step).filter(Boolean));
      section(null); // whatever follows a repeat starts a new section
      return;
    }
    const cur = sections[sections.length - 1];
    if (!cur || (cur.title !== name && !(cur.title === null && cur.steps.length === 0))) section(name);
    const top = sections[sections.length - 1];
    if (top.title === null) top.title = name;
    const l = step(seg);
    if (l) top.steps.push(l);
  });
  return sections
    .filter((x) => x.steps.length)
    .map((x) => (x.title ? x.title + '\n' : '') + x.steps.join('\n'))
    .join('\n\n');
}
// Step names shown on the watch. Intervals.icu reads the text before the first duration as
// the name. Distances there are "km"/"mi"/"m", so "3K" stays text (check the step chart in
// Intervals.icu if this ever changes).
const RP_CUES = {
  shuffle: 'Walk',
  jog: 'Jog',
  rec: 'Recovery',
  easy: 'Easy',
  mod: 'Easy mod',
  steady: 'Steady',
  float: 'Float',
  M: 'Marathon pace',
  MHM: 'Marathon to half',
  HM: 'Half marathon pace',
  T: 'Threshold',
  '10k': '10K pace',
  '5k': '5K pace',
  '3k': '3K pace',
  mile: 'Mile pace',
};
// Runs in [from, from+days): upsert what's scheduled there, remove deleted
// sessions and ones dragged out of the window
function rpIntervalsEvents(from, days) {
  const to = addDays(from, days - 1);
  const events = [],
    remove = [];
  PLAN.forEach((s) => {
    if (s.type !== 'run' || !s.segs) return;
    const d = effectiveDate(s);
    const inWindow = d >= from && d <= to;
    if (deletedSessions.has(s.id)) {
      if (inWindow || (planDefaultDate(s) >= from && planDefaultDate(s) <= to)) remove.push(s.id);
    } else if (inWindow) {
      events.push({ external_id: s.id, name: s.title, start_date_local: d + 'T00:00:00', description: rpWorkoutText(s) });
    } else if (planDefaultDate(s) >= from && planDefaultDate(s) <= to) remove.push(s.id);
  });
  return { events, remove };
}
