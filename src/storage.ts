import { addDays, datesForWeek, localDateInZone, weekStart } from './date';
import { defaultProfile } from './data';
import type { AppState, DayAvailability, TransportStatus } from './types';

const STORAGE_KEY = 'exchange-quest:v1';

export function defaultAvailability(start = weekStart()): DayAvailability[] {
  return datesForWeek(start).map((date, index) => ({
    date,
    available: false,
    start: index < 5 ? '16:00' : '10:00',
    end: index < 5 ? '19:00' : '17:00',
    transportation: 'unknown' as TransportStatus,
    startingPoint: 'unknown',
    commitments: '',
    energy: 'medium' as const,
  }));
}

export function createInitialState(): AppState {
  return {
    profile: structuredClone(defaultProfile),
    availability: defaultAvailability(),
    weeklyBudget: defaultProfile.weeklyBudget,
    weeklyEnergy: 'medium',
    weeklyNotes: '',
    activities: [],
    reflections: [],
    dismissedWelcome: false,
  };
}

export function loadState(): AppState {
  if (typeof window === 'undefined') return createInitialState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialState();
    const saved = JSON.parse(raw) as Partial<AppState>;
    const initial = createInitialState();
    const currentWeek = weekStart(localDateInZone());
    const availability = Array.isArray(saved.availability) ? saved.availability : initial.availability;
    const savedWeek = availability[0]?.date;
    return {
      ...initial,
      ...saved,
      profile: { ...initial.profile, ...saved.profile, goals: saved.profile?.goals ?? initial.profile.goals, interests: saved.profile?.interests ?? initial.profile.interests },
      availability: savedWeek === currentWeek ? availability : defaultAvailability(currentWeek),
      weeklyBudget: saved.weeklyBudget ?? saved.profile?.weeklyBudget ?? initial.weeklyBudget,
      weeklyEnergy: saved.weeklyEnergy ?? initial.weeklyEnergy,
      weeklyNotes: saved.weeklyNotes ?? initial.weeklyNotes,
      activities: Array.isArray(saved.activities) ? saved.activities : [],
      reflections: Array.isArray(saved.reflections) ? saved.reflections : [],
    };
  } catch {
    return createInitialState();
  }
}

export function saveState(state: AppState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.error('Could not save Exchange Quest data locally.', error);
  }
}

export function clearSavedState(): boolean {
  try { window.localStorage.removeItem(STORAGE_KEY); return true; }
  catch (error) { console.error('Could not clear Exchange Quest data from this browser.', error); return false; }
}

export function resetCurrentWeekAvailability(transportation: TransportStatus = 'unknown'): DayAvailability[] {
  return defaultAvailability().map((day) => ({ ...day, transportation }));
}

export function carryAvailabilityForward(days: DayAvailability[]): DayAvailability[] {
  const current = weekStart(localDateInZone());
  const offset = datesForWeek(current);
  return days.map((day, index) => ({ ...day, date: offset[index] ?? addDays(current, index) }));
}

export function exportJson(state: AppState): void {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'exchange-quest-data.json';
  link.click();
  URL.revokeObjectURL(url);
}
