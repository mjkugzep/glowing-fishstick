const STATE_FILENAME = 'etape_coach_state.json';

function getSecretToken() {
  return PropertiesService.getScriptProperties().getProperty('API_TOKEN') || 'CHANGE_ME_IN_SCRIPT_PROPERTIES';
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateStateFile() {
  const files = DriveApp.getFilesByName(STATE_FILENAME);
  if (files.hasNext()) return files.next();
  const initial = { notes: [], chatHistory: [], lastUpdated: new Date().toISOString() };
  return DriveApp.createFile(STATE_FILENAME, JSON.stringify(initial), MimeType.PLAIN_TEXT);
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (!body.token || body.token !== getSecretToken()) {
      return jsonResponse({ ok: false, error: 'Unauthorized' });
    }

    const action = body.action;

    if (action === 'loadState') {
      const file = getOrCreateStateFile();
      const data = JSON.parse(file.getBlob().getDataAsString() || '{}');
      return jsonResponse({ ok: true, state: data });
    }

    if (action === 'saveState') {
      const file = getOrCreateStateFile();
      const nextState = body.state || {};
      nextState.lastUpdated = new Date().toISOString();
      file.setContent(JSON.stringify(nextState));
      return jsonResponse({ ok: true, lastUpdated: nextState.lastUpdated });
    }

    if (action === 'getCalendar') {
      const days = Number(body.days || 7);
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
      const end = new Date(start.getTime() + days * 86400000);
      const events = CalendarApp.getDefaultCalendar().getEvents(start, end).map(ev => ({
        id: ev.getId(),
        title: ev.getTitle(),
        start: ev.getStartTime().toISOString(),
        end: ev.getEndTime().toISOString(),
        description: ev.getDescription() || ''
      }));
      return jsonResponse({ ok: true, events });
    }

    if (action === 'upsertEvent') {
      const cal = CalendarApp.getDefaultCalendar();
      const { id, title, start, end, description } = body.event;
      const startDate = new Date(start);
      const endDate = new Date(end);
      let ev;
      if (id) {
        ev = cal.getEventById(id);
        if (ev) {
          ev.setTitle(title);
          ev.setTime(startDate, endDate);
          ev.setDescription(description || '');
        }
      }
      if (!ev) {
        ev = cal.createEvent(title, startDate, endDate, { description: description || '' });
      }
      return jsonResponse({ ok: true, id: ev.getId() });
    }

    return jsonResponse({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}
