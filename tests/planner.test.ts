import test from 'node:test';
import assert from 'node:assert/strict';
import { candidates, defaultProfile } from '../src/data.ts';
import { generateWeekPlan, getFeasibleCandidates, scoreCandidate, validateSchedule } from '../src/plannerEngine.ts';
import type { Activity, DayAvailability } from '../src/types.ts';

function day(date: string, transportation: DayAvailability['transportation'], start = '16:00', end = '20:00'): DayAvailability {
  return { date, available: true, start, end, transportation, startingPoint: 'home', commitments: '', energy: 'medium' };
}

function activity(overrides: Partial<Activity> = {}): Activity {
  return {
    id: 'a1', title: 'Test activity', description: '', date: '2026-12-14', startTime: '16:00', endTime: '17:00',
    durationMinutes: 60, location: 'At home', estimatedCost: 0, costNote: 'Free', travelMode: 'at_home', rideStatus: 'not_needed',
    goals: ['culture'], preparation: '', backup: '', why: '', verification: 'general', status: 'planned',
    calendarStatus: 'not_synced', score: 50, ...overrides,
  };
}

test('unknown transportation never schedules a ride-dependent activity', () => {
  const rideIdeas = candidates.filter((item) => item.travelMode === 'ride');
  const result = generateWeekPlan(rideIdeas, structuredClone(defaultProfile), [day('2026-12-14', 'unknown')]);
  assert.equal(result.activities.length, 0);
  assert.ok(result.blocked.every((item) => /ride|transport/i.test(item.reason)));
  assert.ok(result.activities.every((item) => item.rideStatus !== 'confirmed'));
});

test('tentative rides stay labeled tentative and do not become confirmed', () => {
  const localRide = candidates.find((item) => item.id === 'petit-sault')!;
  const result = generateWeekPlan([localRide], structuredClone(defaultProfile), [day('2026-12-14', 'tentative_ride')]);
  assert.equal(result.activities.length, 1);
  assert.equal(result.activities[0].rideStatus, 'tentative');
  assert.equal(result.activities[0].status, 'planned');
  assert.deepEqual(validateSchedule(result.activities, [day('2026-12-14', 'tentative_ride')]), []);
});

test('a ride-dependent activity is blocked when no ride is available', () => {
  const localRide = candidates.find((item) => item.id === 'petit-sault')!;
  const result = generateWeekPlan([localRide], structuredClone(defaultProfile), [day('2026-12-14', 'no_ride')]);
  assert.equal(result.activities.length, 0);
  assert.match(result.blocked[0].reason, /No ride is available/);
});

test('activities longer than the available window are not scheduled', () => {
  const longIdea = candidates.find((item) => item.id === 'prospecteur')!;
  const result = generateWeekPlan([longIdea], structuredClone(defaultProfile), [day('2026-12-14', 'confirmed_ride', '16:00', '17:00')]);
  assert.equal(result.activities.length, 0);
  assert.match(result.blocked[0].reason, /longer than the available time window/);
});

test('schedule validation catches stale ride availability and overlapping activities', () => {
  const ride = activity({ title: 'Park visit', travelMode: 'ride', rideStatus: 'confirmed', location: 'Edmundston' });
  const overlap = activity({ id: 'a2', title: 'Another activity', startTime: '16:30', endTime: '17:30' });
  const errors = validateSchedule([ride, overlap], [day('2026-12-14', 'unknown')]);
  assert.ok(errors.some((error) => /ride that is not available or confirmed/.test(error)));
  assert.ok(errors.some((error) => /overlap/.test(error)));
});

test('school-based activities are not assigned to a weekend', () => {
  const schoolIdea = candidates.find((item) => item.id === 'classmate-place')!;
  const result = generateWeekPlan([schoolIdea], structuredClone(defaultProfile), [{ ...day('2026-12-19', 'unknown'), startingPoint: 'school' }]);
  assert.equal(result.activities.length, 0);
});

test('the planner requires a known starting point for location-specific ideas', () => {
  const atHome = candidates.find((item) => item.id === 'recipe-night')!;
  const result = generateWeekPlan([atHome], structuredClone(defaultProfile), [{ ...day('2026-12-14', 'unknown'), startingPoint: 'unknown' }]);
  assert.equal(result.activities.length, 0);
  assert.match(result.blocked[0].reason, /Set whether you will be/);
});

test('known costs stay within the weekly budget', () => {
  const atHome = candidates.find((item) => item.id === 'recipe-night')!;
  const expensive = { ...atHome, estimatedCost: 25 };
  const result = generateWeekPlan([expensive], structuredClone(defaultProfile), [day('2026-12-14', 'unknown')], [], 1, { weeklyBudget: 10 });
  assert.equal(result.activities.length, 0);
  assert.match(result.blocked[0].reason, /weekly budget/);
});

test('AI candidate ranking cannot override hard transport constraints', () => {
  const park = candidates.find((item) => item.id === 'petit-sault')!;
  const unknownRide = day('2026-12-14', 'unknown');
  const eligible = getFeasibleCandidates([park], [unknownRide], [], 30);
  const result = generateWeekPlan([park], structuredClone(defaultProfile), [unknownRide], [], 1, { candidateOrder: ['petit-sault'] });
  assert.deepEqual(eligible, []);
  assert.deepEqual(result.activities, []);
});

test('reflection-selected focus increases matching candidate priority', () => {
  const recipe = candidates.find((item) => item.id === 'recipe-night')!;
  const profile = structuredClone(defaultProfile);
  const ordinary = scoreCandidate(recipe, profile, new Set(), new Set());
  const focused = scoreCandidate(recipe, profile, new Set(), new Set(), 30, 'medium', ['culture']);
  assert.ok(focused > ordinary);
});

