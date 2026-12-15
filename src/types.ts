export type GoalKey = 'english' | 'friendship' | 'culture' | 'diversity' | 'exploration' | 'development' | 'academic';
export type GoalCategory = GoalKey;
export type TransportStatus = 'no_ride' | 'tentative_ride' | 'confirmed_ride' | 'public_transit' | 'walk_cycle' | 'unknown';
export type TravelMode = 'at_home' | 'at_school' | 'walking' | 'cycling' | 'ride' | 'public_transit';
export type Verification = 'general' | 'official_source';
export type ActivityStatus = 'planned' | 'approved' | 'completed' | 'skipped' | 'rejected';
export type StartingPoint = 'home' | 'school' | 'other' | 'unknown';

export interface Goal {
  key: GoalKey;
  label: string;
  priority: number;
}

export interface Profile {
  name: string;
  countryOfOrigin: string;
  currentCountry: string;
  homeLocation: string;
  schoolLocation: string;
  exchangeMonths: number;
  weeklyBudget: number;
  interests: string[];
  goals: Goal[];
  activityIntensity: 'gentle' | 'balanced' | 'adventurous';
  timezone: string;
}

export interface DayAvailability {
  date: string;
  available: boolean;
  start: string;
  end: string;
  transportation: TransportStatus;
  startingPoint: StartingPoint;
  commitments: string;
  energy: 'low' | 'medium' | 'high';
}

export interface Activity {
  id: string;
  title: string;
  description: string;
  date: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  location: string;
  estimatedCost: number | null;
  costNote: string;
  travelMode: TravelMode;
  rideStatus: 'not_needed' | 'tentative' | 'confirmed' | 'unknown';
  goals: GoalCategory[];
  preparation: string;
  backup: string;
  why: string;
  verification: Verification;
  sourceUrl?: string;
  sourceName?: string;
  status: ActivityStatus;
  calendarEventId?: string;
  calendarStatus: 'not_synced' | 'synced';
  score: number;
}

export interface Reflection {
  id: string;
  weekStart: string;
  createdAt: string;
  meaningful: string;
  newConnection: string;
  englishOutsideComfort: string;
  cultureLearned: string;
  nextWeek: string;
  enjoyed: string;
  obstacles: string;
  planningFocus?: GoalKey[];
}

export interface AppState {
  profile: Profile;
  availability: DayAvailability[];
  weeklyBudget: number;
  weeklyEnergy: 'low' | 'medium' | 'high';
  weeklyNotes: string;
  activities: Activity[];
  reflections: Reflection[];
  dismissedWelcome: boolean;
}

export interface Candidate {
  id: string;
  title: string;
  description: string;
  durationMinutes: number;
  location: string;
  estimatedCost: number | null;
  costNote: string;
  travelMode: TravelMode;
  goals: GoalCategory[];
  interests: string[];
  preparation: string;
  backup: string;
  why: string;
  verification: Verification;
  sourceUrl?: string;
  sourceName?: string;
  varietyGroup: string;
  exchangeValue?: number;
}

export type PageKey = 'dashboard' | 'planner' | 'explore' | 'journal' | 'progress' | 'settings';
