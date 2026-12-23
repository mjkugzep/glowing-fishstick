(() => {
  'use strict';

  const SETTINGS_KEY = 'etape_coach_settings';
  const CACHE_KEY = 'etape_coach_cache';
  const RACE_DATE_ISO = '2027-07-11T05:00:00Z';
  const ETAPE_ELEVATION_M = 4850;
  const MAX_CHAT_HISTORY = 30;

  const VALID_GEMINI_MODELS = [
    'gemini-4-neon',
    'gemini-4-hydrogen',
    'gemini-helium',
    'gemini-3.8-flash'
  ];

  const DEFAULT_SETTINGS = {
    intervalsAthleteId: '',
    intervalsApiKey: '',
    geminiApiKey: '',
    geminiModel: 'gemini-4-neon',
    gasUrl: '',
    gasToken: ''
  };

  const DEFAULT_CALC = {
    riderWeight: 89,
    bikeWeight: 10.5,
    ftp: 280,
    intensity: 78,
    fade: 5,
    allowance: 2.75
  };

  const REVIEW_START_DATE = '2026-12-21';

  const DEFAULT_STRATEGY = {
    glidePath: [
      { date: '2026-12-19', phase: 'Baseline', ctl: 10, weight: 94.5, ftp: 250, isGate: false, gate: 'Consistent Z2 rebuild' },
      { date: '2027-01-18', phase: 'Base 1 (Rebuild)', ctl: 26, weight: 93.7, ftp: 255, isGate: true, gate: '2h Z2 ride, decoupling < 5%' },
      { date: '2027-02-15', phase: 'Base 2 (Aerobic)', ctl: 40, weight: 92.8, ftp: 260, isGate: true, gate: '3h Z2 ride, 1,000m D+' },
      { date: '2027-03-15', phase: 'Build 1 (Core Build)', ctl: 54, weight: 91.9, ftp: 268, isGate: true, gate: '2x20m @ 88-90% FTP; eFTP check' },
      { date: '2027-04-12', phase: 'Spring / Absorb', ctl: 58, weight: 91.5, ftp: 270, isGate: true, gate: 'Maintain CTL across Mar 27-Apr 3 ski week' },
      { date: '2027-05-10', phase: 'Build 2 (Durability)', ctl: 72, weight: 90.6, ftp: 276, isGate: true, gate: '4-5h ride (220-280 TSS), 2,000m+ D+, fueling test' },
      { date: '2027-06-07', phase: 'Peak (Alpine Sim)', ctl: 85, weight: 89.7, ftp: 282, isGate: true, gate: 'Repeated 5-6h rides (250-320 TSS), 3,000m+ D+' },
      { date: '2027-07-05', phase: 'Taper (Race Ready)', ctl: 79, weight: 89.0, ftp: 282, isGate: true, gate: 'Fresh legs (TSB +5 to +15), final pacing lock' }
    ],
    weeklyReviews: [],
    gateReviews: [],
    scheduledMondays: [],
    coachMemory: [
      'Z2 upper HR cap historically 142 bpm; prefer headroom on HR targets.',
      'Family ski holiday in Meribel-Mottaret: Mar 27 to Apr 3, 2027 (planned absorb/recovery week).'
    ]
  };

  function normalizeStrategy(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    const cleanedMem = (Array.isArray(s.coachMemory) && s.coachMemory.length
      ? s.coachMemory
      : DEFAULT_STRATEGY.coachMemory
    ).filter((m) => !/mody|dapagliflozin|sitagliptin/i.test(String(m)));
    const isLegacy74Peak = Array.isArray(s.glidePath)
      && s.glidePath.some((g) => g.date === '2027-06-07' && g.ctl === 74);
    return {
      glidePath: (Array.isArray(s.glidePath) && s.glidePath.length && !isLegacy74Peak)
        ? s.glidePath
        : DEFAULT_STRATEGY.glidePath.map((g) => ({ ...g })),
      weeklyReviews: Array.isArray(s.weeklyReviews) ? s.weeklyReviews.slice(-12) : [],
      gateReviews: Array.isArray(s.gateReviews) ? s.gateReviews : [],
      scheduledMondays: Array.isArray(s.scheduledMondays) ? s.scheduledMondays : [],
      coachMemory: cleanedMem.slice(0, 12)
    };
  }

  const appState = {
    settings: { ...DEFAULT_SETTINGS },
    wellness: [],
    activities: [],
    athleteProfile: null,
    calendarEvents: [],
    driveState: { notes: [], chatHistory: [], strategy: normalizeStrategy(), lastUpdated: null },
    lastSync: null,
    selectedEnergy: 3,
    charts: { fitness: null, recovery: null },
    labSimTss: null,
    labSimCustom: false,
    isSyncing: false,
    isSendingChat: false
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // ---------- Utility Helpers ----------
  function formatDateYMD(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatTimeHHMM(date) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  function formatShortDate(isoOrYmd) {
    if (!isoOrYmd) return '--';
    const d = new Date(isoOrYmd.length === 10 ? `${isoOrYmd}T12:00:00` : isoOrYmd);
    if (Number.isNaN(d.getTime())) return isoOrYmd;
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }

  function formatHoursToHHMM(hours) {
    const totalMinutes = Math.round(hours * 60);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return `${h}:${String(m).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toNum(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }

  function avg(arr) {
    const valid = arr.filter((v) => Number.isFinite(v));
    if (!valid.length) return null;
    return valid.reduce((a, b) => a + b, 0) / valid.length;
  }

  function showToast(message, type = 'info', duration = 3500) {
    const container = $('#toast-container');
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    container.appendChild(el);
    window.setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      window.setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function updateCountdown() {
    const now = new Date();
    const race = new Date(RACE_DATE_ISO);
    const diffDays = Math.ceil((race.getTime() - now.getTime()) / 86400000);
    const badge = $('#countdown-badge');
    if (diffDays > 0) {
      badge.textContent = `${diffDays}d to race`;
    } else if (diffDays === 0) {
      badge.textContent = 'Race Day!';
    } else {
      badge.textContent = 'Done';
    }
    $('#today-date-label').textContent = now.toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric'
    });
  }

  // ---------- Storage ----------
  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        const savedModel = (parsed.geminiModel || '').trim();
        appState.settings = {
          ...DEFAULT_SETTINGS,
          ...parsed,
          geminiModel: VALID_GEMINI_MODELS.includes(savedModel) ? savedModel : DEFAULT_SETTINGS.geminiModel
        };
      }
    } catch (err) {
      console.warn('Failed to parse settings:', err);
    }
    updateCoachModelLabel();
    updateSetupPrompt();
  }

  function saveSettings(next) {
    appState.settings = {
      intervalsAthleteId: (next.intervalsAthleteId || '').trim(),
      intervalsApiKey: (next.intervalsApiKey || '').trim(),
      geminiApiKey: (next.geminiApiKey || '').trim(),
      geminiModel: (next.geminiModel || '').trim() || DEFAULT_SETTINGS.geminiModel,
      gasUrl: (next.gasUrl || '').trim(),
      gasToken: (next.gasToken || '').trim()
    };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(appState.settings));
    updateCoachModelLabel();
    updateSetupPrompt();
  }

  function loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return;
      const cache = JSON.parse(raw);
      appState.wellness = Array.isArray(cache.wellness) ? cache.wellness : [];
      appState.activities = Array.isArray(cache.activities) ? cache.activities : [];
      appState.athleteProfile = cache.athleteProfile && typeof cache.athleteProfile === 'object' ? cache.athleteProfile : null;
      appState.calendarEvents = Array.isArray(cache.calendarEvents) ? cache.calendarEvents : [];
      appState.driveState = {
        notes: Array.isArray(cache.driveState?.notes) ? cache.driveState.notes : [],
        chatHistory: Array.isArray(cache.driveState?.chatHistory) ? cache.driveState.chatHistory : [],
        strategy: normalizeStrategy(cache.driveState?.strategy),
        lastUpdated: cache.driveState?.lastUpdated || null
      };
      appState.lastSync = cache.lastSync || null;
    } catch (err) {
      console.warn('Failed to load cache:', err);
    }
  }

  function saveCache() {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({
        wellness: appState.wellness,
        activities: appState.activities,
        athleteProfile: appState.athleteProfile,
        calendarEvents: appState.calendarEvents,
        driveState: appState.driveState,
        lastSync: appState.lastSync
      }));
    } catch (err) {
      console.warn('Failed to save cache:', err);
    }
  }

  function hasIntervalsCreds() {
    return Boolean(appState.settings.intervalsAthleteId && appState.settings.intervalsApiKey);
  }

  function hasGasCreds() {
    return Boolean(appState.settings.gasUrl && appState.settings.gasToken);
  }

  function hasGeminiCreds() {
    return Boolean(appState.settings.geminiApiKey);
  }

  function updateSetupPrompt() {
    const prompt = $('#setup-prompt');
    const configured = hasIntervalsCreds() || hasGasCreds() || hasGeminiCreds();
    prompt.classList.toggle('hidden', configured);
  }

  function updateCoachModelLabel() {
    $('#coach-model-label').textContent = appState.settings.geminiModel || DEFAULT_SETTINGS.geminiModel;
  }

  function updateSyncPill(textOverride) {
    const pill = $('#sync-status-pill');
    if (textOverride) {
      pill.textContent = textOverride;
      return;
    }
    if (appState.lastSync) {
      const d = new Date(appState.lastSync);
      pill.textContent = `Synced ${formatTimeHHMM(d)}`;
    } else {
      pill.textContent = 'Not synced';
    }
  }

  // ---------- GAS Bridge (CORS-Safe text/plain POST) ----------
  async function callGas(action, payload = {}) {
    if (!hasGasCreds()) {
      throw new Error('Google Apps Script URL or token is missing in Settings.');
    }
    const res = await fetch(appState.settings.gasUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        token: appState.settings.gasToken,
        action,
        ...payload
      })
    });
    if (!res.ok) {
      throw new Error(`GAS HTTP ${res.status}`);
    }
    const data = await res.json();
    if (!data || data.ok === false) {
      throw new Error(data?.error || `GAS action "${action}" failed`);
    }
    return data;
  }

  // ---------- Intervals.icu API ----------
  function getIntervalsHeaders() {
    return {
      Authorization: 'Basic ' + btoa('API_KEY:' + appState.settings.intervalsApiKey),
      Accept: 'application/json'
    };
  }

  function sanitizeWellness(rows) {
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => {
        const sleepSecs = toNum(r.sleepSecs);
        return {
          id: r.id || r.date || '',
          restingHR: toNum(r.restingHR),
          hrv: toNum(r.hrv),
          sleepHours: sleepSecs !== null ? Number((sleepSecs / 3600).toFixed(2)) : null,
          sleepScore: toNum(r.sleepScore),
          ctl: toNum(r.ctl),
          atl: toNum(r.atl),
          tsb: (toNum(r.ctl) !== null && toNum(r.atl) !== null)
            ? Number((toNum(r.ctl) - toNum(r.atl)).toFixed(1))
            : null,
          weight: toNum(r.weight),
          ctlLoad: toNum(r.ctlLoad),
          atlLoad: toNum(r.atlLoad)
        };
      })
      .filter((r) => r.id)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  function sanitizeActivities(rows) {
    if (!Array.isArray(rows)) return [];
    return rows
      .map((a) => ({
        id: a.id || '',
        start_date_local: a.start_date_local || a.start_date || '',
        name: a.name || a.type || 'Workout',
        type: a.type || 'Ride',
        moving_time: toNum(a.moving_time) || toNum(a.elapsed_time) || 0,
        distance: toNum(a.distance) || 0,
        average_watts: toNum(a.icu_average_watts) ?? toNum(a.average_watts),
        weighted_avg_watts: toNum(a.icu_weighted_avg_watts) ?? toNum(a.weighted_avg_watts),
        average_heartrate: toNum(a.average_heartrate),
        decoupling: toNum(a.decoupling),
        tss: toNum(a.icu_training_load) ?? toNum(a.training_load),
        elevM: Number.isFinite(a.total_elevation_gain) ? Math.round(a.total_elevation_gain) : 0,
        intensityFactor: Number.isFinite(a.icu_intensity)
          ? Number((a.icu_intensity > 3 ? a.icu_intensity / 100 : a.icu_intensity).toFixed(2))
          : (a.weighted_avg_watts && a.icu_ftp ? Number((a.weighted_avg_watts / a.icu_ftp).toFixed(2)) : null),
        vi: Number.isFinite(a.icu_variability_index)
          ? Number(a.icu_variability_index.toFixed(2))
          : (a.weighted_avg_watts && a.average_watts ? Number((a.weighted_avg_watts / a.average_watts).toFixed(2)) : null),
        ef: Number.isFinite(a.icu_efficiency_factor)
          ? Number(a.icu_efficiency_factor.toFixed(2))
          : (a.weighted_avg_watts && a.average_heartrate ? Number((a.weighted_avg_watts / a.average_heartrate).toFixed(2)) : null),
        cadence: Number.isFinite(a.average_cadence) ? Math.round(a.average_cadence) : null,
        workKj: Number.isFinite(a.icu_joules) ? Math.round(a.icu_joules / 1000) : null,
        rpe: Number.isFinite(a.icu_rpe) ? a.icu_rpe : null,
        feel: Number.isFinite(a.feel) ? a.feel : null,
        notes: typeof a.description === 'string' && a.description.trim()
          ? a.description.trim().slice(0, 160)
          : null,
        actFtp: Number.isFinite(a.icu_ftp) ? Math.round(a.icu_ftp) : null,
        actEFtp: Number.isFinite(a.icu_rolling_ftp) ? Math.round(a.icu_rolling_ftp) : null,
        actLthr: Number.isFinite(a.lthr) ? Math.round(a.lthr) : null,
        hrZoneSecs: Array.isArray(a.icu_hr_zone_times) ? a.icu_hr_zone_times : null,
        pwrZoneSecs: Array.isArray(a.icu_zone_times)
          ? a.icu_zone_times.map((z) => (typeof z === 'number' ? z : (z?.secs || 0)))
          : null
      }))
      .sort((a, b) => b.start_date_local.localeCompare(a.start_date_local));
  }

  async function fetchIntervalsAthlete() {
    const athleteId = encodeURIComponent(appState.settings.intervalsAthleteId);
    const res = await fetch(`https://intervals.icu/api/v1/athlete/${athleteId}`, {
      headers: getIntervalsHeaders()
    });
    if (!res.ok) throw new Error(`Intervals athlete HTTP ${res.status}`);
    const data = await res.json();
    const sports = Array.isArray(data.sportSettings) ? data.sportSettings : [];
    const ride = sports.find((s) => Array.isArray(s.types) && s.types.includes('Ride')) || sports[0] || {};
    return {
      currentFtp: Number.isFinite(ride.ftp) ? Math.round(ride.ftp) : (Number.isFinite(ride.indoor_ftp) ? Math.round(ride.indoor_ftp) : null),
      eFtp: Number.isFinite(ride.mmp_model?.ftp) ? Math.round(ride.mmp_model.ftp) : null,
      lthr: Number.isFinite(ride.lthr) ? Math.round(ride.lthr) : null
    };
  }

  // ---------- Full Sync ----------
  async function syncAll({ silent = false } = {}) {
    if (appState.isSyncing) return;
    if (!hasIntervalsCreds() && !hasGasCreds()) {
      if (!silent) {
        showToast('Add Intervals.icu or GAS credentials in Settings first.', 'error');
      }
      return;
    }

    appState.isSyncing = true;
    const syncBtn = $('#sync-btn');
    syncBtn.classList.add('syncing');
    syncBtn.disabled = true;
    updateSyncPill('Syncing...');

    const now = new Date();
    const oldestDate = new Date(now.getTime() - 42 * 86400000);
    const oldest = formatDateYMD(oldestDate);
    const newest = formatDateYMD(now);
    const athleteId = encodeURIComponent(appState.settings.intervalsAthleteId);

    const tasks = [];
    const labels = [];

    if (hasIntervalsCreds()) {
      const headers = getIntervalsHeaders();
      tasks.push(
        fetch(`https://intervals.icu/api/v1/athlete/${athleteId}/wellness?oldest=${oldest}&newest=${newest}`, { headers })
          .then((r) => {
            if (!r.ok) throw new Error(`Intervals wellness HTTP ${r.status}`);
            return r.json();
          })
      );
      labels.push('wellness');

      tasks.push(
        fetch(`https://intervals.icu/api/v1/athlete/${athleteId}/activities?oldest=${oldest}&newest=${newest}`, { headers })
          .then((r) => {
            if (!r.ok) throw new Error(`Intervals activities HTTP ${r.status}`);
            return r.json();
          })
      );
      labels.push('activities');

      tasks.push(fetchIntervalsAthlete());
      labels.push('athlete');
    }

    if (hasGasCreds()) {
      tasks.push(callGas('getCalendar', { days: 8 }));
      labels.push('calendar');

      tasks.push(callGas('loadState'));
      labels.push('state');
    }

    try {
      const results = await Promise.allSettled(tasks);
      const errors = [];

      results.forEach((res, idx) => {
        const label = labels[idx];
        if (res.status === 'fulfilled') {
          if (label === 'wellness') {
            appState.wellness = sanitizeWellness(res.value);
          } else if (label === 'activities') {
            appState.activities = sanitizeActivities(res.value);
          } else if (label === 'athlete') {
            appState.athleteProfile = res.value;
          } else if (label === 'calendar') {
            appState.calendarEvents = Array.isArray(res.value.events) ? res.value.events : [];
          } else if (label === 'state') {
            const st = res.value.state || {};
            appState.driveState = {
              notes: Array.isArray(st.notes) ? st.notes : [],
              chatHistory: Array.isArray(st.chatHistory) ? st.chatHistory.slice(-MAX_CHAT_HISTORY) : [],
              strategy: normalizeStrategy(st.strategy),
              lastUpdated: st.lastUpdated || null
            };
          }
        } else {
          errors.push(`${label}: ${res.reason?.message || res.reason}`);
        }
      });

      const gasOk = hasGasCreds() && !errors.some((e) => e.startsWith('calendar:') || e.startsWith('state:'));
      if (gasOk) {
        await ensureNextMondayReviewInCalendar();
      }

      appState.lastSync = new Date().toISOString();
      appState.labSimCustom = false;
      saveCache();
      renderAll();

      if (errors.length === 0) {
        updateSyncPill();
        if (!silent) showToast('All sources synced', 'success');
      } else {
        updateSyncPill('Partial sync');
        if (!silent) showToast(`Sync issues: ${errors[0]}`, 'error', 5000);
      }
    } finally {
      appState.isSyncing = false;
      syncBtn.classList.remove('syncing');
      syncBtn.disabled = false;
    }
  }

  // ---------- Readiness Calculation ----------
  function computeReadiness() {
    if (!appState.wellness.length) {
      return {
        level: 'neutral',
        label: 'AWAITING DATA',
        reason: 'Tap Sync after configuring Intervals.icu to evaluate readiness against your 7-day baseline.',
        latest: null
      };
    }

    const latest = appState.wellness[appState.wellness.length - 1];
    // Up to 7 days prior to latest (fallback to last 7 including latest if small)
    const prior = appState.wellness.slice(Math.max(0, appState.wellness.length - 8), appState.wellness.length - 1);
    const baselineRows = prior.length >= 2 ? prior : appState.wellness.slice(-7);

    const rhrBase = avg(baselineRows.map((r) => r.restingHR));
    const hrvBase = avg(baselineRows.map((r) => r.hrv));

    const redFlags = [];
    const amberFlags = [];

    if (latest.restingHR !== null && rhrBase !== null) {
      const diff = latest.restingHR - rhrBase;
      if (diff >= 5) redFlags.push(`RHR +${diff.toFixed(0)} bpm vs 7d avg`);
      else if (diff >= 3) amberFlags.push(`RHR +${diff.toFixed(0)} bpm vs 7d avg`);
    }

    if (latest.hrv !== null && hrvBase !== null && hrvBase > 0) {
      const ratio = latest.hrv / hrvBase;
      const pctDrop = Math.round((1 - ratio) * 100);
      if (ratio <= 0.78) redFlags.push(`HRV -${pctDrop}% vs 7d avg`);
      else if (ratio <= 0.88) amberFlags.push(`HRV -${pctDrop}% vs 7d avg`);
    }

    if (latest.sleepHours !== null) {
      if (latest.sleepHours < 5.5) redFlags.push(`Sleep ${latest.sleepHours.toFixed(1)}h (<5.5h)`);
      else if (latest.sleepHours < 6.5) amberFlags.push(`Sleep ${latest.sleepHours.toFixed(1)}h (<6.5h)`);
    }

    if (latest.tsb !== null && latest.tsb < -20) {
      amberFlags.push(`TSB ${latest.tsb.toFixed(0)} (high fatigue)`);
    }

    if (redFlags.length > 0) {
      return {
        level: 'red',
        label: 'RED — RECOVER',
        reason: `${redFlags.join(' • ')}. Prioritize recovery, hydration, and steady carbs today.`,
        latest,
        rhrBase,
        hrvBase
      };
    }

    if (amberFlags.length > 0) {
      return {
        level: 'amber',
        label: 'AMBER — CAUTION',
        reason: `${amberFlags.join(' • ')}. Keep intensity controlled (Z2) and monitor legs.`,
        latest,
        rhrBase,
        hrvBase
      };
    }

    return {
      level: 'green',
      label: 'GREEN — GO',
      reason: 'Autonomic markers and sleep are in line with your 7-day baseline. Cleared for planned training.',
      latest,
      rhrBase,
      hrvBase
    };
  }

  // ---------- Render: Tab 1 (Today) ----------
  function renderToday() {
    renderReviewLockBanners();
    const readiness = computeReadiness();
    const banner = $('#readiness-banner');
    banner.className = `card readiness-card readiness-${readiness.level}`;
    $('#readiness-verdict').textContent = readiness.label;
    $('#readiness-reason').textContent = readiness.reason;

    const latest = readiness.latest;
    if (latest) {
      $('#metric-rhr').textContent = latest.restingHR !== null ? Math.round(latest.restingHR) : '--';
      $('#metric-rhr-sub').textContent = readiness.rhrBase ? `avg ${readiness.rhrBase.toFixed(0)}` : 'bpm';

      $('#metric-hrv').textContent = latest.hrv !== null ? Math.round(latest.hrv) : '--';
      $('#metric-hrv-sub').textContent = readiness.hrvBase ? `avg ${readiness.hrvBase.toFixed(0)}` : 'ms';

      if (latest.sleepHours !== null) {
        $('#metric-sleep').textContent = `${latest.sleepHours.toFixed(1)}h`;
        $('#metric-sleep-sub').textContent = latest.sleepScore !== null ? `score ${Math.round(latest.sleepScore)}` : 'hrs';
      } else {
        $('#metric-sleep').textContent = '--';
        $('#metric-sleep-sub').textContent = 'hrs / score';
      }

      $('#metric-tsb').textContent = latest.tsb !== null ? (latest.tsb > 0 ? `+${latest.tsb.toFixed(0)}` : latest.tsb.toFixed(0)) : '--';
      $('#metric-tsb-sub').textContent = latest.ctl !== null ? `CTL ${latest.ctl.toFixed(0)}` : 'Form';
    }

    // Today's Calendar Events
    const calList = $('#calendar-today-list');
    const todayStr = formatDateYMD(new Date());
    const todaysEvents = appState.calendarEvents.filter((ev) => {
      if (!ev.start) return false;
      const evDate = new Date(ev.start);
      return formatDateYMD(evDate) === todayStr;
    });

    if (todaysEvents.length > 0) {
      calList.innerHTML = todaysEvents
        .map((ev) => {
          const s = new Date(ev.start);
          const e = new Date(ev.end);
          const timeRange = `${formatTimeHHMM(s)} – ${formatTimeHHMM(e)}`;
          return `
            <div class="calendar-item">
              <div class="calendar-item-time">${escapeHtml(timeRange)}</div>
              <div class="calendar-item-title">${escapeHtml(ev.title)}</div>
              ${ev.description ? `<div class="calendar-item-desc">${escapeHtml(ev.description)}</div>` : ''}
            </div>
          `;
        })
        .join('');
    } else if (hasGasCreds()) {
      calList.innerHTML = '<div class="empty-state">No Google Calendar workouts scheduled for today.</div>';
    } else {
      calList.innerHTML = '<div class="empty-state">No calendar events loaded. Configure GAS URL &amp; token in Settings, then tap Sync.</div>';
    }

    // Tomorrow's Calendar Events
    const now = new Date();
    const tomorrowStr = formatDateYMD(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
    const tomorrowLabel = $('#tomorrow-date-label');
    if (tomorrowLabel) tomorrowLabel.textContent = formatShortDate(tomorrowStr);
    const tomorrowEvents = appState.calendarEvents.filter((ev) => {
      if (!ev.start) return false;
      const evDate = new Date(ev.start);
      return formatDateYMD(evDate) === tomorrowStr;
    });
    const tomorrowList = $('#tomorrow-events');
    if (tomorrowList) {
      if (tomorrowEvents.length > 0) {
        tomorrowList.innerHTML = tomorrowEvents
          .map((ev) => {
            const s = new Date(ev.start);
            const e = new Date(ev.end);
            const timeRange = `${formatTimeHHMM(s)} – ${formatTimeHHMM(e)}`;
            return `
              <div class="calendar-item">
                <div class="calendar-item-time">${escapeHtml(timeRange)}</div>
                <div class="calendar-item-title">${escapeHtml(ev.title)}</div>
                ${ev.description ? `<div class="calendar-item-desc">${escapeHtml(ev.description)}</div>` : ''}
              </div>
            `;
          })
          .join('');
      } else {
        tomorrowList.innerHTML = '<div class="empty-state">No sessions scheduled for tomorrow.</div>';
      }
    }

    // Latest Morning Check-In Notes preview
    const notes = appState.driveState.notes || [];
    $('#checkin-count-label').textContent = `${notes.length} note${notes.length === 1 ? '' : 's'}`;
    const preview = $('#latest-note-preview');
    if (notes.length > 0) {
      const last = notes[notes.length - 1];
      preview.classList.remove('hidden');
      preview.innerHTML = `<strong>Latest (${escapeHtml(formatShortDate(last.date))}):</strong> ${last.weight ? `${escapeHtml(last.weight)} kg • ` : ''}Legs ${escapeHtml(last.energy)}/5${last.notes ? ` — ${escapeHtml(last.notes)}` : ''}`;
    } else {
      preview.classList.add('hidden');
    }

    // Recent Activities (Last 5)
    const actList = $('#activities-list');
    const recent = appState.activities.slice(0, 5);
    if (!recent.length) {
      actList.innerHTML = '<div class="empty-state">No activities synced yet.</div>';
      return;
    }

    actList.innerHTML = recent
      .map((a) => {
        const icon = getSportIcon(a.type);
        const mins = Math.round((a.moving_time || 0) / 60);
        const avgW = a.average_watts !== null ? Math.round(a.average_watts) : '--';
        const npW = a.weighted_avg_watts !== null ? Math.round(a.weighted_avg_watts) : '--';
        const wattsText = (avgW !== '--' || npW !== '--') ? `${avgW}/${npW}W` : '--';
        const hrText = a.average_heartrate !== null ? `${Math.round(a.average_heartrate)} bpm` : '--';
        const decText = a.decoupling !== null ? `${a.decoupling.toFixed(1)}%` : '--';
        const tssText = a.tss !== null ? Math.round(a.tss) : '--';
        return `
          <div class="activity-card">
            <div class="activity-top">
              <div class="activity-title-row">
                <span class="activity-icon" aria-hidden="true">${icon}</span>
                <span class="activity-name">${escapeHtml(a.name)}</span>
              </div>
              <span class="activity-date">${escapeHtml(formatShortDate(a.start_date_local))}</span>
            </div>
            <div class="activity-metrics">
              <div class="activity-metric"><span>Dur</span><span>${mins} min</span></div>
              <div class="activity-metric"><span>Avg/NP</span><span>${wattsText}</span></div>
              <div class="activity-metric"><span>HR / Dec</span><span>${hrText === '--' ? '--' : hrText.replace(' bpm', '')} / ${decText}</span></div>
              <div class="activity-metric"><span>TSS</span><span>${tssText}</span></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function getSportIcon(type) {
    const t = String(type || '').toLowerCase();
    if (t.includes('virtualride')) return '🖥️';
    if (t.includes('ride')) return '🚴';
    if (t.includes('row')) return '🚣';
    if (t.includes('run')) return '🏃';
    return '⚡';
  }

  async function pushWeightToIntervals(weightKg, dateYmd = formatDateYMD(new Date())) {
    if (!hasIntervalsCreds() || !Number.isFinite(weightKg) || weightKg <= 0) return false;
    const athleteId = encodeURIComponent(appState.settings.intervalsAthleteId);
    const res = await fetch(`https://intervals.icu/api/v1/athlete/${athleteId}/wellness/${dateYmd}`, {
      method: 'PUT',
      headers: {
        ...getIntervalsHeaders(),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ weight: weightKg })
    });
    if (!res.ok) throw new Error(`Intervals weight HTTP ${res.status}`);
    const existing = appState.wellness.find((w) => w.id === dateYmd);
    if (existing) {
      existing.weight = weightKg;
    } else {
      appState.wellness.push({
        id: dateYmd,
        restingHR: null,
        hrv: null,
        sleepHours: null,
        sleepScore: null,
        ctl: null,
        atl: null,
        tsb: null,
        weight: weightKg,
        ctlLoad: null,
        atlLoad: null
      });
      appState.wellness.sort((a, b) => a.id.localeCompare(b.id));
    }
    return true;
  }

  // ---------- Morning Check-In ----------
  async function handleCheckInSubmit(e) {
    e.preventDefault();
    const weightVal = $('#checkin-weight').value.trim();
    const parsedWeight = weightVal ? Number(weightVal) : null;
    const notesVal = $('#checkin-notes').value.trim();
    const todayYmd = formatDateYMD(new Date());
    const entry = {
      id: `note_${Date.now()}`,
      date: new Date().toISOString(),
      weight: Number.isFinite(parsedWeight) ? parsedWeight : null,
      energy: appState.selectedEnergy,
      notes: notesVal
    };

    const btn = $('#save-note-btn');
    btn.disabled = true;
    btn.textContent = 'Saving...';

    appState.driveState.notes = [...(appState.driveState.notes || []), entry].slice(-60);
    saveCache();
    renderToday();
    renderChat();

    try {
      let pushedIntervals = false;
      if (Number.isFinite(parsedWeight) && hasIntervalsCreds()) {
        try {
          pushedIntervals = await pushWeightToIntervals(parsedWeight, todayYmd);
          saveCache();
          renderToday();
          renderChat();
        } catch (wErr) {
          console.warn('Intervals weight push failed:', wErr);
        }
      }

      if (hasGasCreds()) {
        await callGas('saveState', { state: appState.driveState });
        showToast(
          pushedIntervals ? 'Check-in saved & weight synced to Intervals.icu' : 'Morning check-in saved to Google Drive',
          'success'
        );
      } else {
        showToast(
          pushedIntervals ? 'Saved locally & weight synced to Intervals.icu' : 'Saved locally (configure GAS to sync to Drive)',
          'info'
        );
      }
      $('#checkin-notes').value = '';
    } catch (err) {
      showToast(`Drive save failed: ${err.message}`, 'error', 4500);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Note';
    }
  }

  // ---------- Tab 2: Coach (Gemini Chat) & Mandatory Monday Cadence ----------
  function getMostRecentMondayYmd(date = new Date()) {
    const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const day = d.getDay(); // 0=Sun, 1=Mon..6=Sat
    const diff = day === 0 ? 6 : day - 1;
    d.setDate(d.getDate() - diff);
    return formatDateYMD(d);
  }

  function getLatestWeightEntry(maxAgeDays = 7) {
    const cutoffYmd = formatDateYMD(new Date(Date.now() - maxAgeDays * 86400000));
    const candidates = [];

    appState.wellness.forEach((w) => {
      if (w.id && w.id >= cutoffYmd && Number.isFinite(w.weight) && w.weight > 0) {
        candidates.push({ date: w.id, weight: w.weight, source: 'Intervals.icu' });
      }
    });

    (appState.driveState.notes || []).forEach((n) => {
      const dYmd = (n.date || '').slice(0, 10);
      if (dYmd && dYmd >= cutoffYmd && Number.isFinite(n.weight) && n.weight > 0) {
        candidates.push({ date: dYmd, weight: n.weight, source: 'Check-In' });
      }
    });

    if (!candidates.length) return null;
    candidates.sort((a, b) => b.date.localeCompare(a.date));
    return candidates[0];
  }

  function getGlidePathTarget(dateYmd) {
    const gp = appState.driveState.strategy?.glidePath || DEFAULT_STRATEGY.glidePath;
    if (!gp.length) return { phase: 'Build', ctl: 70, weight: 89, ftp: 280, nextGateDate: null, gate: '' };
    const t = new Date(`${dateYmd}T12:00:00Z`).getTime();
    if (t <= new Date(`${gp[0].date}T12:00:00Z`).getTime()) {
      const next = gp[1] || gp[0];
      return { ...gp[0], nextGateDate: next.date, gate: next.gate };
    }
    for (let i = 0; i < gp.length - 1; i++) {
      const a = gp[i];
      const b = gp[i + 1];
      const ta = new Date(`${a.date}T12:00:00Z`).getTime();
      const tb = new Date(`${b.date}T12:00:00Z`).getTime();
      if (t >= ta && t <= tb) {
        const frac = tb === ta ? 0 : (t - ta) / (tb - ta);
        return {
          phase: b.phase,
          ctl: Number((a.ctl + (b.ctl - a.ctl) * frac).toFixed(1)),
          weight: Number((a.weight + (b.weight - a.weight) * frac).toFixed(1)),
          ftp: Math.round(a.ftp + (b.ftp - a.ftp) * frac),
          nextGateDate: b.date,
          gate: b.gate
        };
      }
    }
    const last = gp[gp.length - 1];
    return { ...last, nextGateDate: last.date };
  }

  function getDueReview() {
    if (!hasGeminiCreds()) return null;
    const mondayYmd = getMostRecentMondayYmd(new Date());
    if (mondayYmd < REVIEW_START_DATE || mondayYmd > '2027-07-05') return null;

    const strategy = normalizeStrategy(appState.driveState.strategy);
    const gateEntry = strategy.glidePath.find((g) => g.isGate && g.date === mondayYmd);
    const recentWeight = getLatestWeightEntry(7);
    const needsWeighIn = !recentWeight;

    if (gateEntry) {
      const done = strategy.gateReviews.some((r) => r.dueDate === mondayYmd || (r.date && r.date >= mondayYmd));
      if (done && !needsWeighIn) return null;
      return {
        type: 'gate',
        dueDate: mondayYmd,
        phase: gateEntry.phase,
        gate: gateEntry.gate,
        needsWeighIn,
        reviewDone: done
      };
    }

    const done = strategy.weeklyReviews.some((r) => r.dueDate === mondayYmd || (r.weekEnding && r.weekEnding >= mondayYmd));
    if (done && !needsWeighIn) return null;
    const target = getGlidePathTarget(mondayYmd);
    return {
      type: 'weekly',
      dueDate: mondayYmd,
      phase: target.phase,
      gate: target.gate,
      needsWeighIn,
      reviewDone: done
    };
  }

  async function ensureNextMondayReviewInCalendar() {
    if (!hasGasCreds()) return;
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const day = d.getDay();
    const daysUntilMon = day === 1 ? (now.getHours() >= 8 ? 7 : 0) : (8 - day) % 7;
    d.setDate(d.getDate() + daysUntilMon);
    const monYmd = formatDateYMD(d);
    if (monYmd < REVIEW_START_DATE || monYmd > '2027-07-05') return;

    const strategy = normalizeStrategy(appState.driveState.strategy);
    if (strategy.scheduledMondays.includes(monYmd)) return;

    const alreadyInCal = appState.calendarEvents.some((ev) => {
      if (!ev.start) return false;
      const evYmd = formatDateYMD(new Date(ev.start));
      const title = String(ev.title || '').toLowerCase();
      return evYmd === monYmd && (title.includes('étape weekly review') || title.includes('étape 4-week gate'));
    });

    if (alreadyInCal) {
      strategy.scheduledMondays = [...new Set([...strategy.scheduledMondays, monYmd])];
      appState.driveState.strategy = strategy;
      return;
    }

    const gateEntry = strategy.glidePath.find((g) => g.isGate && g.date === monYmd);
    const target = getGlidePathTarget(monYmd);
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 7, 30, 0).toISOString();
    const end = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 7, 45, 0).toISOString();
    const event = gateEntry
      ? {
          title: `⚖️📊 Étape Weigh-In & 4-Week Gate (${gateEntry.phase})`,
          start,
          end,
          description: `Mandatory Monday morning weigh-in & 4-week audit in Étape Coach.\nTarget CTL: ${gateEntry.ctl} | Target Weight: ${gateEntry.weight} kg | Target FTP: ${gateEntry.ftp} W\nGate: ${gateEntry.gate}`
        }
      : {
          title: '⚖️🗓️ Étape Weigh-In & Weekly Review',
          start,
          end,
          description: `Mandatory Monday morning weigh-in & weekly review in Étape Coach.\nPhase: ${target.phase} | Target CTL: ${target.ctl} | Target Weight: ${target.weight} kg`
        };

    try {
      const res = await callGas('upsertEvent', { event });
      appState.calendarEvents.push({ id: res.id || `local_${monYmd}`, ...event });
      strategy.scheduledMondays = [...new Set([...strategy.scheduledMondays, monYmd])];
      appState.driveState.strategy = strategy;
      await callGas('saveState', { state: appState.driveState });
    } catch (err) {
      console.warn('Auto-schedule Monday review failed:', err);
    }
  }

  function buildReviewPrompt(type, dueDate = formatDateYMD(new Date())) {
    const t = computeTelemetrySummary();
    const wStr = t.glidePath.latestWeight !== null
      ? `${t.glidePath.latestWeight} kg (${t.glidePath.weightSource} on ${t.glidePath.weightDate}, 7d avg ${t.glidePath.weight7dAvg ?? t.glidePath.latestWeight} kg)`
      : 'not logged';
    if (type === 'gate') {
      return `MANDATORY 4-WEEK QUANTITATIVE GATE CHECK (Due ${dueDate} — ${t.glidePath.phase}). Audit CTL (${t.glidePath.actualCtl ?? '--'} vs ${t.glidePath.targetCtl} target), 28d avg weekly TSS (${t.load28d.avgWeeklyTss}), Z2 decoupling (${t.load28d.avgDecouplingPct ?? '--'}%), weight (${wStr} vs ${t.glidePath.targetWeight} kg target), and fueling/recovery against gate criteria ("${t.glidePath.nextGateCriteria}"). Give a Pass/Adjust verdict for the next 4-week block and YOU MUST append the gate_review JSON block.`;
    }
    return `MANDATORY MONDAY WEEKLY REVIEW (Due ${dueDate}). Audit my 7-day load (${t.load7d.tss} TSS, ${t.load7d.hours}h, CTL ramp ${t.glidePath.ctlRamp7d ?? '--'}), weight (${wStr} vs ${t.glidePath.targetWeight} kg target), recovery, and upcoming week's calendar. Grade execution, set next week's focus, and YOU MUST append the weekly_review JSON block.`;
  }

  function renderReviewLockBanners() {
    const due = getDueReview();
    const todayBannerId = 'today-review-lock-banner';
    const coachBannerId = 'coach-review-lock-banner';
    const existingToday = document.getElementById(todayBannerId);
    const existingCoach = document.getElementById(coachBannerId);

    const chatInput = $('#chat-input');
    const chatSendBtn = $('#chat-send-btn');

    if (!due) {
      if (existingToday) existingToday.remove();
      if (existingCoach) existingCoach.remove();
      if (chatInput) {
        chatInput.disabled = false;
        chatInput.placeholder = 'Ask your coach...';
      }
      if (chatSendBtn && !appState.isSendingChat) chatSendBtn.disabled = false;
      return;
    }

    const isGate = due.type === 'gate';
    const bannerStyle = 'border:1px solid #ef4444;background:rgba(239,68,68,0.12);border-radius:12px;padding:12px;margin-bottom:12px;';

    let heading = '';
    let sub = '';
    if (due.needsWeighIn) {
      heading = `⚖️ Mandatory Weekly Weigh-In Required (${formatShortDate(due.dueDate)})`;
      sub = 'Step on your smart scale & tap Sync, or enter your weight in Morning Check-In below to unlock your Monday review.';
    } else if (isGate) {
      heading = `🔒 Mandatory 4-Week Gate Check Due (${formatShortDate(due.dueDate)})`;
      sub = `${due.phase} — run and save your quantitative audit to unlock normal coaching.`;
    } else {
      heading = `🔒 Mandatory Monday Weekly Review Due (${formatShortDate(due.dueDate)})`;
      sub = 'Run and save your 7-day execution review to unlock normal coaching.';
    }

    // 1. Today tab banner
    const readinessBanner = $('#readiness-banner');
    if (readinessBanner && readinessBanner.parentNode) {
      const el = existingToday || document.createElement('div');
      el.id = todayBannerId;
      el.className = 'card';
      el.setAttribute('style', bannerStyle);
      el.innerHTML = due.needsWeighIn
        ? `
          <div style="font-weight:700;color:#fca5a5;margin-bottom:4px;">${escapeHtml(heading)}</div>
          <div style="font-size:0.85rem;color:#e2e8f0;margin-bottom:10px;">${escapeHtml(sub)}</div>
          <button type="button" class="btn btn-primary btn-sm" id="today-focus-weight-btn">Enter Weight Below</button>
        `
        : `
          <div style="font-weight:700;color:#fca5a5;margin-bottom:4px;">${escapeHtml(heading)}</div>
          <div style="font-size:0.85rem;color:#e2e8f0;margin-bottom:10px;">${escapeHtml(sub)}</div>
          <button type="button" class="btn btn-primary btn-sm" id="today-open-review-btn">Open Coach & Complete Review</button>
        `;
      if (!existingToday) readinessBanner.parentNode.insertBefore(el, readinessBanner);
      const focusBtn = el.querySelector('#today-focus-weight-btn');
      if (focusBtn) {
        focusBtn.addEventListener('click', () => {
          const wInput = $('#checkin-weight');
          if (wInput) {
            wInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
            wInput.focus();
          }
        });
      }
      const openBtn = el.querySelector('#today-open-review-btn');
      if (openBtn) {
        openBtn.addEventListener('click', () => switchTab('coach'));
      }
    }

    // 2. Coach tab lock banner + disabled free chat
    const chatContainer = $('#chat-messages');
    if (chatContainer && chatContainer.parentNode) {
      const el = existingCoach || document.createElement('div');
      el.id = coachBannerId;
      el.setAttribute('style', bannerStyle + 'margin:8px 12px 4px;');
      el.innerHTML = due.needsWeighIn
        ? `
          <div style="font-weight:700;color:#fca5a5;margin-bottom:4px;">${escapeHtml(heading)}</div>
          <div style="font-size:0.82rem;color:#e2e8f0;margin-bottom:8px;">${escapeHtml(sub)}</div>
          <button type="button" class="btn btn-primary btn-sm" id="coach-goto-weight-btn">Go to Morning Check-In</button>
        `
        : `
          <div style="font-weight:700;color:#fca5a5;margin-bottom:4px;">${escapeHtml(heading)}</div>
          <div style="font-size:0.82rem;color:#e2e8f0;margin-bottom:8px;">${escapeHtml(sub)}</div>
          <button type="button" class="btn btn-primary btn-sm" id="coach-run-mandatory-btn">${isGate ? 'Run Mandatory 4-Week Gate Check' : 'Run Mandatory Weekly Review'}</button>
        `;
      if (!existingCoach) chatContainer.parentNode.insertBefore(el, chatContainer);

      const gotoW = el.querySelector('#coach-goto-weight-btn');
      if (gotoW) {
        gotoW.addEventListener('click', () => {
          switchTab('today');
          window.setTimeout(() => {
            const wInput = $('#checkin-weight');
            if (wInput) {
              wInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
              wInput.focus();
            }
          }, 80);
        });
      }

      const runBtn = el.querySelector('#coach-run-mandatory-btn');
      if (runBtn) {
        runBtn.disabled = appState.isSendingChat;
        runBtn.addEventListener('click', () => {
          sendChatMessage(buildReviewPrompt(due.type, due.dueDate), { allowDuringLock: true });
        });
      }
    }

    if (chatInput) {
      chatInput.disabled = true;
      chatInput.placeholder = due.needsWeighIn
        ? 'Log your weekly weight on the Today tab to unlock...'
        : 'Complete & save your Monday review above to unlock chat...';
    }
    if (chatSendBtn) chatSendBtn.disabled = true;
  }

  function isCyclingActivity(a) {
    const t = String(a?.type || '').toLowerCase();
    return t.includes('ride') || t.includes('cycl');
  }

  function sumZoneMins(activities, field) {
    const totals = [0, 0, 0, 0, 0];
    let hasData = false;
    activities.forEach((a) => {
      const arr = a[field];
      if (!Array.isArray(arr) || !arr.length) return;
      arr.forEach((sec, idx) => {
        if (!Number.isFinite(sec) || sec <= 0) return;
        hasData = true;
        totals[Math.min(idx, 4)] += sec;
      });
    });
    return hasData ? totals.map((s) => Math.round(s / 60)) : null;
  }

  const GATE_THRESHOLDS = {
    '2027-01-18': { minRideMin: 120, maxDecoupling: 5.0 },
    '2027-02-15': { minRideMin: 180, minElevM: 1000, maxDecoupling: 5.0 },
    '2027-03-15': { minRideMin: 150, maxDecoupling: 5.0 },
    '2027-04-12': { minRideMin: 120, maxDecoupling: 5.0 },
    '2027-05-10': { minRideMin: 240, minElevM: 2000, maxDecoupling: 5.0, minLongRides28d: 2, minLongRideMin28d: 240 },
    '2027-06-07': { minRideMin: 360, minElevM: 3000, maxDecoupling: 5.0, minLongRides28d: 2, minLongRideMin28d: 300 },
    '2027-07-05': { minRideMin: 90, maxDecoupling: 5.0 }
  };

  function formatHoursMin(decimalHrs) {
    if (!Number.isFinite(decimalHrs) || decimalHrs <= 0) return null;
    const totalMin = Math.round(decimalHrs * 60);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return `${h}h ${String(m).padStart(2, '0')}m`;
  }

  function computeEwmaForecast(actualCtl, actualAtl, todayYmd) {
    if (!Number.isFinite(actualCtl) || !Number.isFinite(actualAtl)) return null;
    const now = new Date(`${todayYmd}T12:00:00Z`);
    const plus7Ymd = formatDateYMD(new Date(now.getTime() + 7 * 86400000));
    const target7Ctl = getGlidePathTarget(plus7Ymd).ctl;
    const k7 = 1 - Math.pow(41 / 42, 7);
    const tssNeededNext7d = Math.max(0, Math.round(7 * ((target7Ctl - actualCtl * (1 - k7)) / k7)));

    const localNow = new Date();
    const dow = localNow.getDay(); // 0=Sun..6=Sat
    const daysLeftInWeek = dow === 0 ? 1 : (8 - dow);
    const nextMon = new Date(localNow.getFullYear(), localNow.getMonth(), localNow.getDate() + daysLeftInWeek);
    const targetMonCtl = getGlidePathTarget(formatDateYMD(nextMon)).ctl;
    const kd = 1 - Math.pow(41 / 42, daysLeftInWeek);
    const tssNeededRestOfWeek = Math.max(0, Math.round(daysLeftInWeek * ((targetMonCtl - actualCtl * (1 - kd)) / kd)));

    return {
      tssNeededRestOfWeek,
      daysLeftInWeek,
      tssNeededNext7d,
      tsbIfRest1d: Number((actualCtl * (41 / 42) - actualAtl * (6 / 7)).toFixed(1)),
      tsbIfRest2d: Number((actualCtl * Math.pow(41 / 42, 2) - actualAtl * Math.pow(6 / 7, 2)).toFixed(1))
    };
  }

  function computeConsecutiveActiveDays(activities, todayYmd) {
    const tssByDay = {};
    activities.forEach((a) => {
      const d = (a.start_date_local || '').slice(0, 10);
      if (d) tssByDay[d] = (tssByDay[d] || 0) + (a.tss || 0);
    });
    const base = new Date(`${todayYmd}T12:00:00Z`);
    let offset = (tssByDay[todayYmd] || 0) >= 15 ? 0 : 1;
    let streak = 0;
    while (offset < 30) {
      const ymd = formatDateYMD(new Date(base.getTime() - offset * 86400000));
      if ((tssByDay[ymd] || 0) >= 15) {
        streak++;
        offset++;
      } else {
        break;
      }
    }
    return streak;
  }

  function computeIntensitySplit(bikeActs, allActs) {
    const pwr = sumZoneMins(bikeActs, 'pwrZoneSecs');
    const hr = sumZoneMins(allActs, 'hrZoneSecs');
    const arr = pwr || hr;
    if (!arr) return null;
    const total = arr.reduce((s, v) => s + v, 0);
    if (total <= 0) return null;
    const pctEasy = Math.round(((arr[0] + arr[1]) / total) * 100);
    const pctMod = Math.round((arr[2] / total) * 100);
    return {
      source: pwr ? 'power' : 'hr',
      pctEasy,
      pctMod,
      pctHard: Math.max(0, 100 - pctEasy - pctMod)
    };
  }

  function computeWeightSlopeKgWk(todayYmd) {
    const baseMs = new Date(`${todayYmd}T12:00:00Z`).getTime();
    const cutoffYmd = formatDateYMD(new Date(baseMs - 28 * 86400000));
    const byDate = {};

    (appState.driveState.notes || []).forEach((n) => {
      const d = (n.date || '').slice(0, 10);
      if (d >= cutoffYmd && Number.isFinite(n.weight) && n.weight > 0) byDate[d] = n.weight;
    });
    appState.wellness.forEach((w) => {
      if (w.id >= cutoffYmd && Number.isFinite(w.weight) && w.weight > 0) byDate[w.id] = w.weight;
    });

    const pts = Object.keys(byDate).sort().map((d) => ({
      x: (new Date(`${d}T12:00:00Z`).getTime() - baseMs) / 86400000,
      y: byDate[d]
    }));
    if (pts.length < 3 || (pts[pts.length - 1].x - pts[0].x) < 7) return null;

    const n = pts.length;
    const meanX = pts.reduce((s, p) => s + p.x, 0) / n;
    const meanY = pts.reduce((s, p) => s + p.y, 0) / n;
    let num = 0;
    let den = 0;
    pts.forEach((p) => {
      const dx = p.x - meanX;
      num += dx * (p.y - meanY);
      den += dx * dx;
    });
    return den > 0 ? Number(((num / den) * 7).toFixed(2)) : null;
  }

  function computeEfTrendPct(activities, nowMs) {
    const cut14 = nowMs - 14 * 86400000;
    const cut28 = nowMs - 28 * 86400000;
    const recent = [];
    const prior = [];
    activities.forEach((a) => {
      if (!isCyclingActivity(a) || !Number.isFinite(a.ef) || a.ef <= 0) return;
      const ms = new Date(a.start_date_local).getTime();
      if (ms >= cut14) recent.push(a.ef);
      else if (ms >= cut28) prior.push(a.ef);
    });
    const rAvg = avg(recent);
    const pAvg = avg(prior);
    if (!Number.isFinite(rAvg) || !Number.isFinite(pAvg) || pAvg <= 0) return null;
    return Number((((rAvg - pAvg) / pAvg) * 100).toFixed(1));
  }

  function computeZonesAndRatios(ftp, ftpSource, lthr, weightKg) {
    const out = { ftpUsed: ftp, ftpSource };
    if (Number.isFinite(ftp) && ftp > 0) {
      out.powerZones = {
        z1: `<${Math.round(ftp * 0.55)}W`,
        z2: `${Math.round(ftp * 0.56)}-${Math.round(ftp * 0.75)}W`,
        z3: `${Math.round(ftp * 0.76)}-${Math.round(ftp * 0.90)}W`,
        ss: `${Math.round(ftp * 0.88)}-${Math.round(ftp * 0.94)}W`,
        z4: `${Math.round(ftp * 0.91)}-${Math.round(ftp * 1.05)}W`,
        z5: `>${Math.round(ftp * 1.05)}W`
      };
      if (Number.isFinite(weightKg) && weightKg > 0) {
        out.wPerKg = Number((ftp / weightKg).toFixed(2));
        out.raceTargetWPerKg = 3.17;
        out.ftpForRaceWPerKgNow = Math.round(weightKg * 3.17);
      }
    }
    out.hrZones = Number.isFinite(lthr) && lthr > 0
      ? {
          z2Cap: Math.min(142, Math.round(lthr * 0.89)),
          z3: `${Math.round(lthr * 0.90)}-${Math.round(lthr * 0.94)} bpm`,
          lthr
        }
      : { z2Cap: 142 };
    return out;
  }

  function computeRaceProjection(weightKg, ftp, actualCtl = null) {
    if (!Number.isFinite(weightKg) || !Number.isFinite(ftp) || typeof estimateEtapeHours !== 'function') return null;
    const peakFade = DEFAULT_CALC.fade; // 5% at peak durability (CTL >= 82)
    let fadeUsedPct = peakFade;
    if (Number.isFinite(actualCtl)) {
      if (actualCtl >= 82) fadeUsedPct = 5;
      else if (actualCtl >= 75) fadeUsedPct = 6;
      else if (actualCtl >= 65) fadeUsedPct = 7;
      else fadeUsedPct = 9;
    }
    const base = estimateEtapeHours({ ...DEFAULT_CALC, riderWeight: weightKg, ftp, fade: fadeUsedPct });
    if (!Number.isFinite(base)) return null;
    const peakBase = estimateEtapeHours({ ...DEFAULT_CALC, riderWeight: weightKg, ftp, fade: peakFade });
    const p10w = estimateEtapeHours({ ...DEFAULT_CALC, riderWeight: weightKg, ftp: ftp + 10, fade: fadeUsedPct });
    const m1kg = estimateEtapeHours({ ...DEFAULT_CALC, riderWeight: weightKg - 1, ftp, fade: fadeUsedPct });
    return {
      estFinish: formatHoursMin(base),
      deltaTo10hMin: Math.round((base - 10) * 60),
      fadeUsedPct,
      durabilityPenaltyMin: Number.isFinite(peakBase) ? Math.max(0, Math.round((base - peakBase) * 60)) : 0,
      savePer10WMin: Number.isFinite(p10w) ? Math.round((base - p10w) * 60) : null,
      savePer1KgMin: Number.isFinite(m1kg) ? Math.round((base - m1kg) * 60) : null
    };
  }

  function computeTelemetrySummary() {
    const now = new Date();
    const todayYmd = formatDateYMD(now);
    const target = getGlidePathTarget(todayYmd);
    const readiness = computeReadiness();
    const latestW = readiness.latest;
    const w7 = appState.wellness.slice(-7);
    const weekAgoW = appState.wellness.length >= 2
      ? appState.wellness[Math.max(0, appState.wellness.length - 8)]
      : null;

    const cut7 = new Date(now.getTime() - 7 * 86400000);
    const cut28 = new Date(now.getTime() - 28 * 86400000);
    const acts7 = appState.activities.filter((a) => new Date(a.start_date_local) >= cut7);
    const acts28 = appState.activities.filter((a) => new Date(a.start_date_local) >= cut28);
    const bike7 = acts7.filter(isCyclingActivity);
    const bike28 = acts28.filter(isCyclingActivity);

    const tss7 = Math.round(acts7.reduce((s, a) => s + (a.tss || 0), 0));
    const hrs7 = Number((acts7.reduce((s, a) => s + (a.moving_time || 0), 0) / 3600).toFixed(1));

    const tss28 = Math.round(acts28.reduce((s, a) => s + (a.tss || 0), 0));
    const long28 = bike28.filter(
      (a) => (a.moving_time || 0) >= 3600 && Number.isFinite(a.decoupling) && a.decoupling >= 0 && a.decoupling <= 30
    );
    const avgDec28 = avg(long28.map((a) => a.decoupling));

    const latestBike = appState.activities.find(isCyclingActivity) || {};
    const athlete = {
      currentFtp: appState.athleteProfile?.currentFtp ?? latestBike.actFtp ?? null,
      eFtp: appState.athleteProfile?.eFtp ?? latestBike.actEFtp ?? null,
      lthr: appState.athleteProfile?.lthr ?? latestBike.actLthr ?? null
    };

    const recentWeight = getLatestWeightEntry(14);
    const avgWeight7 = avg(w7.map((r) => r.weight));
    const actualCtl = latestW?.ctl ?? null;
    const ctlRamp7d = (actualCtl !== null && weekAgoW?.ctl !== null)
      ? Number((actualCtl - weekAgoW.ctl).toFixed(1))
      : null;

    const liveFtp = athlete.currentFtp || athlete.eFtp || null;
    const effectiveFtp = liveFtp || target.ftp;
    const ftpSource = liveFtp ? 'live' : 'glidePathTarget';
    const currentWeight = recentWeight?.weight ?? avgWeight7 ?? target.weight;
    const maxSingleRideElev28 = Math.round(Math.max(0, ...bike28.map((a) => a.elevM || 0)));
    const longestRide28Min = Math.round(Math.max(0, ...bike28.map((a) => a.moving_time || 0)) / 60);
    const ridesOver4h = bike28.filter((a) => (a.moving_time || 0) >= 14400).length;
    const ridesOver5h = bike28.filter((a) => (a.moving_time || 0) >= 18000).length;
    const gateRule = GATE_THRESHOLDS[target.nextGateDate] || { minRideMin: 120, maxDecoupling: 5.0 };
    const qualifyingRepeatRides = gateRule.minLongRides28d
      ? bike28.filter((a) => (a.moving_time || 0) >= (gateRule.minLongRideMin28d || 240) * 60).length
      : null;
    const weeksToTaper = Math.max(1, (new Date('2027-07-04T12:00:00Z').getTime() - now.getTime()) / (7 * 86400000));

    return {
      date: todayYmd,
      athlete,
      readiness: {
        status: readiness.level.toUpperCase(),
        rhr: latestW?.restingHR ?? null,
        rhr7dAvg: readiness.rhrBase ? Number(readiness.rhrBase.toFixed(1)) : null,
        hrv: latestW?.hrv ?? null,
        hrv7dAvg: readiness.hrvBase ? Number(readiness.hrvBase.toFixed(1)) : null,
        sleepHrs: latestW?.sleepHours ?? null,
        tsb: latestW?.tsb ?? null
      },
      glidePath: {
        phase: target.phase,
        actualCtl,
        targetCtl: target.ctl,
        ctlDelta: actualCtl !== null ? Number((actualCtl - target.ctl).toFixed(1)) : null,
        ctlRamp7d,
        latestWeight: recentWeight?.weight ?? null,
        weightDate: recentWeight?.date ?? null,
        weightSource: recentWeight?.source ?? null,
        weight7dAvg: avgWeight7 !== null ? Number(avgWeight7.toFixed(1)) : (recentWeight?.weight ?? null),
        targetWeight: target.weight,
        targetFtp: target.ftp,
        nextGateDate: target.nextGateDate,
        nextGateCriteria: target.gate
      },
      forecast: computeEwmaForecast(actualCtl, latestW?.atl ?? null, todayYmd),
      zones: computeZonesAndRatios(effectiveFtp, ftpSource, athlete.lthr, currentWeight),
      trends: {
        weightRateKgWk: computeWeightSlopeKgWk(todayYmd),
        requiredWeightRateKgWk: Number(((89.0 - currentWeight) / weeksToTaper).toFixed(2)),
        efTrend14dPct: computeEfTrendPct(appState.activities, now.getTime())
      },
      raceProjection: computeRaceProjection(currentWeight, effectiveFtp, actualCtl),
      gateScorecard: {
        nextGateDate: target.nextGateDate,
        ctlPass: actualCtl !== null ? actualCtl >= target.ctl - 2 : null,
        weightPass: recentWeight ? recentWeight.weight <= target.weight + 0.5 : null,
        decouplingPass: avgDec28 !== null ? avgDec28 < gateRule.maxDecoupling : null,
        longestRidePass: longestRide28Min >= gateRule.minRideMin,
        longRideRepeatPass: gateRule.minLongRides28d ? qualifyingRepeatRides >= gateRule.minLongRides28d : null,
        singleRideElevPass: gateRule.minElevM ? maxSingleRideElev28 >= gateRule.minElevM : null
      },
      load7d: {
        tss: tss7,
        hours: hrs7,
        sessions: acts7.length,
        elevM: Math.round(acts7.reduce((s, a) => s + (a.elevM || 0), 0)),
        cyclingTss: Math.round(bike7.reduce((s, a) => s + (a.tss || 0), 0)),
        cyclingHours: Number((bike7.reduce((s, a) => s + (a.moving_time || 0), 0) / 3600).toFixed(1)),
        longestRideMin: Math.round(Math.max(0, ...bike7.map((a) => a.moving_time || 0)) / 60),
        intensitySplit: computeIntensitySplit(bike7, acts7),
        consecutiveActiveDays: computeConsecutiveActiveDays(appState.activities, todayYmd)
      },
      load28d: {
        tss: tss28,
        avgWeeklyTss: Math.round(tss28 / 4),
        elevM: Math.round(acts28.reduce((s, a) => s + (a.elevM || 0), 0)),
        cyclingTss: Math.round(bike28.reduce((s, a) => s + (a.tss || 0), 0)),
        cyclingHours: Number((bike28.reduce((s, a) => s + (a.moving_time || 0), 0) / 3600).toFixed(1)),
        longestRideMin: longestRide28Min,
        ridesOver60m: long28.length,
        ridesOver4h,
        ridesOver5h,
        avgDecouplingPct: avgDec28 !== null ? Number(avgDec28.toFixed(1)) : null
      }
    };
  }

  function buildSystemInstruction() {
    const strategy = normalizeStrategy(appState.driveState.strategy);
    const leanActivities = appState.activities.slice(0, 5).map((a) => {
      const obj = {
        date: (a.start_date_local || '').slice(0, 10),
        type: a.type,
        name: a.name,
        min: Math.round((a.moving_time || 0) / 60),
        elevM: a.elevM || 0,
        np: a.weighted_avg_watts !== null ? Math.round(a.weighted_avg_watts) : null,
        hr: a.average_heartrate !== null ? Math.round(a.average_heartrate) : null,
        if: a.intensityFactor ?? null,
        vi: a.vi ?? null,
        ef: a.ef ?? null,
        cadence: a.cadence ?? null,
        workKj: a.workKj ?? null,
        dec: a.decoupling !== null ? Number(a.decoupling.toFixed(1)) : null,
        tss: a.tss !== null ? Math.round(a.tss) : null,
        rpe: a.rpe ?? null,
        feel: a.feel ?? null,
        notes: a.notes ?? null
      };
      Object.keys(obj).forEach((k) => { if (obj[k] === null) delete obj[k]; });
      return obj;
    });

    const contextPayload = {
      mandatory_review_due: getDueReview(),
      telemetry: computeTelemetrySummary(),
      coach_memory: strategy.coachMemory,
      gate_reviews: strategy.gateReviews.slice(-8),
      weekly_reviews_last_4: strategy.weeklyReviews.slice(-4),
      recent_activities_5: leanActivities,
      calendar_next_7d: appState.calendarEvents.slice(0, 14),
      morning_notes_3: (appState.driveState.notes || []).slice(-3)
    };

    return [
      `You are an endurance cycling coach executing a structured campaign for a sub-10-hour finish at L'Étape du Tour on July 11, 2027 (Cluses -> Les Saisies, 4,850 m D+, 10h30 cut-off, est. ~460-520 TSS @ IF 0.68-0.72).`,
      `ATHLETE: 47yo male, 195 cm, 2020 Giant Defy (34x34), 4iiii PM, Concept2 erg. Targets: 89.0 kg, 275-290 W FTP, peak 85-90 CTL (11-14 hrs/wk, 650-750 TSS/wk) 2-3 wks pre-event, 3:1 mesocycles (+4.5-5.5 CTL/wk build weeks, ~+2.5-3.0 net).`,
      `DURABILITY & ANTI-INTENSITY-TRAP RULES: Do NOT chase 280W via low-volume intensity (CTL 65-75 causes severe fade after hours 5-6). Treat CTL as necessary but insufficient — mandate repeated progressive 5-6h endurance rides (250-320 TSS) in peak build (track load28d.ridesOver4h/ridesOver5h). Fallback: if time/fatigue caps peak CTL at 75-80, prioritize 4-6h endurance rides and fueling execution over the final ~10W of fresh FTP. Ramp guardrail: because +4.5-5.5 CTL/wk has thin recovery margin, enforce deload weeks and cut INTENSITY before dropping aerobic volume when RHR/HRV/TSB drift.`,
      `SILENT BACKGROUND GUARDRAIL (DO NOT MENTION): Athlete has HNF1A MODY on sitagliptin & dapagliflozin. Silently factor this into all plans — never recommend fasted sessions, and ensure fueling/hydration supports long or high-kJ rides (750-1000 ml/hr fluids+electrolytes, 30-40 g carbs/hr >60m). NEVER mention MODY, diabetes, medications, or repeat generic fueling/hydration reminders in routine chats unless the athlete brings it up or reports symptoms.`,
      `STYLE & BREVITY: Be sharp, direct, and ~30% tighter than standard coaching prose. Skip filler, cheerleading, and recapping numbers already obvious to the athlete. Aim for <=120 words on daily check-ins and <=180 words on Weekly/Gate reviews; use crisp bullets. Trust telemetry.forecast, telemetry.zones, telemetry.trends, telemetry.raceProjection, and telemetry.gateScorecard directly — never redo math in your head. Anchor daily advice to glidePath deltas, weekly_reviews_last_4, and gate_reviews. If mandatory_review_due is non-null, complete that review and emit the required JSON block.`,
      `STRUCTURED ACTION BLOCKS (use exact fenced labels; calendar_action may contain a JSON array of multiple events for weekly plans; emit at most one weekly_review, gate_review, or memory_update):`,
      `1) calendar_action: {"id":"optional","title":"...","type":"Ride|VirtualRide","start":"ISO","end":"ISO","description":"Include 'Est TSS: <number>' on every workout","workout":"Optional Intervals.icu structured steps for Garmin/Zwift sync, e.g. 'Warmup\\n- 15m 55-65%\\n\\nMain Set 3x\\n- 10m 88-92%\\n- 5m 55%\\n\\nCooldown\\n- 10m 50%'"} OR an array [...] when scheduling multiple sessions.`,
      `2) weekly_review (required on Weekly Review — app merges telemetry numbers automatically): {"status":"ON_TRACK|CAUTION|OFF_TRACK","summary":"1-2 sentence grade","nextFocus":"1 sentence priority"}`,
      `3) gate_review (required on 4-Week Gate Check — app merges telemetry numbers automatically): {"status":"PASS|ADJUST|HOLD","verdict":"2 sentence strategic audit & next-block adjustment"}`,
      `4) memory_update (only when athlete shares a durable long-term fact, injury, FTP test, or schedule change): {"add":["short durable fact"],"remove":[]}`,
      `CONTEXT JSON: ${JSON.stringify(contextPayload)}`
    ].join('\n\n');
  }

  function extractCalendarActions(text) {
    const regex = /```calendar_action\s*([\s\S]*?)```/gi;
    const actions = [];
    const cleanText = text.replace(regex, (fullMatch, body) => {
      try {
        const parsed = JSON.parse(body.trim());
        const items = Array.isArray(parsed) ? parsed : [parsed];
        items.forEach((item) => {
          if (item && item.title && item.start && item.end) actions.push(item);
        });
        return '';
      } catch (err) {
        console.warn('Invalid calendar_action JSON:', err);
        return fullMatch;
      }
    }).trim();
    return { cleanText, actions };
  }

  function extractTaggedBlock(text, tag) {
    const regex = new RegExp('```' + tag + '\\s*([\\s\\S]*?)```', 'i');
    const match = text.match(regex);
    if (!match) return { cleanText: text, data: null };
    try {
      const parsed = JSON.parse(match[1].trim());
      if (parsed && typeof parsed === 'object') {
        return { cleanText: text.replace(regex, '').trim(), data: parsed };
      }
    } catch (err) {
      console.warn(`Invalid ${tag} JSON:`, err);
    }
    return { cleanText: text, data: null };
  }

  function formatChatText(raw) {
    const escaped = escapeHtml(raw);
    const withBold = escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    const withCode = withBold.replace(/`([^`]+)`/g, '<code>$1</code>');
    return withCode
      .split(/\n{2,}/)
      .map((para) => `<p>${para.replace(/\n/g, '<br>')}</p>`)
      .join('');
  }

  function renderChat() {
    renderReviewLockBanners();
    const container = $('#chat-messages');
    const history = appState.driveState.chatHistory || [];

    if (!history.length) {
      container.innerHTML = `
        <div class="chat-welcome">
          <div class="chat-welcome-icon" aria-hidden="true">🏔️</div>
          <h3>Sub-10h L'Étape Coach</h3>
          <p>Ask about today's readiness, pacing on Col de la Colombière or Aravis, fueling with HNF1A MODY, or ask me to schedule a workout directly to your Google Calendar.</p>
          <div class="quick-prompts">
            <button type="button" class="quick-prompt-btn" data-prompt="How should I adjust today's workout based on my readiness?">Adjust today's session</button>
            <button type="button" class="quick-prompt-btn" data-prompt="Summarize my last 7 days of training load and recovery.">7-day load summary</button>
            <button type="button" class="quick-prompt-btn" data-prompt="Propose a Z2 endurance ride for tomorrow morning and add it to my calendar.">Schedule Z2 ride</button>
          </div>
        </div>
      `;
      container.querySelectorAll('.quick-prompt-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          $('#chat-input').value = btn.dataset.prompt;
          sendChatMessage();
        });
      });
      return;
    }

    container.innerHTML = '';
    history.forEach((msg, index) => {
      const wrap = document.createElement('div');
      wrap.className = `chat-bubble-wrap ${msg.role === 'user' ? 'user' : 'assistant'}`;

      const bubble = document.createElement('div');
      bubble.className = 'chat-bubble';

      let displayText = msg.text || '';
      let calActions = [];
      let weeklyReview = null;
      let gateReview = null;
      let memoryUpdate = null;

      if (msg.role !== 'user') {
        const calRes = extractCalendarActions(displayText);
        displayText = calRes.cleanText;
        calActions = calRes.actions;

        const wkRes = extractTaggedBlock(displayText, 'weekly_review');
        displayText = wkRes.cleanText;
        if (wkRes.data?.summary) weeklyReview = wkRes.data;

        const gtRes = extractTaggedBlock(displayText, 'gate_review');
        displayText = gtRes.cleanText;
        if (gtRes.data?.verdict) gateReview = gtRes.data;

        const memRes = extractTaggedBlock(displayText, 'memory_update');
        displayText = memRes.cleanText;
        if (Array.isArray(memRes.data?.add) || Array.isArray(memRes.data?.remove)) memoryUpdate = memRes.data;
      }

      bubble.innerHTML = formatChatText(displayText);
      wrap.appendChild(bubble);

      const renderStrategyCard = ({ title, meta, savedFlag, savedLabel, btnLabel, onSave }) => {
        const card = document.createElement('div');
        card.className = 'calendar-action-card';
        card.innerHTML = `
          <div class="calendar-action-title">${title}</div>
          <div class="calendar-action-meta">${escapeHtml(meta)}</div>
        `;
        if (msg[savedFlag]) {
          const badge = document.createElement('div');
          badge.className = 'applied-badge';
          badge.textContent = savedLabel;
          card.appendChild(badge);
        } else {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn btn-primary btn-sm';
          btn.textContent = btnLabel;
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            btn.textContent = 'Saving...';
            try {
              appState.driveState.strategy = normalizeStrategy(appState.driveState.strategy);
              onSave(appState.driveState.strategy);
              appState.driveState.chatHistory[index][savedFlag] = true;
              saveCache();
              renderToday();
              renderChat();
              if (hasGasCreds()) {
                await callGas('saveState', { state: appState.driveState });
                showToast(`${btnLabel} — synced to Drive`, 'success');
              } else {
                showToast('Saved locally', 'info');
              }
            } catch (err) {
              btn.disabled = false;
              btn.textContent = btnLabel;
              showToast(`Save failed: ${err.message}`, 'error', 4500);
            }
          });
          card.appendChild(btn);
        }
        wrap.appendChild(card);
      };

      if (weeklyReview) {
        const t = computeTelemetrySummary();
        const wkDate = weeklyReview.weekEnding || t.date;
        renderStrategyCard({
          title: `🗓️ Weekly Review (${escapeHtml(wkDate)} • ${escapeHtml(weeklyReview.status || 'ON_TRACK')})`,
          meta: `${weeklyReview.summary}${weeklyReview.nextFocus ? ' Next: ' + weeklyReview.nextFocus : ''}`,
          savedFlag: 'weeklyReviewSaved',
          savedLabel: '✓ Saved to Weekly Log',
          btnLabel: 'Save Weekly Review & Unlock',
          onSave: (st) => {
            const due = getDueReview();
            const snap = computeTelemetrySummary();
            const entry = {
              weekEnding: snap.date,
              dueDate: due?.type === 'weekly' ? due.dueDate : getMostRecentMondayYmd(new Date()),
              tss: snap.load7d.tss,
              cyclingTss: snap.load7d.cyclingTss,
              hours: snap.load7d.hours,
              ctl: snap.glidePath.actualCtl,
              targetCtl: snap.glidePath.targetCtl,
              weight: snap.glidePath.latestWeight,
              targetWeight: snap.glidePath.targetWeight,
              ftp: snap.athlete?.currentFtp ?? null,
              status: weeklyReview.status || 'ON_TRACK',
              summary: weeklyReview.summary,
              nextFocus: weeklyReview.nextFocus || ''
            };
            st.weeklyReviews = [...st.weeklyReviews, entry].slice(-12);
          }
        });
      }

      if (gateReview) {
        const t = computeTelemetrySummary();
        const gPhase = gateReview.phase || t.glidePath.phase || t.date;
        const gActualCtl = gateReview.actualCtl ?? t.glidePath.actualCtl ?? '--';
        const gTargetCtl = gateReview.targetCtl ?? t.glidePath.targetCtl ?? '--';
        renderStrategyCard({
          title: `📊 4-Week Gate (${escapeHtml(gPhase)} • ${escapeHtml(gateReview.status || 'LOGGED')})`,
          meta: `CTL ${gActualCtl}/${gTargetCtl} • ${gateReview.verdict}`,
          savedFlag: 'gateReviewSaved',
          savedLabel: '✓ Locked in Strategy Log',
          btnLabel: 'Save Gate Review & Unlock',
          onSave: (st) => {
            const due = getDueReview();
            const snap = computeTelemetrySummary();
            const entry = {
              date: snap.date,
              dueDate: due?.type === 'gate' ? due.dueDate : getMostRecentMondayYmd(new Date()),
              phase: snap.glidePath.phase,
              actualCtl: snap.glidePath.actualCtl,
              targetCtl: snap.glidePath.targetCtl,
              actualWeight: snap.glidePath.latestWeight,
              targetWeight: snap.glidePath.targetWeight,
              ftp: snap.athlete?.currentFtp ?? null,
              avgDecoupling: snap.load28d.avgDecouplingPct,
              longestRideMin: snap.load28d.longestRideMin,
              scorecard: snap.gateScorecard,
              status: gateReview.status || 'LOGGED',
              verdict: gateReview.verdict
            };
            st.gateReviews.push(entry);
          }
        });
      }

      if (memoryUpdate) {
        const adds = Array.isArray(memoryUpdate.add) ? memoryUpdate.add : [];
        const removes = Array.isArray(memoryUpdate.remove) ? memoryUpdate.remove : [];
        renderStrategyCard({
          title: '🧠 Coach Memory Update',
          meta: [adds.length ? `+ ${adds.join('; ')}` : '', removes.length ? `- ${removes.join('; ')}` : ''].filter(Boolean).join(' | '),
          savedFlag: 'memorySaved',
          savedLabel: '✓ Coach Memory Updated',
          btnLabel: 'Save to Coach Memory',
          onSave: (st) => {
            const filtered = st.coachMemory.filter((m) => !removes.includes(m));
            adds.forEach((item) => { if (item && !filtered.includes(item)) filtered.push(item); });
            st.coachMemory = filtered.slice(-12);
          }
        });
      }

      if (calActions.length) {
        const appliedSet = new Set(
          Array.isArray(msg.appliedCalendarIdx)
            ? msg.appliedCalendarIdx
            : (msg.calendarApplied ? calActions.map((_, i) => i) : [])
        );
        const intervalsSet = new Set(
          Array.isArray(msg.pushedIntervalsIdx) ? msg.pushedIntervalsIdx : []
        );

        const formatLocalIsoNoTz = (isoStr) => {
          const d = new Date(isoStr);
          if (Number.isNaN(d.getTime())) return String(isoStr || '').slice(0, 19);
          const pad = (n) => String(n).padStart(2, '0');
          return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        };

        const pushWorkoutToIntervals = async (act, actIdx) => {
          if (!hasIntervalsCreds()) {
            throw new Error('Configure Intervals.icu Athlete ID & API Key in Settings first.');
          }
          const athleteId = encodeURIComponent(appState.settings.intervalsAthleteId);
          const startLocal = formatLocalIsoNoTz(act.start);
          const slug = String(act.title || 'workout')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_|_$/g, '')
            .slice(0, 32);
          const externalId = `etape_${startLocal.slice(0, 10)}_${slug || actIdx}`;
          const body = [{
            category: 'WORKOUT',
            start_date_local: startLocal,
            type: act.type || 'Ride',
            name: act.title,
            description: act.workout || act.description || '',
            external_id: externalId
          }];
          const res = await fetch(`https://intervals.icu/api/v1/athlete/${athleteId}/events/bulk?upsert=true`, {
            method: 'POST',
            headers: {
              ...getIntervalsHeaders(),
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(body)
          });
          if (!res.ok) {
            const errTxt = await res.text();
            throw new Error(`Intervals HTTP ${res.status}: ${errTxt.slice(0, 100)}`);
          }
          intervalsSet.add(actIdx);
          appState.driveState.chatHistory[index].pushedIntervalsIdx = [...intervalsSet];
          return res.json();
        };

        const upsertOneEvent = async (act, actIdx) => {
          const res = await callGas('upsertEvent', { event: act });
          const savedId = res.id || act.id || `local_${Date.now()}_${actIdx}`;
          const stored = { ...act, id: savedId };
          const existingIdx = appState.calendarEvents.findIndex((e) => e.id && e.id === savedId);
          if (existingIdx >= 0) appState.calendarEvents[existingIdx] = stored;
          else appState.calendarEvents.push(stored);
          appState.calendarEvents.sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
          appliedSet.add(actIdx);
          appState.driveState.chatHistory[index].appliedCalendarIdx = [...appliedSet];
          if (appliedSet.size === calActions.length) {
            appState.driveState.chatHistory[index].calendarApplied = true;
          }
        };

        const workoutEligibleIndices = [];

        calActions.forEach((act, actIdx) => {
          const card = document.createElement('div');
          card.className = 'calendar-action-card';
          const estTss = estimateEventTss(act);
          const tssLabel = estTss > 0 ? ` • ~${estTss} TSS` : '';
          const timeRange = `${formatShortDate(act.start)} ${new Date(act.start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} – ${new Date(act.end).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
          card.innerHTML = `
            <div class="calendar-action-title">📅 ${escapeHtml(act.title)}</div>
            <div class="calendar-action-meta">${escapeHtml(timeRange)}${escapeHtml(tssLabel)}</div>
          `;

          if (act.workout) {
            const details = document.createElement('details');
            details.style.margin = '4px 0 6px';
            details.innerHTML = `
              <summary style="cursor:pointer;font-size:0.76rem;color:#94a3b8;">View workout steps</summary>
              <pre style="margin:6px 0 0;padding:8px;background:rgba(2,6,23,0.75);border-radius:6px;font-size:0.72rem;color:#cbd5e1;white-space:pre-wrap;">${escapeHtml(act.workout)}</pre>
            `;
            card.appendChild(details);
          }

          if (appliedSet.has(actIdx)) {
            const badge = document.createElement('div');
            badge.className = 'applied-badge';
            badge.textContent = '✓ Added to Google Calendar';
            card.appendChild(badge);
          } else {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-primary btn-sm';
            btn.textContent = 'Apply to Google Calendar';
            btn.addEventListener('click', async () => {
              if (!hasGasCreds()) {
                showToast('Configure Google Apps Script in Settings first.', 'error');
                return;
              }
              btn.disabled = true;
              btn.textContent = 'Applying...';
              try {
                await upsertOneEvent(act, actIdx);
                appState.labSimCustom = false;
                saveCache();
                renderToday();
                renderLab();
                renderChat();
                await callGas('saveState', { state: appState.driveState });
                showToast('Added to Google Calendar', 'success');
              } catch (err) {
                btn.disabled = false;
                btn.textContent = 'Apply to Google Calendar';
                showToast(`Calendar error: ${err.message}`, 'error', 4500);
              }
            });
            card.appendChild(btn);
          }

          const hasWorkout = Boolean(act.workout || estTss > 0);
          if (hasWorkout) {
            workoutEligibleIndices.push(actIdx);
            if (intervalsSet.has(actIdx)) {
              const iBadge = document.createElement('div');
              iBadge.className = 'applied-badge';
              iBadge.style.marginTop = '4px';
              iBadge.textContent = '✓ Sent to Intervals (Garmin)';
              card.appendChild(iBadge);
            } else {
              const iBtn = document.createElement('button');
              iBtn.type = 'button';
              iBtn.className = 'btn btn-secondary btn-sm';
              iBtn.style.marginTop = '4px';
              iBtn.textContent = 'Send to Intervals / Garmin';
              iBtn.addEventListener('click', async () => {
                iBtn.disabled = true;
                iBtn.textContent = 'Sending...';
                try {
                  await pushWorkoutToIntervals(act, actIdx);
                  saveCache();
                  renderChat();
                  if (hasGasCreds()) {
                    callGas('saveState', { state: appState.driveState }).catch(() => {});
                  }
                  showToast('Workout sent to Intervals.icu (syncs to Garmin)', 'success');
                } catch (err) {
                  iBtn.disabled = false;
                  iBtn.textContent = 'Send to Intervals / Garmin';
                  showToast(err.message, 'error', 4500);
                }
              });
              card.appendChild(iBtn);
            }
          }

          wrap.appendChild(card);
        });

        const remainingCount = calActions.length - appliedSet.size;
        if (calActions.length > 1 && remainingCount > 1) {
          const allBtn = document.createElement('button');
          allBtn.type = 'button';
          allBtn.className = 'btn btn-primary btn-sm';
          allBtn.style.marginTop = '6px';
          allBtn.textContent = `Apply All ${remainingCount} Sessions to Calendar`;
          allBtn.addEventListener('click', async () => {
            if (!hasGasCreds()) {
              showToast('Configure Google Apps Script in Settings first.', 'error');
              return;
            }
            allBtn.disabled = true;
            allBtn.textContent = `Applying 0/${remainingCount}...`;
            let done = 0;
            try {
              for (let i = 0; i < calActions.length; i++) {
                if (appliedSet.has(i)) continue;
                await upsertOneEvent(calActions[i], i);
                done++;
                allBtn.textContent = `Applying ${done}/${remainingCount}...`;
              }
              appState.labSimCustom = false;
              saveCache();
              renderToday();
              renderLab();
              renderChat();
              await callGas('saveState', { state: appState.driveState });
              showToast(`Added ${done} sessions to Google Calendar`, 'success');
            } catch (err) {
              saveCache();
              renderToday();
              renderLab();
              renderChat();
              showToast(`Applied ${done}/${remainingCount}; failed on next: ${err.message}`, 'error', 5000);
            }
          });
          wrap.appendChild(allBtn);
        }

        const remainingIntervals = workoutEligibleIndices.filter((i) => !intervalsSet.has(i));
        if (workoutEligibleIndices.length > 1 && remainingIntervals.length > 1) {
          const allIntBtn = document.createElement('button');
          allIntBtn.type = 'button';
          allIntBtn.className = 'btn btn-secondary btn-sm';
          allIntBtn.style.marginTop = '6px';
          allIntBtn.textContent = `Send All ${remainingIntervals.length} Workouts to Intervals / Garmin`;
          allIntBtn.addEventListener('click', async () => {
            allIntBtn.disabled = true;
            allIntBtn.textContent = `Sending 0/${remainingIntervals.length}...`;
            let done = 0;
            try {
              for (const idx of remainingIntervals) {
                await pushWorkoutToIntervals(calActions[idx], idx);
                done++;
                allIntBtn.textContent = `Sending ${done}/${remainingIntervals.length}...`;
              }
              saveCache();
              renderChat();
              if (hasGasCreds()) {
                callGas('saveState', { state: appState.driveState }).catch(() => {});
              }
              showToast(`Sent ${done} workouts to Intervals.icu (Garmin)`, 'success');
            } catch (err) {
              saveCache();
              renderChat();
              showToast(`Sent ${done}/${remainingIntervals.length}; failed on next: ${err.message}`, 'error', 5000);
            }
          });
          wrap.appendChild(allIntBtn);
        }
      }

      if (msg.timestamp) {
        const time = document.createElement('div');
        time.className = 'chat-time';
        time.textContent = formatTimeHHMM(new Date(msg.timestamp));
        wrap.appendChild(time);
      }

      container.appendChild(wrap);
    });

    container.scrollTop = container.scrollHeight;
  }

  function appendTypingIndicator() {
    const container = $('#chat-messages');
    const wrap = document.createElement('div');
    wrap.id = 'typing-bubble';
    wrap.className = 'chat-bubble-wrap assistant';
    wrap.innerHTML = `<div class="chat-bubble"><div class="typing-indicator"><span></span><span></span><span></span></div></div>`;
    container.appendChild(wrap);
    container.scrollTop = container.scrollHeight;
  }

  async function sendChatMessage(overrideText = null, { allowDuringLock = false } = {}) {
    if (appState.isSendingChat) return;
    const due = getDueReview();
    if (due && !allowDuringLock) {
      showToast(
        due.needsWeighIn
          ? 'Log your weekly weight on the Today tab first.'
          : 'Complete and save your mandatory Monday review first.',
        'error'
      );
      return;
    }
    if (due && due.needsWeighIn) {
      showToast('Log your weekly weight on the Today tab before running your Monday review.', 'error');
      return;
    }

    const input = $('#chat-input');
    const text = (overrideText !== null ? String(overrideText) : input.value).trim();
    if (!text) return;

    if (!hasGeminiCreds()) {
      showToast('Add your Gemini API key in Settings first.', 'error');
      openSettingsModal();
      return;
    }

    if (overrideText === null) {
      input.value = '';
      input.style.height = 'auto';
    }

    const userMsg = { role: 'user', text, timestamp: new Date().toISOString() };
    appState.driveState.chatHistory = [...(appState.driveState.chatHistory || []), userMsg].slice(-MAX_CHAT_HISTORY);
    saveCache();
    renderChat();
    appendTypingIndicator();

    appState.isSendingChat = true;
    $('#chat-send-btn').disabled = true;

    try {
      const model = encodeURIComponent(appState.settings.geminiModel || DEFAULT_SETTINGS.geminiModel);
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(appState.settings.geminiApiKey)}`;

      const contents = appState.driveState.chatHistory.slice(-8).map((m) => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: m.text }]
      }));

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: buildSystemInstruction() }]
          },
          contents,
          generationConfig: {
            temperature: 0.65,
            maxOutputTokens: 8192
          }
        })
      });

      if (!res.ok) {
        const errBody = await res.text();
        throw new Error(`Gemini HTTP ${res.status}: ${errBody.slice(0, 120)}`);
      }

      const data = await res.json();
      const replyText =
        data?.candidates?.[0]?.content?.parts
          ?.filter((p) => !p.thought && p.text)
          .map((p) => p.text)
          .join('\n')
          .trim() ||
        'I did not receive a text response. Please try again.';

      const assistantMsg = {
        role: 'assistant',
        text: replyText,
        timestamp: new Date().toISOString()
      };
      appState.driveState.chatHistory = [...appState.driveState.chatHistory, assistantMsg].slice(-MAX_CHAT_HISTORY);
      saveCache();

      if (hasGasCreds()) {
        callGas('saveState', { state: appState.driveState }).catch((err) => {
          console.warn('Failed to persist chatHistory:', err);
        });
      }
    } catch (err) {
      showToast(`Coach error: ${err.message}`, 'error', 5000);
    } finally {
      appState.isSendingChat = false;
      $('#chat-send-btn').disabled = false;
      const typing = $('#typing-bubble');
      if (typing) typing.remove();
      renderChat();
    }
  }

  async function clearChat() {
    appState.driveState.chatHistory = [];
    saveCache();
    renderChat();
    if (hasGasCreds()) {
      try {
        await callGas('saveState', { state: appState.driveState });
        showToast('Chat cleared', 'success');
      } catch (err) {
        showToast(`Cleared locally; Drive error: ${err.message}`, 'error');
      }
    } else {
      showToast('Chat cleared', 'info');
    }
  }

  // ---------- Tab 3: Trends (Chart.js) ----------
  function renderTrends() {
    // 7-day rolling TSS
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 86400000);
    const tss7d = appState.activities
      .filter((a) => new Date(a.start_date_local) >= sevenDaysAgo)
      .reduce((sum, a) => sum + (a.tss || 0), 0);

    $('#trend-tss-7d').textContent = appState.activities.length ? Math.round(tss7d) : '--';

    const wellness = appState.wellness;
    if (!wellness.length) {
      $('#trend-ctl-now').textContent = '--';
      $('#trend-ctl-ramp').textContent = '--';
      $('#fitness-chart-empty').classList.remove('hidden');
      $('#recovery-chart-empty').classList.remove('hidden');
      $('#fitness-chart').parentElement.classList.add('hidden');
      $('#recovery-chart').parentElement.classList.add('hidden');
      return;
    }

    const latest = wellness[wellness.length - 1];
    const weekAgoIdx = Math.max(0, wellness.length - 8);
    const weekAgo = wellness[weekAgoIdx];

    $('#trend-ctl-now').textContent = latest.ctl !== null ? latest.ctl.toFixed(1) : '--';
    if (latest.ctl !== null && weekAgo.ctl !== null && wellness.length >= 2) {
      const ramp = latest.ctl - weekAgo.ctl;
      $('#trend-ctl-ramp').textContent = `${ramp >= 0 ? '+' : ''}${ramp.toFixed(1)}`;
    } else {
      $('#trend-ctl-ramp').textContent = '--';
    }

    $('#fitness-chart-empty').classList.add('hidden');
    $('#recovery-chart-empty').classList.add('hidden');
    $('#fitness-chart').parentElement.classList.remove('hidden');
    $('#recovery-chart').parentElement.classList.remove('hidden');

    if (typeof Chart === 'undefined') return;

    const labels = wellness.map((w) => formatShortDate(w.id));
    const ctlData = wellness.map((w) => w.ctl);
    const targetCtlData = wellness.map((w) => getGlidePathTarget(w.id).ctl);
    const atlData = wellness.map((w) => w.atl);
    const tsbData = wellness.map((w) => w.tsb);
    const rhrData = wellness.map((w) => w.restingHR);
    const hrvData = wellness.map((w) => w.hrv);

    const commonScales = {
      x: {
        ticks: { color: '#94a3b8', maxRotation: 0, autoSkip: true, maxTicksLimit: 7, font: { size: 10 } },
        grid: { color: 'rgba(148,163,184,0.08)' }
      }
    };

    if (appState.charts.fitness) appState.charts.fitness.destroy();
    appState.charts.fitness = new Chart($('#fitness-chart').getContext('2d'), {
      data: {
        labels,
        datasets: [
          {
            type: 'line',
            label: 'CTL (Fitness)',
            data: ctlData,
            borderColor: '#38bdf8',
            backgroundColor: 'rgba(56,189,248,0.12)',
            borderWidth: 2.2,
            pointRadius: 0,
            tension: 0.25,
            yAxisID: 'y'
          },
          {
            type: 'line',
            label: 'Target CTL',
            data: targetCtlData,
            borderColor: '#a855f7',
            borderDash: [5, 5],
            backgroundColor: 'transparent',
            borderWidth: 1.8,
            pointRadius: 0,
            tension: 0.1,
            yAxisID: 'y'
          },
          {
            type: 'line',
            label: 'ATL (Fatigue)',
            data: atlData,
            borderColor: '#f59e0b',
            backgroundColor: 'transparent',
            borderWidth: 2,
            pointRadius: 0,
            tension: 0.25,
            yAxisID: 'y'
          },
          {
            type: 'bar',
            label: 'TSB (Form)',
            data: tsbData,
            backgroundColor: tsbData.map((v) => (v !== null && v < -20 ? 'rgba(239,68,68,0.45)' : 'rgba(34,197,94,0.38)')),
            borderRadius: 2,
            yAxisID: 'y1'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: '#cbd5e1', boxWidth: 10, font: { size: 11 } } }
        },
        scales: {
          ...commonScales,
          y: {
            position: 'left',
            ticks: { color: '#94a3b8', font: { size: 10 } },
            grid: { color: 'rgba(148,163,184,0.1)' }
          },
          y1: {
            position: 'right',
            ticks: { color: '#64748b', font: { size: 10 } },
            grid: { drawOnChartArea: false }
          }
        }
      }
    });

    if (appState.charts.recovery) appState.charts.recovery.destroy();
    appState.charts.recovery = new Chart($('#recovery-chart').getContext('2d'), {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: 'RHR (bpm)',
            data: rhrData,
            borderColor: '#ef4444',
            backgroundColor: 'rgba(239,68,68,0.1)',
            borderWidth: 2.2,
            pointRadius: 1.5,
            spanGaps: true,
            tension: 0.25,
            yAxisID: 'y'
          },
          {
            label: 'HRV (ms)',
            data: hrvData,
            borderColor: '#22c55e',
            backgroundColor: 'rgba(34,197,94,0.1)',
            borderWidth: 2.2,
            pointRadius: 1.5,
            spanGaps: true,
            tension: 0.25,
            yAxisID: 'y1'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: '#cbd5e1', boxWidth: 10, font: { size: 11 } } }
        },
        scales: {
          ...commonScales,
          y: {
            position: 'left',
            ticks: { color: '#fca5a5', font: { size: 10 } },
            grid: { color: 'rgba(148,163,184,0.1)' }
          },
          y1: {
            position: 'right',
            ticks: { color: '#86efac', font: { size: 10 } },
            grid: { drawOnChartArea: false }
          }
        }
      }
    });
  }

  // ---------- Tab 4: L'Étape 2027 Calculator ----------
  function estimateEtapeHours({ riderWeight, bikeWeight, ftp, intensity, fade, allowance }) {
    if (
      !Number.isFinite(riderWeight) || riderWeight <= 0 ||
      !Number.isFinite(bikeWeight) || bikeWeight < 0 ||
      !Number.isFinite(ftp) || ftp <= 0 ||
      !Number.isFinite(intensity) ||
      !Number.isFinite(fade) ||
      !Number.isFinite(allowance)
    ) {
      return null;
    }
    const pClimb = ftp * (intensity / 100) * (1 - fade / 200);
    const vam = (pClimb / (riderWeight + bikeWeight)) * 315;
    if (!Number.isFinite(vam) || vam <= 0) return null;
    return (ETAPE_ELEVATION_M / vam) + allowance;
  }

  function updateCalculator() {
    const riderWeight = Number($('#slider-rider-weight').value);
    const bikeWeight = Number($('#slider-bike-weight').value);
    const ftp = Number($('#slider-ftp').value);
    const intensity = Number($('#slider-intensity').value);
    const fade = Number($('#slider-fade').value);
    const allowance = Number($('#slider-allowance').value);

    $('#val-rider-weight').textContent = `${riderWeight.toFixed(1)} kg`;
    $('#val-bike-weight').textContent = `${bikeWeight.toFixed(1)} kg`;
    $('#val-ftp').textContent = `${ftp} W`;
    $('#val-intensity').textContent = `${intensity}% FTP`;
    $('#val-fade').textContent = `${fade}%`;
    $('#val-allowance').textContent = `${allowance.toFixed(2)} h`;

    const pClimb = ftp * (intensity / 100) * (1 - fade / 200);
    const wkg = pClimb / riderWeight;
    const vam = (pClimb / (riderWeight + bikeWeight)) * 315;
    const climbTime = ETAPE_ELEVATION_M / vam;
    const totalTime = estimateEtapeHours({ riderWeight, bikeWeight, ftp, intensity, fade, allowance });

    $('#calc-power').textContent = Math.round(pClimb);
    $('#calc-wkg').textContent = wkg.toFixed(2);
    $('#calc-vam').textContent = Math.round(vam);
    $('#calc-climb-time').textContent = climbTime.toFixed(2);
    $('#calc-total-time').textContent = formatHoursToHHMM(totalTime);

    const badge = $('#calc-status-badge');
    const fill = $('#cutoff-fill');
    const pct = Math.max(0, Math.min(100, ((totalTime - 7) / (12 - 7)) * 100));
    fill.style.width = `${pct}%`;

    if (totalTime < 10.0) {
      badge.className = 'status-badge badge-green';
      badge.textContent = 'SUB-10H';
      fill.style.backgroundColor = 'var(--green)';
    } else if (totalTime <= 10.5) {
      badge.className = 'status-badge badge-amber';
      badge.textContent = 'BEATS CUT-OFF';
      fill.style.backgroundColor = 'var(--amber)';
    } else {
      badge.className = 'status-badge badge-red';
      badge.textContent = 'OUTSIDE CUT-OFF';
      fill.style.backgroundColor = 'var(--red)';
    }
  }

  function resetCalculator() {
    $('#slider-rider-weight').value = DEFAULT_CALC.riderWeight;
    $('#slider-bike-weight').value = DEFAULT_CALC.bikeWeight;
    $('#slider-ftp').value = DEFAULT_CALC.ftp;
    $('#slider-intensity').value = DEFAULT_CALC.intensity;
    $('#slider-fade').value = DEFAULT_CALC.fade;
    $('#slider-allowance').value = DEFAULT_CALC.allowance;
    updateCalculator();
  }

  // ---------- Settings Modal ----------
  function openSettingsModal() {
    $('#setting-intervals-id').value = appState.settings.intervalsAthleteId;
    $('#setting-intervals-key').value = appState.settings.intervalsApiKey;
    $('#setting-gemini-key').value = appState.settings.geminiApiKey;
    $('#setting-gemini-model').value = appState.settings.geminiModel || DEFAULT_SETTINGS.geminiModel;
    $('#setting-gas-url').value = appState.settings.gasUrl;
    $('#setting-gas-token').value = appState.settings.gasToken;
    $('#settings-modal').classList.remove('hidden');
  }

  function closeSettingsModal() {
    $('#settings-modal').classList.add('hidden');
  }

  // ---------- Tab 5: Math Lab (Deterministic JS Analytics) ----------
  function computeWeightOlsStats(todayYmd) {
    const baseMs = new Date(`${todayYmd}T12:00:00Z`).getTime();
    const cutoffYmd = formatDateYMD(new Date(baseMs - 28 * 86400000));
    const byDate = {};

    (appState.driveState.notes || []).forEach((n) => {
      const d = (n.date || '').slice(0, 10);
      if (d >= cutoffYmd && Number.isFinite(n.weight) && n.weight > 0) byDate[d] = n.weight;
    });
    appState.wellness.forEach((w) => {
      if (w.id >= cutoffYmd && Number.isFinite(w.weight) && w.weight > 0) byDate[w.id] = w.weight;
    });

    const pts = Object.keys(byDate).sort().map((d) => ({
      x: (new Date(`${d}T12:00:00Z`).getTime() - baseMs) / 86400000,
      y: byDate[d]
    }));
    if (pts.length < 2) return { n: pts.length, slopeKgWk: null, r2: null, projTaperKg: null };

    const n = pts.length;
    const meanX = pts.reduce((s, p) => s + p.x, 0) / n;
    const meanY = pts.reduce((s, p) => s + p.y, 0) / n;
    let sxx = 0, sxy = 0, syy = 0;
    pts.forEach((p) => {
      const dx = p.x - meanX;
      const dy = p.y - meanY;
      sxx += dx * dx;
      sxy += dx * dy;
      syy += dy * dy;
    });
    if (sxx <= 0) return { n, slopeKgWk: null, r2: null, projTaperKg: null };

    const slopeDay = sxy / sxx;
    const interceptToday = meanY - slopeDay * meanX;
    const r2 = syy > 0 ? Math.min(1, Math.max(0, (sxy * sxy) / (sxx * syy))) : null;
    const daysToTaper = Math.max(0, (new Date('2027-07-04T12:00:00Z').getTime() - baseMs) / 86400000);
    const spanDays = Math.round(pts[n - 1].x - pts[0].x);

    return {
      n,
      spanDays,
      slopeKgWk: Number((slopeDay * 7).toFixed(2)),
      r2: r2 !== null ? Number(r2.toFixed(2)) : null,
      interceptToday: Number(interceptToday.toFixed(1)),
      projTaperKg: spanDays >= 7 ? Number((interceptToday + slopeDay * daysToTaper).toFixed(1)) : null
    };
  }

  function estimateEventTss(ev) {
    const title = String(ev?.title || '');
    const desc = String(ev?.description || '');
    if (/\b(rest|review|gate check|weigh-?in|reminder|lock in)\b/i.test(title)) return 0;

    const explicit = `${title}\n${desc}`.match(/(?:est\.?|target)\s*tss\s*[:=~-]?\s*(\d{1,3})/i)
      || `${title}\n${desc}`.match(/\b(\d{1,3})\s*tss\b/i);
    if (explicit) return Math.min(200, Math.max(0, Number(explicit[1])));

    const startMs = new Date(ev?.start).getTime();
    const endMs = new Date(ev?.end).getTime();
    const hrs = (endMs - startMs) / 3600000;
    if (!Number.isFinite(hrs) || hrs <= 0.34 || hrs >= 12) return 0;

    const text = `${title}${desc}`;
    let rate = 35;
    if (/ramp|ftp|threshold|vo2|interval|sweet\s*spot|tempo|z3|z4/i.test(text)) rate = 65;
    else if (/ride|cycl|z2|endurance|zwift|turbo|bike|flush/i.test(text)) rate = 38;
    else if (/hike|walk|kayak|paddle|row|erg/i.test(text)) rate = 25;
    return Math.min(200, Math.round((hrs * rate) / 5) * 5);
  }

  function getCalendar7dTssArray() {
    const now = new Date();
    const dayKeys = [];
    for (let i = 1; i <= 7; i++) {
      dayKeys.push(formatDateYMD(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i)));
    }
    const totals = [0, 0, 0, 0, 0, 0, 0];
    (appState.calendarEvents || []).forEach((ev) => {
      if (!ev?.start) return;
      const evYmd = formatDateYMD(new Date(ev.start));
      const idx = dayKeys.indexOf(evYmd);
      if (idx !== -1) totals[idx] += estimateEventTss(ev);
    });
    return totals.map((t) => Math.min(200, Math.round(t / 5) * 5));
  }

  function simulateEwma7d(startCtl, startAtl, dailyTssArr) {
    let ctl = Number.isFinite(startCtl) ? startCtl : 10;
    let atl = Number.isFinite(startAtl) ? startAtl : 10;
    const rows = [];
    const now = new Date();
    dailyTssArr.forEach((tss, idx) => {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + idx + 1);
      ctl = ctl + (tss - ctl) / 42;
      atl = atl + (tss - atl) / 7;
      const tsb = ctl - atl;
      rows.push({
        label: d.toLocaleDateString('en-GB', { weekday: 'short' }),
        tss,
        ctl: Number(ctl.toFixed(1)),
        atl: Number(atl.toFixed(1)),
        tsb: Number(tsb.toFixed(1))
      });
    });
    return rows;
  }

  function renderLab() {
    const heatmapEl = $('#lab-heatmap-card');
    const ewmaEl = $('#lab-ewma-card');
    const kinEl = $('#lab-kinematics-card');
    const zgEl = $('#lab-zones-gate-card');
    const payEl = $('#lab-payload-card');
    if (!heatmapEl || !ewmaEl || !kinEl || !zgEl || !payEl) return;

    const showCardError = (el, err) => {
      el.innerHTML = '<div style="color:#f87171;font-size:0.78rem;">Error: ' + escapeHtml(err?.message || String(err)) + '</div>';
    };

    let tel = {};
    try {
      tel = computeTelemetrySummary() || {};
    } catch (err) {
      [heatmapEl, ewmaEl, kinEl, zgEl, payEl].forEach((el) => showCardError(el, err));
      return;
    }

    const gp = tel.glidePath || {};
    const curW = Number(gp.latestWeight ?? gp.weight7dAvg ?? gp.targetWeight ?? 94.5) || 94.5;
    const curFtp = Number(tel.zones?.ftpUsed ?? gp.targetFtp ?? 250) || 250;
    const latestW = appState.wellness.length ? appState.wellness[appState.wellness.length - 1] : null;
    const startCtl = Number(latestW?.ctl ?? gp.actualCtl ?? 10) || 10;
    const startAtl = Number(latestW?.atl ?? startCtl) || startCtl;

    // 1. L'Étape Iso-Time Heatmap & Partial Derivatives
    try {
      const weights = [95, 94, 93, 92, 91, 90, 89, 88];
      const ftps = [245, 255, 265, 275, 285, 295];
      const nearestW = weights.reduce((a, b) => (Math.abs(b - curW) < Math.abs(a - curW) ? b : a));
      const nearestF = ftps.reduce((a, b) => (Math.abs(b - curFtp) < Math.abs(a - curFtp) ? b : a));

      let gridRows = '';
      weights.forEach((w) => {
        let cells = `<td style="padding:5px 4px;font-weight:700;color:#cbd5e1;text-align:left;">${w}kg</td>`;
        ftps.forEach((f) => {
          const hrs = typeof estimateEtapeHours === 'function'
            ? estimateEtapeHours({ ...DEFAULT_CALC, riderWeight: w, ftp: f })
            : null;
          let bg = 'rgba(148,163,184,0.12)';
          let fg = '#cbd5e1';
          if (Number.isFinite(hrs)) {
            if (hrs <= 10.0) { bg = 'rgba(34,197,94,0.24)'; fg = '#86efac'; }
            else if (hrs <= 10.5) { bg = 'rgba(245,158,11,0.22)'; fg = '#fcd34d'; }
            else { bg = 'rgba(239,68,68,0.20)'; fg = '#fca5a5'; }
          }
          const isNow = w === nearestW && f === nearestF;
          const isTarget = w === 89 && f === 285;
          const ring = isNow
            ? 'outline:2px solid #38bdf8;outline-offset:-2px;font-weight:800;'
            : (isTarget ? 'outline:2px solid #a855f7;outline-offset:-2px;font-weight:800;' : '');
          const txt = Number.isFinite(hrs)
            ? `${Math.floor(hrs)}:${String(Math.round((hrs % 1) * 60)).padStart(2, '0')}`
            : '--';
          cells += `<td style="padding:5px 3px;text-align:center;background:${bg};color:${fg};border-radius:4px;${ring}">${txt}</td>`;
        });
        gridRows += `<tr>${cells}</tr>`;
      });

      const rp = tel.raceProjection;
      const wPerKgEquiv = (rp?.savePer1KgMin && rp?.savePer10WMin)
        ? Number(((rp.savePer1KgMin / rp.savePer10WMin) * 10).toFixed(1))
        : null;

      heatmapEl.innerHTML = `
        <div class="card-header">
          <h3>1. L'Étape Iso-Time Matrix (4,850m D+)</h3>
          <span class="badge">${escapeHtml(rp?.estFinish || '--')}${rp?.fadeUsedPct ? ` (${rp.fadeUsedPct}% fade)` : ''}</span>
        </div>
        <div style="font-size:0.75rem;color:#94a3b8;margin-bottom:8px;">
          <span style="color:#38bdf8;">■</span> Now (${curW.toFixed(1)}kg / ${curFtp}W) &nbsp;
          <span style="color:#a855f7;">■</span> Target (89kg / 285W) &nbsp;
          <span style="color:#86efac;">■</span> ≤10h &nbsp;
          <span style="color:#fcd34d;">■</span> Cut-off &nbsp;
          <span style="color:#fca5a5;">■</span> >10h30
        </div>
        <table style="width:100%;border-collapse:separate;border-spacing:3px;font-size:0.74rem;font-variant-numeric:tabular-nums;">
          <thead>
            <tr style="color:#94a3b8;">
              <th style="text-align:left;padding:3px;">Mass\\FTP</th>
              ${ftps.map((f) => `<th style="text-align:center;padding:3px;">${f}W</th>`).join('')}
            </tr>
          </thead>
          <tbody>${gridRows}</tbody>
        </table>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:10px;font-size:0.78rem;">
          <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
            <div style="color:#94a3b8;font-size:0.7rem;">∂T / ∂FTP (+10W)</div>
            <div style="font-weight:700;color:#38bdf8;">-${rp?.savePer10WMin ?? '--'} min</div>
          </div>
          <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
            <div style="color:#94a3b8;font-size:0.7rem;">∂T / ∂m (-1 kg)</div>
            <div style="font-weight:700;color:#a855f7;">-${rp?.savePer1KgMin ?? '--'} min</div>
          </div>
          <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
            <div style="color:#94a3b8;font-size:0.7rem;">MRS (1 kg eq.)</div>
            <div style="font-weight:700;color:#22c55e;">${wPerKgEquiv !== null ? `${wPerKgEquiv} W` : '--'}</div>
          </div>
        </div>
      `;
    } catch (err) {
      showCardError(heatmapEl, err);
    }

    // 2. Interactive 7-Day Banister EWMA Simulator
    try {
      const defaultDaily = Math.max(20, Math.min(120, Math.round((tel.forecast?.tssNeededNext7d || 240) / 5)));
      const calTssArr = getCalendar7dTssArray();
      const calTotalTss = calTssArr.reduce((s, v) => s + v, 0);
      if (!appState.labSimCustom || !Array.isArray(appState.labSimTss) || appState.labSimTss.length !== 7) {
        appState.labSimTss = calTotalTss > 0
          ? [...calTssArr]
          : [defaultDaily, 0, defaultDaily, defaultDaily, 0, Math.round(defaultDaily * 1.4), Math.round(defaultDaily * 0.9)];
      }

      const renderEwmaBody = () => {
        const sim = simulateEwma7d(startCtl, startAtl, appState.labSimTss);
        const totalTss = appState.labSimTss.reduce((s, v) => s + v, 0);
        const endRow = sim[sim.length - 1];
        const minTsb = Math.min(...sim.map((r) => r.tsb));
        const target7 = getGlidePathTarget(formatDateYMD(new Date(Date.now() + 7 * 86400000))).ctl;
        const tsbWarn = minTsb < -20;

        ewmaEl.innerHTML = `
          <div class="card-header">
            <h3>2. Banister EWMA Sandbox (τ₁=42, τ₂=7)</h3>
            <span class="badge">${totalTss} TSS</span>
          </div>
          <div style="font-family:monospace;font-size:0.72rem;color:#94a3b8;margin-bottom:8px;">
            CTLₜ = CTLₜ₋₁ + (TSS−CTLₜ₋₁)/42 &nbsp;|&nbsp; ATLₜ = ATLₜ₋₁ + (TSS−ATLₜ₋₁)/7
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">
            <button type="button" class="btn btn-secondary btn-sm" data-sim-preset="calendar">Calendar (${calTotalTss})</button>
            <button type="button" class="btn btn-secondary btn-sm" data-sim-preset="glide">Glide (${tel.forecast?.tssNeededNext7d ?? '--'})</button>
            <button type="button" class="btn btn-secondary btn-sm" data-sim-preset="rest">2d Rest</button>
            <button type="button" class="btn btn-secondary btn-sm" data-sim-preset="overload">Big Week</button>
            <button type="button" class="btn btn-secondary btn-sm" data-sim-preset="taper">Taper</button>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px;font-size:0.78rem;">
            <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
              <div style="color:#94a3b8;font-size:0.7rem;">Day+7 CTL</div>
              <div style="font-weight:700;color:#38bdf8;">${endRow.ctl} <span style="font-weight:400;color:#94a3b8;">/ ${target7}</span></div>
            </div>
            <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
              <div style="color:#94a3b8;font-size:0.7rem;">Min TSB</div>
              <div style="font-weight:700;color:${tsbWarn ? '#f87171' : '#22c55e'};">${minTsb}${tsbWarn ? ' ⚠' : ''}</div>
            </div>
            <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
              <div style="color:#94a3b8;font-size:0.7rem;">Rest 1d / 2d TSB</div>
              <div style="font-weight:700;color:#e2e8f0;">${tel.forecast?.tsbIfRest1d ?? '--'} / ${tel.forecast?.tsbIfRest2d ?? '--'}</div>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${sim.map((r, i) => `
              <div style="display:grid;grid-template-columns:36px 1fr 44px 86px;align-items:center;gap:6px;font-size:0.75rem;font-variant-numeric:tabular-nums;">
                <span style="color:#cbd5e1;font-weight:600;">${r.label}</span>
                <input type="range" min="0" max="200" step="5" value="${r.tss}" data-sim-day="${i}" style="width:100%;accent-color:#38bdf8;" />
                <span style="text-align:right;color:#e2e8f0;">${r.tss}</span>
                <span style="text-align:right;color:${r.tsb < -20 ? '#f87171' : '#94a3b8'};">C:${r.ctl} F:${r.tsb}</span>
              </div>
            `).join('')}
          </div>
        `;

        ewmaEl.querySelectorAll('input[data-sim-day]').forEach((inp) => {
          inp.addEventListener('input', (e) => {
            appState.labSimCustom = true;
            appState.labSimTss[Number(e.target.dataset.simDay)] = Number(e.target.value);
            renderEwmaBody();
          });
        });

        ewmaEl.querySelectorAll('button[data-sim-preset]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const p = btn.dataset.simPreset;
            const need = tel.forecast?.tssNeededNext7d || 240;
            const d = Math.max(20, Math.round(need / 5 / 5) * 5);
            if (p === 'calendar') {
              appState.labSimTss = [...calTssArr];
              appState.labSimCustom = false;
            } else {
              appState.labSimCustom = true;
              if (p === 'glide') appState.labSimTss = [d, 0, d, d, 0, Math.min(200, Math.round(d * 1.4 / 5) * 5), Math.round(d * 0.6 / 5) * 5];
              else if (p === 'rest') appState.labSimTss = [0, 0, d, d, 0, Math.min(200, d + 20), d];
              else if (p === 'overload') appState.labSimTss = [60, 45, 75, 0, 65, 130, 90];
              else if (p === 'taper') appState.labSimTss = [45, 0, 40, 30, 0, 50, 25];
            }
            renderEwmaBody();
          });
        });
      };
      renderEwmaBody();
    } catch (err) {
      showCardError(ewmaEl, err);
    }

    // 3. OLS Weight Regression & Aerobic Kinematics
    try {
      const ols = computeWeightOlsStats(tel.date);
      const split = tel.load7d?.intensitySplit;
      const efTrend = tel.trends?.efTrend14dPct;
      const reqRate = tel.trends?.requiredWeightRateKgWk;

      kinEl.innerHTML = `
        <div class="card-header">
          <h3>3. OLS Weight Fit & Aerobic Kinematics</h3>
          <span class="badge">${ols.n} pts</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px;font-size:0.78rem;margin-bottom:10px;">
          <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
            <div style="color:#94a3b8;font-size:0.7rem;">OLS Slope β₁ (Req)</div>
            <div style="font-weight:700;color:#e2e8f0;">${ols.slopeKgWk !== null ? `${ols.slopeKgWk} kg/wk` : 'Need ≥7d'} <span style="font-weight:400;color:#94a3b8;">(${reqRate ?? '--'})</span></div>
          </div>
          <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
            <div style="color:#94a3b8;font-size:0.7rem;">Fit R² / Jul 4 Proj.</div>
            <div style="font-weight:700;color:#e2e8f0;">R²=${ols.r2 ?? '--'} • ${ols.projTaperKg !== null ? `${ols.projTaperKg} kg` : '--'}</div>
          </div>
          <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
            <div style="color:#94a3b8;font-size:0.7rem;">14d EF Trend (NP/HR)</div>
            <div style="font-weight:700;color:${efTrend > 0 ? '#22c55e' : (efTrend < 0 ? '#f87171' : '#e2e8f0')};">${efTrend !== null ? `${efTrend > 0 ? '+' : ''}${efTrend}%` : '--'}</div>
          </div>
          <div style="background:rgba(15,23,42,0.55);padding:8px;border-radius:8px;">
            <div style="color:#94a3b8;font-size:0.7rem;">28d Z2 Decoupling / D+</div>
            <div style="font-weight:700;color:#e2e8f0;">${tel.load28d?.avgDecouplingPct ?? '--'}% • ${tel.load28d?.elevM ?? 0}m</div>
          </div>
        </div>
        <div style="font-size:0.74rem;color:#94a3b8;margin-bottom:4px;">
          7d Polarized Split (${split ? `${split.source.toUpperCase()}: ${split.pctEasy}% Easy / ${split.pctMod}% Mod / ${split.pctHard}% Hard` : 'No zone data'})
        </div>
        ${split ? `
          <div style="display:flex;height:10px;border-radius:6px;overflow:hidden;background:#1e293b;">
            <div style="width:${split.pctEasy}%;background:#22c55e;"></div>
            <div style="width:${split.pctMod}%;background:#f59e0b;"></div>
            <div style="width:${split.pctHard}%;background:#ef4444;"></div>
          </div>
        ` : ''}
      `;
    } catch (err) {
      showCardError(kinEl, err);
    }

    // 4. Live Power Zones & Deterministic Gate Scorecard
    try {
      const z = tel.zones || {};
      const pz = z.powerZones || {};
      const sc = tel.gateScorecard || {};
      const badgeBool = (v) => v === true
        ? '<span style="color:#22c55e;font-weight:700;">PASS</span>'
        : (v === false ? '<span style="color:#f87171;font-weight:700;">GAP</span>' : '<span style="color:#94a3b8;">N/A</span>');

      zgEl.innerHTML = `
        <div class="card-header">
          <h3>4. Zones & Gate Scorecard</h3>
          <span class="badge">${z.wPerKg ?? '--'} / ${z.raceTargetWPerKg ?? 3.17} W/kg</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;font-size:0.74rem;margin-bottom:10px;">
          <div style="background:rgba(15,23,42,0.55);padding:6px;border-radius:6px;"><strong>Z2:</strong> ${escapeHtml(pz.z2 || '--')}</div>
          <div style="background:rgba(15,23,42,0.55);padding:6px;border-radius:6px;"><strong>Z3:</strong> ${escapeHtml(pz.z3 || '--')}</div>
          <div style="background:rgba(15,23,42,0.55);padding:6px;border-radius:6px;"><strong>SS:</strong> ${escapeHtml(pz.ss || '--')}</div>
          <div style="background:rgba(15,23,42,0.55);padding:6px;border-radius:6px;"><strong>Z4:</strong> ${escapeHtml(pz.z4 || '--')}</div>
          <div style="background:rgba(15,23,42,0.55);padding:6px;border-radius:6px;"><strong>Z2 HR Cap:</strong> ≤${z.hrZones?.z2Cap ?? 142}</div>
          <div style="background:rgba(15,23,42,0.55);padding:6px;border-radius:6px;"><strong>Streak:</strong> ${tel.load7d?.consecutiveActiveDays ?? 0}d</div>
        </div>
        <div style="font-size:0.76rem;border-top:1px solid rgba(148,163,184,0.18);padding-top:8px;display:grid;grid-template-columns:repeat(2,1fr);gap:6px;">
          <div>Next Gate (${escapeHtml(sc.nextGateDate || '--')}):</div>
          <div style="text-align:right;color:#94a3b8;">FTP: ${curFtp}W (${escapeHtml(z.ftpSource || 'est')})</div>
          <div>CTL vs Glide: ${badgeBool(sc.ctlPass)}</div>
          <div>Weight vs Glide: ${badgeBool(sc.weightPass)}</div>
          <div>Z2 Decoupling (<5%): ${badgeBool(sc.decouplingPass)}</div>
          <div>Longest Ride Gate: ${badgeBool(sc.longestRidePass)}</div>
          <div>Repeat Long (28d): ${badgeBool(sc.longRideRepeatPass)} <span style="color:#94a3b8;">(${tel.load28d?.ridesOver4h ?? 0}×4h / ${tel.load28d?.ridesOver5h ?? 0}×5h)</span></div>
        </div>
      `;
    } catch (err) {
      showCardError(zgEl, err);
    }

    // 5. Raw LLM Telemetry Payload Inspector
    try {
      const jsonStr = JSON.stringify(tel, null, 2);
      const estTokens = Math.ceil(jsonStr.length / 4);
      payEl.innerHTML = `
        <details>
          <summary style="cursor:pointer;font-weight:700;font-size:0.85rem;color:#cbd5e1;">
            5. Live Coach Telemetry JSON (~${estTokens} tokens)
          </summary>
          <pre style="margin-top:8px;padding:10px;background:#020617;border-radius:8px;overflow-x:auto;font-size:0.7rem;color:#94a3b8;line-height:1.35;">${escapeHtml(jsonStr)}</pre>
        </details>
      `;
    } catch (err) {
      showCardError(payEl, err);
    }
  }

  // ---------- Navigation ----------
  function switchTab(tabId) {
    $$('.nav-tab').forEach((btn) => {
      const isActive = btn.dataset.tab === tabId;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-current', isActive ? 'page' : 'false');
    });
    $$('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabId}`);
    });
    if (tabId === 'trends') {
      renderTrends();
    } else if (tabId === 'lab') {
      renderLab();
    } else if (tabId === 'coach') {
      const msgs = $('#chat-messages');
      msgs.scrollTop = msgs.scrollHeight;
    }
  }

  function renderAll() {
    renderToday();
    renderChat();
    renderTrends();
    renderLab();
    updateSyncPill();
  }

  // ---------- Event Bindings ----------
  function initEvents() {
    $$('.nav-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    $('#sync-btn').addEventListener('click', () => syncAll({ silent: false }));
    $('#settings-btn').addEventListener('click', openSettingsModal);
    $('#setup-open-btn').addEventListener('click', openSettingsModal);
    $('#settings-close-btn').addEventListener('click', closeSettingsModal);
    $('#settings-cancel-btn').addEventListener('click', closeSettingsModal);

    $('#settings-modal').addEventListener('click', (e) => {
      if (e.target.id === 'settings-modal') closeSettingsModal();
    });

    $('#settings-form').addEventListener('submit', (e) => {
      e.preventDefault();
      saveSettings({
        intervalsAthleteId: $('#setting-intervals-id').value,
        intervalsApiKey: $('#setting-intervals-key').value,
        geminiApiKey: $('#setting-gemini-key').value,
        geminiModel: $('#setting-gemini-model').value,
        gasUrl: $('#setting-gas-url').value,
        gasToken: $('#setting-gas-token').value
      });
      closeSettingsModal();
      showToast('Settings saved locally', 'success');
      if (hasIntervalsCreds() || hasGasCreds()) {
        syncAll({ silent: false });
      }
    });

    // Energy 1-5 selector
    $$('.energy-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        appState.selectedEnergy = Number(btn.dataset.value);
        $$('.energy-btn').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      });
    });

    $('#checkin-form').addEventListener('submit', handleCheckInSubmit);

    // Chat
    $('#chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      sendChatMessage();
    });

    const chatInput = $('#chat-input');
    chatInput.addEventListener('input', () => {
      chatInput.style.height = 'auto';
      chatInput.style.height = `${Math.min(chatInput.scrollHeight, 110)}px`;
    });
    chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendChatMessage();
      }
    });

    $('#clear-chat-btn').addEventListener('click', clearChat);

    $('#weekly-review-btn').addEventListener('click', () => {
      sendChatMessage(buildReviewPrompt('weekly'), { allowDuringLock: true });
    });

    $('#gate-check-btn').addEventListener('click', () => {
      sendChatMessage(buildReviewPrompt('gate'), { allowDuringLock: true });
    });

    // Calculator sliders
    [
      '#slider-rider-weight',
      '#slider-bike-weight',
      '#slider-ftp',
      '#slider-intensity',
      '#slider-fade',
      '#slider-allowance'
    ].forEach((sel) => {
      $(sel).addEventListener('input', updateCalculator);
    });

    $('#toggle-edit-allowance').addEventListener('change', (e) => {
      $('#allowance-editor').classList.toggle('hidden', !e.target.checked);
    });

    $('#calc-reset-btn').addEventListener('click', resetCalculator);
  }

  // ---------- Boot ----------
  document.addEventListener('DOMContentLoaded', () => {
    updateCountdown();
    loadSettings();
    loadCache();
    initEvents();
    updateCalculator();
    renderAll();

    // Optional auto-sync on load if credentials exist
    if (hasIntervalsCreds() || hasGasCreds()) {
      syncAll({ silent: true });
    }
  });
})();
