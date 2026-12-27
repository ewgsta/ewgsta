import { parse, stringify } from 'yaml';
import type { ParsedMarkdown, Section } from './types';

export const SECTION_DIRS: Record<Section, string> = {
  posts: 'src/content/posts',
  projects: 'src/content/projects',
};

export const SITE_CONFIG_PATH = 'src/content/site/config.yaml';

export const SECTION_LABELS: Record<Section, string> = {
  posts: 'Posts',
  projects: 'Projects',
};

export function parseMarkdown(raw: string): ParsedMarkdown {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---')) return { data: {}, body: raw };
  const lines = normalized.split('\n');
  if (!/^---[ \t]*$/.test(lines[0] ?? '')) return { data: {}, body: raw };
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (/^---[ \t]*$/.test(lines[i] ?? '')) {
      end = i;
      break;
    }
  }
  if (end === -1) return { data: {}, body: raw };

  let data: Record<string, unknown> = {};
  const yamlSource = lines.slice(1, end).join('\n');
  if (yamlSource.trim()) {
    const parsed: unknown = parse(yamlSource);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  }
  const body = lines.slice(end + 1).join('\n').replace(/^\n+/, '');
  return { data, body };
}

/** Serializes frontmatter data and body back into a Markdown document. */
export function serializeMarkdown(
  data: Record<string, unknown>,
  body: string
): string {
  const cleanData: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim() === '' && key !== 'link') {
      continue;
    }
    if (Array.isArray(value) && value.length === 0) continue;
    cleanData[key] = value;
  }
  const yamlText = stringify(cleanData, { lineWidth: 0 }).replace(/\n+$/, '');
  const cleanBody = body.replace(/^\r?\n+/, '').replace(/\s+$/, '');
  return `---\n${yamlText}\n---\n${cleanBody ? `${cleanBody}\n` : ''}`;
}

/** Normalizes a YAML date-ish value into YYYY-MM-DD for date inputs. */
export function toDateInput(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    const match = trimmed.match(/^\d{4}-\d{2}-\d{2}/);
    if (match) return match[0];
    if (trimmed) {
      const date = new Date(trimmed);
      if (!Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10);
    }
  }
  return '';
}

export function toStringValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

export function toStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : String(item)))
      .filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

export function parseCommaList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

export function isValidSlug(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

export function formatDateShort(value: string | undefined): string {
  if (!value) return '';
  const date = new Date(
    /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value
  );
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function formatRelativeDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const diffSeconds = Math.round((date.getTime() - Date.now()) / 1000);
  const abs = Math.abs(diffSeconds);
  const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (abs < 60) return formatter.format(diffSeconds, 'second');
  if (abs < 3600) return formatter.format(Math.round(diffSeconds / 60), 'minute');
  if (abs < 86400) return formatter.format(Math.round(diffSeconds / 3600), 'hour');
  if (abs < 86400 * 30) {
    return formatter.format(Math.round(diffSeconds / 86400), 'day');
  }
  if (abs < 86400 * 365) {
    return formatter.format(Math.round(diffSeconds / (86400 * 30)), 'month');
  }
  return formatter.format(Math.round(diffSeconds / (86400 * 365)), 'year');
}

export function dateToday(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 10);
}
