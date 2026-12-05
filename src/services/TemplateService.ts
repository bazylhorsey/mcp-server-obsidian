/**
 * Service for managing templates with variable substitution
 */

import { promises as fs } from 'fs';
import path from 'path';
import type {
  Template,
  TemplateConfig,
  TemplateRenderOptions,
  TemplateRenderResult,
  TemplatesConfigInput,
  BuiltInVariables
} from '../types/template.js';
import type { VaultOperationResult } from '../types/index.js';
import { parseMarkdown } from '../utils/markdown.js';
import { mergeFrontmatter } from '../utils/frontmatter.js';
import { WEEKDAY_NAMES, formatDate, isDate, isValidDate, parseLocalDate } from '../utils/date.js';
import { describeError, walkVault } from '../utils/fs.js';
import { ensureExtension, normalizeNotePath, normalizeVaultRelativePath, resolveInVault, vaultRootPath } from '../utils/paths.js';
import type { VaultRoot } from '../utils/paths.js';

const DATE_VALUE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/;

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export class TemplateService {
  private config: TemplateConfig;

  constructor(config?: Partial<TemplateConfig>) {
    this.config = {
      templatesFolder: config?.templatesFolder || 'Templates',
      dateFormat: config?.dateFormat || 'YYYY-MM-DD',
      timeFormat: config?.timeFormat || 'HH:mm',
    };
  }

  /**
   * Template settings for a vault.
   *
   * Explicit settings win; otherwise the vault's own Templates plugin
   * settings (`.obsidian/templates.json`) are used, so templates are found
   * where Obsidian keeps them without any configuration here.
   */
  async getConfig(vaultPath: VaultRoot, settings?: TemplatesConfigInput): Promise<TemplateConfig> {
    const obsidian = await this.readObsidianSettings(vaultPath);

    return {
      templatesFolder: nonEmpty(settings?.folder) ?? nonEmpty(obsidian.folder) ?? this.config.templatesFolder,
      dateFormat: nonEmpty(settings?.dateFormat) ?? nonEmpty(obsidian.dateFormat) ?? this.config.dateFormat,
      timeFormat: nonEmpty(settings?.timeFormat) ?? nonEmpty(obsidian.timeFormat) ?? this.config.timeFormat,
    };
  }

  /**
   * List all templates in the templates folder
   */
  async listTemplates(vaultPath: VaultRoot, settings?: TemplatesConfigInput): Promise<VaultOperationResult<Template[]>> {
    try {
      const config = await this.getConfig(vaultPath, settings);
      const folder = normalizeVaultRelativePath(config.templatesFolder);

      // Make sure the configured folder is inside the vault before walking it
      await resolveInVault(vaultPath, folder);

      const files = await walkVault(vaultRootPath(vaultPath), {
        extensions: ['.md'],
        subfolder: folder,
        allowSymlinkEscape: typeof vaultPath === 'string' ? false : vaultPath.allowSymlinkEscape
      });

      const templates: Template[] = [];

      for (const file of files) {
        const content = await fs.readFile(file.absolutePath, 'utf-8');
        templates.push(this.toTemplate(file.relativePath, content));
      }

      return { success: true, data: templates };
    } catch (error) {
      return {
        success: false,
        error: `Failed to list templates: ${describeError(error)}`
      };
    }
  }

  /**
   * Get a specific template
   */
  async getTemplate(vaultPath: VaultRoot, templatePath: string, settings?: TemplatesConfigInput): Promise<VaultOperationResult<Template>> {
    try {
      const relativePath = ensureExtension(normalizeVaultRelativePath(templatePath), '.md');
      const fullPath = await resolveInVault(vaultPath, relativePath);

      let content: string;
      let foundAt = relativePath;
      try {
        content = await fs.readFile(fullPath, 'utf-8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw error;
        }

        // A bare template name is looked up in the templates folder.
        const config = await this.getConfig(vaultPath, settings);
        foundAt = `${normalizeVaultRelativePath(config.templatesFolder)}/${relativePath}`;
        try {
          content = await fs.readFile(await resolveInVault(vaultPath, foundAt), 'utf-8');
        } catch (fallbackError) {
          if ((fallbackError as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new Error(`Template not found: ${relativePath}`, { cause: fallbackError });
          }
          throw fallbackError;
        }
      }

      return { success: true, data: this.toTemplate(foundAt, content) };
    } catch (error) {
      return {
        success: false,
        error: `Failed to get template: ${describeError(error, templatePath)}`
      };
    }
  }

  /**
   * Render a template with variable substitution
   */
  async renderTemplate(
    vaultPath: VaultRoot,
    templatePath: string,
    options?: TemplateRenderOptions
  ): Promise<VaultOperationResult<TemplateRenderResult>> {
    try {
      // Get template
      const templateResult = await this.getTemplate(vaultPath, templatePath, options?.settings);
      if (!templateResult.success || !templateResult.data) {
        return { success: false, error: templateResult.error };
      }

      const template = templateResult.data;
      let content = template.content;

      const config = await this.getConfig(vaultPath, options?.settings);
      const now = new Date();
      const referenceDate = isValidDate(options?.date) ? options.date : now;

      // Build variables
      const builtInVars = this.getBuiltInVariables(config, referenceDate, now, options?.targetPath);
      const customVars = options?.variables || {};
      const allVariables: Record<string, any> = {
        ...builtInVars,
        ...customVars,
      };

      // Replace template variables
      content = this.substituteVariables(content, allVariables, customVars, referenceDate, now);

      // Add/update frontmatter if provided
      if (options?.frontmatter) {
        content = this.addFrontmatter(content, options.frontmatter);
      }

      return {
        success: true,
        data: {
          content,
          renderedVariables: allVariables,
        },
      };
    } catch (error) {
      return {
        success: false,
        error: `Failed to render template: ${describeError(error, templatePath)}`
      };
    }
  }

  /**
   * Create a note from a template. Fails if the target note already exists.
   */
  async createFromTemplate(
    vaultPath: VaultRoot,
    templatePath: string,
    targetPath: string,
    options?: TemplateRenderOptions
  ): Promise<VaultOperationResult<string>> {
    try {
      // Resolve the target first: nothing is read or rendered for a target
      // that will be refused anyway.
      const relativeTarget = normalizeNotePath(targetPath);
      const fullTargetPath = await resolveInVault(vaultPath, relativeTarget);

      // Render template
      const renderResult = await this.renderTemplate(vaultPath, templatePath, {
        ...options,
        targetPath: relativeTarget,
      });

      if (!renderResult.success || !renderResult.data) {
        return { success: false, error: renderResult.error };
      }

      // Ensure directory exists
      await fs.mkdir(path.dirname(fullTargetPath), { recursive: true });

      // Write file, never over an existing note
      try {
        await fs.writeFile(fullTargetPath, renderResult.data.content, { encoding: 'utf-8', flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new Error(`Note already exists: ${relativeTarget}`, { cause: error });
        }
        throw error;
      }

      return { success: true, data: relativeTarget };
    } catch (error) {
      return {
        success: false,
        error: `Failed to create from template: ${describeError(error, targetPath)}`
      };
    }
  }

  // Private helper methods

  private toTemplate(relativePath: string, content: string): Template {
    const parsed = parseMarkdown(content);
    const folder = relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/')) : '.';

    const template: Template = {
      name: path.posix.basename(relativePath).replace(/\.md$/i, ''),
      path: relativePath,
      content,
      tags: parsed.tags,
      folder,
    };

    // Extract template variables from frontmatter
    if (Array.isArray(parsed.frontmatter?.templateVariables)) {
      template.variables = parsed.frontmatter.templateVariables;
    }

    return template;
  }

  private async readObsidianSettings(vaultPath: VaultRoot): Promise<TemplatesConfigInput> {
    try {
      const file = path.join(vaultRootPath(vaultPath), '.obsidian', 'templates.json');
      const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf-8'));
      return parsed !== null && typeof parsed === 'object' ? (parsed as TemplatesConfigInput) : {};
    } catch {
      // No Templates plugin settings, or not readable: use the defaults.
      return {};
    }
  }

  /**
   * Get built-in template variables
   */
  private getBuiltInVariables(config: TemplateConfig, date: Date, now: Date, targetPath?: string): BuiltInVariables {
    const dateFormat = config.dateFormat || 'YYYY-MM-DD';
    const timeFormat = config.timeFormat || 'HH:mm';

    const builtIn: BuiltInVariables = {
      date: formatDate(date, dateFormat),
      time: formatDate(now, timeFormat),
      datetime: `${formatDate(date, dateFormat)} ${formatDate(now, timeFormat)}`,
      year: formatDate(date, 'YYYY'),
      month: formatDate(date, 'MM'),
      day: formatDate(date, 'DD'),
      weekday: WEEKDAY_NAMES[date.getDay()],
      week: formatDate(date, 'WW'),
    };

    // Add file-related variables if target path is provided
    if (targetPath) {
      const target = normalizeVaultRelativePath(targetPath);
      builtIn.filename = path.posix.basename(target).replace(/\.md$/i, '');
      builtIn.title = builtIn.filename;
      builtIn.folder = path.posix.dirname(target);
    }

    return builtIn;
  }

  /**
   * Substitute variables in content
   * Supports: {{variable}}, {{variable:format}}, {{variable|default}}
   */
  private substituteVariables(
    content: string,
    variables: Record<string, any>,
    customVariables: Record<string, any>,
    referenceDate: Date,
    now: Date
  ): string {
    return content.replace(/\{\{([^{}]+)\}\}/g, (match, rawExpression: string) => {
      const expression = rawExpression.trim();

      // Handle default values: {{variable|default}}
      const pipe = expression.indexOf('|');
      const reference = (pipe === -1 ? expression : expression.slice(0, pipe)).trim();
      const defaultValue = pipe === -1 ? undefined : expression.slice(pipe + 1).trim();

      // Handle date formats: {{date:YYYY-MM-DD}}. Only the first colon
      // separates name from format; formats such as HH:mm contain more.
      const colon = reference.indexOf(':');
      const name = (colon === -1 ? reference : reference.slice(0, colon)).trim();
      const format = colon === -1 ? undefined : reference.slice(colon + 1).trim();

      let value = Object.hasOwn(variables, name) ? variables[name] : undefined;

      // Apply format if specified
      if (format) {
        const isCustom = Object.hasOwn(customVariables, name);
        if (!isCustom && (name === 'date' || name === 'datetime')) {
          // Format the date itself, not its already formatted text.
          value = formatDate(this.withTimeOf(referenceDate, now), format);
        } else if (!isCustom && name === 'time') {
          value = formatDate(now, format);
        } else if (isDate(value)) {
          value = isValidDate(value) ? formatDate(value, format) : undefined;
        } else if (typeof value === 'string' && DATE_VALUE_RE.test(value.trim())) {
          // A calendar date is parsed as that local day, so it never slips
          // to the day before in time zones west of UTC.
          try {
            value = formatDate(parseLocalDate(value), format);
          } catch {
            // Not a real date after all; leave the text as it is.
          }
        }
      }

      // Use default if value is undefined
      if (value === undefined || value === null) {
        return defaultValue !== undefined ? defaultValue : match;
      }

      if (Array.isArray(value)) {
        return value.join(', ');
      }
      if (isDate(value)) {
        return isValidDate(value) ? formatDate(value, 'YYYY-MM-DD') : match;
      }
      if (typeof value === 'object') {
        return JSON.stringify(value);
      }

      return String(value);
    });
  }

  private withTimeOf(date: Date, time: Date): Date {
    return new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      time.getHours(),
      time.getMinutes(),
      time.getSeconds(),
      time.getMilliseconds()
    );
  }

  /**
   * Add or update frontmatter in content
   */
  private addFrontmatter(content: string, frontmatter: Record<string, any>): string {
    // Merge into the template's own frontmatter; YAML quoting, nested values
    // and existing formatting are handled by the frontmatter module.
    return mergeFrontmatter(content, frontmatter);
  }
}
