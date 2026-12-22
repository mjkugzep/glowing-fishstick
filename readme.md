# Étape Coach 2027

A zero-build, mobile-first Progressive Web App (PWA) for endurance cycling coaching, built to guide an athlete to a **sub-10-hour finish at L'Étape du Tour on July 11, 2027** (Cluses → Les Saisies, ~4,850 m D+, 10h30 cut-off).

Live app (GitHub Pages): **https://mjkugzep.github.io/glowing-fishstick/**

---

## Architecture & File Structure

Zero build tools, zero bundlers, zero frameworks—pure HTML5, CSS3, and Vanilla ES6 JavaScript plus a standalone Google Apps Script backend:

```text
.
├── index.html      # Mobile-first app shell, 5-tab bottom nav, Settings modal, Chart.js 4.4.4 CDN
├── styles.css      # Dark-mode mobile UI (max-width 480px, env(safe-area-inset-bottom), 44px tap targets)
├── app.js          # State management, Intervals.icu sync, GAS bridge, Gemini coach, Chart.js, Math Lab
├── manifest.json   # Standalone PWA manifest (#0f172a dark theme, inline SVG icons)
├── gas/
│   └── Code.gs     # Google Apps Script Web App (Drive JSON state + primary Google Calendar read/write)
└── readme.md       # System documentation
```

---

## System Integrations

### 1. Intervals.icu (Direct Client-Side Sync)
- **Auth:** HTTP Basic (`API_KEY:<intervalsApiKey>`) configured in Settings.
- **Endpoints fetched in parallel on Sync (42-day window):**
  - `GET /api/v1/athlete/{id}/wellness?oldest=...&newest=...` — RHR, HRV, sleep hours/score, CTL, ATL, TSB, weight.
  - `GET /api/v1/athlete/{id}/activities?oldest=...&newest=...` — duration, distance, avg/NP watts, HR, decoupling %, TSS, elevation gain, IF, VI, EF, cadence, kJ, RPE, feel, notes, and HR/power zone times.
  - `GET /api/v1/athlete/{id}` — live `currentFtp`, `eFtp`, and `lthr` from Ride sport settings.
- **Weight Write-Back:** Entering a weight in the **Morning Check-In** form automatically pushes it to Intervals.icu (`PUT /api/v1/athlete/{id}/wellness/{YYYY-MM-DD}`).

### 2. Google Apps Script Backend (`gas/Code.gs`)
Provides private JSON persistence in Google Drive (`etape_coach_state.json`) and read/write access to the user's primary Google Calendar.

- **CORS Rule:** Every `fetch(gasUrl, ...)` uses `method: 'POST'`, `redirect: 'follow'`, and `headers: { 'Content-Type': 'text/plain;charset=utf-8' }` to avoid `OPTIONS` preflight failures on Google Apps Script.
- **Supported Actions:**
  - `loadState` — Reads/creates `etape_coach_state.json` in Google Drive.
  - `saveState` — Saves `{ notes, chatHistory, strategy, lastUpdated }` to Drive.
  - `getCalendar` — Fetches events from the default Google Calendar for the next `days` (8 days on Sync).
  - `upsertEvent` — Creates or updates a Google Calendar event by `id`.

### 3. Google Gemini API (Direct Coach Chat)
- **Endpoint:** `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={apiKey}`
- **Selectable Models (`#setting-gemini-model`):**
  - `gemini-4-neon` (Default — Best Coach)
  - `gemini-4-hydrogen` (Fast & Balanced)
  - `gemini-helium` (New Dec 2026)
  - `gemini-3.8-flash` (Budget / Fast)
- **Generation Config:** `temperature: 0.65`, `maxOutputTokens: 8192`. Thought parts (`p.thought`) are filtered out before displaying replies.

---

## 5-Tab Mobile UI

### Tab 1: Today
- **Mandatory Monday Lockout Banner:** Appears when a Monday weigh-in or Weekly/4-Week Gate review is due.
- **Readiness Verdict Banner (Green / Amber / Red):** Computed against the 7-day rolling baseline:
  - **RED:** RHR ≥ baseline + 5 bpm, OR HRV ≤ baseline × 0.78, OR sleep < 5.5h.
  - **AMBER:** RHR ≥ baseline + 3 bpm, OR HRV ≤ baseline × 0.88, OR TSB < -20, OR sleep < 6.5h.
  - **GREEN:** Otherwise.
  - Displays 4 metric pills: **RHR**, **HRV**, **Sleep**, and **TSB**.
- **Today's Workout & Tomorrow Cards:** Displays today's and tomorrow's events from the primary Google Calendar (local `YYYY-MM-DD`).
- **Morning Check-In:** Logs weight (kg), Legs/Energy (1–5), and notes to Google Drive (`state.notes`) and syncs weight to Intervals.icu.
- **Recent Activities:** Shows the last 5 activities with sport icon, duration, Avg/NP watts, HR/decoupling %, and TSS.

### Tab 2: Coach (AI Cycling Coach)
- Full-height mobile chat with sticky input bar, quick-prompt starters, **Weekly** and **Gate** manual trigger buttons, and **Clear Chat**.
- **Chat Persistence:** Stores the last 30 messages in `driveState.chatHistory` (synced to Drive; sends the last 8 messages as active turn context).
- **Structured Action Cards:** Automatically parses fenced JSON blocks from Gemini replies and renders interactive action buttons:
  - `calendar_action` — Single event object or JSON array of multiple events; renders per-session **Apply to Google Calendar** cards (with `~N TSS` badges) plus an **Apply All N Sessions to Calendar** button.
  - `weekly_review` — Judgment-only JSON (`status`, `summary`, `nextFocus`); clicking **Save Weekly Review & Unlock** merges a deterministic telemetry snapshot and persists to `strategy.weeklyReviews`.
  - `gate_review` — Judgment-only JSON (`status`, `verdict`); clicking **Save Gate Review & Unlock** merges telemetry + `gateScorecard` and persists to `strategy.gateReviews`.
  - `memory_update` — Adds/removes durable athlete facts in `strategy.coachMemory`.

### Tab 3: Trends
- **Summary Strip:** 7-Day TSS, Current CTL, and 7-Day CTL Ramp Rate.
- **Chart 1 — Fitness & Form (42d):** Chart.js dual-axis chart showing **CTL** (blue), **Target CTL** (purple dashed glide path), **ATL** (orange), and **TSB** (bar).
- **Chart 2 — Autonomic Recovery (42d):** Chart.js dual-axis chart showing **RHR** (red) and **HRV** (green).

### Tab 4: L'Étape (2027 Pacing Calculator)
- Interactive sliders: **Rider Weight** (80–100 kg), **Bike + Kit** (8–14 kg), **FTP** (200–320 W), **Climbing Intensity** (70–88% FTP), **Late-Race Fade** (0–15%), and an optional toggleable **Descent + Valley + Feed Stops** allowance (default `2.75 h`).
- **Physics Model (`estimateEtapeHours`):**
  - `P_climb = FTP × (intensity / 100) × (1 - fade / 200)`
  - `VAM = (P_climb / (riderWeight + bikeWeight)) × 315`
  - `Total Time = (4850 / VAM) + allowance`
- Displays **SUB-10H** (Green, < 10.0h), **BEATS CUT-OFF** (Amber, 10.0–10.5h), or **OUTSIDE CUT-OFF** (Red, > 10.5h).

### Tab 5: Σ Math Lab
Zero-LLM-token deterministic analytics dashboard computed locally in `app.js`:
1. **L'Étape Iso-Time Matrix (4,850 m D+):** Weight × FTP grid (`88–95 kg` × `245–295 W`) color-coded by sub-10h / cut-off, highlighting current vs. target (`89 kg / 285 W`), plus partial derivatives ($\partial T/\partial\text{FTP}$, $\partial T/\partial m$, and marginal rate of substitution in W/kg).
2. **Banister EWMA Sandbox ($\tau_1 = 42$, $\tau_2 = 7$):** Interactive 7-day TSS sliders seeded automatically from upcoming Google Calendar workouts via `estimateEventTss()`, with **Calendar**, **Glide**, **2d Rest**, **Big Week**, and **Taper** presets.
3. **OLS Weight Fit & Aerobic Kinematics:** 28-day Ordinary Least Squares weight slope (kg/wk), $R^2$, July 4 taper projection, 14-day Efficiency Factor (`NP/HR`) trend, 28-day Z2 decoupling, and 7-day polarized intensity split bar.
4. **Zones & Gate Scorecard:** Live power zones (`Z2–Z4`, `SS`), Z2 HR cap, active streak, and deterministic Pass/Gap checks against the next 4-week gate.
5. **Live Coach Telemetry JSON Inspector:** Collapsible raw JSON view of `computeTelemetrySummary()` with approximate token count.

---

## Strategic Coaching Memory & Monday Cadence

`appState.driveState.strategy` maintains 4 layers of long-term memory:
1. **`glidePath`:** 8 phase milestones from `2026-12-19` (`94.5 kg`, `CTL 10`, `250 W`) to `2027-07-05` (`89.0 kg`, `CTL 71`, `282 W`), with 7 Monday 4-Week Gate checkpoints.
2. **`weeklyReviews`:** Rolling last 12 weekly execution audits.
3. **`gateReviews`:** Quantitative 4-week block audits.
4. **`coachMemory`:** Durable athlete constraints (e.g., Z2 HR cap `142 bpm`, planned Meribel-Mottaret ski week `Mar 27 – Apr 3, 2027`).

### Mandatory Monday Lockout & Auto-Scheduling
- Starting `2026-12-21` through `2027-07-05`, on Sync, `ensureNextMondayReviewInCalendar()` automatically schedules a `07:30–07:45` event on the primary Google Calendar for the upcoming Monday (either a **Weekly Review** or **4-Week Gate**).
- If a Monday review is due and either:
  - no weight has been logged/synced within the last 7 days, **or**
  - the Monday Weekly/Gate review has not been saved,
  free-form chat in the Coach tab is locked until the weigh-in is logged and the review card is saved.

---

## Deterministic Telemetry Engine

All cycling math is computed in JavaScript inside `computeTelemetrySummary()` so the LLM never performs mental arithmetic:
- **EWMA Forecast (`computeEwmaForecast`):** Exact TSS needed for the rest of the week and next 7 days to hit `glidePath`, plus projected TSB after 1 or 2 rest days.
- **Decoupling Hygiene:** 28-day average decoupling is filtered strictly to cycling activities ≥ 60 min with `0 <= decoupling <= 30`.
- **Lean Review Schemas:** Gemini emits only qualitative judgment (`status`, `summary`/`verdict`, `nextFocus`), and `app.js` merges the exact telemetry snapshot when saving.

---

## Setup & Deployment

### 1. Deploy the Google Apps Script Backend
1. Open [script.google.com](https://script.google.com) and create a **New project**.
2. Paste the contents of [`gas/Code.gs`](gas/Code.gs) into the editor and save.
3. Open **Project Settings** → **Script Properties** and add `API_TOKEN` with a strong secret token.
4. Click **Deploy** → **New deployment** → **Web app**:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
5. Authorize Google Drive and Google Calendar access, then copy the Web App `/exec` URL.

### 2. Host the Frontend
Serve the repository root directly on **GitHub Pages** (or any static HTTPS host). No build step is required.

### 3. Configure Credentials in the App
Open the app, tap the top-right **gear icon**, and enter:
- **Intervals.icu Athlete ID** (e.g., `i12345`) & **API Key**
- **Gemini API Key** & **Gemini Model**
- **Google Apps Script Web App URL** & **GAS Shared Secret Token**

Tap **Save Settings** to persist to `localStorage` and trigger an initial Sync.

---

## Local Storage & Privacy

All credentials and offline caches stay in the user's browser under two `localStorage` keys:
- `etape_coach_settings` — API keys, Athlete ID, Gemini model, GAS URL, and GAS token.
- `etape_coach_cache` — Last synced wellness, activities, athlete profile, calendar events, and Drive state for instant offline startup.

No secrets are committed to the repository.
