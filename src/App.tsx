import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Activity as ActivityIcon, ArrowRight, BookOpen, CalendarDays,
  Check, CheckCircle2, ChevronDown, ChevronRight, CircleHelp, Clock3, Compass,
  Download, ExternalLink, Goal as GoalIcon, Heart, Home, Languages, MapPin,
  Menu, MessageCircle, MoreHorizontal, Pencil, Plus, RefreshCw, Settings2, Sparkles,
  Star, Sun, Trash2, TrendingUp, Users, X, Zap,
} from 'lucide-react';
import { formatDate, formatWeekRange, localDateInZone, minutesFromTime, weekStart } from './date';
import { candidates, goalLabels, placeSuggestions } from './data';
import { generateWeekPlan, getFeasibleCandidates, validateSchedule } from './plannerEngine';
import { apiRequest, type CalendarConnection, type ServerConfig } from './serverApi';
import { clearSavedState, createInitialState, exportJson, loadState, saveState } from './storage';
import type { Activity, ActivityStatus, AppState, DayAvailability, GoalKey, PageKey, Reflection, TransportStatus } from './types';

const navigation: Array<{ key: PageKey; label: string; icon: typeof Home }> = [
  { key: 'dashboard', label: 'Dashboard', icon: Home },
  { key: 'planner', label: 'Weekly planner', icon: CalendarDays },
  { key: 'explore', label: 'Explore', icon: Compass },
  { key: 'journal', label: 'Experience journal', icon: BookOpen },
  { key: 'progress', label: 'Goals & progress', icon: TrendingUp },
  { key: 'settings', label: 'Settings', icon: Settings2 },
];

const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const reflectionFocusOptions: GoalKey[] = ['english', 'friendship', 'culture', 'exploration', 'development'];
const transportOptions: Array<{ value: TransportStatus; label: string }> = [
  { value: 'unknown', label: 'Unknown' },
  { value: 'no_ride', label: 'No ride' },
  { value: 'tentative_ride', label: 'Ride might be available' },
  { value: 'confirmed_ride', label: 'Ride confirmed' },
  { value: 'public_transit', label: 'Public transportation confirmed' },
  { value: 'walk_cycle', label: 'Walking or cycling only' },
];

const categoryMeta: Record<GoalKey, { color: string; icon: typeof Heart }> = {
  english: { color: '#6288d9', icon: Languages },
  friendship: { color: '#e68c75', icon: Users },
  culture: { color: '#50a68e', icon: Star },
  diversity: { color: '#9a81cf', icon: Heart },
  exploration: { color: '#7f9f5b', icon: Compass },
  development: { color: '#d4a64c', icon: Zap },
  academic: { color: '#699cab', icon: BookOpen },
};

function cx(...values: Array<string | false | undefined>): string { return values.filter(Boolean).join(' '); }
function weekOf(date: string): string { return weekStart(date); }
function greeting(): string {
  const hour = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Moncton', hour: 'numeric', hour12: false }).format(new Date()));
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}
function currentWeekActivities(state: AppState): Activity[] {
  const start = weekStart(localDateInZone());
  return state.activities.filter((activity) => weekOf(activity.date) === start && activity.status !== 'rejected');
}
function currentWeekStart(state: AppState): string { return state.availability[0]?.date ?? weekStart(); }
function durationLabel(minutes: number): string { return minutes >= 60 ? `${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60} min` : ''}` : `${minutes} min`; }
function timeLabel(time: string): string {
  const [hourText, minute] = time.split(':');
  const hour = Number(hourText);
  return `${hour % 12 || 12}:${minute} ${hour >= 12 ? 'PM' : 'AM'}`;
}
function goalSentence(activity: Activity): string { return activity.goals.slice(0, 3).map((goal) => goalLabels[goal]).join(' · '); }

interface ServerStatus {
  checking: boolean;
  available: boolean;
  authAvailable: boolean;
  authenticated: boolean;
  aiConfigured: boolean;
  aiProvider: string | null;
  googleConfigured: boolean;
  googleConnected: boolean;
  syncError: boolean;
}

const emptyServerStatus: ServerStatus = { checking: true, available: false, authAvailable: false, authenticated: false, aiConfigured: false, aiProvider: null, googleConfigured: false, googleConnected: false, syncError: false };

function calendarUrl(activity: Activity): string {
  const stamp = (date: string, time: string) => `${date.replaceAll('-', '')}T${time.replace(':', '')}00`;
  const details = [activity.description, `Why it matters: ${activity.why}`, activity.preparation, activity.backup ? `Backup: ${activity.backup}` : ''].filter(Boolean).join('\n\n');
  const query = new URLSearchParams({
    action: 'TEMPLATE', text: activity.title,
    dates: `${stamp(activity.date, activity.startTime)}/${stamp(activity.date, activity.endTime)}`,
    details, location: activity.location, ctz: 'America/Moncton',
  });
  return `https://calendar.google.com/calendar/render?${query.toString()}`;
}

function exportCalendar(activities: Activity[]): void {
  const escape = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll(',', '\\,').replaceAll(';', '\\;');
  const events = activities.map((activity) => [
    'BEGIN:VEVENT', `UID:${activity.id}@exchange-quest`,
    `DTSTART;TZID=America/Moncton:${activity.date.replaceAll('-', '')}T${activity.startTime.replace(':', '')}00`,
    `DTEND;TZID=America/Moncton:${activity.date.replaceAll('-', '')}T${activity.endTime.replace(':', '')}00`,
    `SUMMARY:${escape(activity.title)}`, `LOCATION:${escape(activity.location)}`,
    `DESCRIPTION:${escape([activity.description, activity.preparation, activity.backup ? `Backup: ${activity.backup}` : ''].filter(Boolean).join('\n\n'))}`,
    'END:VEVENT',
  ].join('\r\n')).join('\r\n');
  const blob = new Blob([`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Exchange Quest//Weekly Planner//EN\r\nCALSCALE:GREGORIAN\r\n${events}\r\nEND:VCALENDAR\r\n`], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'exchange-quest-week.ics'; anchor.click(); URL.revokeObjectURL(url);
}

export default function App() {
  const [state, setState] = useState<AppState>(() => loadState());
  const [page, setPage] = useState<PageKey>('dashboard');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [blocked, setBlocked] = useState<Array<{ title: string; reason: string }>>([]);
  const [editing, setEditing] = useState<Activity | null>(null);
  const [journalValues, setJournalValues] = useState<Partial<Reflection>>({});
  const [filter, setFilter] = useState('All');
  const [serverStatus, setServerStatus] = useState<ServerStatus>(emptyServerStatus);
  const [serverReady, setServerReady] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [aiPlanUsed, setAiPlanUsed] = useState(false);
  const syncTimer = useRef<number | undefined>(undefined);
  const clearLocalOnNextSave = useRef(false);

  useEffect(() => {
    let alive = true;
    const initializeServer = async () => {
      try {
        const config = await apiRequest<ServerConfig>('/api/config');
        const session = await apiRequest<{ authenticated: boolean; passwordConfigured: boolean }>('/api/auth/session');
        let googleConnected = false;
        if (session.authenticated && config.googleConfigured) {
          try { googleConnected = (await apiRequest<CalendarConnection>('/api/calendar/status')).connected; } catch { googleConnected = false; }
        }
        if (session.authenticated) {
          const saved = await apiRequest<{ state: AppState | null }>('/api/state');
          if (saved.state) setState(saved.state);
          else await apiRequest('/api/state', { method: 'PUT', body: JSON.stringify(loadState()) });
        }
        if (alive) setServerStatus({ checking: false, available: true, authAvailable: config.authAvailable, authenticated: session.authenticated, aiConfigured: config.aiConfigured, aiProvider: config.aiProvider, googleConfigured: config.googleConfigured, googleConnected, syncError: false });
      } catch {
        if (alive) setServerStatus({ ...emptyServerStatus, checking: false });
      } finally {
        if (alive) setServerReady(true);
      }
    };
    void initializeServer();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (clearLocalOnNextSave.current) {
      clearLocalOnNextSave.current = false;
      if (!clearSavedState()) setToast('Could not remove saved data from this browser.');
      return;
    }
    saveState(state);
    if (!serverReady || !serverStatus.authenticated) return;
    window.clearTimeout(syncTimer.current);
    syncTimer.current = window.setTimeout(() => {
      void apiRequest('/api/state', { method: 'PUT', body: JSON.stringify(state) })
        .then(() => setServerStatus((current) => ({ ...current, syncError: false })))
        .catch(() => setServerStatus((current) => ({ ...current, syncError: true, authenticated: false, googleConnected: false })));
    }, 700);
    return () => window.clearTimeout(syncTimer.current);
  }, [state, serverReady, serverStatus.authenticated]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get('calendar');
    if (result === 'connected') setToast('Google Calendar is connected.');
    else if (result === 'denied') setToast('Google Calendar connection was cancelled.');
    if (result) window.history.replaceState({}, '', window.location.pathname);
  }, []);

  const weekActivities = useMemo(() => currentWeekActivities(state), [state]);
  const pageTitle = navigation.find((item) => item.key === page)?.label ?? 'Dashboard';
  const go = (key: PageKey) => { setPage(key); setMobileOpen(false); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const patchState = (patch: Partial<AppState>) => setState((current) => ({ ...current, ...patch }));
  const patchProfile = (key: keyof AppState['profile'], value: AppState['profile'][keyof AppState['profile']]) => setState((current) => ({
    ...current,
    profile: { ...current.profile, [key]: value },
    ...(key === 'weeklyBudget' ? { weeklyBudget: Number(value) } : {}),
  }));
  const updateDay = (date: string, key: keyof DayAvailability, value: string | boolean) => setState((current) => ({
    ...current, availability: current.availability.map((day) => day.date === date ? { ...day, [key]: value } as DayAvailability : day),
  }));
  const updateWeekly = (key: 'weeklyBudget' | 'weeklyEnergy' | 'weeklyNotes', value: number | string) => setState((current) => ({ ...current, [key]: value }));

  const loginServer = async (password: string) => {
    await apiRequest('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) });
    const saved = await apiRequest<{ state: AppState | null }>('/api/state');
    if (saved.state) setState(saved.state);
    else await apiRequest('/api/state', { method: 'PUT', body: JSON.stringify(state) });
    let googleConnected = false;
    if (serverStatus.googleConfigured) {
      try { googleConnected = (await apiRequest<CalendarConnection>('/api/calendar/status')).connected; } catch { googleConnected = false; }
    }
    setServerStatus((current) => ({ ...current, authenticated: true, googleConnected, syncError: false }));
  };

  const logoutServer = async () => {
    await apiRequest('/api/auth/logout', { method: 'POST', body: '{}' });
    setServerStatus((current) => ({ ...current, authenticated: false, googleConnected: false }));
  };

  const disconnectCalendar = async () => {
    await apiRequest('/api/calendar/disconnect', { method: 'POST', body: '{}' });
    setServerStatus((current) => ({ ...current, googleConnected: false }));
    setState((current) => ({ ...current, activities: current.activities.map((item) => ({ ...item, calendarEventId: undefined, calendarStatus: 'not_synced' })) }));
    setToast('Google Calendar disconnected. Events already in Google Calendar were left there.');
  };

  const deleteServerData = async () => {
    if (!window.confirm('Delete the Exchange Quest data stored on your server and remove any Google Calendar events synced by Exchange Quest? Your local browser copy will remain. This cannot be undone.')) return;
    try {
      await apiRequest('/api/state', { method: 'DELETE' });
      setServerStatus((current) => ({ ...current, authenticated: false, googleConnected: false, syncError: false }));
      setState((current) => ({ ...current, activities: current.activities.map((item) => ({ ...item, calendarEventId: undefined, calendarStatus: 'not_synced' })) }));
      await apiRequest('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => undefined);
      setToast('Server data and synced Calendar events deleted. Your local copy remains on this device.');
    } catch {
      setToast('Could not complete server deletion. Check your connection and try again.');
    }
  };

  const syncActivity = async (activity: Activity): Promise<Activity | null> => {
    if (!serverStatus.authenticated || !serverStatus.googleConnected) {
      window.open(calendarUrl(activity), '_blank', 'noopener,noreferrer');
      return null;
    }
    try {
      const result = await apiRequest<{ eventId: string; synced: boolean }>('/api/calendar/events', { method: 'POST', body: JSON.stringify({ action: 'upsert', activity }) });
      const synced = { ...activity, calendarEventId: result.eventId, calendarStatus: 'synced' as const };
      setState((current) => ({ ...current, activities: current.activities.map((item) => item.id === activity.id ? synced : item) }));
      setToast('Activity synchronized with Google Calendar.');
      return synced;
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Calendar sync failed.');
      return null;
    }
  };

  const syncApprovedActivities = async () => {
    const approved = weekActivities.filter((activity) => activity.status === 'approved');
    if (!serverStatus.authenticated || !serverStatus.googleConnected) { exportCalendar(approved); return; }
    let syncedCount = 0;
    for (const activity of approved) {
      try {
        const result = await apiRequest<{ eventId: string }>('/api/calendar/events', { method: 'POST', body: JSON.stringify({ action: 'upsert', activity }) });
        setState((current) => ({ ...current, activities: current.activities.map((item) => item.id === activity.id ? { ...item, calendarEventId: result.eventId, calendarStatus: 'synced' } : item) }));
        syncedCount += 1;
      } catch (error) {
        setToast(error instanceof Error ? `${syncedCount} activities synced; ${error.message}` : `${syncedCount} activities synced before an error.`);
        return;
      }
    }
    setToast(`${syncedCount} approved ${syncedCount === 1 ? 'activity' : 'activities'} synced with Google Calendar.`);
  };

  const generatePlan = async () => {
    const existing = weekActivities.filter((activity) => activity.status === 'planned' || activity.status === 'approved');
    if (existing.length && !window.confirm('Replace the existing draft activities for this week? Completed experiences will stay in your history.')) return;
    const keep = state.activities.filter((activity) => !existing.some((current) => current.id === activity.id));
    const limit = state.weeklyEnergy === 'low' || state.profile.activityIntensity === 'gentle' ? 2 : state.profile.activityIntensity === 'adventurous' ? 5 : 4;
    const focusGoals = state.reflections.slice().sort((a, b) => b.weekStart.localeCompare(a.weekStart))[0]?.planningFocus ?? [];
    const feasibleCandidates = getFeasibleCandidates(candidates, state.availability, keep, state.weeklyBudget);
    let candidateOrder: string[] = [];
    let aiEnabled = false;
    setGenerating(true);
    try {
      if (serverStatus.authenticated && serverStatus.aiConfigured && feasibleCandidates.length) {
        try {
          const response = await apiRequest<{ candidateIds: string[] }>('/api/ai/rank-candidates', {
            method: 'POST',
            body: JSON.stringify({
              profile: state.profile,
              week: currentWeekStart(state),
              budget: state.weeklyBudget,
              energy: state.weeklyEnergy,
              availability: state.availability,
              candidates: feasibleCandidates,
              recentActivities: keep.filter((item) => item.status === 'completed' || item.status === 'skipped').slice(-12),
              reflections: state.reflections.slice().sort((a, b) => b.weekStart.localeCompare(a.weekStart)).slice(0, 4),
            }),
          });
          const allowed = new Set(feasibleCandidates.map((candidate) => candidate.id));
          candidateOrder = response.candidateIds.filter((id) => allowed.has(id));
          aiEnabled = candidateOrder.length > 0;
        } catch { candidateOrder = []; }
      }
      const result = generateWeekPlan(candidates, state.profile, state.availability, keep, limit, { weeklyBudget: state.weeklyBudget, energy: state.weeklyEnergy, focusGoals, candidateOrder });
      setBlocked(result.blocked);
      setAiPlanUsed(aiEnabled);
      if (result.activities.length === 0) {
        setToast(result.blocked[0]?.reason ?? 'No schedule could be created. Check your availability and transportation.');
        return;
      }
      patchState({ activities: [...keep, ...result.activities] });
      const fallbackNote = serverStatus.authenticated && serverStatus.aiConfigured && !aiEnabled ? ' AI ranking was unavailable, so local scoring was used.' : '';
      setToast(`${result.activities.length} thoughtful options added to your week.${fallbackNote}`);
      setPage('planner');
    } finally {
      setGenerating(false);
    }
  };

  const regenerateDay = (date: string) => {
    const previous = weekActivities.filter((activity) => activity.date === date && (activity.status === 'planned' || activity.status === 'approved'));
    if (previous.length && !window.confirm('Replace the current activity on this day? Completed experiences will stay in your history.')) return;
    const keep = state.activities.filter((activity) => !previous.some((item) => item.id === activity.id));
    const otherCurrent = weekActivities.filter((activity) => activity.date !== date && activity.status !== 'rejected');
    const replacedTitles = new Set([...otherCurrent.map((activity) => activity.title), ...previous.map((activity) => activity.title)]);
    const pool = candidates.filter((candidate) => !replacedTitles.has(candidate.title));
    const days = state.availability.map((day) => ({ ...day, available: day.date === date && day.available }));
    const focusGoals = state.reflections.slice().sort((a, b) => b.weekStart.localeCompare(a.weekStart))[0]?.planningFocus ?? [];
    const result = generateWeekPlan(pool, state.profile, days, keep, 1, { weeklyBudget: state.weeklyBudget, energy: state.weeklyEnergy, focusGoals });
    setBlocked(result.blocked);
    if (!result.activities.length) { setToast(result.blocked[0]?.reason ?? 'No idea fits this day yet. Check its free time and transport.'); return; }
    patchState({ activities: [...keep, ...result.activities] });
    setToast('A fresh option that fits this day has been added.');
  };

  const updateStatus = async (activity: Activity, status: ActivityStatus) => {
    if (status === 'approved') {
      const next = currentWeekActivities(state).map((item) => item.id === activity.id ? { ...item, status } : item);
      const issues = validateSchedule(next.filter((item) => ['planned', 'approved', 'completed'].includes(item.status)), state.availability);
      if (issues.length) { setToast(issues[0]); return; }
      const knownCost = next.filter((item) => ['planned', 'approved', 'completed'].includes(item.status)).reduce((sum, item) => sum + (item.estimatedCost ?? 0), 0);
      if (knownCost > state.weeklyBudget) { setToast('This would put known costs over the weekly budget. Adjust the plan or budget first.'); return; }
    }
    if (status === 'rejected' && activity.calendarStatus === 'synced' && serverStatus.authenticated && serverStatus.googleConnected) {
      try { await apiRequest('/api/calendar/events', { method: 'POST', body: JSON.stringify({ action: 'delete', activity }) }); }
      catch (error) { setToast(error instanceof Error ? `Could not remove the Google Calendar event: ${error.message}` : 'Could not remove the Google Calendar event.'); return; }
    }
    setState((current) => ({ ...current, activities: current.activities.map((item) => item.id === activity.id ? { ...item, status } : item) }));
    setToast(status === 'completed' ? 'Experience added to your progress.' : status === 'approved' ? 'Activity approved.' : status === 'rejected' ? 'Activity removed from your plan.' : 'Activity updated.');
  };

  const replaceActivity = (activity: Activity) => {
    const rest = weekActivities.filter((item) => item.id !== activity.id && item.status !== 'rejected');
    const pool = candidates.filter((candidate) => candidate.title !== activity.title && !rest.some((item) => item.title === candidate.title));
    const sameDay = state.availability.filter((day) => day.date === activity.date);
    const focusGoals = state.reflections.slice().sort((a, b) => b.weekStart.localeCompare(a.weekStart))[0]?.planningFocus ?? [];
    const result = generateWeekPlan(pool, state.profile, sameDay, state.activities.filter((item) => item.id !== activity.id), 1, { weeklyBudget: state.weeklyBudget, energy: state.weeklyEnergy, focusGoals });
    const candidate = result.activities[0];
    if (!candidate) { setToast(result.blocked[0]?.reason ?? 'No suitable replacement fits that day.'); return; }
    setState((current) => ({ ...current, activities: [...current.activities.filter((item) => item.id !== activity.id), candidate] }));
    setToast('A replacement that fits this day has been added.');
  };

  const saveEditedActivity = (updated: Activity) => {
    const others = state.activities.filter((item) => item.id !== updated.id && item.status !== 'rejected');
    const sameWeek = others.filter((item) => weekOf(item.date) === weekOf(updated.date) && (item.status === 'planned' || item.status === 'approved' || item.status === 'completed'));
    const budgetTotal = [...sameWeek, updated].reduce((sum, item) => sum + (item.estimatedCost ?? 0), 0);
    if (budgetTotal > state.weeklyBudget) { setToast('This change would exceed the weekly budget. Update the budget or lower the estimated cost.'); return false; }
    const errors = validateSchedule([...sameWeek, updated], state.availability);
    if (errors.length) { setToast(errors[0]); return false; }
    setState((current) => ({ ...current, activities: current.activities.map((item) => item.id === updated.id ? updated : item) }));
    if (updated.calendarStatus === 'synced') void syncActivity(updated);
    setEditing(null); setToast('Activity details saved.'); return true;
  };

  const saveReflection = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const previous = state.reflections.find((item) => item.weekStart === currentWeekStart(state));
    const reflection: Reflection = {
      id: `reflection-${currentWeekStart(state)}`, weekStart: currentWeekStart(state), createdAt: new Date().toISOString(),
      meaningful: journalValues.meaningful ?? previous?.meaningful ?? '', newConnection: journalValues.newConnection ?? previous?.newConnection ?? '',
      englishOutsideComfort: journalValues.englishOutsideComfort ?? previous?.englishOutsideComfort ?? '', cultureLearned: journalValues.cultureLearned ?? previous?.cultureLearned ?? '',
      nextWeek: journalValues.nextWeek ?? previous?.nextWeek ?? '', enjoyed: journalValues.enjoyed ?? previous?.enjoyed ?? '', obstacles: journalValues.obstacles ?? previous?.obstacles ?? '',
      planningFocus: journalValues.planningFocus ?? previous?.planningFocus ?? [],
    };
    patchState({ reflections: [...state.reflections.filter((item) => item.weekStart !== reflection.weekStart), reflection] });
    setJournalValues({}); setToast('Your reflection is saved on this device.');
  };

  const selectPage = (content: ReactNode) => <>
    <div className="topbar">
      <button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMobileOpen(!mobileOpen)}><Menu size={19} /></button>
      <div className="crumb"><span>Exchange Quest</span><ChevronRight size={14} /><strong>{pageTitle}</strong></div>
      <div className="topbar-right"><span className="top-date"><Sun size={15} /> {formatDate(localDateInZone(), { month: 'short', day: 'numeric' })}</span><button className="profile-chip" onClick={() => go('settings')} aria-label="Open profile settings"><span className="avatar">{state.profile.name.slice(0, 1).toUpperCase()}</span><span>{state.profile.name.split(' ')[0]}</span><ChevronDown size={14} /></button></div>
    </div>
    {content}
  </>;

  const pageContent = (() => {
    if (page === 'dashboard') return <Dashboard state={state} activities={weekActivities} onGenerate={generatePlan} onGo={go} onDismiss={() => patchState({ dismissedWelcome: true })} />;
    if (page === 'planner') return <Planner state={state} activities={weekActivities} blocked={blocked} aiPlanUsed={aiPlanUsed} generating={generating} googleConnected={serverStatus.authenticated && serverStatus.googleConnected} onDay={updateDay} onWeekly={updateWeekly} onGenerate={generatePlan} onRegenerateDay={regenerateDay} onStatus={updateStatus} onEdit={setEditing} onReplace={replaceActivity} onCalendar={syncActivity} onCalendarBatch={syncApprovedActivities} />;
    if (page === 'explore') return <Explore filter={filter} setFilter={setFilter} onGo={go} />;
    if (page === 'journal') return <Journal reflections={state.reflections} activities={state.activities} values={journalValues} setValues={setJournalValues} onSubmit={saveReflection} />;
    if (page === 'progress') return <Progress state={state} activities={state.activities} />;
    return <Settings state={state} serverStatus={serverStatus} onServerLogin={loginServer} onServerLogout={logoutServer} onCalendarConnect={() => { window.location.href = '/api/calendar/connect'; }} onCalendarDisconnect={disconnectCalendar} onDeleteServerData={deleteServerData} onProfile={patchProfile} onGoals={(goals) => patchProfile('goals', goals)} onExport={() => exportJson(state)} onReset={async () => { if (window.confirm(`Delete all Exchange Quest data saved on this device?${serverStatus.authenticated ? ' This will sign you out; your separate server copy will remain.' : ''} This cannot be undone.`)) { if (serverStatus.authenticated) await logoutServer(); clearLocalOnNextSave.current = true; setState(createInitialState()); setToast('Local data deleted.'); } }} />;
  })();

  return <div className="app-shell">
    <aside className={cx('sidebar', mobileOpen && 'sidebar-open')}>
      <div className="brand"><div className="brand-mark"><Sparkles size={17} strokeWidth={2.4} /></div><div><span>EXCHANGE</span><strong>QUEST</strong></div><button className="icon-button close-nav" aria-label="Close navigation" onClick={() => setMobileOpen(false)}><X size={18} /></button></div>
      <div className="sidebar-label">YOUR EXPERIENCE</div>
      <nav aria-label="Main navigation" className="nav-list">
        {navigation.map(({ key, label, icon: Icon }) => <button key={key} className={cx('nav-item', page === key && 'active')} onClick={() => go(key)}><Icon size={18} strokeWidth={page === key ? 2.1 : 1.8} /><span>{label}</span>{key === 'planner' && weekActivities.length > 0 && <span className="nav-count">{weekActivities.length}</span>}</button>)}
      </nav>
      <div className="sidebar-spacer" />
      <div className="year-card"><div className="year-card-top"><span className="year-dot" /> YOUR EXCHANGE YEAR</div><div className="year-card-title">A year of firsts</div><p>Small moments add up to a life-changing year.</p><small>Program length · about {state.profile.exchangeMonths} months</small></div>
      <button className="sidebar-user" onClick={() => go('settings')}><span className="avatar avatar-large">{state.profile.name.slice(0, 1).toUpperCase()}</span><span className="user-meta"><strong>{state.profile.name}</strong><small>Exchange student</small></span><MoreHorizontal size={19} /></button>
    </aside>
    {mobileOpen && <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
    <main className="main-content">{selectPage(pageContent)}</main>
    {toast && <div className="toast" role="status"><CheckCircle2 size={18} />{toast}<button onClick={() => setToast('')} aria-label="Dismiss"><X size={16} /></button></div>}
    {editing && <ActivityEditor activity={editing} availability={state.availability} onCancel={() => setEditing(null)} onSave={saveEditedActivity} />}
  </div>;
}

function PageHeading({ eyebrow, title, subtitle, action }: { eyebrow?: string; title: string; subtitle?: string; action?: ReactNode }) {
  return <div className="page-heading"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>{action}</div>;
}

function Dashboard({ state, activities, onGenerate, onGo, onDismiss }: { state: AppState; activities: Activity[]; onGenerate: () => void; onGo: (page: PageKey) => void; onDismiss: () => void }) {
  const active = activities.filter((item) => item.status === 'planned' || item.status === 'approved');
  const completed = activities.filter((item) => item.status === 'completed');
  const hourCount = active.reduce((sum, item) => sum + item.durationMinutes, 0) / 60;
  const social = active.filter((item) => item.goals.includes('friendship')).length;
  const english = active.filter((item) => item.goals.includes('english')).length;
  const cultural = active.filter((item) => item.goals.includes('culture') || item.goals.includes('diversity')).length;
  const distribution = (['english', 'friendship', 'culture', 'exploration', 'development'] as GoalKey[]).map((key) => ({ key, count: completed.filter((item) => item.goals.includes(key)).length }));
  const high = distribution.reduce((max, item) => item.count > max.count ? item : max, distribution[0]);
  const hasRecorded = completed.length > 0 || state.reflections.length > 0;
  const insight = !hasRecorded
    ? 'Your first insight will show up after you record an experience or reflection. This keeps recommendations grounded in your real week.'
    : completed.length === 0
      ? 'Your week has plans, but no completed experiences recorded yet. Check in when something meaningful happens, even if it was not on the plan.'
      : high.count > 0
        ? `Your completed experiences have leaned toward ${goalLabels[high.key].toLowerCase()}. When you plan next week, consider whether you want to make room for another kind of experience.`
        : 'Your recent activity is still taking shape. A short reflection can help your next plan fit you better.';
  const firstName = state.profile.name === 'Your name' ? 'there' : state.profile.name.split(' ')[0];
  const today = localDateInZone();
  const upcoming = active.filter((item) => item.date >= today).sort((a, b) => `${a.date}${a.startTime}`.localeCompare(`${b.date}${b.startTime}`)).slice(0, 3);

  return <div className="page-wrap dashboard-page">
    <div className="welcome-banner">
      <div className="welcome-copy"><div className="eyebrow light-eyebrow">YOUR WEEK IN NEW BRUNSWICK <span className="tiny-sun">✳</span></div><h1>{greeting()}, {firstName}.</h1><p>Make a little room for the moments you'll remember.</p><div className="welcome-meta"><span><CalendarDays size={15} /> {formatWeekRange(currentWeekStart(state))}</span><span className="welcome-divider" /><span><MapPin size={15} /> {state.profile.homeLocation}</span></div><button className="button button-light" onClick={onGenerate}><Sparkles size={16} /> Generate this week's plan <ArrowRight size={16} /></button></div>
      <div className="welcome-art" aria-hidden="true"><div className="art-sun"/><div className="art-hill hill-back"/><div className="art-hill hill-front"/><div className="art-tree tree-one"/><div className="art-tree tree-two"/><div className="art-star star-one">✳</div><div className="art-star star-two">✦</div><div className="art-line line-one"/><div className="art-line line-two"/></div>
      <div className="banner-index">WEEK <strong>{String(Number(currentWeekStart(state).slice(-2))).padStart(2, '0')}</strong><span> / YOUR YEAR</span></div>
    </div>

    <div className="stats-grid">
      <StatCard icon={<CalendarDays size={18}/>} label="On your plan" value={active.length} suffix="activities" note={completed.length ? `${completed.length} completed so far` : 'Ready when you are'} accent="blue" />
      <StatCard icon={<Clock3 size={18}/>} label="Time for you" value={hourCount.toFixed(hourCount % 1 ? 1 : 0)} suffix="hours" note="Across this week's plan" accent="amber" />
      <StatCard icon={<MessageCircle size={18}/>} label="English moments" value={english} suffix="planned" note="Room to try something new" accent="green" />
      <StatCard icon={<Heart size={18}/>} label="Shared experiences" value={social + cultural} suffix="planned" note={`${social} social · ${cultural} cultural`} accent="coral" />
    </div>

    <div className="dashboard-grid">
      <section className="panel upcoming-panel"><div className="panel-header"><div><div className="eyebrow">LOOKING AHEAD</div><h2>This week's moments</h2></div><button className="text-button" onClick={() => onGo('planner')}>Open planner <ArrowRight size={15} /></button></div>
        {upcoming.length ? <div className="upcoming-list">{upcoming.map((activity) => <div className="upcoming-row" key={activity.id}><div className="date-tile"><strong>{formatDate(activity.date, { day: '2-digit', timeZone: 'UTC' })}</strong><span>{formatDate(activity.date, { weekday: 'short', timeZone: 'UTC' }).toUpperCase()}</span></div><div className="upcoming-info"><strong>{activity.title}</strong><span><Clock3 size={13}/>{timeLabel(activity.startTime)} · {durationLabel(activity.durationMinutes)} <i>·</i><MapPin size={13}/>{activity.location}</span><div className="mini-tags">{activity.goals.slice(0, 2).map((goal) => <GoalTag key={goal} goal={goal} />)}</div></div><div className="upcoming-status">{activity.rideStatus === 'tentative' ? <span className="tag tag-amber">Ride to confirm</span> : <span className={cx('tag', activity.status === 'approved' ? 'tag-green' : 'tag-neutral')}>{activity.status === 'approved' ? 'Approved' : 'Draft'}</span>}</div><button className="icon-button row-arrow" onClick={() => onGo('planner')} aria-label={`View ${activity.title}`}><ArrowRight size={17}/></button></div>)}</div> : <EmptyInline icon={<CalendarDays size={19}/>} title="A week with room to grow" body="Set your free time and travel options, then create a plan that fits." action={<button className="button button-small" onClick={() => onGo('planner')}>Set up your week <ArrowRight size={14}/></button>} />}
      </section>

      <section className="panel balance-panel"><div className="panel-header"><div><div className="eyebrow">KEEPING THINGS IN BALANCE</div><h2>Experience mix</h2></div><button className="icon-button info-button" title="Based on completed activities recorded in your journal."><CircleHelp size={17}/></button></div><p className="panel-subtitle">A gentle pulse check on what you’ve experienced.</p>
        <div className="balance-content"><div className="ring-wrap"><svg viewBox="0 0 140 140" className="donut" role="img" aria-label={`${completed.length} completed experiences`}><circle cx="70" cy="70" r="54" className="donut-track" />{distribution.map((item, index) => { const total = distribution.reduce((sum, row) => sum + row.count, 0); const length = total ? (item.count / total) * 339 : 0; const previous = distribution.slice(0, index).reduce((sum, row) => sum + (total ? row.count / total : 0), 0) * 339; return <circle key={item.key} cx="70" cy="70" r="54" className="donut-segment" stroke={categoryMeta[item.key].color} strokeDasharray={`${length} ${339 - length}`} strokeDashoffset={-previous} />; })}</svg><div className="ring-center"><strong>{completed.length}</strong><span>done</span></div></div><div className="balance-legend">{distribution.map((item) => <div key={item.key} className="legend-row"><span className="legend-dot" style={{ background: categoryMeta[item.key].color }}/><span>{goalLabels[item.key]}</span><strong>{item.count}</strong></div>)}</div></div>
        <div className="balance-foot"><span><span className="legend-dot muted-dot"/> Counts completed experiences only</span><button className="text-button" onClick={() => onGo('progress')}>See progress <ArrowRight size={14}/></button></div>
      </section>

      <section className="panel insight-panel"><div className="insight-symbol"><Sparkles size={17}/></div><div className="insight-body"><div className="eyebrow">A NOTE FROM YOUR WEEK</div><p>{insight}</p><span className="insight-source"><Check size={13}/> Based on your saved experiences and reflections</span></div><button className="text-button" onClick={() => onGo('journal')}>Reflect <ArrowRight size={14}/></button></section>
    </div>
    {!state.dismissedWelcome && <div className="first-run"><div className="first-run-icon"><MapPin size={17}/></div><div><strong>Your home and school are different starting points.</strong><span>Weekly suggestions will respect the transport you choose for each day. A ride is never assumed.</span></div><button className="text-button" onClick={() => { onDismiss(); onGo('planner'); }}>Set weekly context <ArrowRight size={14}/></button></div>}
  </div>;
}

function StatCard({ icon, label, value, suffix, note, accent }: { icon: ReactNode; label: string; value: string | number; suffix: string; note: string; accent: string }) {
  return <div className={`stat-card stat-${accent}`}><div className="stat-top"><span className="stat-icon">{icon}</span><span className="stat-label">{label}</span><MoreHorizontal size={18} className="stat-more"/></div><div className="stat-value">{value}<span>{suffix}</span></div><div className="stat-note"><span className="stat-note-dot"/>{note}</div></div>;
}

function GoalTag({ goal }: { goal: GoalKey }) {
  const Icon = categoryMeta[goal].icon;
  return <span className={`goal-tag goal-${goal}`}><Icon size={11}/>{goalLabels[goal]}</span>;
}

function EmptyInline({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return <div className="empty-inline"><div className="empty-icon">{icon}</div><div><strong>{title}</strong><p>{body}</p>{action}</div></div>;
}

function Planner({ state, activities, blocked, aiPlanUsed, generating, googleConnected, onDay, onWeekly, onGenerate, onRegenerateDay, onStatus, onEdit, onReplace, onCalendar, onCalendarBatch }: {
  state: AppState; activities: Activity[]; blocked: Array<{ title: string; reason: string }>;
  aiPlanUsed: boolean; generating: boolean; googleConnected: boolean;
  onDay: (date: string, key: keyof DayAvailability, value: string | boolean) => void;
  onWeekly: (key: 'weeklyBudget' | 'weeklyEnergy' | 'weeklyNotes', value: number | string) => void;
  onGenerate: () => void; onRegenerateDay: (date: string) => void; onStatus: (activity: Activity, status: ActivityStatus) => void;
  onEdit: (activity: Activity) => void; onReplace: (activity: Activity) => void; onCalendar: (activity: Activity) => Promise<Activity | null>; onCalendarBatch: () => void;
}) {
  const [showContext, setShowContext] = useState(true);
  const start = currentWeekStart(state);
  const byDate = new Map<string, Activity[]>();
  activities.forEach((activity) => byDate.set(activity.date, [...(byDate.get(activity.date) ?? []), activity]));
  const active = activities.filter((activity) => activity.status === 'planned' || activity.status === 'approved');
  const totalMinutes = active.reduce((sum, item) => sum + item.durationMinutes, 0);
  const knownWeeklyCost = activities.filter((activity) => ['planned', 'approved', 'completed'].includes(activity.status)).reduce((sum, activity) => sum + (activity.estimatedCost ?? 0), 0);
  const budgetExceeded = knownWeeklyCost > state.weeklyBudget;
  const conflicts = validateSchedule(active, state.availability);
  return <div className="page-wrap planner-page">
    <PageHeading eyebrow="MAKE SPACE FOR SOMETHING GOOD" title="Your week, with intention." subtitle="A plan should make room for real life. Start with the time and transport you actually have." action={<button className="button button-primary" disabled={generating} onClick={() => void onGenerate()}><Sparkles size={16}/> {generating ? 'Thinking through your week…' : 'Generate this week’s plan'} <ArrowRight size={15}/></button>} />
    <div className="planner-summary"><div className="summary-week"><span className="summary-icon"><CalendarDays size={17}/></span><div><strong>{formatWeekRange(start)}</strong><span>America/Moncton · Week starts Monday{aiPlanUsed ? ' · AI-ranked candidate ideas' : ' · Local constraint-scored ideas'}</span></div></div><div className="summary-stat"><span className="summary-number">{active.length}</span><span>activities</span></div><div className="summary-stat"><span className="summary-number">{Math.round(totalMinutes / 60 * 10) / 10}</span><span>planned hours</span></div><div className="summary-stat"><span className="summary-number">{state.availability.filter((day) => day.available).length}</span><span>days with time</span></div><div className="summary-export"><button className="button button-outline button-small" disabled={!activities.some((activity) => activity.status === 'approved')} onClick={onCalendarBatch}>{googleConnected ? <><CalendarDays size={15}/> Sync approved</> : <><Download size={15}/> Download approved</>}</button></div></div>
    <section className="panel context-panel"><button className="context-toggle" onClick={() => setShowContext(!showContext)}><span className="context-toggle-icon"><Settings2 size={17}/></span><span className="context-toggle-text"><strong>Weekly context</strong><small>Set availability, commitments, and transport separately for each day.</small></span><ChevronDown className={cx('context-chevron', showContext && 'rotated')} size={18}/></button>
      {showContext && <div className="context-body">
        <div className="context-notice"><CircleHelp size={16}/><span>Suggested time windows are starting points only. Turn on days you’re genuinely free and leave room for travel and preparation; route times aren’t estimated. Unknown transport means car-dependent activities stay off your schedule.</span></div>
        <div className="weekly-controls">
          <label className="field-label">Budget this week (CAD)<div className="input-prefix"><span>$</span><input type="number" min="0" value={state.weeklyBudget} onChange={(event) => onWeekly('weeklyBudget', Math.max(0, Number(event.target.value)))}/></div></label>
          <label className="field-label">Energy this week<select value={state.weeklyEnergy} onChange={(event) => onWeekly('weeklyEnergy', event.target.value)}><option value="low">Low · keep it light</option><option value="medium">Medium · balanced</option><option value="high">High · up for more</option></select></label>
          <label className="field-label">Anything else to keep in mind?<input value={state.weeklyNotes} onChange={(event) => onWeekly('weeklyNotes', event.target.value)} placeholder="A busy week, weather, a special plan…"/><small className="field-help">A note for you; the planner does not interpret this text yet.</small></label>
        </div>
        <div className="day-table-wrap"><table className="day-table"><thead><tr><th>Day</th><th>Free time?</th><th>Available window</th><th>Where will you be?</th><th>Transportation</th><th>Energy</th><th>Commitments or notes</th></tr></thead><tbody>{state.availability.map((day, index) => <tr key={day.date} className={!day.available ? 'day-inactive' : ''}><td><strong>{dayNames[index]}</strong><small>{formatDate(day.date, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</small></td><td><label className="switch"><input type="checkbox" checked={day.available} onChange={(event) => onDay(day.date, 'available', event.target.checked)}/><span className="switch-track"/><span className="switch-label">{day.available ? 'Available' : 'Not set'}</span></label></td><td><div className="time-range"><input aria-label={`${dayNames[index]} start time`} type="time" disabled={!day.available} value={day.start} onChange={(event) => onDay(day.date, 'start', event.target.value)}/><span>to</span><input aria-label={`${dayNames[index]} end time`} type="time" disabled={!day.available} value={day.end} onChange={(event) => onDay(day.date, 'end', event.target.value)}/></div></td><td><select aria-label={`${dayNames[index]} starting point`} value={day.startingPoint} onChange={(event) => onDay(day.date, 'startingPoint', event.target.value)}><option value="unknown">Unknown</option><option value="home">Home · Saint-Léonard</option><option value="school">School · Edmundston</option><option value="other">Somewhere else</option></select></td><td><select aria-label={`${dayNames[index]} transportation`} value={day.transportation} onChange={(event) => onDay(day.date, 'transportation', event.target.value)}><option value="unknown">Unknown</option><option value="no_ride">No ride</option><option value="tentative_ride">Ride might be available</option><option value="confirmed_ride">Ride confirmed</option><option value="public_transit">Public transportation confirmed</option><option value="walk_cycle">Walking or cycling only</option></select></td><td><select aria-label={`${dayNames[index]} energy`} value={day.energy} onChange={(event) => onDay(day.date, 'energy', event.target.value)}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></td><td><input className="commitment-input" aria-label={`${dayNames[index]} commitments`} placeholder="School, practice, plans…" value={day.commitments} onChange={(event) => onDay(day.date, 'commitments', event.target.value)}/></td></tr>)}</tbody></table></div>
      </div>}
    </section>
    <div className="section-header planner-list-head"><div><div className="eyebrow">YOUR PLAN</div><h2>Room for real life</h2></div><div className="plan-legend"><span><i className="legend-circle circle-draft"/> Draft</span><span><i className="legend-circle circle-approved"/> Approved</span><span><i className="legend-circle circle-ride"/> Needs ride confirmation</span></div></div>
    {budgetExceeded && <div className="alert alert-warn planner-alert"><CircleHelp size={17}/><div><strong>Known activity costs are above this week’s budget.</strong><span>Current known estimate: ${knownWeeklyCost} CAD against a ${state.weeklyBudget} CAD budget. Some activity costs are still unknown.</span></div></div>}
    {conflicts.length > 0 && <div className="alert alert-error planner-alert"><CircleHelp size={17}/><div><strong>One or more activities need a schedule check.</strong><span>{conflicts[0]}</span></div></div>}
    {activities.length === 0 && <div className="empty-panel"><div className="empty-illustration"><CalendarDays size={29}/><Sparkles size={18}/></div><h3>There’s no plan to fill yet.</h3><p>Choose at least one free window, starting point, and transportation option above. Then we’ll fit a few high-value ideas around your goals and budget.</p><button className="button button-primary" disabled={generating} onClick={() => void onGenerate()}><Sparkles size={16}/> {generating ? 'Thinking through your week…' : 'Build a first draft'}</button></div>}
    <div className="week-list">{state.availability.map((day, index) => { const items = (byDate.get(day.date) ?? []).filter((activity) => activity.status !== 'rejected').sort((a, b) => a.startTime.localeCompare(b.startTime)); return <div className={cx('week-day-row', !day.available && items.length === 0 && 'week-day-muted')} key={day.date}><div className="week-day-label"><strong>{dayNames[index].slice(0, 3)}</strong><span>{formatDate(day.date, { month: 'short', day: 'numeric', timeZone: 'UTC' })}</span><i className={cx(items.length > 0 && 'has-event')}/>{day.available && <button className="day-refresh" onClick={() => onRegenerateDay(day.date)} title={`Regenerate ${dayNames[index]} only`} aria-label={`Regenerate ${dayNames[index]}`}><RefreshCw size={12}/></button>}</div><div className="week-day-content">{items.length ? items.map((activity) => <ActivityCard key={activity.id} activity={activity} onStatus={onStatus} onEdit={onEdit} onReplace={onReplace} onCalendar={onCalendar}/>) : <div className="day-open">{day.available ? <><span className="open-dot"/>Open space · {timeLabel(day.start)}–{timeLabel(day.end)}<span className="day-context-short">{transportOptions.find((option) => option.value === day.transportation)?.label}</span><button className="text-button day-add-button" onClick={() => onRegenerateDay(day.date)}><Plus size={13}/> Find an idea</button></> : <span className="day-unset">Free time not set</span>}</div>}</div></div>; })}</div>
    {blocked.length > 0 && <details className="blocked-panel"><summary><ChevronDown size={15}/> {blocked.length} idea{blocked.length > 1 ? 's' : ''} held back by this week's constraints</summary><div>{blocked.slice(0, 8).map((item) => <p key={item.title}><strong>{item.title}</strong><span>{item.reason}</span></p>)}</div></details>}
    <div className="planner-footer-note"><Sparkles size={15}/><span>Choose experiences that feel right. A skipped plan is useful information, not a missed goal.</span></div>
  </div>;
}

function ActivityCard({ activity, onStatus, onEdit, onReplace, onCalendar }: { activity: Activity; onStatus: (activity: Activity, status: ActivityStatus) => void; onEdit: (activity: Activity) => void; onReplace: (activity: Activity) => void; onCalendar: (activity: Activity) => Promise<Activity | null> }) {
  const [expanded, setExpanded] = useState(false);
  const isRidePending = activity.rideStatus === 'tentative';
  const isDone = activity.status === 'completed';
  return <article className={cx('activity-card', isDone && 'activity-complete', isRidePending && 'activity-pending-ride')}>
    <div className="activity-time"><strong>{timeLabel(activity.startTime)}</strong><span>{durationLabel(activity.durationMinutes)}</span></div>
    <div className="activity-main"><div className="activity-title-row"><h3>{activity.title}</h3>{activity.verification === 'official_source' ? <span className="tag tag-verified"><CheckCircle2 size={12}/> Official source</span> : <span className="tag tag-general">Idea</span>}{activity.calendarStatus === 'synced' && <span className="tag tag-green"><CheckCircle2 size={12}/> Calendar synced</span>}{isRidePending && <span className="tag tag-amber"><MapPin size={12}/> Ride to confirm</span>}</div><p className="activity-desc">{activity.description}</p><div className="activity-details"><span><MapPin size={13}/>{activity.location}</span><span><Clock3 size={13}/>{timeLabel(activity.startTime)}–{timeLabel(activity.endTime)}</span><span><ActivityIcon size={13}/>{activity.estimatedCost === null ? 'Cost varies' : activity.estimatedCost === 0 ? 'Free' : `~$${activity.estimatedCost}`}</span></div><div className="activity-tags">{activity.goals.slice(0, 3).map((goal) => <GoalTag key={goal} goal={goal}/>)}{activity.sourceUrl && <a className="source-link" href={activity.sourceUrl} target="_blank" rel="noreferrer">{activity.sourceName} <ExternalLink size={12}/></a>}</div>
      {expanded && <div className="activity-extra"><div><strong>Why this could matter</strong><p>{activity.why}</p></div><div className="extra-two"><div><strong>Before you go</strong><p>{activity.preparation}</p></div><div><strong>Plan B</strong><p>{activity.backup}</p></div></div><div className="transport-note"><MapPin size={14}/>{activity.rideStatus === 'confirmed' ? 'Ride confirmed for this activity.' : activity.rideStatus === 'tentative' ? 'Confirm a ride before approving or leaving.' : activity.travelMode === 'ride' ? 'A ride is required. This should not be treated as confirmed.' : activity.travelMode === 'at_home' ? 'At home; no transport needed.' : activity.travelMode === 'at_school' ? 'School-area idea; no additional ride assumed.' : 'Check route, conditions, and transport before leaving.'}</div></div>}
    </div>
    <div className="activity-actions"><button className={cx('button button-small', activity.status === 'approved' ? 'button-approved' : 'button-outline')} onClick={() => onStatus(activity, activity.status === 'approved' ? 'planned' : 'approved')} disabled={isDone}><Check size={14}/>{activity.status === 'approved' ? 'Approved' : 'Approve'}</button><button className="icon-button" onClick={() => setExpanded(!expanded)} aria-label={expanded ? 'Hide activity details' : 'Show activity details'}><ChevronDown size={17} className={cx(expanded && 'rotate-180')}/></button><button className="icon-button" onClick={() => onEdit(activity)} aria-label="Edit activity"><Pencil size={16}/></button><button className="icon-button" onClick={() => void onCalendar(activity)} title={activity.calendarStatus === 'synced' ? 'Update Google Calendar event' : 'Add to Google Calendar'} aria-label={`${activity.calendarStatus === 'synced' ? 'Update' : 'Add'} ${activity.title} ${activity.calendarStatus === 'synced' ? 'in' : 'to'} Google Calendar`}><CalendarDays size={16}/></button><button className="icon-button" onClick={() => onReplace(activity)} title="Replace with a fitting idea" aria-label={`Replace ${activity.title}`}><RefreshCw size={16}/></button>{!isDone && <button className="icon-button" onClick={() => onStatus(activity, 'rejected')} title="Remove this idea from your plan" aria-label={`Remove ${activity.title} from your plan`}><X size={16}/></button>}{isDone ? <span className="done-pill"><CheckCircle2 size={14}/> Completed</span> : <button className="button button-complete button-small" onClick={() => onStatus(activity, 'completed')}>Mark done</button>}</div>
  </article>;
}

function ActivityEditor({ activity, availability, onCancel, onSave }: { activity: Activity; availability: DayAvailability[]; onCancel: () => void; onSave: (activity: Activity) => boolean }) {
  const [draft, setDraft] = useState(activity);
  const start = minutesFromTime(draft.startTime);
  const end = minutesFromTime(draft.endTime);
  const selectedDay = availability.find((day) => day.date === draft.date);
  const rideStatus = draft.travelMode !== 'ride' ? 'not_needed' : selectedDay?.transportation === 'confirmed_ride' ? 'confirmed' : selectedDay?.transportation === 'tentative_ride' ? 'tentative' : 'unknown';
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel(); }}><form className="modal-card" onSubmit={(event) => { event.preventDefault(); onSave({ ...draft, durationMinutes: end - start, rideStatus }); }}>
    <div className="modal-heading"><div><div className="eyebrow">EDIT YOUR PLAN</div><h2>Activity details</h2></div><button type="button" className="icon-button" onClick={onCancel} aria-label="Close"><X size={18}/></button></div>
    <label className="field-label">Activity name<input required value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })}/></label>
    <label className="field-label">What you'll do<textarea rows={3} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })}/></label>
    <div className="form-row"><label className="field-label">Date<select value={draft.date} onChange={(event) => setDraft({ ...draft, date: event.target.value })}>{availability.map((day) => <option key={day.date} value={day.date}>{formatDate(day.date, { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' })}</option>)}</select></label><label className="field-label">Start<input type="time" value={draft.startTime} onChange={(event) => setDraft({ ...draft, startTime: event.target.value })}/></label><label className="field-label">End<input type="time" value={draft.endTime} onChange={(event) => setDraft({ ...draft, endTime: event.target.value })}/></label></div>
    <div className="form-row"><label className="field-label">Location<input value={draft.location} onChange={(event) => setDraft({ ...draft, location: event.target.value })}/></label><label className="field-label">Estimated cost<input type="number" min="0" value={draft.estimatedCost ?? ''} placeholder="Varies" onChange={(event) => setDraft({ ...draft, estimatedCost: event.target.value === '' ? null : Number(event.target.value) })}/></label></div>
    {draft.travelMode === 'ride' && <div className={cx('alert', rideStatus === 'unknown' ? 'alert-error' : rideStatus === 'tentative' ? 'alert-warn' : 'alert-success')}><MapPin size={16}/><span>{rideStatus === 'confirmed' ? 'Ride confirmed for this day.' : rideStatus === 'tentative' ? 'Ride is tentative. Confirm before approving.' : 'A ride is not available or confirmed; this activity cannot be saved as scheduled.'}</span></div>}
    <div className="modal-footer"><button type="button" className="button button-outline" onClick={onCancel}>Cancel</button><button className="button button-primary" disabled={end <= start}><Check size={15}/> Save changes</button></div>
  </form></div>;
}

function Explore({ filter, setFilter, onGo }: { filter: string; setFilter: (filter: string) => void; onGo: (page: PageKey) => void }) {
  const filters = ['All', 'Saint-Léonard', 'Edmundston', 'Other nearby', 'At home / school', 'Nature', 'Culture'];
  const general = candidates.filter((candidate) => candidate.verification === 'general');
  const filteredPlaces = placeSuggestions.filter((place) => filter === 'All' || filter === 'Edmundston' || (filter === 'Nature' && place.goals.includes('exploration')) || (filter === 'Culture' && place.goals.includes('culture')));
  const filteredIdeas = general.filter((idea) => filter === 'All' || filter === 'At home / school' || (filter === 'Nature' && idea.goals.includes('exploration')) || (filter === 'Culture' && idea.goals.includes('culture')));
  return <div className="page-wrap explore-page"><PageHeading eyebrow="A LITTLE CLOSER TO HERE" title="Explore your corner of New Brunswick." subtitle="Start with a real local place, or make an everyday moment more meaningful." action={<button className="button button-outline" onClick={() => onGo('planner')}><CalendarDays size={15}/> Plan an experience</button>} />
    <div className="explore-intro"><div className="explore-intro-mark"><Compass size={20}/></div><div><strong>Places and possibilities, with the source attached.</strong><span>Official-source listings are checked against city or provincial pages. Opening times, costs, transit, and seasonal access still need a current check.</span></div></div>
    <div className="filter-row"><div className="filters">{filters.map((item) => <button className={cx('filter-button', filter === item && 'selected')} key={item} onClick={() => setFilter(item)}>{item}</button>)}</div><span className="source-caption"><CheckCircle2 size={14}/> Official sources linked below</span></div>
    {filteredPlaces.length > 0 && <><div className="section-header explore-section-header"><div><div className="eyebrow">LOCAL STARTING POINTS</div><h2>Places worth learning about</h2></div><span className="verified-caption"><span/> Source checked</span></div><div className="place-grid">{filteredPlaces.map((place, index) => <article className="place-card" key={place.id}><div className={`place-art place-art-${index % 4}`}><span className="place-art-label">{place.location.split(',')[0]}</span><div className="place-shape shape-a"/><div className="place-shape shape-b"/><div className="place-art-icon">{place.goals.includes('culture') ? <Star size={20}/> : <Compass size={20}/>}</div></div><div className="place-card-body"><div className="place-source"><CheckCircle2 size={13}/> {place.sourceName} <span>· General listing</span></div><h3>{place.title.replace(/^Explore |^Walk or snowshoe |^Trace one story of |^Browse the /, '')}</h3><p>{place.description}</p><div className="place-meta"><span><MapPin size={13}/>{place.location}</span><span><Clock3 size={13}/>{durationLabel(place.durationMinutes)} suggested</span></div><div className="place-card-footer"><div className="place-tags">{place.goals.slice(0, 2).map((goal) => <GoalTag key={goal} goal={goal}/>)}</div><a href={place.sourceUrl} target="_blank" rel="noreferrer" className="source-link">Check official info <ExternalLink size={13}/></a></div></div></article>)}</div></>}
    {filteredIdeas.length > 0 && <><div className="section-header explore-section-header"><div><div className="eyebrow">GOOD EXPERIENCES CAN BE SIMPLE</div><h2>Ideas that fit your real life</h2></div></div><div className="idea-grid">{filteredIdeas.slice(0, 8).map((idea) => { const Icon = idea.goals.includes('culture') ? Star : idea.goals.includes('english') ? Languages : idea.goals.includes('friendship') ? Users : Sparkles; return <article key={idea.id} className="idea-card"><div className="idea-icon"><Icon size={17}/></div><div className="idea-card-content"><h3>{idea.title}</h3><p>{idea.description}</p><div className="idea-foot"><span>{idea.location}</span><span>{durationLabel(idea.durationMinutes)}</span></div></div></article>; })}</div></>}
    {filteredPlaces.length === 0 && filteredIdeas.length === 0 && <div className="empty-area"><MapPin size={19}/><strong>No verified place suggestions are loaded for {filter} yet.</strong><span>Local ideas will appear here when a reliable municipal, tourism, or organizer source is available.</span></div>}
    <div className="explore-source-note"><CircleHelp size={16}/><p>Public transportation routes, current event schedules, and real-time availability aren’t connected yet. No event, business hours, or transit service is being inferred here.</p><a href="https://edmundston.ca/en/our-city/municipal-facilities/parks-and-outdoor?tmpl=component" target="_blank" rel="noreferrer">City parks & outdoors <ExternalLink size={13}/></a><a href="https://tourismnewbrunswick.ca/edmundston" target="_blank" rel="noreferrer">Tourism Edmundston <ExternalLink size={13}/></a></div>
  </div>;
}

function Journal({ reflections, activities, values, setValues, onSubmit }: { reflections: Reflection[]; activities: Activity[]; values: Partial<Reflection>; setValues: (values: Partial<Reflection>) => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const start = weekStart(localDateInZone());
  const thisReflection = reflections.find((reflection) => reflection.weekStart === start);
  const selectedFocus = values.planningFocus ?? thisReflection?.planningFocus ?? [];
  const completed = activities.filter((activity) => activity.status === 'completed').sort((a, b) => b.date.localeCompare(a.date));
  const questions: Array<[keyof Reflection, string, string]> = [
    ['meaningful', 'What was your most meaningful experience?', 'A small moment counts, too.'],
    ['newConnection', 'Did you meet or connect with someone new?', 'No pressure to measure this. Share what felt natural.'],
    ['englishOutsideComfort', 'When did you use English outside your comfort zone?', 'A question, a story, a new word, or a quiet attempt.'],
    ['cultureLearned', 'What did you learn about Canadian or another culture?', 'Include something that surprised you or made you curious.'],
    ['nextWeek', 'What would you like to try differently next week?', 'Let your next plan learn from this one.'],
    ['enjoyed', 'Which activities did you enjoy most?', 'What made them feel good?'],
    ['obstacles', 'What got in the way of other activities?', 'Transport, energy, timing, interest, or something else.'],
  ];
  const save = (event: FormEvent<HTMLFormElement>) => { onSubmit(event); };
  return <div className="page-wrap journal-page"><PageHeading eyebrow="NOTICE WHAT STAYS WITH YOU" title="Your experience journal." subtitle="An unfinished plan is not a failure. This is a place to notice what mattered and what you want more of." />
    <div className="journal-layout"><section className="panel reflection-panel"><div className="reflection-heading"><div className="reflection-symbol"><BookOpen size={20}/></div><div><div className="eyebrow">WEEKLY CHECK-IN</div><h2>{thisReflection ? 'Update this week’s reflection' : 'A few questions for this week'}</h2><span>{formatWeekRange(start)} · Save only what you want to remember</span></div></div><form onSubmit={save} className="reflection-form">{questions.map(([key, label, hint], index) => <label className="reflection-question" key={key}><span className="question-number">{String(index + 1).padStart(2, '0')}</span><span className="question-main"><strong>{label}</strong><small>{hint}</small><textarea rows={2} value={values[key] as string ?? (thisReflection?.[key] as string) ?? ''} onChange={(event) => setValues({ ...values, [key]: event.target.value })} placeholder="Write a few words…" /></span></label>)}<div className="reflection-focus"><strong>For next week, give a little more room to…</strong><span>These preferences guide the next plan. You can change them any time.</span><div className="reflection-focus-options">{reflectionFocusOptions.map((goal) => <label key={goal} className={cx('focus-option', selectedFocus.includes(goal) && 'focus-selected')}><input type="checkbox" checked={selectedFocus.includes(goal)} onChange={(event) => setValues({ ...values, planningFocus: event.target.checked ? [...selectedFocus, goal] : selectedFocus.filter((item) => item !== goal) })}/><span className="focus-check">{selectedFocus.includes(goal) && <Check size={11}/>}</span>{goalLabels[goal]}</label>)}</div></div><div className="reflection-footer"><span><CheckCircle2 size={14}/> Saved on this device</span><button className="button button-primary"><Check size={15}/> Save reflection</button></div></form></section>
      <aside className="journal-aside"><div className="journal-note"><div className="note-graphic"><span>✳</span><span>✦</span><span>·</span></div><div className="eyebrow">A GENTLE REMINDER</div><h3>You don’t have to do it all.</h3><p>One honest conversation, a new walk, a shared meal. Your year is made of moments that feel like yours.</p></div><div className="panel logged-panel"><div className="panel-header"><div><div className="eyebrow">YOUR RECENT MOMENTS</div><h2>Things you marked done</h2></div><span className="count-badge">{completed.length}</span></div>{completed.length ? <div className="logged-list">{completed.slice(0, 5).map((activity) => <div className="logged-item" key={activity.id}><div className="logged-check"><Check size={13}/></div><div><strong>{activity.title}</strong><span>{formatDate(activity.date)}</span></div></div>)}</div> : <div className="empty-small">Completed activities will show up here. You can add a moment even if it wasn’t planned.</div>}</div></aside></div>
    <section className="reflection-history"><div className="section-header"><div><div className="eyebrow">LOOKING BACK</div><h2>Past reflections</h2></div><span>{reflections.length} saved</span></div>{reflections.filter((reflection) => reflection.weekStart !== start).length ? <div className="reflection-history-grid">{reflections.filter((reflection) => reflection.weekStart !== start).sort((a, b) => b.weekStart.localeCompare(a.weekStart)).map((reflection) => <article className="past-reflection" key={reflection.id}><span className="eyebrow">WEEK OF {formatDate(reflection.weekStart, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).toUpperCase()}</span><p>{reflection.meaningful || reflection.nextWeek || reflection.cultureLearned || 'A week experienced, at your own pace.'}</p><span>{formatDate(reflection.createdAt.slice(0, 10), { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</span></article>)}</div> : <div className="empty-history">Your past reflections will gather here as the weeks go by.</div>}</section>
  </div>;
}

function Progress({ state, activities }: { state: AppState; activities: Activity[] }) {
  const completed = activities.filter((activity) => activity.status === 'completed');
  const groups: Array<{ key: GoalKey; title: string; desc: string }> = [
    { key: 'english', title: 'English confidence', desc: 'Real conversations and small challenges outside your comfort zone.' },
    { key: 'friendship', title: 'Meaningful connection', desc: 'Shared experiences and relationships that grow naturally.' },
    { key: 'culture', title: 'Acadian & Canadian culture', desc: 'Local traditions, food, language, history, and everyday life.' },
    { key: 'diversity', title: 'Cultural diversity', desc: 'Curiosity about the many communities and perspectives around you.' },
    { key: 'exploration', title: 'Local discovery', desc: 'Places, outdoor time, and a growing sense of where you are.' },
    { key: 'development', title: 'Personal growth', desc: 'Independence, confidence, and trying something new at your pace.' },
    { key: 'academic', title: 'Learning & curiosity', desc: 'Ideas, projects, and questions you want to follow further.' },
  ];
  const weeks = new Set(activities.filter((activity) => activity.status === 'completed').map((activity) => weekOf(activity.date)));
  const milestones = completed.slice().sort((a, b) => a.date.localeCompare(b.date)).slice(-5).reverse();
  return <div className="page-wrap progress-page"><PageHeading eyebrow="A YEAR THAT’S YOURS" title="Progress, in experiences." subtitle="Notice the directions you're growing in. This isn't a score of how social or productive you are." action={<div className="progress-summary"><span className="progress-stat">{weeks.size}<small>active weeks</small></span><span className="progress-stat">{completed.length}<small>moments logged</small></span></div>} />
    <div className="progress-highlight"><div className="progress-highlight-icon"><TrendingUp size={18}/></div><div><strong>Showing what you’ve actually recorded</strong><p>Only completed activities count here. Plans and reflections do not become progress until you choose to record an experience.</p></div><span className="highlight-mark">✳</span></div>
    <div className="section-header goal-section-head"><div><div className="eyebrow">YOUR NORTH STARS</div><h2>Experience areas</h2></div><span className="progress-source"><CircleHelp size={14}/> Completed experiences only</span></div><div className="goals-grid">{groups.map(({ key, title, desc }, index) => { const count = completed.filter((activity) => activity.goals.includes(key)).length; const priority = state.profile.goals.find((goal) => goal.key === key)?.priority ?? 3; const Icon = categoryMeta[key].icon; return <article className="goal-progress-card" key={key}><div className="goal-card-top"><span className={`goal-card-icon goal-icon-${key}`}><Icon size={18}/></span><span className="goal-priority">{priority >= 5 ? 'Very high' : priority === 4 ? 'High' : priority === 3 ? 'Medium' : 'Personal'}</span></div><h3>{title}</h3><p>{desc}</p><div className="goal-progress-bottom"><div className="progress-track"><span style={{ width: `${count ? Math.min(100, 23 + count * 16) : 0}%`, background: categoryMeta[key].color }}/></div><span>{count} {count === 1 ? 'experience' : 'experiences'}</span></div><span className="goal-card-index">0{index + 1}</span></article>; })}</div>
    <div className="progress-bottom-grid"><section className="panel milestone-panel"><div className="panel-header"><div><div className="eyebrow">LITTLE FIRSTS, BIG MEMORIES</div><h2>Recent milestones</h2></div><span className="count-badge">{completed.length}</span></div>{milestones.length ? <div className="milestone-list">{milestones.map((activity, index) => <div className="milestone-item" key={activity.id}><div className="milestone-line"><span className="milestone-dot"/><i/></div><div className="milestone-copy"><div className="milestone-date">{formatDate(activity.date, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</div><strong>{activity.title}</strong><span>{goalSentence(activity)}</span></div><span className="milestone-number">{String(milestones.length - index).padStart(2, '0')}</span></div>)}</div> : <EmptyInline icon={<Star size={18}/>} title="Your timeline starts with your first logged moment." body="Complete an activity or add a meaningful experience from your week." />}</section>
      <section className="panel monthly-panel"><div className="panel-header"><div><div className="eyebrow">THE BIGGER PICTURE</div><h2>Your exchange year</h2></div><span className="month-counter">{state.profile.exchangeMonths} mo</span></div><div className="year-visual"><div className="year-ring"><span><strong>{state.profile.exchangeMonths}</strong><small>months</small></span></div><div><strong>Keep noticing.</strong><p>Each week can look different. Your path doesn't need to match anyone else's.</p></div></div><div className="monthly-facts"><div><span>Based near</span><strong>{state.profile.homeLocation}</strong></div><div><span>Weeks with a saved experience</span><strong>{weeks.size}</strong></div></div></section></div>
  </div>;
}

function Settings({ state, serverStatus, onServerLogin, onServerLogout, onCalendarConnect, onCalendarDisconnect, onDeleteServerData, onProfile, onGoals, onExport, onReset }: {
  state: AppState; serverStatus: ServerStatus; onServerLogin: (password: string) => Promise<void>; onServerLogout: () => Promise<void>;
  onCalendarConnect: () => void; onCalendarDisconnect: () => Promise<void>; onDeleteServerData: () => Promise<void>;
  onProfile: (key: keyof AppState['profile'], value: AppState['profile'][keyof AppState['profile']]) => void;
  onGoals: (goals: AppState['profile']['goals']) => void; onExport: () => void; onReset: () => Promise<void> | void;
}) {
  const [interestInput, setInterestInput] = useState('');
  const [serverPassword, setServerPassword] = useState('');
  const [serverLogging, setServerLogging] = useState(false);
  const [serverError, setServerError] = useState('');
  const updateGoal = (key: GoalKey, priority: number) => onGoals(state.profile.goals.map((goal) => goal.key === key ? { ...goal, priority } : goal));
  const addInterest = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const value = interestInput.trim(); if (value && !state.profile.interests.includes(value)) onProfile('interests', [...state.profile.interests, value]); setInterestInput(''); };
  const removeInterest = (value: string) => onProfile('interests', state.profile.interests.filter((interest) => interest !== value));
  const submitServerLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setServerLogging(true); setServerError('');
    try { await onServerLogin(serverPassword); setServerPassword(''); }
    catch (error) { setServerError(error instanceof Error ? error.message : 'Could not connect to your private server.'); }
    finally { setServerLogging(false); }
  };
  return <div className="page-wrap settings-page"><PageHeading eyebrow="MAKE IT FIT YOU" title="Your settings." subtitle="Your profile shapes the ideas you’ll see. Edit it whenever your year changes." />
    <div className="settings-layout"><aside className="settings-nav"><a href="#profile"><Users size={16}/>Personal profile</a><a href="#goals"><GoalIcon size={16}/>Goal priorities</a><a href="#preferences"><Zap size={16}/>Planning preferences</a><a href="#server"><Home size={16}/>Private server</a><a href="#ai"><Sparkles size={16}/>AI planning</a><a href="#calendar"><CalendarDays size={16}/>Google Calendar</a><a href="#privacy"><Heart size={16}/>Privacy & data</a></aside><div className="settings-main">
      <section id="profile" className="settings-section panel"><div className="settings-section-heading"><div className="settings-section-icon"><Users size={18}/></div><div><h2>Personal profile</h2><p>A few details help keep suggestions relevant.</p></div></div><div className="settings-form-grid"><label className="field-label">Name<input value={state.profile.name === 'Your name' ? '' : state.profile.name} placeholder="What should we call you?" onChange={(event) => onProfile('name', event.target.value || 'Your name')}/></label><label className="field-label">Country of origin<input value={state.profile.countryOfOrigin} onChange={(event) => onProfile('countryOfOrigin', event.target.value)}/></label><label className="field-label">Current country<input value={state.profile.currentCountry} onChange={(event) => onProfile('currentCountry', event.target.value)}/></label><label className="field-label">Home location<input value={state.profile.homeLocation} onChange={(event) => onProfile('homeLocation', event.target.value)}/></label><label className="field-label">School area<input value={state.profile.schoolLocation} onChange={(event) => onProfile('schoolLocation', event.target.value)}/></label><label className="field-label">Exchange duration<input type="number" min="1" max="24" value={state.profile.exchangeMonths} onChange={(event) => onProfile('exchangeMonths', Math.max(1, Number(event.target.value)))}/></label></div><div className="interest-block"><div className="field-label">Interests <span>These guide personalized ideas.</span></div><div className="interest-chips">{state.profile.interests.map((interest) => <span className="interest-chip" key={interest}>{interest}<button onClick={() => removeInterest(interest)} aria-label={`Remove ${interest}`}><X size={13}/></button></span>)}</div><form onSubmit={addInterest} className="add-interest"><input value={interestInput} onChange={(event) => setInterestInput(event.target.value)} placeholder="Add an interest…"/><button className="button button-outline button-small" disabled={!interestInput.trim()}><Plus size={14}/> Add</button></form></div></section>
      <section id="goals" className="settings-section panel"><div className="settings-section-heading"><div className="settings-section-icon icon-lime"><GoalIcon size={18}/></div><div><h2>Goal priorities</h2><p>Move the slider to show what matters most to you right now.</p></div></div><div className="goal-settings-list">{state.profile.goals.map((goal) => <label key={goal.key} className="goal-setting-row"><span className={`goal-card-icon goal-icon-${goal.key}`}>{(() => { const Icon = categoryMeta[goal.key].icon; return <Icon size={17}/>; })()}</span><span className="goal-setting-name">{goalLabels[goal.key]}</span><input type="range" min="1" max="5" step="1" value={goal.priority} onChange={(event) => updateGoal(goal.key, Number(event.target.value))}/><span className="priority-label">{goal.priority >= 5 ? 'Very high' : goal.priority === 4 ? 'High' : goal.priority === 3 ? 'Medium' : goal.priority === 2 ? 'Low' : 'Optional'}</span></label>)}</div><p className="subtle-note"><Heart size={14}/> Friendship stays about shared experiences, never the number of people you contact.</p></section>
      <section id="preferences" className="settings-section panel"><div className="settings-section-heading"><div className="settings-section-icon icon-amber"><Zap size={18}/></div><div><h2>Planning preferences</h2><p>Your weekly budget and the pace that feels right.</p></div></div><div className="settings-form-grid"><label className="field-label">Weekly activity budget (CAD)<div className="input-prefix"><span>$</span><input type="number" min="0" value={state.profile.weeklyBudget} onChange={(event) => onProfile('weeklyBudget', Math.max(0, Number(event.target.value)))}/></div></label><label className="field-label">Activity intensity<select value={state.profile.activityIntensity} onChange={(event) => onProfile('activityIntensity', event.target.value as AppState['profile']['activityIntensity'])}><option value="gentle">Gentle · leave lots of room</option><option value="balanced">Balanced · a few meaningful plans</option><option value="adventurous">Adventurous · more new experiences</option></select></label><label className="field-label">Time zone<input value={state.profile.timezone} disabled/><small className="field-help">Used for activity times and calendar links.</small></label></div></section>
      <section id="server" className="settings-section panel"><div className="settings-section-heading"><div className="settings-section-icon icon-blue"><Home size={18}/></div><div><h2>Private server & database</h2><p>Optional password-protected SQLite storage on your server.</p></div></div><div className="connection-card"><div className="connection-indicator"><span className={cx('connection-dot', serverStatus.authenticated && 'connection-active')}/><div><strong>{serverStatus.checking ? 'Checking server…' : !serverStatus.available ? 'Server is not running' : !serverStatus.authAvailable ? 'Server login is not configured' : serverStatus.authenticated ? 'Private server connected' : 'Private server available'}</strong><span>{serverStatus.authenticated ? 'Profile, availability, activities, and reflections sync to the server database. Browser storage remains available offline.' : !serverStatus.available ? 'You can keep using Exchange Quest with data stored only in this browser. Run the server to enable SQLite sync, AI, and OAuth.' : !serverStatus.authAvailable ? 'Set APP_PASSWORD and SESSION_SECRET in the server environment, then restart it.' : 'Sign in to sync your Exchange Quest data to your password-protected server.'}</span></div></div>{serverStatus.authenticated ? <button className="button button-outline button-small" onClick={() => void onServerLogout()}><X size={14}/> Disconnect</button> : serverStatus.authAvailable ? <form className="server-login" onSubmit={(event) => void submitServerLogin(event)}><input type="password" value={serverPassword} onChange={(event) => setServerPassword(event.target.value)} autoComplete="current-password" placeholder="Server password" aria-label="Server password"/><button className="button button-primary button-small" disabled={serverLogging || !serverPassword}>{serverLogging ? 'Connecting…' : 'Connect'}</button></form> : null}</div>{serverError && <div className="inline-error" role="alert">{serverError}</div>}{serverStatus.syncError && <div className="inline-error" role="alert">The last server sync failed. Your latest data is still saved in this browser.</div>}</section>
      <section id="ai" className="settings-section panel"><div className="settings-section-heading"><div className="settings-section-icon"><Sparkles size={18}/></div><div><h2>AI planning</h2><p>AI can rank only activities that the local engine has already found feasible.</p></div></div><div className="connection-card"><div className="connection-indicator"><span className={cx('connection-dot', serverStatus.authenticated && serverStatus.aiConfigured && 'connection-active')}/><div><strong>{serverStatus.authenticated && serverStatus.aiConfigured ? `AI ranking ready · ${serverStatus.aiProvider}` : 'Local planning is active'}</strong><span>Schedule, budget, location, and transport checks stay deterministic. After server sign-in, AI receives a reduced profile, this week's time/transport context, feasible ideas, and recent reflection answers.</span></div></div><div className="connection-actions"><span className={cx('tag', serverStatus.authenticated && serverStatus.aiConfigured ? 'tag-green' : 'tag-neutral')}>{serverStatus.authenticated && serverStatus.aiConfigured ? 'Configured' : 'AI not connected'}</span></div></div><p className="subtle-note"><CircleHelp size={14}/> Provider keys stay on the server. Configure Anthropic or OpenAI through server environment variables.</p></section>
      <section id="calendar" className="settings-section panel"><div className="settings-section-heading"><div className="settings-section-icon icon-blue"><CalendarDays size={18}/></div><div><h2>Google Calendar</h2><p>Connect with a server-side OAuth flow and the calendar events scope.</p></div></div><div className="connection-card"><div className="connection-indicator"><span className={cx('connection-dot', serverStatus.googleConnected && 'connection-active')}/><div><strong>{serverStatus.googleConnected ? 'Google Calendar connected' : 'Calendar links are ready'}</strong><span>{serverStatus.googleConnected ? 'Activities can sync, update, and remove duplicate-checked events from the server.' : serverStatus.googleConfigured && serverStatus.authenticated ? 'Connect to sync approved plans. OAuth tokens stay encrypted in the server database.' : serverStatus.googleConfigured ? 'Connect to your private server first.' : 'OAuth credentials are not configured. Per-activity Calendar links and .ics export still work.'}</span></div></div><div className="connection-actions">{serverStatus.googleConnected ? <button className="button button-danger-outline button-small" onClick={() => void onCalendarDisconnect()}><X size={14}/> Disconnect Google Calendar</button> : serverStatus.googleConfigured && serverStatus.authenticated ? <button className="button button-primary button-small" onClick={onCalendarConnect}><CalendarDays size={14}/> Connect Google Calendar</button> : <span className="tag tag-neutral">{serverStatus.googleConfigured ? 'Sign in first' : 'Not connected'}</span>}</div></div><p className="subtle-note"><CircleHelp size={14}/> If OAuth is unavailable, activity buttons open Google Calendar event links and approved activities can be exported as an .ics file.</p></section>
      <section id="privacy" className="settings-section panel"><div className="settings-section-heading"><div className="settings-section-icon icon-coral"><Heart size={18}/></div><div><h2>Privacy & your data</h2><p>Choose browser-only storage or connect your private server.</p></div></div><div className="privacy-actions"><div><strong>{serverStatus.authenticated ? 'Saved in this browser and synced to your private server' : 'Saved on this device'}</strong><span>Browser storage keeps working offline. When connected, app data is stored in the password-protected SQLite server. AI ranking sends a reduced profile, feasible candidate list, and recent reflection answers to your configured provider.</span></div><button className="button button-outline button-small" onClick={onExport}><Download size={15}/> Download backup</button></div>{serverStatus.authenticated && <div className="privacy-actions privacy-delete"><div><strong>Delete server data & sign out</strong><span>Removes server profile, plans, reflections, encrypted Calendar tokens, and Exchange Quest synced Calendar events. Your browser copy remains and can be synced again if you reconnect.</span></div><button className="button button-danger-outline button-small" onClick={() => void onDeleteServerData()}><Trash2 size={15}/> Delete server data</button></div>}<div className="privacy-actions privacy-delete"><div><strong>Delete local data</strong><span>Remove the profile, weekly plan, and reflections from this browser. Server data is managed separately.</span></div><button className="button button-danger-outline button-small" onClick={onReset}><Trash2 size={15}/> Delete my data</button></div></section>
    </div></div>
  </div>;
}
