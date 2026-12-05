/**
 * Types for periodic notes (daily, weekly, monthly, yearly)
 */

export type PeriodicNoteType = 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface PeriodicNoteConfig {
  enabled: boolean;
  folder: string;
  templatePath?: string;
  format: string; // Date format for filename
}

/**
 * Per-period settings as they may appear in a config file. `template` is the
 * documented key; `templatePath` is accepted as well.
 */
export interface PeriodicNoteConfigInput {
  enabled?: boolean;
  folder?: string;
  format?: string;
  template?: string;
  templatePath?: string;
}

export type PeriodicNotesConfigInput = Partial<Record<PeriodicNoteType, PeriodicNoteConfigInput>>;

export interface PeriodicNotesSettings {
  daily: PeriodicNoteConfig;
  weekly: PeriodicNoteConfig;
  monthly: PeriodicNoteConfig;
  yearly: PeriodicNoteConfig;
}

export interface PeriodicNoteInfo {
  type: PeriodicNoteType;
  /** First day of the period as a local calendar date, `YYYY-MM-DD`. */
  date: string;
  path: string;
  title: string;
  exists: boolean;
}

export interface DateRange {
  start: Date;
  end: Date;
}

/**
 * Default periodic note configurations
 */
export const DEFAULT_PERIODIC_NOTES_SETTINGS: PeriodicNotesSettings = {
  daily: {
    enabled: true,
    folder: 'Daily Notes',
    format: 'YYYY-MM-DD',
  },
  weekly: {
    enabled: true,
    folder: 'Weekly Notes',
    // ISO week-numbering year, not the calendar year: the week of
    // 2025-12-29 is 2026-W01.
    format: 'GGGG-[W]WW',
  },
  monthly: {
    enabled: true,
    folder: 'Monthly Notes',
    format: 'YYYY-MM',
  },
  yearly: {
    enabled: true,
    folder: 'Yearly Notes',
    format: 'YYYY',
  },
};
