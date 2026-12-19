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

  const appState = {
    settings: { ...DEFAULT_SETTINGS },
    wellness: [],
    activities: [],
    calendarEvents: [],
    driveState: { notes: [], chatHistory: [], lastUpdated: null },
    lastSync: null,
    selectedEnergy: 3,
    charts: { fitness: null, recovery: null },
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
      appState.calendarEvents = Array.isArray(cache.calendarEvents) ? cache.calendarEvents : [];
      appState.driveState = {
        notes: Array.isArray(cache.driveState?.notes) ? cache.driveState.notes : [],
        chatHistory: Array.isArray(cache.driveState?.chatHistory) ? cache.driveState.chatHistory : [],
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
        tss: toNum(a.icu_training_load) ?? toNum(a.training_load)
      }))
      .sort((a, b) => b.start_date_local.localeCompare(a.start_date_local));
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
    }

    if (hasGasCreds()) {
      tasks.push(callGas('getCalendar', { days: 7 }));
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
          } else if (label === 'calendar') {
            appState.calendarEvents = Array.isArray(res.value.events) ? res.value.events : [];
          } else if (label === 'state') {
            const st = res.value.state || {};
            appState.driveState = {
              notes: Array.isArray(st.notes) ? st.notes : [],
              chatHistory: Array.isArray(st.chatHistory) ? st.chatHistory.slice(-MAX_CHAT_HISTORY) : [],
              lastUpdated: st.lastUpdated || null
            };
          }
        } else {
          errors.push(`${label}: ${res.reason?.message || res.reason}`);
        }
      });

      appState.lastSync = new Date().toISOString();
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

  // ---------- Morning Check-In ----------
  async function handleCheckInSubmit(e) {
    e.preventDefault();
    const weightVal = $('#checkin-weight').value.trim();
    const notesVal = $('#checkin-notes').value.trim();
    const entry = {
      id: `note_${Date.now()}`,
      date: new Date().toISOString(),
      weight: weightVal ? Number(weightVal) : null,
      energy: appState.selectedEnergy,
      notes: notesVal
    };

    const btn = $('#save-note-btn');
    btn.disabled = true;
    btn.textContent = 'Saving...';

    appState.driveState.notes = [...(appState.driveState.notes || []), entry].slice(-60);
    saveCache();
    renderToday();

    try {
      if (hasGasCreds()) {
        await callGas('saveState', { state: appState.driveState });
        showToast('Morning check-in saved to Google Drive', 'success');
      } else {
        showToast('Saved locally (configure GAS to sync to Drive)', 'info');
      }
      $('#checkin-notes').value = '';
    } catch (err) {
      showToast(`Drive save failed: ${err.message}`, 'error', 4500);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save Note';
    }
  }

  // ---------- Tab 2: Coach (Gemini Chat) ----------
  function buildSystemInstruction() {
    const latest7Wellness = appState.wellness.slice(-7);
    const latest10Activities = appState.activities.slice(0, 10);
    const upcoming7Calendar = appState.calendarEvents.slice(0, 20);
    const latest3Notes = (appState.driveState.notes || []).slice(-3);

    const contextPayload = {
      today: formatDateYMD(new Date()),
      wellness_7d: latest7Wellness,
      activities_last_10: latest10Activities,
      calendar_next_7d: upcoming7Calendar,
      morning_notes_last_3: latest3Notes
    };

    return [
      `You are an expert endurance cycling coach guiding this athlete to a sub-10-hour finish at L'Étape du Tour on July 11, 2027 (Cluses -> Les Saisies, 4,850 m D+, 10h30 cut-off).`,
      `ATHLETE PROFILE: 47yo male, 195 cm, targeting sub-10h at July 11, 2027 L'Étape du Tour. Targets: 89 kg weight, 275–290 W FTP (~3.1–3.2 W/kg), 70–80 CTL by June 2027. Uses 3:1 mesocycle (+3–5 CTL/week), 2020 Giant Defy (34x34), 4iiii power meter, Concept2 erg.`,
      `MEDICAL CONTEXT: HNF1A MODY on sitagliptin & dapagliflozin. Prioritize steady carbohydrates (30–40 g/hr on rides >60m) + hydration/electrolytes (750–1,000 ml/hr); avoid fasted rides; recommend a normal carb meal post-ride.`,
      `COMMUNICATION STYLE: Concise, practical, encouraging, mobile-friendly. Cite actual numbers from the live context below when available.`,
      `CALENDAR ACTION FORMAT: If you recommend creating or updating a Google Calendar workout, append a fenced JSON code block labeled calendar_action with exact keys: { "id": "optional existing event id", "title": "...", "start": "ISO-8601 timestamp", "end": "ISO-8601 timestamp", "description": "..." }. Only include one calendar_action block per recommendation.`,
      `LIVE ATHLETE CONTEXT (JSON): ${JSON.stringify(contextPayload)}`
    ].join('\n\n');
  }

  function extractCalendarAction(text) {
    const regex = /```calendar_action\s*([\s\S]*?)```/i;
    const match = text.match(regex);
    if (!match) return { cleanText: text, action: null };
    try {
      const parsed = JSON.parse(match[1].trim());
      if (parsed && parsed.title && parsed.start && parsed.end) {
        return {
          cleanText: text.replace(regex, '').trim(),
          action: parsed
        };
      }
    } catch (err) {
      console.warn('Invalid calendar_action JSON:', err);
    }
    return { cleanText: text, action: null };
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
      let calAction = null;
      if (msg.role !== 'user') {
        const extracted = extractCalendarAction(displayText);
        displayText = extracted.cleanText;
        calAction = extracted.action;
      }

      bubble.innerHTML = formatChatText(displayText);
      wrap.appendChild(bubble);

      if (calAction) {
        const actionCard = document.createElement('div');
        actionCard.className = 'calendar-action-card';
        const startLabel = formatShortDate(calAction.start) + ' ' + formatTimeHHMM(new Date(calAction.start));
        const endLabel = formatTimeHHMM(new Date(calAction.end));
        actionCard.innerHTML = `
          <div class="calendar-action-title">📅 ${escapeHtml(calAction.title)}</div>
          <div class="calendar-action-meta">${escapeHtml(startLabel)} – ${escapeHtml(endLabel)}</div>
        `;

        if (msg.calendarApplied) {
          const badge = document.createElement('div');
          badge.className = 'applied-badge';
          badge.textContent = '✓ Added to Google Calendar';
          actionCard.appendChild(badge);
        } else {
          const applyBtn = document.createElement('button');
          applyBtn.type = 'button';
          applyBtn.className = 'btn btn-primary btn-sm';
          applyBtn.textContent = 'Apply to Google Calendar';
          applyBtn.addEventListener('click', async () => {
            if (!hasGasCreds()) {
              showToast('Configure GAS URL & token in Settings first.', 'error');
              return;
            }
            applyBtn.disabled = true;
            applyBtn.textContent = 'Applying...';
            try {
              const res = await callGas('upsertEvent', { event: calAction });
              appState.driveState.chatHistory[index].calendarApplied = true;
              if (res.id) {
                appState.driveState.chatHistory[index].appliedEventId = res.id;
              }
              saveCache();
              renderChat();
              showToast('Workout applied to Google Calendar', 'success');
              if (hasGasCreds()) {
                callGas('getCalendar', { days: 7 })
                  .then((cal) => {
                    appState.calendarEvents = Array.isArray(cal.events) ? cal.events : [];
                    saveCache();
                    renderToday();
                  })
                  .catch(() => {});
                callGas('saveState', { state: appState.driveState }).catch(() => {});
              }
            } catch (err) {
              applyBtn.disabled = false;
              applyBtn.textContent = 'Apply to Google Calendar';
              showToast(`Calendar error: ${err.message}`, 'error', 4500);
            }
          });
          actionCard.appendChild(applyBtn);
        }

        wrap.appendChild(actionCard);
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

  async function sendChatMessage() {
    if (appState.isSendingChat) return;
    const input = $('#chat-input');
    const text = input.value.trim();
    if (!text) return;

    if (!hasGeminiCreds()) {
      showToast('Add your Gemini API key in Settings first.', 'error');
      openSettingsModal();
      return;
    }

    input.value = '';
    input.style.height = 'auto';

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

      const contents = appState.driveState.chatHistory.slice(-16).map((m) => ({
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
    const totalTime = climbTime + allowance;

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
    } else if (tabId === 'coach') {
      const msgs = $('#chat-messages');
      msgs.scrollTop = msgs.scrollHeight;
    }
  }

  function renderAll() {
    renderToday();
    renderChat();
    renderTrends();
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
