import {
  dateFromISOWeek,
  formatDate,
  getISOWeek,
  getISOWeekYear,
  getPeriodRange,
  isValidDate,
  parseFormattedDate,
  parseLocalDate,
  startOfISOWeek,
} from '../date.js';
import { withTimeZone } from '../../__tests__/helpers.js';

const ymd = (date: Date) => formatDate(date, 'YYYY-MM-DD');

describe('Date utils', () => {
  describe('parseLocalDate', () => {
    it('reads YYYY-MM-DD as that calendar day in local time', () => {
      const date = parseLocalDate('2025-10-16');

      expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2025, 9, 16]);
      expect(date.getHours()).toBe(0);
    });

    // new Date('2025-10-16') is midnight UTC: the 15th in the Americas.
    it.each(['America/Chicago', 'America/Los_Angeles', 'UTC', 'Europe/Berlin', 'Asia/Tokyo', 'Pacific/Auckland'])(
      'gives the same day in %s',
      async timeZone => {
        await withTimeZone(timeZone, () => {
          expect(ymd(parseLocalDate('2025-10-16'))).toBe('2025-10-16');
          expect(ymd(parseLocalDate('2025-01-01'))).toBe('2025-01-01');
        });
      }
    );

    it('accepts a month, a year and an ISO week', () => {
      expect(ymd(parseLocalDate('2025-03'))).toBe('2025-03-01');
      expect(ymd(parseLocalDate('2025'))).toBe('2025-01-01');
      expect(ymd(parseLocalDate('2026-W01'))).toBe('2025-12-29');
    });

    it('accepts a full ISO date-time', () => {
      expect(isValidDate(parseLocalDate('2025-10-16T12:30:00'))).toBe(true);
    });

    it('accepts week 53 only in a year that has one', () => {
      expect(ymd(parseLocalDate('2026-W53'))).toBe('2026-12-28');
      expect(() => parseLocalDate('2025-W53')).toThrow(/date/i);
    });

    it.each(['', '   ', 'tomorrow', '2025-13-01', '2025-02-30', '16/10/2025', '2025-W54', '2025-W00'])(
      'rejects %p',
      value => {
        expect(() => parseLocalDate(value)).toThrow(/date/i);
      }
    );
  });

  describe('ISO weeks', () => {
    it('numbers ordinary weeks', () => {
      expect(getISOWeek(new Date(2025, 9, 16))).toBe(42);
      expect(getISOWeekYear(new Date(2025, 9, 16))).toBe(2025);
    });

    it('puts the last days of December into week 1 of the next year', () => {
      const date = new Date(2025, 11, 29); // Monday

      expect(getISOWeek(date)).toBe(1);
      expect(getISOWeekYear(date)).toBe(2026);
    });

    it('puts the first days of January into the last week of the previous year', () => {
      const date = new Date(2027, 0, 1); // Friday

      expect(getISOWeek(date)).toBe(53);
      expect(getISOWeekYear(date)).toBe(2026);
    });

    it('finds the Monday of a week', () => {
      expect(ymd(startOfISOWeek(new Date(2025, 9, 16)))).toBe('2025-10-13');
      expect(ymd(startOfISOWeek(new Date(2025, 9, 19)))).toBe('2025-10-13'); // Sunday
      expect(ymd(startOfISOWeek(new Date(2025, 9, 1)))).toBe('2025-09-29'); // across a month
    });

    it('round-trips week numbers to dates', () => {
      expect(ymd(dateFromISOWeek(2026, 1))).toBe('2025-12-29');
      expect(ymd(dateFromISOWeek(2025, 42, 4))).toBe('2025-10-16');
      expect(ymd(dateFromISOWeek(2026, 53))).toBe('2026-12-28');
    });
  });

  describe('formatDate', () => {
    const date = new Date(2025, 0, 5, 9, 7, 3); // Sunday 5 January 2025, 09:07:03

    it.each([
      ['YYYY-MM-DD', '2025-01-05'],
      ['YY/M/D', '25/1/5'],
      ['MMMM Do, YYYY', 'January 5th, 2025'],
      ['ddd, MMM D', 'Sun, Jan 5'],
      ['dddd', 'Sunday'],
      ['HH:mm:ss', '09:07:03'],
      ['h:mm A', '9:07 AM'],
      ['YYYY-[W]WW', '2025-W01'],
      ['GGGG-[W]WW', '2025-W01'],
      ['YYYY-[Q]Q', '2025-Q1'],
      ['[Week] W [of] GGGG', 'Week 1 of 2025'],
      ['YYYY/MM/YYYY-MM-DD', '2025/01/2025-01-05'],
      ['E', '7'],
    ])('formats %s', (format, expected) => {
      expect(formatDate(date, format)).toBe(expected);
    });

    it.each([
      ['GG', '25'],
      ['gggg-[W]ww', '2025-W01'],
      ['gg/w', '25/1'],
      ['DDDD', '005'],
      ['DDD', '5'],
      ['dd', 'Su'],
      ['d e', '0 0'],
      ['H:m:s', '9:7:3'],
      ['h a', '9 am'],
    ])('formats %s', (format, expected) => {
      expect(formatDate(date, format)).toBe(expected);
    });

    it('formats the day of the year at the end of a leap year', () => {
      expect(formatDate(new Date(2024, 11, 31), 'DDDD')).toBe('366');
      expect(formatDate(new Date(2025, 11, 31), 'DDD')).toBe('365');
    });

    it('formats Unix timestamps', () => {
      expect(formatDate(date, 'X')).toBe(String(Math.floor(date.getTime() / 1000)));
      expect(formatDate(date, 'x')).toBe(String(date.getTime()));
    });

    it.each([
      ['UTC', '+00:00', '+0000'],
      ['America/Chicago', '-06:00', '-0600'],
      ['America/St_Johns', '-03:30', '-0330'],
      ['Asia/Kolkata', '+05:30', '+0530'],
    ])('formats the UTC offset in %s', async (timeZone, withColon, withoutColon) => {
      await withTimeZone(timeZone, () => {
        const winter = new Date(2025, 0, 5, 9, 7, 3);

        expect(formatDate(winter, 'Z')).toBe(withColon);
        expect(formatDate(winter, 'ZZ')).toBe(withoutColon);
      });
    });

    it('leaves characters that are not tokens alone', () => {
      expect(formatDate(date, 'YYYY_MM.DD (#)')).toBe('2025_01.05 (#)');
    });

    it('keeps literal text in brackets untouched', () => {
      expect(formatDate(date, '[Daily Meeting] YYYY')).toBe('Daily Meeting 2025');
    });

    it('uses the ISO week-year for GGGG at a year boundary', () => {
      const date = new Date(2025, 11, 29);

      expect(formatDate(date, 'GGGG-[W]WW')).toBe('2026-W01');
      // The calendar year with the ISO week is the combination that collides.
      expect(formatDate(date, 'YYYY-[W]WW')).toBe('2025-W01');
    });

    it('formats 12-hour times around noon and midnight', () => {
      expect(formatDate(new Date(2025, 0, 1, 0, 5), 'hh:mm a')).toBe('12:05 am');
      expect(formatDate(new Date(2025, 0, 1, 12, 5), 'hh:mm a')).toBe('12:05 pm');
      expect(formatDate(new Date(2025, 0, 1, 23, 5), 'h A')).toBe('11 PM');
    });

    it('writes ordinals correctly', () => {
      const days = [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(day => formatDate(new Date(2025, 0, day), 'Do'));

      expect(days).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st']);
    });
  });

  describe('parseFormattedDate', () => {
    it.each([
      ['2025-10-16', 'YYYY-MM-DD', '2025-10-16'],
      ['2025-W42', 'GGGG-[W]WW', '2025-10-13'],
      ['2026-W01', 'GGGG-[W]WW', '2025-12-29'],
      ['2025-10', 'YYYY-MM', '2025-10-01'],
      ['2025', 'YYYY', '2025-01-01'],
      ['2025/10/2025-10-16', 'YYYY/MM/YYYY-MM-DD', '2025-10-16'],
      ['October 16th, 2025', 'MMMM Do, YYYY', '2025-10-16'],
      ['2025-10-16 Thursday', 'YYYY-MM-DD dddd', '2025-10-16'],
      ['2025-Q4', 'YYYY-[Q]Q', '2025-10-01'],
      ['25-10-16', 'YY-MM-DD', '2025-10-16'],
      ['99-12-31', 'YY-MM-DD', '1999-12-31'],
      ['26-W01', 'GG-[W]WW', '2025-12-29'],
      ['2025-W1', 'gggg-[W]w', '2024-12-30'],
      ['2025-W42', 'YYYY-[W]WW', '2025-10-13'],
      ['2025-W42-4', 'GGGG-[W]WW-E', '2025-10-16'],
      ['2026-W53', 'GGGG-[W]WW', '2026-12-28'],
      ['2025-289', 'YYYY-DDDD', '2025-10-16'],
      ['2025-5', 'YYYY-DDD', '2025-01-05'],
      ['2024-366', 'YYYY-DDDD', '2024-12-31'],
      ['Thu, Oct 16 2025', 'ddd, MMM D YYYY', '2025-10-16'],
      ['Th 16 October 2025', 'dd D MMMM YYYY', '2025-10-16'],
      ['2025-10-16 09:07:03 AM', 'YYYY-MM-DD hh:mm:ss A', '2025-10-16'],
      ['2025-10-16T09:07:03+05:30', 'YYYY-MM-DD[T]HH:mm:ssZ', '2025-10-16'],
      ['2025-10-16 1760605623', 'YYYY-MM-DD X', '2025-10-16'],
      ['Journal 2025-10-16 (daily)', '[Journal] YYYY-MM-DD [(daily)]', '2025-10-16'],
    ])('parses %s as %s', (text, format, expected) => {
      const parsed = parseFormattedDate(text, format);

      expect(parsed).not.toBeNull();
      expect(ymd(parsed!)).toBe(expected);
    });

    it.each([
      ['notes', 'YYYY-MM-DD'],
      ['2025-10-16 extra', 'YYYY-MM-DD'],
      ['2025-02-30', 'YYYY-MM-DD'],
      ['2025-W60', 'GGGG-[W]WW'],
      ['2025-W00', 'GGGG-[W]WW'],
      // 2025 has 52 weeks; "week 53" would be week 1 of 2026.
      ['2025-W53', 'GGGG-[W]WW'],
      ['2025-W42-8', 'GGGG-[W]WW-E'],
      ['2025-W42-0', 'GGGG-[W]WW-E'],
      ['W42', '[W]WW'],
      ['10-16', 'MM-DD'],
      ['2025-366', 'YYYY-DDDD'],
      ['2025-000', 'YYYY-DDDD'],
      ['2025-13', 'YYYY-MM'],
      ['Meeting', 'YYYY'],
    ])('returns null for %s with %s', (text, format) => {
      expect(parseFormattedDate(text, format)).toBeNull();
    });

    it('reverses formatDate', () => {
      const date = new Date(2024, 1, 29);

      for (const format of ['YYYY-MM-DD', 'DD.MM.YYYY', 'YYYY/MM/DD', 'D MMM YYYY']) {
        expect(ymd(parseFormattedDate(formatDate(date, format), format)!)).toBe('2024-02-29');
      }
    });

    // Every day from late 2019 to early 2027: leap years, years with 53 weeks
    // (2020 and 2026) and every kind of year boundary.
    it('reverses formatDate for every day across several years', () => {
      const dayFormats = [
        'YYYY-MM-DD',
        'YY-MM-DD',
        'YYYY-DDDD',
        'YYYY-DDD',
        'GGGG-[W]WW-E',
        'dddd, MMMM Do YYYY',
        'ddd D MMM YYYY',
        'YYYY/MM/YYYY-MM-DD',
      ];
      const failures: string[] = [];

      for (let date = new Date(2019, 11, 20); date < new Date(2027, 0, 15); date.setDate(date.getDate() + 1)) {
        const day = ymd(date);

        for (const format of dayFormats) {
          const parsed = parseFormattedDate(formatDate(date, format), format);
          if (!parsed || ymd(parsed) !== day) {
            failures.push(`${day} as ${format}`);
          }
        }

        const week = parseFormattedDate(formatDate(date, 'GGGG-[W]WW'), 'GGGG-[W]WW');
        if (!week || ymd(week) !== ymd(startOfISOWeek(date))) {
          failures.push(`${day} as GGGG-[W]WW`);
        }

        const month = parseFormattedDate(formatDate(date, 'YYYY-MM'), 'YYYY-MM');
        if (!month || ymd(month) !== `${day.slice(0, 7)}-01`) {
          failures.push(`${day} as YYYY-MM`);
        }
      }

      expect(failures).toEqual([]);
    });
  });

  describe('getPeriodRange', () => {
    const range = (period: Parameters<typeof getPeriodRange>[0], date: Date) => {
      const { start, end } = getPeriodRange(period, date);
      return [ymd(start), ymd(end)];
    };

    it('covers a day', () => {
      const { start, end } = getPeriodRange('daily', new Date(2025, 9, 16, 15, 30));

      expect(start.getHours()).toBe(0);
      expect(end.getHours()).toBe(23);
      expect([ymd(start), ymd(end)]).toEqual(['2025-10-16', '2025-10-16']);
    });

    it('covers Monday to Sunday', () => {
      expect(range('weekly', new Date(2025, 9, 16))).toEqual(['2025-10-13', '2025-10-19']);
    });

    it('covers a week that crosses a month boundary', () => {
      // The old implementation answered 2025-09-29 to 2025-11-04.
      expect(range('weekly', new Date(2025, 9, 1))).toEqual(['2025-09-29', '2025-10-05']);
    });

    it('covers a week that crosses a year boundary', () => {
      expect(range('weekly', new Date(2025, 11, 31))).toEqual(['2025-12-29', '2026-01-04']);
    });

    it('covers a month, including from its last day', () => {
      // The old implementation answered 2025-01-01 to 2025-02-28.
      expect(range('monthly', new Date(2025, 0, 31))).toEqual(['2025-01-01', '2025-01-31']);
      expect(range('monthly', new Date(2024, 1, 10))).toEqual(['2024-02-01', '2024-02-29']);
    });

    it('covers a year', () => {
      expect(range('yearly', new Date(2025, 5, 15))).toEqual(['2025-01-01', '2025-12-31']);
    });

    it('ends on the last millisecond of the period', () => {
      const { start, end } = getPeriodRange('daily', new Date(2025, 5, 15, 13, 45));

      expect([start.getHours(), start.getMinutes(), start.getMilliseconds()]).toEqual([0, 0, 0]);
      expect([end.getHours(), end.getMinutes(), end.getSeconds(), end.getMilliseconds()]).toEqual([23, 59, 59, 999]);
    });

    // Zones where midnight or the hour before it is skipped or repeated when
    // the clocks change: Greenland goes from 23:00 to 00:00, Cuba, Chile,
    // Egypt and Lebanon change at midnight, and Lord Howe moves by half an hour.
    it.each([
      'America/Godthab',
      'America/Scoresbysund',
      'America/Havana',
      'America/Santiago',
      'Africa/Cairo',
      'Asia/Beirut',
      'Asia/Pyongyang',
      'Australia/Lord_Howe',
      'Europe/London',
      'America/Chicago',
    ])('stays inside the period on every day in %s', async timeZone => {
      await withTimeZone(timeZone, () => {
        const failures: string[] = [];
        const sameDay = (a: Date, b: Date) =>
          a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

        for (let date = new Date(2018, 0, 1, 12); date.getFullYear() < 2027; date.setDate(date.getDate() + 1)) {
          const day = getPeriodRange('daily', date);
          if (!sameDay(day.start, date) || !sameDay(day.end, date) || day.start > date || day.end < date) {
            failures.push(`day of ${ymd(date)}: ${ymd(day.start)} to ${ymd(day.end)}`);
          }

          const week = getPeriodRange('weekly', date);
          const sunday = new Date(date.getFullYear(), date.getMonth(), date.getDate() + (7 - (date.getDay() || 7)), 12);
          if (week.start.getDay() !== 1 || !sameDay(week.end, sunday) || week.start > date || week.end < date) {
            failures.push(`week of ${ymd(date)}: ${ymd(week.start)} to ${ymd(week.end)}`);
          }

          const month = getPeriodRange('monthly', date);
          const lastOfMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0, 12);
          if (month.start.getDate() !== 1 || !sameDay(month.end, lastOfMonth) || month.start > date || month.end < date) {
            failures.push(`month of ${ymd(date)}: ${ymd(month.start)} to ${ymd(month.end)}`);
          }

          const year = getPeriodRange('yearly', date);
          if (ymd(year.start) !== `${date.getFullYear()}-01-01` || ymd(year.end) !== `${date.getFullYear()}-12-31`) {
            failures.push(`year of ${ymd(date)}: ${ymd(year.start)} to ${ymd(year.end)}`);
          }
        }

        expect(failures).toEqual([]);
      });
    });
  });
});
