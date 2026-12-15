import type { Activity, Candidate, DayAvailability, GoalKey, Profile, TransportStatus } from './types.ts';
import { minutesFromTime } from './date.ts';

export interface PlanningResult {
  activities: Activity[];
  blocked: Array<{ title: string; reason: string }>;
}

export interface PlanningPreferences {
  weeklyBudget?: number;
  energy?: 'low' | 'medium' | 'high';
  focusGoals?: GoalKey[];
  candidateOrder?: string[];
}

function transportFeasible(mode: Candidate['travelMode'], status: TransportStatus): { ok: boolean; rideStatus: Activity['rideStatus']; reason?: string } {
  if (mode === 'at_home' || mode === 'at_school') return { ok: true, rideStatus: 'not_needed' };
  if (mode === 'walking' || mode === 'cycling') {
    return status === 'walk_cycle'
      ? { ok: true, rideStatus: 'not_needed' }
      : { ok: false, rideStatus: 'unknown', reason: 'Walking or cycling is not enabled for this day.' };
  }
  if (mode === 'public_transit') {
    return status === 'public_transit'
      ? { ok: true, rideStatus: 'not_needed' }
      : { ok: false, rideStatus: 'unknown', reason: 'Verified public transportation is not available for this day.' };
  }
  if (status === 'confirmed_ride') return { ok: true, rideStatus: 'confirmed' };
  if (status === 'tentative_ride') return { ok: true, rideStatus: 'tentative' };
  return { ok: false, rideStatus: 'unknown', reason: status === 'no_ride' ? 'No ride is available.' : 'A ride has not been confirmed.' };
}

function candidateFitsDay(candidate: Candidate, day: DayAvailability): { ok: boolean; rideStatus: Activity['rideStatus']; reason?: string } {
  if (day.startingPoint === 'unknown') return { ok: false, rideStatus: 'unknown', reason: 'Set whether you will be at home, at school, or elsewhere that day.' };
  if (candidate.travelMode === 'at_home' && day.startingPoint !== 'home') return { ok: false, rideStatus: 'unknown', reason: 'This idea happens at home; set this day’s starting point to home.' };
  if (candidate.travelMode === 'at_school' && day.startingPoint !== 'school') return { ok: false, rideStatus: 'unknown', reason: 'This idea is school-based; set this day’s starting point to school.' };
  return transportFeasible(candidate.travelMode, day.transportation);
}

export function scoreCandidate(candidate: Candidate, profile: Profile, previousGroups: Set<string>, recentTitles: Set<string>, weeklyBudget = profile.weeklyBudget, energy: 'low' | 'medium' | 'high' = 'medium', focusGoals: GoalKey[] = []): number {
  const goalByKey = new Map(profile.goals.map((goal) => [goal.key, goal.priority]));
  const priority = (key: GoalKey) => (goalByKey.get(key) ?? 3) / 5;
  const goalScore = (candidate.goals.includes('english') ? priority('english') * 25 : 0)
    + (candidate.goals.includes('friendship') ? priority('friendship') * 25 : 0)
    + (candidate.goals.some((key) => key === 'culture' || key === 'diversity') ? Math.max(priority('culture'), priority('diversity')) * 20 : 0)
    + (candidate.goals.some((key) => key === 'development' || key === 'academic') ? Math.max(priority('development'), priority('academic')) * 5 : 0);
  const interestMatches = candidate.interests.filter((interest) => profile.interests.includes(interest)).length;
  const interestScore = Math.min(10, interestMatches * 6);
  const exchangeScore = ((candidate.exchangeValue ?? 3) / 5) * 15;
  const affordabilityScore = candidate.estimatedCost === null ? 3 : candidate.estimatedCost === 0 ? 12 : candidate.estimatedCost <= weeklyBudget / 2 ? 8 : 2;
  const accessScore = candidate.travelMode === 'at_home' || candidate.travelMode === 'at_school' ? 5 : candidate.travelMode === 'ride' ? -2 : 1;
  const timeScore = candidate.durationMinutes <= 30 ? 5 : candidate.durationMinutes <= 60 ? 3 : candidate.durationMinutes <= 90 ? 1 : 0;
  const varietyScore = previousGroups.has(candidate.varietyGroup) ? 0 : 8;
  const repetitionPenalty = recentTitles.has(candidate.title) ? 30 : 0;
  const energyAdjustment = energy === 'low' && candidate.durationMinutes > 60 ? -14 : energy === 'high' && candidate.durationMinutes >= 90 ? 5 : 0;
  const reflectionFocus = candidate.goals.some((goal) => focusGoals.includes(goal)) ? 12 : 0;
  return Math.round(goalScore + interestScore + exchangeScore + affordabilityScore + accessScore + timeScore + varietyScore + energyAdjustment + reflectionFocus - repetitionPenalty);
}

function formatEnd(start: string, duration: number): string {
  const end = minutesFromTime(start) + duration;
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

function stableId(value: string): string {
  return `activity-${value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')}-${Math.random().toString(36).slice(2, 8)}`;
}

export function generateWeekPlan(
  candidates: Candidate[], profile: Profile, availability: DayAvailability[], recent: Activity[] = [], limit = 4, preferences: PlanningPreferences = {},
): PlanningResult {
  const weeklyBudget = preferences.weeklyBudget ?? profile.weeklyBudget;
  const weeklyEnergy = preferences.energy ?? 'medium';
  const latestDate = availability.map((day) => day.date).sort().at(-1);
  const cutoff = latestDate ? new Date(`${latestDate}T12:00:00Z`) : new Date();
  cutoff.setUTCDate(cutoff.getUTCDate() - 21);
  const recentCutoff = cutoff.toISOString().slice(0, 10);
  const recentTitles = new Set(recent.filter((activity) => ['completed', 'skipped', 'rejected'].includes(activity.status) && activity.date >= recentCutoff).map((activity) => activity.title));
  const blocked: PlanningResult['blocked'] = [];
  const daySlots = availability.filter((day) => day.available).map((day) => ({
    day,
    start: minutesFromTime(day.start),
    end: minutesFromTime(day.end),
  }));
  if (daySlots.length === 0) {
    return { activities: [], blocked: [{ title: 'Weekly availability', reason: 'Choose at least one day and a free time window before creating a schedule.' }] };
  }

  const planned: Activity[] = [];
  const usedGroups = new Set<string>();
  const usedDays = new Set(recent.filter((activity) => activity.status === 'completed').map((activity) => activity.date));
  const reservedCost = recent.filter((activity) => ['completed', 'planned', 'approved'].includes(activity.status) && availability.some((day) => day.date === activity.date)).reduce((sum, activity) => sum + (activity.estimatedCost ?? 0), 0);
  let plannedCost = 0;
  const remaining = candidates.filter((candidate) => {
    if (recentTitles.has(candidate.title)) {
      blocked.push({ title: candidate.title, reason: 'Suggested recently; the planner is giving this week more variety.' });
      return false;
    }
    return true;
  });

  while (planned.length < limit && remaining.length > 0) {
    const feasible = remaining.flatMap((candidate) => {
      const slot = daySlots.find((item) => {
        if (usedDays.has(item.day.date)) return false;
        if (candidate.travelMode === 'at_school' && [0, 6].includes(new Date(`${item.day.date}T12:00:00`).getDay())) return false;
        if (item.end - item.start < candidate.durationMinutes) return false;
        return candidateFitsDay(candidate, item.day).ok;
      });
      if (!slot) return [];
      const energy = weeklyEnergy === 'low' || slot.day.energy === 'low' ? 'low' : weeklyEnergy === 'high' && slot.day.energy === 'high' ? 'high' : 'medium';
      return [{ candidate, slot, score: scoreCandidate(candidate, profile, usedGroups, recentTitles, weeklyBudget, energy, preferences.focusGoals), transport: candidateFitsDay(candidate, slot.day), energy }];
    }).sort((a, b) => {
      const order = preferences.candidateOrder ?? [];
      const aRank = order.indexOf(a.candidate.id);
      const bRank = order.indexOf(b.candidate.id);
      const aBonus = aRank < 0 || order.length === 0 ? 0 : ((order.length - aRank) / order.length) * 18;
      const bBonus = bRank < 0 || order.length === 0 ? 0 : ((order.length - bRank) / order.length) * 18;
      return (b.score + bBonus) - (a.score + aBonus);
    });
    const chosen = feasible[0];
    if (!chosen) break;
    const { candidate, slot: selected, score, transport: feasibleTransport } = chosen;
    remaining.splice(remaining.indexOf(candidate), 1);
    if (!feasibleTransport.ok) continue;
    if (candidate.estimatedCost !== null && reservedCost + plannedCost + candidate.estimatedCost > weeklyBudget) {
      blocked.push({ title: candidate.title, reason: 'Adding this known cost would exceed the weekly budget.' });
      continue;
    }
    const startTime = selected.day.start;
    usedDays.add(selected.day.date);
    usedGroups.add(candidate.varietyGroup);
    plannedCost += candidate.estimatedCost ?? 0;
    planned.push({
      id: stableId(candidate.id), title: candidate.title, description: candidate.description,
      date: selected.day.date, startTime, endTime: formatEnd(startTime, candidate.durationMinutes),
      durationMinutes: candidate.durationMinutes, location: candidate.location,
      estimatedCost: candidate.estimatedCost, costNote: candidate.costNote,
      travelMode: candidate.travelMode, rideStatus: feasibleTransport.rideStatus,
      goals: candidate.goals, preparation: candidate.preparation, backup: candidate.backup,
      why: candidate.why, verification: candidate.verification, sourceUrl: candidate.sourceUrl,
      sourceName: candidate.sourceName, status: feasibleTransport.rideStatus === 'tentative' ? 'planned' : 'planned',
      calendarStatus: 'not_synced', score,
    });
  }
  if (planned.length < limit) {
    for (const candidate of remaining) {
      if (blocked.some((item) => item.title === candidate.title)) continue;
      const transport = daySlots.map((slot) => candidateFitsDay(candidate, slot.day));
      const canTravel = transport.some((item) => item.ok);
      const hasRoom = daySlots.some((slot) => slot.end - slot.start >= candidate.durationMinutes);
      const reason = !hasRoom ? 'The activity is longer than the available time window.'
        : !canTravel ? transport.find((item) => item.reason)?.reason ?? 'Transportation is not available for this activity.'
          : candidate.estimatedCost !== null && reservedCost + plannedCost + candidate.estimatedCost > weeklyBudget ? 'Adding this known cost would exceed the weekly budget.'
            : 'Another activity already uses the available time on that day.';
      blocked.push({ title: candidate.title, reason });
    }
  }
  return { activities: planned, blocked };
}

export function getFeasibleCandidates(
  candidates: Candidate[], availability: DayAvailability[], recent: Activity[] = [], weeklyBudget = 0,
): Candidate[] {
  const latestDate = availability.map((day) => day.date).sort().at(-1);
  const cutoffDate = latestDate ? new Date(`${latestDate}T12:00:00Z`) : new Date();
  cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 21);
  const recentCutoff = cutoffDate.toISOString().slice(0, 10);
  const recentlyUsed = new Set(recent.filter((activity) => ['completed', 'skipped', 'rejected'].includes(activity.status) && activity.date >= recentCutoff).map((activity) => activity.title));
  const completedDates = new Set(recent.filter((activity) => activity.status === 'completed').map((activity) => activity.date));
  const reservedCost = recent.filter((activity) => ['completed', 'planned', 'approved'].includes(activity.status) && availability.some((day) => day.date === activity.date)).reduce((sum, activity) => sum + (activity.estimatedCost ?? 0), 0);
  return candidates.filter((candidate) => {
    if (recentlyUsed.has(candidate.title) || (candidate.estimatedCost !== null && reservedCost + candidate.estimatedCost > weeklyBudget)) return false;
    return availability.some((day) => {
      if (!day.available || completedDates.has(day.date) || minutesFromTime(day.end) - minutesFromTime(day.start) < candidate.durationMinutes) return false;
      if (candidate.travelMode === 'at_school' && [0, 6].includes(new Date(`${day.date}T12:00:00`).getDay())) return false;
      return candidateFitsDay(candidate, day).ok;
    });
  });
}

export function validateSchedule(activities: Activity[], availability: DayAvailability[]): string[] {
  const errors: string[] = [];
  const availabilityByDate = new Map(availability.map((day) => [day.date, day]));
  const byDay = new Map<string, Activity[]>();
  for (const activity of activities) {
    const day = availabilityByDate.get(activity.date);
    if (!day?.available) errors.push(`${activity.title} is outside an available day.`);
    else if (minutesFromTime(activity.startTime) < minutesFromTime(day.start) || minutesFromTime(activity.endTime) > minutesFromTime(day.end)) errors.push(`${activity.title} is outside the available time window.`);
    const list = byDay.get(activity.date) ?? [];
    list.push(activity);
    byDay.set(activity.date, list);
    if (activity.travelMode === 'ride') {
      if (!day || (day.transportation !== 'confirmed_ride' && day.transportation !== 'tentative_ride')) errors.push(`${activity.title} requires a ride that is not available or confirmed.`);
      else if (day.startingPoint === 'unknown') errors.push(`${activity.title} needs a known starting point for transportation.`);
      else if (day.transportation === 'confirmed_ride' && activity.rideStatus !== 'confirmed') errors.push(`${activity.title} ride status needs to be refreshed.`);
      else if (day.transportation === 'tentative_ride' && activity.rideStatus !== 'tentative') errors.push(`${activity.title} must stay labeled as requiring ride confirmation.`);
    }
    if ((activity.travelMode === 'walking' || activity.travelMode === 'cycling') && day?.transportation !== 'walk_cycle') errors.push(`${activity.title} requires walking or cycling to be available that day.`);
    if ((activity.travelMode === 'walking' || activity.travelMode === 'cycling') && day?.startingPoint === 'unknown') errors.push(`${activity.title} needs a known starting point before it can be scheduled.`);
    if (activity.travelMode === 'public_transit' && day?.transportation !== 'public_transit') errors.push(`${activity.title} requires verified public transportation for that day.`);
    if (activity.travelMode === 'at_home' && day?.startingPoint !== 'home') errors.push(`${activity.title} takes place at home but this day is not marked as starting from home.`);
    if (activity.travelMode === 'at_school' && day?.startingPoint !== 'school') errors.push(`${activity.title} is school-based but this day is not marked as starting from school.`);
    if (activity.travelMode === 'at_school' && [0, 6].includes(new Date(`${activity.date}T12:00:00`).getDay())) errors.push(`${activity.title} is a school-based idea and cannot be scheduled on a weekend.`);
  }
  for (const [date, list] of byDay) {
    const sorted = [...list].sort((a, b) => a.startTime.localeCompare(b.startTime));
    for (let index = 1; index < sorted.length; index += 1) {
      if (sorted[index].startTime < sorted[index - 1].endTime) errors.push(`Activities overlap on ${date}.`);
    }
  }
  return errors;
}
