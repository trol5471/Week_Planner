import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto';
import { mkdirSync, existsSync, readFileSync, statSync } from 'node:fs';
import { join, normalize, extname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { rankCandidates } from './providers/index.mjs';

const port = Number(process.env.PORT || 3001);
const appPassword = process.env.APP_PASSWORD || '';
const sessionSecret = process.env.SESSION_SECRET || '';
const dataDir = resolve(process.env.APP_DATA_DIR || '.data');
const encryptionKey = process.env.TOKEN_ENCRYPTION_KEY ? Buffer.from(process.env.TOKEN_ENCRYPTION_KEY, 'base64') : null;
mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(join(dataDir, 'exchange-quest.sqlite'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));

const nowIso = () => new Date().toISOString();
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const sign = (id) => createHmac('sha256', sessionSecret).update(id).digest('base64url');
const authAvailable = Boolean(appPassword && sessionSecret.length >= 32);
const aiProvider = process.env.AI_PROVIDER || 'anthropic';
const aiConfigured = aiProvider === 'openai'
  ? Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_MODEL)
  : aiProvider === 'anthropic' && Boolean(process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_MODEL);
const googleConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REDIRECT_URI && encryptionKey?.length === 32);
const secureCookies = (request) => request.headers['x-forwarded-proto'] === 'https' || Boolean(request.socket.encrypted);

function json(response, status, value, headers = {}) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
    ...headers,
  });
  response.end(body);
}

function redirect(response, target, status = 302) {
  response.writeHead(status, { location: target, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  response.end();
}

function cookie(request, name) {
  const pair = (request.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return pair ? decodeURIComponent(pair.slice(name.length + 1)) : '';
}

function validSessionCookie(value) {
  const [id, supplied] = value.split('.');
  if (!id || !supplied || !sessionSecret) return null;
  const expected = sign(id);
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  return id;
}

function sessionHashFor(request) {
  const id = validSessionCookie(cookie(request, 'eq_session'));
  if (!id) return null;
  const hash = sha256(id);
  const row = db.prepare('SELECT expires_at FROM sessions WHERE session_hash = ?').get(hash);
  if (!row || row.expires_at <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE session_hash = ?').run(hash);
    return null;
  }
  return hash;
}

function isSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const host = String(request.headers['x-forwarded-host'] || request.headers.host || '').split(',')[0].trim().split(':')[0];
    return originUrl.hostname === host;
  } catch { return false; }
}

async function bodyJson(request, maxBytes = 1_500_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('Request body is too large.'), { statusCode: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Request body must be valid JSON.'), { statusCode: 400 }); }
}

function encrypt(value) {
  if (!encryptionKey || encryptionKey.length !== 32) throw new Error('Set TOKEN_ENCRYPTION_KEY to a 32-byte base64 value before connecting Google Calendar.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return JSON.stringify({ iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
}

function decrypt(serialized) {
  const packed = JSON.parse(serialized);
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(packed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(packed.tag, 'base64'));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(packed.ciphertext, 'base64')), decipher.final()]).toString('utf8'));
}

function getStoredTokens() {
  const row = db.prepare('SELECT encrypted_json FROM google_tokens WHERE user_id = 1').get();
  return row ? decrypt(row.encrypted_json) : null;
}

function storeTokens(tokens) {
  db.prepare(`INSERT INTO google_tokens(user_id, encrypted_json, updated_at) VALUES(1, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET encrypted_json=excluded.encrypted_json, updated_at=excluded.updated_at`)
    .run(encrypt(tokens), nowIso());
}

function eventRow(activity) {
  if (!activity || typeof activity.id !== 'string' || !activity.id || typeof activity.title !== 'string' || !activity.title.trim()) throw Object.assign(new Error('Activity id and title are required.'), { statusCode: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(activity.date) || !/^\d{2}:\d{2}$/.test(activity.startTime) || !/^\d{2}:\d{2}$/.test(activity.endTime) || activity.endTime <= activity.startTime) throw Object.assign(new Error('Activity date and time are invalid.'), { statusCode: 400 });
  return {
    summary: activity.title.slice(0, 180),
    location: String(activity.location || '').slice(0, 300),
    description: [activity.description, activity.preparation ? `Preparation: ${activity.preparation}` : '', activity.backup ? `Backup: ${activity.backup}` : '', activity.sourceUrl ? `Source: ${activity.sourceUrl}` : ''].filter(Boolean).join('\n\n').slice(0, 8000),
    start: { dateTime: `${activity.date}T${activity.startTime}:00`, timeZone: 'America/Moncton' },
    end: { dateTime: `${activity.date}T${activity.endTime}:00`, timeZone: 'America/Moncton' },
    extendedProperties: { private: { exchangeQuestActivityId: activity.id } },
  };
}

async function googleRequest(path, options = {}) {
  const tokens = getStoredTokens();
  if (!tokens?.refresh_token) throw Object.assign(new Error('Google Calendar is not connected.'), { statusCode: 409 });
  let accessToken = tokens.access_token;
  if (!accessToken || tokens.expires_at < Date.now() + 60_000) {
    const form = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, refresh_token: tokens.refresh_token, grant_type: 'refresh_token' });
    const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form });
    const refreshed = await response.json();
    if (!response.ok) throw Object.assign(new Error(refreshed.error_description || 'Google could not refresh the calendar connection.'), { statusCode: 502 });
    tokens.access_token = refreshed.access_token;
    tokens.expires_at = Date.now() + Number(refreshed.expires_in || 3600) * 1000;
    storeTokens(tokens);
    accessToken = tokens.access_token;
  }
  const response = await fetch(`https://www.googleapis.com/calendar/v3/${path}`, {
    ...options,
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json', ...options.headers },
  });
  const result = response.status === 204 ? null : await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result?.error?.message || `Google Calendar request failed (${response.status}).`), { statusCode: response.status });
  return result;
}

function readState() {
  const profile = db.prepare('SELECT data_json FROM profiles WHERE user_id = 1').get();
  if (!profile) return null;
  const preference = db.prepare('SELECT data_json FROM preferences WHERE user_id = 1').get();
  return {
    profile: JSON.parse(profile.data_json),
    availability: db.prepare('SELECT data_json FROM weekly_availability ORDER BY date').all().map((row) => JSON.parse(row.data_json)),
    activities: db.prepare('SELECT data_json FROM activities ORDER BY date, data_json').all().map((row) => JSON.parse(row.data_json)),
    reflections: db.prepare('SELECT data_json FROM reflections ORDER BY week_start').all().map((row) => JSON.parse(row.data_json)),
    ...(preference ? JSON.parse(preference.data_json) : {}),
  };
}

function startOfWeek(date) {
  const [year, month, day] = date.split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
  const monday = new Date(Date.UTC(year, month - 1, day - ((weekday + 6) % 7), 12));
  return `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`;
}

function writeState(state) {
  if (!state?.profile || !Array.isArray(state.availability) || !Array.isArray(state.activities) || !Array.isArray(state.reflections)) throw Object.assign(new Error('Exchange Quest state is incomplete.'), { statusCode: 400 });
  const stamp = nowIso();
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare(`INSERT INTO profiles(user_id, data_json, updated_at) VALUES(1, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET data_json=excluded.data_json, updated_at=excluded.updated_at`).run(JSON.stringify(state.profile), stamp);
    db.prepare(`INSERT INTO preferences(user_id, data_json, updated_at) VALUES(1, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET data_json=excluded.data_json, updated_at=excluded.updated_at`)
      .run(JSON.stringify({ weeklyBudget: state.weeklyBudget, weeklyEnergy: state.weeklyEnergy, weeklyNotes: state.weeklyNotes, dismissedWelcome: state.dismissedWelcome }), stamp);
    db.prepare('DELETE FROM weekly_availability').run();
    const putDay = db.prepare('INSERT INTO weekly_availability(date, data_json, updated_at) VALUES(?, ?, ?)');
    for (const day of state.availability) putDay.run(day.date, JSON.stringify(day), stamp);
    db.prepare('DELETE FROM activities').run();
    db.prepare('DELETE FROM weekly_plans').run();
    const putActivity = db.prepare('INSERT INTO activities(id, weekly_plan_id, date, completion_status, data_json, updated_at) VALUES(?, ?, ?, ?, ?, ?)');
    const weeks = new Map();
    for (const activity of state.activities) {
      const week = startOfWeek(activity.date);
      weeks.set(week, true);
      putActivity.run(activity.id, week, activity.date, activity.status, JSON.stringify(activity), stamp);
    }
    if (state.availability[0]?.date) weeks.set(startOfWeek(state.availability[0].date), true);
    const putWeek = db.prepare('INSERT INTO weekly_plans(week_start, data_json, updated_at) VALUES(?, ?, ?)');
    for (const week of weeks.keys()) putWeek.run(week, JSON.stringify({ weekStart: week, status: 'active' }), stamp);
    db.prepare('DELETE FROM reflections').run();
    const putReflection = db.prepare('INSERT INTO reflections(week_start, data_json, updated_at) VALUES(?, ?, ?)');
    for (const reflection of state.reflections) putReflection.run(reflection.weekStart, JSON.stringify(reflection), stamp);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function staticFile(response, pathname) {
  const root = resolve('dist');
  if (!existsSync(root)) return false;
  let relative = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
  if (!relative || relative === '.') relative = 'index.html';
  let file = resolve(root, relative);
  if (!file.startsWith(`${root}/`) && file !== join(root, 'index.html')) return false;
  if (!existsSync(file) || !statSync(file).isFile()) file = join(root, 'index.html');
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
  response.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' });
  response.end(readFileSync(file));
  return true;
}

const loginAttempts = new Map();
const server = createServer(async (request, response) => {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  const path = url.pathname;
  try {
    if (request.method === 'GET' && path === '/api/config') {
      return json(response, 200, { authAvailable, aiConfigured, aiProvider: aiConfigured ? aiProvider : null, googleConfigured, storage: 'sqlite' });
    }
    if (request.method === 'GET' && path === '/api/auth/session') {
      const sessionHash = sessionHashFor(request);
      return json(response, 200, { authenticated: Boolean(sessionHash), passwordConfigured: authAvailable });
    }
    if (request.method === 'POST' && path === '/api/auth/login') {
      if (!isSameOrigin(request)) return json(response, 403, { error: 'Request origin was rejected.' });
      if (!authAvailable) return json(response, 503, { error: 'Set APP_PASSWORD and a SESSION_SECRET of at least 32 characters on the server.' });
      const ip = request.socket.remoteAddress || 'unknown';
      const previousAttempt = loginAttempts.get(ip);
      const attempt = previousAttempt && previousAttempt.until > Date.now() ? previousAttempt : { count: 0, until: Date.now() + 15 * 60_000 };
      if (attempt.until > Date.now() && attempt.count >= 8) return json(response, 429, { error: 'Too many login attempts. Wait a little before trying again.' });
      const input = await bodyJson(request, 4096);
      const expected = createHash('sha256').update(appPassword).digest();
      const supplied = createHash('sha256').update(String(input.password || '')).digest();
      if (!timingSafeEqual(expected, supplied)) {
        attempt.count += 1; loginAttempts.set(ip, attempt);
        return json(response, 401, { error: 'That password did not match.' });
      }
      loginAttempts.delete(ip);
      const id = randomBytes(32).toString('base64url');
      const hash = sha256(id);
      db.prepare('INSERT INTO sessions(session_hash, expires_at) VALUES(?, ?)').run(hash, Date.now() + 14 * 24 * 60 * 60_000);
      const cookieValue = `${id}.${sign(id)}`;
      const attributes = [`eq_session=${encodeURIComponent(cookieValue)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=1209600'];
      if (secureCookies(request)) attributes.push('Secure');
      return json(response, 200, { authenticated: true }, { 'set-cookie': attributes.join('; ') });
    }
    if (request.method === 'POST' && path === '/api/auth/logout') {
      if (!isSameOrigin(request)) return json(response, 403, { error: 'Request origin was rejected.' });
      const hash = sessionHashFor(request);
      if (hash) db.prepare('DELETE FROM sessions WHERE session_hash = ?').run(hash);
      return json(response, 200, { authenticated: false }, { 'set-cookie': 'eq_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' });
    }

    const sessionHash = sessionHashFor(request);
    if (path.startsWith('/api/') && !path.startsWith('/api/auth/') && !sessionHash) return json(response, 401, { error: 'Connect to your private Exchange Quest server first.' });
    if (request.method !== 'GET' && !isSameOrigin(request)) return json(response, 403, { error: 'Request origin was rejected.' });

    if (request.method === 'GET' && path === '/api/state') return json(response, 200, { state: readState() });
    if (request.method === 'PUT' && path === '/api/state') {
      writeState(await bodyJson(request));
      return json(response, 200, { saved: true });
    }
    if (request.method === 'DELETE' && path === '/api/state') {
      const mappings = db.prepare('SELECT activity_id, event_id, calendar_id FROM calendar_events').all();
      for (const mapping of mappings) {
        try { await googleRequest(`calendars/${encodeURIComponent(mapping.calendar_id)}/events/${encodeURIComponent(mapping.event_id)}`, { method: 'DELETE' }); }
        catch (error) { if (error.statusCode !== 404) throw error; }
      }
      const tokens = getStoredTokens();
      if (tokens?.refresh_token) {
        await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokens.refresh_token }) }).catch(() => undefined);
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const table of ['activities', 'weekly_plans', 'weekly_availability', 'reflections', 'preferences', 'profiles', 'calendar_events', 'google_tokens', 'oauth_states', 'sessions']) db.prepare(`DELETE FROM ${table}`).run();
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      return json(response, 200, { deleted: true, calendarEventsRemoved: mappings.length });
    }
    if (request.method === 'POST' && path === '/api/ai/rank-candidates') {
      const input = await bodyJson(request);
      if (!aiConfigured) return json(response, 503, { error: 'AI provider is not configured on the server.' });
      if (!Array.isArray(input.candidates) || input.candidates.length > 40 || input.candidates.some((item) => !item || typeof item.id !== 'string' || typeof item.title !== 'string')) return json(response, 400, { error: 'Candidate list is invalid.' });
      const allowed = new Set(input.candidates.map((item) => item?.id).filter((id) => typeof id === 'string'));
      const context = {
        profile: {
          interests: Array.isArray(input.profile?.interests) ? input.profile.interests.slice(0, 30) : [],
          goals: Array.isArray(input.profile?.goals) ? input.profile.goals.map(({ key, priority, label }) => ({ key, priority, label })) : [],
          activityIntensity: input.profile?.activityIntensity,
        },
        week: input.week,
        budget: input.budget,
        energy: input.energy,
        availability: Array.isArray(input.availability) ? input.availability.slice(0, 7).map((day) => ({ date: day.date, available: day.available, start: day.start, end: day.end, transportation: day.transportation, startingPoint: day.startingPoint, energy: day.energy })) : [],
        recentActivities: Array.isArray(input.recentActivities) ? input.recentActivities.slice(0, 12).map((item) => ({ title: String(item.title || '').slice(0, 140), date: item.date, status: item.status, goals: Array.isArray(item.goals) ? item.goals : [], estimatedCost: item.estimatedCost })) : [],
        reflections: Array.isArray(input.reflections) ? input.reflections.slice(0, 4).map((item) => {
          const answerKeys = ['meaningful', 'newConnection', 'englishOutsideComfort', 'cultureLearned', 'nextWeek', 'enjoyed', 'obstacles'];
          const answers = answerKeys.map((key) => [key, String(item?.[key] || '').slice(0, 300)]);
          answers.push(['planningFocus', Array.isArray(item?.planningFocus) ? item.planningFocus : []]);
          return Object.fromEntries(answers);
        }) : [],
        candidates: input.candidates.map(({ id, title, description, durationMinutes, location, estimatedCost, goals, interests, why, verification }) => ({ id, title, description, durationMinutes, location, estimatedCost, goals, interests, why, verification })),
      };
      let validIds = [];
      let lastError;
      for (let attempt = 0; attempt < 2 && validIds.length === 0; attempt += 1) {
        try {
          const output = await rankCandidates({ ...context, ...(attempt ? { retryNote: 'The previous response was invalid. Return only a JSON object with a candidateIds array using supplied IDs.' } : {}) });
          if (!Array.isArray(output.candidateIds)) throw new Error('The AI response did not include a candidateIds array.');
          validIds = [...new Set(output.candidateIds.filter((id) => typeof id === 'string' && allowed.has(id)))];
          if (!validIds.length) throw new Error('The AI response did not rank any supplied candidate IDs.');
        } catch (error) { lastError = error; }
      }
      if (validIds.length === 0) return json(response, 502, { error: lastError?.message || 'The AI response did not match the expected ranking format.' });
      return json(response, 200, { candidateIds: validIds });
    }
    if (request.method === 'GET' && path === '/api/calendar/status') {
      const row = db.prepare('SELECT updated_at FROM google_tokens WHERE user_id = 1').get();
      return json(response, 200, { connected: Boolean(row), configured: googleConfigured, calendarId: 'primary', connectedAt: row?.updated_at || null });
    }
    if (request.method === 'GET' && path === '/api/calendar/connect') {
      if (!googleConfigured) return json(response, 503, { error: 'Add the Google OAuth client settings and token encryption key on the server first.' });
      if (request.headers['sec-fetch-site'] === 'cross-site') return json(response, 403, { error: 'Start the calendar connection from Exchange Quest.' });
      const state = randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO oauth_states(state, session_hash, expires_at) VALUES(?, ?, ?)').run(state, sessionHash, Date.now() + 10 * 60_000);
      const authorization = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authorization.search = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: process.env.GOOGLE_REDIRECT_URI, response_type: 'code', scope: 'https://www.googleapis.com/auth/calendar.events', access_type: 'offline', include_granted_scopes: 'true', prompt: 'consent', state }).toString();
      return redirect(response, authorization.toString());
    }
    if (request.method === 'GET' && path === '/oauth/google/callback') {
      const state = url.searchParams.get('state') || '';
      const saved = db.prepare('SELECT session_hash, expires_at FROM oauth_states WHERE state = ?').get(state);
      db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
      if (!saved || saved.expires_at < Date.now() || !sessionHash || saved.session_hash !== sessionHash) return json(response, 400, { error: 'Google authorization state expired or did not match. Start the connection again.' });
      if (url.searchParams.get('error')) return redirect(response, '/?calendar=denied');
      const code = url.searchParams.get('code');
      if (!code) return json(response, 400, { error: 'Google did not return an authorization code.' });
      const form = new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: process.env.GOOGLE_REDIRECT_URI, grant_type: 'authorization_code' });
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form });
      const tokens = await tokenResponse.json();
      if (!tokenResponse.ok) return json(response, 502, { error: tokens.error_description || 'Google token exchange failed.' });
      const old = getStoredTokens();
      const refreshToken = tokens.refresh_token || old?.refresh_token;
      if (!refreshToken) return json(response, 502, { error: 'Google did not return offline access. Revoke the app in Google Account permissions, then connect again.' });
      storeTokens({ access_token: tokens.access_token, refresh_token: refreshToken, expires_at: Date.now() + Number(tokens.expires_in || 3600) * 1000 });
      return redirect(response, '/?calendar=connected');
    }
    if (request.method === 'POST' && path === '/api/calendar/events') {
      const input = await bodyJson(request, 30_000);
      const action = input.action;
      const activity = input.activity;
      if (!activity || typeof activity.id !== 'string') return json(response, 400, { error: 'Activity is missing.' });
      const calendarId = 'primary';
      const mapping = db.prepare('SELECT event_id, calendar_id FROM calendar_events WHERE activity_id = ?').get(activity.id);
      if (action === 'delete') {
        if (mapping) {
          try { await googleRequest(`calendars/${encodeURIComponent(mapping.calendar_id)}/events/${encodeURIComponent(mapping.event_id)}`, { method: 'DELETE' }); }
          catch (error) { if (error.statusCode !== 404) throw error; }
          db.prepare('DELETE FROM calendar_events WHERE activity_id = ?').run(activity.id);
        }
        return json(response, 200, { deleted: true });
      }
      if (action !== 'upsert') return json(response, 400, { error: 'Action must be upsert or delete.' });
      const resource = eventRow(activity);
      let event = null;
      if (mapping) {
        try { event = await googleRequest(`calendars/${encodeURIComponent(mapping.calendar_id)}/events/${encodeURIComponent(mapping.event_id)}`, { method: 'PATCH', body: JSON.stringify(resource) }); }
        catch (error) { if (error.statusCode !== 404) throw error; }
      }
      if (!event) {
        const search = new URLSearchParams({ maxResults: '10', showDeleted: 'false', privateExtendedProperty: `exchangeQuestActivityId=${activity.id}` });
        const existing = await googleRequest(`calendars/${encodeURIComponent(calendarId)}/events?${search}`);
        event = existing.items?.[0] || await googleRequest(`calendars/${encodeURIComponent(calendarId)}/events`, { method: 'POST', body: JSON.stringify(resource) });
      }
      db.prepare(`INSERT INTO calendar_events(activity_id,event_id,calendar_id,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(activity_id) DO UPDATE SET event_id=excluded.event_id,calendar_id=excluded.calendar_id,updated_at=excluded.updated_at`).run(activity.id, event.id, calendarId, nowIso());
      return json(response, 200, { eventId: event.id, eventUrl: event.htmlLink || null, synced: true });
    }
    if (request.method === 'POST' && path === '/api/calendar/disconnect') {
      const tokens = getStoredTokens();
      if (tokens?.refresh_token) {
        await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokens.refresh_token }) }).catch(() => undefined);
      }
      db.prepare('DELETE FROM google_tokens WHERE user_id = 1').run();
      db.prepare('DELETE FROM calendar_events').run();
      return json(response, 200, { connected: false });
    }

    if (path.startsWith('/api/')) return json(response, 404, { error: 'API endpoint not found.' });
    if (request.method === 'GET' && staticFile(response, path)) return;
    if (request.method === 'GET' && staticFile(response, '/')) return;
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); response.end('Not found');
  } catch (error) {
    const status = error.statusCode || (path.startsWith('/api/') ? 500 : 500);
    console.error(`${request.method} ${path}: ${error.message}`);
    if (response.headersSent) { response.end(); return; }
    return json(response, status, { error: status >= 500 ? 'The request could not be completed. Check the server configuration and logs.' : error.message });
  }
});

server.listen(port, '0.0.0.0', () => {
  console.log(`Exchange Quest server listening on port ${port}`);
  if (!authAvailable) console.log('Private server login is disabled until APP_PASSWORD and a 32-character SESSION_SECRET are set.');
  if (!googleConfigured) console.log('Google Calendar OAuth is not configured; Google Calendar links and .ics export remain available.');
});
