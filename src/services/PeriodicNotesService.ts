/**
 * Service for managing periodic notes (daily, weekly, monthly, yearly)
 */

import { promises as fs } from 'fs';
import path from 'path';
import type {
  PeriodicNoteType,
  PeriodicNoteConfig,
  PeriodicNoteConfigInput,
  PeriodicNotesConfigInput,
  PeriodicNotesSettings,
  PeriodicNoteInfo,
  DateRange
} from '../types/periodic.js';
import { DEFAULT_PERIODIC_NOTES_SETTINGS } from '../types/periodic.js';
import type { TemplatesConfigInput } from '../types/template.js';
import type { VaultOperationResult } from '../types/index.js';
import { TemplateService } from './TemplateService.js';
import {
  MONTH_NAMES,
  WEEKDAY_NAMES,
  formatDate,
  getISOWeek,
  getISOWeekYear,
  getPeriodRange,
  isValidDate,
  parseFormattedDate
} from '../utils/date.js';
import { describeError, pathExists, walkVault } from '../utils/fs.js';
import { normalizeVaultRelativePath, resolveInVault, vaultRootPath } from '../utils/paths.js';
import type { VaultRoot } from '../utils/paths.js';

const PERIODS: PeriodicNoteType[] = ['daily', 'weekly', 'monthly', 'yearly'];

/**
 * Settings that apply to one vault on top of the service's own.
 */
export interface PeriodicNotesOverrides {
  periodicNotes?: PeriodicNotesConfigInput;
  templates?: TemplatesConfigInput;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function applyInput(config: PeriodicNoteConfig, input?: PeriodicNoteConfigInput): PeriodicNoteConfig {
  if (!input || typeof input !== 'object') {
    return config;
  }

  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : config.enabled,
    // An empty folder is meaningful: it is the vault root.
    folder: typeof input.folder === 'string' ? input.folder.trim() : config.folder,
    format: text(input.format) ?? config.format,
    templatePath: text(input.template) ?? text(input.templatePath) ?? config.templatePath,
  };
}

export class PeriodicNotesService {
  private settings: PeriodicNotesConfigInput;
  private templateService: TemplateService;

  constructor(settings?: PeriodicNotesConfigInput, templateService?: TemplateService) {
    this.settings = settings ?? {};
    this.templateService = templateService || new TemplateService();
  }

  /**
   * Periodic-note settings for a vault.
   *
   * From weakest to strongest: built-in defaults, the vault's own Daily
   * notes settings (`.obsidian/daily-notes.json`), this service's settings,
   * then the per-vault overrides. Without any configuration a daily note
   * therefore lands where Obsidian itself would create it.
   */
  async getSettings(vaultPath: VaultRoot, overrides?: PeriodicNotesConfigInput): Promise<PeriodicNotesSettings> {
    const obsidianDaily = await this.readObsidianDailySettings(vaultPath);
    const resolved = {} as PeriodicNotesSettings;

    for (const period of PERIODS) {
      let config: PeriodicNoteConfig = { ...DEFAULT_PERIODIC_NOTES_SETTINGS[period] };
      if (period === 'daily') {
        config = applyInput(config, obsidianDaily);
      }
      config = applyInput(config, this.settings[period]);
      config = applyInput(config, overrides?.[period]);
      resolved[period] = config;
    }

    return resolved;
  }

  /**
   * Create a periodic note for a specific date
   */
  async createPeriodicNote(
    vaultPath: VaultRoot,
    type: PeriodicNoteType,
    date?: Date,
    variables?: Record<string, any>,
    overrides?: PeriodicNotesOverrides
  ): Promise<VaultOperationResult<string>> {
    try {
      const noteDate = this.requireDate(date);
      const config = (await this.getSettings(vaultPath, overrides?.periodicNotes))[type];

      if (!config.enabled) {
        return { success: false, error: `${type} notes are not enabled` };
      }

      // Generate note path
      const notePath = this.getPeriodicNotePath(config, noteDate);
      const fullPath = await resolveInVault(vaultPath, notePath);

      // Check if note already exists
      if (await pathExists(fullPath)) {
        return { success: true, data: notePath }; // Already exists
      }

      let content: string;

      // Use template if specified
      if (config.templatePath) {
        const renderResult = await this.templateService.renderTemplate(
          vaultPath,
          config.templatePath,
          {
            targetPath: notePath,
            date: noteDate,
            settings: overrides?.templates,
            variables: {
              ...this.getPeriodicNoteVariables(type, noteDate),
              ...variables,
            },
          }
        );

        if (!renderResult.success || !renderResult.data) {
          return { success: false, error: renderResult.error };
        }

        content = renderResult.data.content;
      } else {
        // Generate default content
        content = this.generateDefaultContent(type, config, noteDate);
      }

      // Ensure directory exists
      await fs.mkdir(path.dirname(fullPath), { recursive: true });

      // Write file. 'wx' keeps two simultaneous calls from overwriting each
      // other: the second one finds the note the first one made.
      try {
        await fs.writeFile(fullPath, content, { encoding: 'utf-8', flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error;
        }
      }

      return { success: true, data: notePath };
    } catch (error) {
      return {
        success: false,
        error: `Failed to create ${type} note: ${describeError(error)}`
      };
    }
  }

  /**
   * Get info about a periodic note
   */
  async getPeriodicNoteInfo(
    vaultPath: VaultRoot,
    type: PeriodicNoteType,
    date?: Date,
    overrides?: PeriodicNotesOverrides
  ): Promise<VaultOperationResult<PeriodicNoteInfo>> {
    try {
      const noteDate = this.requireDate(date);
      const config = (await this.getSettings(vaultPath, overrides?.periodicNotes))[type];
      const notePath = this.getPeriodicNotePath(config, noteDate);
      const fullPath = await resolveInVault(vaultPath, notePath);

      const info: PeriodicNoteInfo = {
        type,
        date: formatDate(getPeriodRange(type, noteDate).start, 'YYYY-MM-DD'),
        path: notePath,
        title: this.getPeriodicNoteTitle(config, noteDate),
        exists: await pathExists(fullPath),
      };

      return { success: true, data: info };
    } catch (error) {
      return {
        success: false,
        error: `Failed to get ${type} note info: ${describeError(error)}`
      };
    }
  }

  /**
   * List all periodic notes of a type within a date range (both ends
   * inclusive), newest first
   */
  async listPeriodicNotes(
    vaultPath: VaultRoot,
    type: PeriodicNoteType,
    startDate?: Date,
    endDate?: Date,
    overrides?: PeriodicNotesOverrides
  ): Promise<VaultOperationResult<PeriodicNoteInfo[]>> {
    try {
      if (startDate !== undefined && !isValidDate(startDate)) {
        throw new Error('Invalid start date');
      }
      if (endDate !== undefined && !isValidDate(endDate)) {
        throw new Error('Invalid end date');
      }

      const config = (await this.getSettings(vaultPath, overrides?.periodicNotes))[type];
      const folder = normalizeVaultRelativePath(config.folder);

      if (folder) {
        // Make sure the configured folder is inside the vault
        await resolveInVault(vaultPath, folder);
      }

      const files = await walkVault(vaultRootPath(vaultPath), {
        extensions: ['.md'],
        subfolder: folder || undefined,
        allowSymlinkEscape: typeof vaultPath === 'string' ? false : vaultPath.allowSymlinkEscape
      });

      const from = startDate ? getPeriodRange('daily', startDate).start.getTime() : -Infinity;
      const to = endDate ? getPeriodRange('daily', endDate).end.getTime() : Infinity;
      const found: Array<{ time: number; info: PeriodicNoteInfo }> = [];

      for (const file of files) {
        // The format may contain folders (YYYY/MM/DD), so match against the
        // path below the notes folder, not just the file name.
        const name = (folder ? file.relativePath.slice(folder.length + 1) : file.relativePath).replace(/\.md$/i, '');

        // Try to parse date from filename
        const date = parseFormattedDate(name, config.format);
        if (!date) continue;

        // Filter by date range if specified
        const time = date.getTime();
        if (time < from || time > to) continue;

        found.push({
          time,
          info: {
            type,
            date: formatDate(date, 'YYYY-MM-DD'),
            path: file.relativePath,
            title: path.posix.basename(name),
            exists: true,
          },
        });
      }

      // Sort by date descending
      found.sort((a, b) => b.time - a.time);

      return { success: true, data: found.map(entry => entry.info) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to list ${type} notes: ${describeError(error)}`
      };
    }
  }

  /**
   * Get the date range for a periodic note
   */
  getDateRange(type: PeriodicNoteType, date: Date): DateRange {
    return getPeriodRange(type, date);
  }

  // Private helper methods

  private requireDate(date?: Date): Date {
    const noteDate = date ?? new Date();
    if (!isValidDate(noteDate)) {
      throw new Error('Invalid date (expected YYYY-MM-DD)');
    }
    return noteDate;
  }

  private async readObsidianDailySettings(vaultPath: VaultRoot): Promise<PeriodicNoteConfigInput | undefined> {
    try {
      const file = path.join(vaultRootPath(vaultPath), '.obsidian', 'daily-notes.json');
      const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf-8'));
      if (parsed === null || typeof parsed !== 'object') {
        return undefined;
      }

      const { folder, format, template } = parsed as Record<string, unknown>;
      return {
        // Once the Daily notes plugin has settings, "no folder" means what it
        // means in Obsidian: the vault root.
        folder: typeof folder === 'string' ? folder.trim() : '',
        format: text(format),
        template: text(template),
      };
    } catch {
      // No Daily notes settings, or not readable: use the defaults.
      return undefined;
    }
  }

  /**
   * Generate the path for a periodic note
   */
  private getPeriodicNotePath(config: PeriodicNoteConfig, date: Date): string {
    const filename = this.getPeriodicNoteTitle(config, date);
    const folder = normalizeVaultRelativePath(config.folder);
    return normalizeVaultRelativePath(folder ? `${folder}/${filename}.md` : `${filename}.md`);
  }

  /**
   * Generate the title for a periodic note
   */
  private getPeriodicNoteTitle(config: PeriodicNoteConfig, date: Date): string {
    return formatDate(date, config.format);
  }

  /**
   * Get template variables specific to periodic notes
   */
  private getPeriodicNoteVariables(type: PeriodicNoteType, date: Date): Record<string, any> {
    const range = this.getDateRange(type, date);

    const vars: Record<string, any> = {
      type,
      date: formatDate(date, 'YYYY-MM-DD'),
      startDate: formatDate(range.start, 'YYYY-MM-DD'),
      endDate: formatDate(range.end, 'YYYY-MM-DD'),
    };

    switch (type) {
      case 'daily':
        vars.weekday = WEEKDAY_NAMES[date.getDay()];
        break;

      case 'weekly':
        vars.week = getISOWeek(date);
        // The year the week belongs to, which is not always the calendar year
        vars.year = getISOWeekYear(date);
        break;

      case 'monthly':
        vars.month = MONTH_NAMES[date.getMonth()];
        vars.monthNumber = date.getMonth() + 1;
        vars.year = date.getFullYear();
        break;

      case 'yearly':
        vars.year = date.getFullYear();
        break;
    }

    return vars;
  }

  /**
   * Generate default content for a periodic note
   */
  private generateDefaultContent(type: PeriodicNoteType, config: PeriodicNoteConfig, date: Date): string {
    const vars = this.getPeriodicNoteVariables(type, date);
    const title = path.posix.basename(this.getPeriodicNoteTitle(config, date));

    let content = `---\ndate: ${vars.date}\ntype: ${type}\n---\n\n`;
    content += `# ${title}\n\n`;

    switch (type) {
      case 'daily':
        content += `## Tasks\n\n- [ ] \n\n## Notes\n\n`;
        break;

      case 'weekly':
        content += `## Week ${vars.week} Overview\n\n`;
        content += `**Period:** ${vars.startDate} to ${vars.endDate}\n\n`;
        content += `## Goals\n\n- \n\n## Reflection\n\n`;
        break;

      case 'monthly':
        content += `## ${vars.month} ${vars.year}\n\n`;
        content += `## Goals\n\n- \n\n## Highlights\n\n`;
        break;

      case 'yearly':
        content += `## ${vars.year} Overview\n\n`;
        content += `## Goals\n\n- \n\n## Review\n\n`;
        break;
    }

    return content;
  }
}
