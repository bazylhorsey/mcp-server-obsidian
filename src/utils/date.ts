/**
 * Calendar-date helpers.
 *
 * Notes are filed under local calendar dates, so everything here works in the
 * server's local time zone. In particular a date-only string such as
 * `2025-10-16` means that calendar day; `new Date('2025-10-16')` would mean
 * midnight UTC, which is the previous day anywhere west of Greenwich.
 */

import { types } from 'node:util';

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const MS_PER_DAY = 86_400_000;

/**
 * True for any Date object. Unlike `instanceof`, this also recognises dates
 * created in another realm (a vm context, a worker).
 */
export function isDate(value: unknown): value is Date {
  return types.isDate(value);
}

export function isValidDate(value: unknown): value is Date {
  return isDate(value) && !Number.isNaN(value.getTime());
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

function buildLocalDate(year: number, month: number, day: number): Date | null {
  const date = new Date(year, month - 1, day);
  // Reject overflow such as 2025-02-30, which Date would roll into March.
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/**
 * Start of the ISO week (Monday) containing `date`, at local midnight.
 */
export function startOfISOWeek(date: Date): Date {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const isoWeekday = start.getDay() || 7;
  start.setDate(start.getDate() - (isoWeekday - 1));
  return start;
}

function isoWeekAnchor(date: Date): Date {
  // The Thursday of the week decides which year the week belongs to.
  const anchor = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const isoWeekday = anchor.getUTCDay() || 7;
  anchor.setUTCDate(anchor.getUTCDate() + 4 - isoWeekday);
  return anchor;
}

/**
 * ISO 8601 week number (1-53).
 */
export function getISOWeek(date: Date): number {
  const anchor = isoWeekAnchor(date);
  const yearStart = Date.UTC(anchor.getUTCFullYear(), 0, 1);
  return Math.ceil(((anchor.getTime() - yearStart) / MS_PER_DAY + 1) / 7);
}

/**
 * ISO 8601 week-numbering year. Differs from the calendar year around New
 * Year: 2025-12-29 is in week 1 of 2026.
 */
export function getISOWeekYear(date: Date): number {
  return isoWeekAnchor(date).getUTCFullYear();
}

/**
 * Date of the given ISO weekday (1 = Monday) in an ISO week.
 */
export function dateFromISOWeek(weekYear: number, week: number, isoWeekday = 1): Date {
  // 4 January is always in week 1.
  const date = startOfISOWeek(new Date(weekYear, 0, 4));
  date.setDate(date.getDate() + (week - 1) * 7 + (isoWeekday - 1));
  return date;
}

/**
 * Like `dateFromISOWeek`, but `null` for a week the year does not have. Most
 * years have 52 weeks, so week 53 of 2025 would otherwise come out as week 1
 * of 2026.
 */
function buildISOWeekDate(weekYear: number, week: number, isoWeekday = 1): Date | null {
  if (!Number.isInteger(week) || week < 1 || week > 53 || isoWeekday < 1 || isoWeekday > 7) {
    return null;
  }
  const date = dateFromISOWeek(weekYear, week, isoWeekday);
  return getISOWeek(date) === week ? date : null;
}

/**
 * Two-digit years the way Moment reads them: 69-99 are 1969-1999, 00-68 are
 * 2000-2068.
 */
function expandTwoDigitYear(value: number): number {
  return value + (value > 68 ? 1900 : 2000);
}

function dayOfYear(date: Date): number {
  const start = Date.UTC(date.getFullYear(), 0, 1);
  const current = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((current - start) / MS_PER_DAY) + 1;
}

function ordinal(value: number): string {
  const remainder = value % 100;
  if (remainder >= 11 && remainder <= 13) {
    return `${value}th`;
  }
  switch (value % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}

function utcOffset(date: Date, separator: string): string {
  const minutes = -date.getTimezoneOffset();
  const sign = minutes < 0 ? '-' : '+';
  const absolute = Math.abs(minutes);
  return `${sign}${pad(Math.floor(absolute / 60))}${separator}${pad(absolute % 60)}`;
}

/**
 * Parse a calendar date supplied by a caller, in local time.
 *
 * Accepts `YYYY-MM-DD`, `YYYY-MM`, `YYYY`, an ISO week (`YYYY-Www`) or a full
 * ISO date-time.
 *
 * @throws {Error} If the value is not a real date.
 */
export function parseLocalDate(input: string): Date {
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new Error('Date is required (expected YYYY-MM-DD)');
  }

  const text = input.trim();
  let date: Date | null = null;

  const dayMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  const monthMatch = /^(\d{4})-(\d{1,2})$/.exec(text);
  const yearMatch = /^(\d{4})$/.exec(text);
  const weekMatch = /^(\d{4})-?W(\d{1,2})$/i.exec(text);

  if (dayMatch) {
    date = buildLocalDate(Number(dayMatch[1]), Number(dayMatch[2]), Number(dayMatch[3]));
  } else if (monthMatch) {
    date = buildLocalDate(Number(monthMatch[1]), Number(monthMatch[2]), 1);
  } else if (yearMatch) {
    date = buildLocalDate(Number(yearMatch[1]), 1, 1);
  } else if (weekMatch) {
    date = buildISOWeekDate(Number(weekMatch[1]), Number(weekMatch[2]));
  } else if (/^\d{4}-\d{2}-\d{2}[T ]/.test(text)) {
    const parsed = new Date(text);
    date = isValidDate(parsed) ? parsed : null;
  }

  if (!date) {
    throw new Error(`Invalid date: "${input}" (expected YYYY-MM-DD)`);
  }

  return date;
}

// Longest alternatives first so that e.g. `MMMM` is not read as `MM` twice.
const TOKEN_SOURCE =
  '\\[([^\\]]*)\\]|YYYY|YY|GGGG|GG|gggg|gg|Q|MMMM|MMM|MM|M|Do|DDDD|DDD|DD|D|dddd|ddd|dd|d|E|e|WW|W|ww|w|HH|H|hh|h|mm|m|ss|s|A|a|X|x|ZZ|Z';

/**
 * Format a date with Moment.js-style tokens, the syntax Obsidian uses for
 * daily-note and template formats. Text in `[square brackets]` is literal.
 *
 * Week tokens follow ISO 8601 (`W`/`WW` with `GGGG`); the locale-dependent
 * `w`/`ww`/`gggg` are treated the same way.
 */
export function formatDate(date: Date, format: string): string {
  const hours = date.getHours();

  return format.replace(new RegExp(TOKEN_SOURCE, 'g'), (token: string, literal?: string) => {
    if (literal !== undefined) {
      return literal;
    }

    switch (token) {
      case 'YYYY':
        return pad(date.getFullYear(), 4);
      case 'YY':
        return pad(date.getFullYear() % 100);
      case 'GGGG':
      case 'gggg':
        return pad(getISOWeekYear(date), 4);
      case 'GG':
      case 'gg':
        return pad(getISOWeekYear(date) % 100);
      case 'Q':
        return String(Math.floor(date.getMonth() / 3) + 1);
      case 'MMMM':
        return MONTH_NAMES[date.getMonth()];
      case 'MMM':
        return MONTH_NAMES[date.getMonth()].slice(0, 3);
      case 'MM':
        return pad(date.getMonth() + 1);
      case 'M':
        return String(date.getMonth() + 1);
      case 'Do':
        return ordinal(date.getDate());
      case 'DDDD':
        return pad(dayOfYear(date), 3);
      case 'DDD':
        return String(dayOfYear(date));
      case 'DD':
        return pad(date.getDate());
      case 'D':
        return String(date.getDate());
      case 'dddd':
        return WEEKDAY_NAMES[date.getDay()];
      case 'ddd':
        return WEEKDAY_NAMES[date.getDay()].slice(0, 3);
      case 'dd':
        return WEEKDAY_NAMES[date.getDay()].slice(0, 2);
      case 'd':
      case 'e':
        return String(date.getDay());
      case 'E':
        return String(date.getDay() || 7);
      case 'WW':
      case 'ww':
        return pad(getISOWeek(date));
      case 'W':
      case 'w':
        return String(getISOWeek(date));
      case 'HH':
        return pad(hours);
      case 'H':
        return String(hours);
      case 'hh':
        return pad(hours % 12 || 12);
      case 'h':
        return String(hours % 12 || 12);
      case 'mm':
        return pad(date.getMinutes());
      case 'm':
        return String(date.getMinutes());
      case 'ss':
        return pad(date.getSeconds());
      case 's':
        return String(date.getSeconds());
      case 'A':
        return hours < 12 ? 'AM' : 'PM';
      case 'a':
        return hours < 12 ? 'am' : 'pm';
      case 'X':
        return String(Math.floor(date.getTime() / 1000));
      case 'x':
        return String(date.getTime());
      case 'ZZ':
        return utcOffset(date, '');
      case 'Z':
        return utcOffset(date, ':');
      default:
        return token;
    }
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function namePattern(names: readonly string[], length?: number): string {
  return `(${names.map((name) => escapeRegExp(length ? name.slice(0, length) : name)).join('|')})`;
}

/**
 * Parse text that was produced by `formatDate` with the same format, e.g. a
 * periodic note's file name. Returns `null` when the text does not match.
 */
export function parseFormattedDate(text: string, format: string): Date | null {
  const fields: string[] = [];
  let pattern = '';
  let lastIndex = 0;

  const tokens = new RegExp(TOKEN_SOURCE, 'g');
  let match: RegExpExecArray | null;

  while ((match = tokens.exec(format)) !== null) {
    pattern += escapeRegExp(format.slice(lastIndex, match.index));
    lastIndex = match.index + match[0].length;

    const token = match[0];
    if (match[1] !== undefined) {
      pattern += escapeRegExp(match[1]);
      continue;
    }

    switch (token) {
      case 'YYYY':
      case 'GGGG':
      case 'gggg':
        pattern += '(\\d{4})';
        break;
      case 'YY':
      case 'GG':
      case 'gg':
      case 'MM':
      case 'DD':
      case 'WW':
      case 'ww':
      case 'HH':
      case 'hh':
      case 'mm':
      case 'ss':
        pattern += '(\\d{2})';
        break;
      case 'DDDD':
        pattern += '(\\d{3})';
        break;
      case 'Do':
        pattern += '(\\d{1,2})(?:st|nd|rd|th)';
        break;
      case 'Q':
        pattern += '([1-4])';
        break;
      case 'MMMM':
        pattern += namePattern(MONTH_NAMES);
        break;
      case 'MMM':
        pattern += namePattern(MONTH_NAMES, 3);
        break;
      case 'dddd':
        pattern += namePattern(WEEKDAY_NAMES);
        break;
      case 'ddd':
        pattern += namePattern(WEEKDAY_NAMES, 3);
        break;
      case 'dd':
        pattern += namePattern(WEEKDAY_NAMES, 2);
        break;
      case 'A':
      case 'a':
        pattern += '([AaPp][Mm])';
        break;
      case 'X':
      case 'x':
        pattern += '(\\d+)';
        break;
      case 'ZZ':
      case 'Z':
        pattern += '([+-]\\d{2}:?\\d{2})';
        break;
      case 'DDD':
        pattern += '(\\d{1,3})';
        break;
      default:
        // M, D, W, w, E, e, d, H, h, m, s
        pattern += '(\\d{1,2})';
        break;
    }
    fields.push(token);
  }
  pattern += escapeRegExp(format.slice(lastIndex));

  const result = new RegExp(`^${pattern}$`).exec(text);
  if (!result) {
    return null;
  }

  let year: number | undefined;
  let weekYear: number | undefined;
  let month: number | undefined;
  let day: number | undefined;
  let week: number | undefined;
  let isoWeekday: number | undefined;
  let quarter: number | undefined;
  let yearDay: number | undefined;

  for (let index = 0; index < fields.length; index++) {
    const token = fields[index];
    const value = result[index + 1];
    switch (token) {
      case 'YYYY':
        year = Number(value);
        break;
      case 'YY':
        year = expandTwoDigitYear(Number(value));
        break;
      case 'GGGG':
      case 'gggg':
        weekYear = Number(value);
        break;
      case 'GG':
      case 'gg':
        weekYear = expandTwoDigitYear(Number(value));
        break;
      case 'Q':
        quarter = Number(value);
        break;
      case 'MMMM':
        month = MONTH_NAMES.indexOf(value as (typeof MONTH_NAMES)[number]) + 1;
        break;
      case 'MMM':
        month = MONTH_NAMES.findIndex((name) => name.slice(0, 3) === value) + 1;
        break;
      case 'MM':
      case 'M':
        month = Number(value);
        break;
      case 'DD':
      case 'D':
      case 'Do':
        day = Number(value);
        break;
      case 'DDDD':
      case 'DDD':
        yearDay = Number(value);
        break;
      case 'WW':
      case 'W':
      case 'ww':
      case 'w':
        week = Number(value);
        break;
      case 'E':
        isoWeekday = Number(value);
        break;
      default:
        break;
    }
  }

  if (week !== undefined) {
    const baseYear = weekYear ?? year;
    if (baseYear === undefined) {
      return null;
    }
    return buildISOWeekDate(baseYear, week, isoWeekday ?? 1);
  }

  const calendarYear = year ?? weekYear;
  if (calendarYear === undefined) {
    return null;
  }

  if (yearDay !== undefined) {
    const date = new Date(calendarYear, 0, yearDay);
    return date.getFullYear() === calendarYear ? date : null;
  }

  if (month === undefined && quarter !== undefined) {
    month = (quarter - 1) * 3 + 1;
  }

  return buildLocalDate(calendarYear, month ?? 1, day ?? 1);
}

export type Period = 'daily' | 'weekly' | 'monthly' | 'yearly';

/**
 * First and last instant of the day, ISO week, month or year around `date`.
 */
export function getPeriodRange(period: Period, date: Date): { start: Date; end: Date } {
  const year = date.getFullYear();
  const month = date.getMonth();

  let start: Date;
  // The first instant after the period.
  let next: Date;

  switch (period) {
    case 'daily':
      start = new Date(year, month, date.getDate());
      next = new Date(year, month, date.getDate() + 1);
      break;
    case 'weekly':
      start = startOfISOWeek(date);
      next = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
      break;
    case 'monthly':
      start = new Date(year, month, 1);
      next = new Date(year, month + 1, 1);
      break;
    case 'yearly':
      start = new Date(year, 0, 1);
      next = new Date(year + 1, 0, 1);
      break;
  }

  // The end is the last millisecond before the next period starts. Setting
  // the clock to 23:59:59.999 would not do: where daylight saving time starts
  // at 23:00 (Greenland) that time does not exist and lands on the next day.
  return { start, end: new Date(next.getTime() - 1) };
}
