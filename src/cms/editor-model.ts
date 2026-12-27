import { isMap, parse, parseDocument } from 'yaml';
import {
  dateToday,
  isValidSlug,
  parseCommaList,
  parseMarkdown,
  serializeMarkdown,
  slugify,
  toStringList,
  toStringValue,
  toDateInput,
} from './content';
import type { Section } from './types';

export interface EditorModel {
  title: string;
  slug: string;
  description: string;
  date: string;
  updated: string;
  thumbnail: string;
  keywords: string;
  website: string;
  github: string;
  redirect: string;
  link: string;
  version: string;
  versionLabel: string;
  license: string;
  tech: string;
  featured: boolean;
  priority: string;
  draft: boolean;
  body: string;
}

function hasKey(data: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(data, key);
}

export function deriveSlugFromTitle(title: string): string {
  return slugify(title);
}

export function emptyModel(section: Section): EditorModel {
  return {
    title: '',
    slug: '',
    description: '',
    date: section === 'posts' ? dateToday() : '',
    updated: '',
    thumbnail: '',
    keywords: '',
    website: '',
    github: '',
    redirect: '',
    link: '',
    version: '',
    versionLabel: '',
    license: '',
    tech: '',
    featured: false,
    priority: '',
    draft: section === 'posts',
    body: '',
  };
}

export function modelFromContent(section: Section, raw: string): EditorModel {
  const { data, body } = parseMarkdown(raw);
  const base = emptyModel(section);
  return {
    ...base,
    title: toStringValue(data.title),
    slug: '',
    description: toStringValue(data.description),
    date: toDateInput(data.date) || base.date,
    updated: toDateInput(data.updated),
    thumbnail: toStringValue(data.thumbnail),
    keywords: toStringList(data.keywords).join(', '),
    website: toStringValue(data.website),
    github: toStringValue(data.github),
    redirect: toStringValue(data.redirect),
    link: toStringValue(data.link),
    version: toStringValue(data.version),
    versionLabel: toStringValue(data.versionLabel),
    license: toStringValue(data.license),
    tech: toStringList(data.tech).join(', '),
    featured: data.featured === true,
    priority:
      typeof data.priority === 'number' || typeof data.priority === 'string'
        ? String(data.priority)
        : '',
    draft: data.draft === true,
    body,
  };
}

/** Serializes the form model with section-specific frontmatter fields. */
export function serializeModel(
  section: Section,
  model: EditorModel,
  originalRaw: string
): string {
  const original = originalRaw ? parseMarkdown(originalRaw).data : {};
  const data: Record<string, unknown> = { ...original };

  const setText = (key: string, value: string, keepEmpty = false): void => {
    const trimmed = value.trim();
    if (trimmed || (keepEmpty && hasKey(original, key))) {
      data[key] = trimmed;
    } else {
      delete data[key];
    }
  };

  data.title = model.title.trim();
  setText('description', model.description);

  if (section === 'posts') {
    data.date = model.date;
    setText('updated', model.updated);
    setText('thumbnail', model.thumbnail);
    const keywords = parseCommaList(model.keywords);
    if (keywords.length) data.keywords = keywords;
    else delete data.keywords;
  } else {
    setText('website', model.website);
    setText('github', model.github);
    setText('redirect', model.redirect);
    setText('link', model.link);
    setText('version', model.version);
    setText('versionLabel', model.versionLabel);
    setText('license', model.license);
    const tech = parseCommaList(model.tech);
    if (tech.length) data.tech = tech;
    else delete data.tech;
    if (model.featured || hasKey(original, 'featured')) {
      data.featured = model.featured;
    } else {
      delete data.featured;
    }
    const priority = Number.parseInt(model.priority.trim(), 10);
    if (Number.isFinite(priority) && (priority !== 0 || hasKey(original, 'priority'))) {
      data.priority = priority;
    } else {
      delete data.priority;
    }
    setText('updated', model.updated);
  }

  if (model.draft || hasKey(original, 'draft')) {
    data.draft = model.draft;
  } else {
    delete data.draft;
  }

  return serializeMarkdown(data, model.body);
}

export function validateModel(
  section: Section,
  model: EditorModel,
  options: { isNew: boolean; slug: string; existingSlugs?: Set<string> }
): string[] {
  const errors: string[] = [];
  if (!model.title.trim()) errors.push('Title is required.');
  if (options.isNew) {
    const slug = model.slug.trim();
    if (!slug) {
      errors.push('Slug is required.');
    } else if (!isValidSlug(slug)) {
      errors.push('Slug may only contain lowercase letters, numbers and hyphens.');
    } else if (options.existingSlugs?.has(slug)) {
      errors.push(`A file with slug "${slug}" already exists.`);
    }
  }
  if (section === 'posts' && !model.date.trim()) {
    errors.push('Date is required.');
  }
  if (model.date && !/^\d{4}-\d{2}-\d{2}$/.test(model.date)) {
    errors.push('Date must be in YYYY-MM-DD format.');
  }
  if (model.updated && !/^\d{4}-\d{2}-\d{2}$/.test(model.updated)) {
    errors.push('Updated date must be in YYYY-MM-DD format.');
  }
  if (section === 'projects' && model.priority.trim()) {
    if (!/^-?\d+$/.test(model.priority.trim())) {
      errors.push('Priority must be a whole number.');
    }
  }
  return errors;
}

const PGP_PUBLIC_KEY_BEGIN = '-----BEGIN PGP PUBLIC KEY BLOCK-----';
const PGP_PUBLIC_KEY_END = '-----END PGP PUBLIC KEY BLOCK-----';

export function normalizeGpgPublicKey(raw: string): string {
  const trimmed = raw.replace(/\r\n?/g, '\n').trim();
  return trimmed ? `${trimmed}\n` : '';
}

export function validateGpgPublicKey(raw: string): string | null {
  const key = normalizeGpgPublicKey(raw).trim();
  if (!key) return null;
  if (!key.startsWith(PGP_PUBLIC_KEY_BEGIN) || !key.endsWith(PGP_PUBLIC_KEY_END)) {
    return 'GPG key must be an ASCII-armored public key (.asc) with BEGIN and END PGP PUBLIC KEY BLOCK lines.';
  }
  return null;
}

export function validateSiteConfig(raw: string): string | null {
  if (!raw.trim()) return 'Site config cannot be empty.';
  try {
    const data: unknown = parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return 'Site config must be a YAML mapping (key: value).';
    }
    const gpg = (data as Record<string, unknown>).gpgPublicKey;
    if (gpg !== undefined && gpg !== null) {
      if (typeof gpg !== 'string') {
        return 'GPG public key must be text.';
      }
      const gpgError = validateGpgPublicKey(gpg);
      if (gpgError) return gpgError;
    }
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Invalid YAML: ${message}`;
  }
}

function localDateStamp(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function defaultCommitMessage(
  section: Section | 'site',
  fileName: string,
  date = new Date()
): string {
  const file = fileName.trim() || (section === 'site' ? 'config.yaml' : 'untitled.md');
  return `[e-cms] (${section}) ${file} - ${localDateStamp(date)}`;
}

/* ---------------------------------------------------------------- */
/* Site settings form model                                          */
/* ---------------------------------------------------------------- */

export interface SiteFieldDef {
  key: string;
  label: string;
  kind?: 'text' | 'url' | 'email' | 'textarea' | 'gpg';
  placeholder?: string;
  hint?: string;
  full?: boolean;
  rows?: number;
}

export interface SiteFieldGroup {
  title: string;
  fields: SiteFieldDef[];
}

export const SITE_FIELD_GROUPS: SiteFieldGroup[] = [
  {
    title: 'General',
    fields: [
      { key: 'siteTitle', label: 'Site title', placeholder: 'Furkan (ewgsta)' },
      { key: 'siteAuthor', label: 'Author', placeholder: 'Furkan Can K.' },
      { key: 'siteUrl', label: 'Site URL', kind: 'url', placeholder: 'https://example.com' },
      { key: 'mail', label: 'Email', kind: 'email', placeholder: 'hello@example.com' },
      {
        key: 'siteLanguage',
        label: 'Site language',
        placeholder: 'en',
        hint: 'Used for the html lang attribute and date formatting.',
      },
      { key: 'logoText', label: 'Logo text', placeholder: 'Optional text beside the avatar' },
      {
        key: 'siteDescription',
        label: 'Site description',
        kind: 'textarea',
        rows: 3,
        full: true,
        hint: 'Default description for pages and social previews.',
      },
      {
        key: 'siteKeywords',
        label: 'Site keywords',
        kind: 'textarea',
        rows: 2,
        full: true,
        hint: 'Default meta keywords, comma or line separated.',
      },
    ],
  },
  {
    title: 'Home & branding',
    fields: [
      { key: 'heroTitle', label: 'Hero title', placeholder: 'Hero title' },
      { key: 'findMeOnLabel', label: 'Social row label', placeholder: 'Find me on' },
      {
        key: 'quoteText',
        label: 'Quote text',
        kind: 'textarea',
        rows: 2,
        full: true,
        placeholder: 'Short introduction shown on the home page.',
      },
      { key: 'logoUrl', label: 'Logo URL', placeholder: '/avatar.webp' },
      { key: 'ogImage', label: 'Open Graph image', placeholder: '/og-default.png' },
      {
        key: 'footerText',
        label: 'Footer text',
        full: true,
        placeholder: 'Leave empty for the automatic year range',
      },
    ],
  },
  {
    title: 'GPG public key',
    fields: [
      {
        key: 'gpgPublicKey',
        label: 'Armored public key (.asc)',
        kind: 'gpg',
        full: true,
        rows: 7,
        hint: 'Upload an ASCII-armored .asc public key or paste it here. When set, the home page shows a verified badge and a download link.',
      },
    ],
  },
  {
    title: 'Section labels',
    fields: [
      { key: 'postsLabel', label: 'Posts label', placeholder: 'Posts' },
      { key: 'projectsLabel', label: 'Projects label', placeholder: 'Projects' },
      { key: 'readMoreLabel', label: 'Read more label', placeholder: 'Read more' },
      { key: 'viewAllProjectsLabel', label: 'View all projects label', placeholder: 'View all projects' },
      { key: 'viewAllPostsLabel', label: 'View all posts label', placeholder: 'View all posts' },
      { key: 'backToPostsLabel', label: 'Back to posts label', placeholder: '← Back to Posts' },
      { key: 'backToHomeLabel', label: 'Back to home label', placeholder: '← Back to Home' },
      { key: 'backToProjectsLabel', label: 'Back to projects label', placeholder: '← Back to Projects' },
    ],
  },
  {
    title: 'Search & routes',
    fields: [
      { key: 'searchPlaceholder', label: 'Search placeholder', placeholder: 'Search' },
      { key: 'searchEmptyState', label: 'Search empty state', placeholder: 'Type to search' },
      { key: 'searchNoResults', label: 'Search no results text', placeholder: 'No results were found: "{query}".', full: true },
      { key: 'postsSlug', label: 'Posts URL slug', placeholder: 'posts' },
      { key: 'projectsSlug', label: 'Projects URL slug', placeholder: 'projects' },
    ],
  },
];

export const SITE_FIELD_KEYS: string[] = SITE_FIELD_GROUPS.flatMap((group) =>
  group.fields.map((field) => field.key)
);

export interface SiteLinkModel {
  platform: string;
  url: string;
  priority: string;
  isCopyable: boolean;
  copyValue: string;
}

export interface SiteFormModel {
  fields: Record<string, string>;
  links: SiteLinkModel[];
}

function linkFromRaw(value: unknown): SiteLinkModel {
  const data =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    platform: toStringValue(data.platform),
    url: toStringValue(data.url),
    priority: toStringValue(data.priority ?? 0),
    isCopyable: data.isCopyable === true,
    copyValue: toStringValue(data.copyValue),
  };
}

export function siteModelFromRaw(raw: string): SiteFormModel {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    /* invalid YAML is handled before switching to the form */
  }
  const fields: Record<string, string> = {};
  for (const key of SITE_FIELD_KEYS) {
    fields[key] = toStringValue(data[key]);
  }
  const links = Array.isArray(data.links)
    ? data.links.map((link) => linkFromRaw(link))
    : [];
  return { fields, links };
}

function siteDocument(raw: string) {
  try {
    const doc = parseDocument(raw);
    if (isMap(doc.contents)) return doc;
  } catch {
    /* fall through to a fresh mapping */
  }
  return parseDocument('{}');
}

function siteLinkRecord(link: SiteLinkModel): Record<string, unknown> {
  const priority = Number.parseInt(link.priority.trim(), 10);
  const record: Record<string, unknown> = {
    platform: link.platform.trim(),
    url: link.url.trim(),
  };
  if (link.isCopyable) record.isCopyable = true;
  if (link.copyValue.trim()) record.copyValue = link.copyValue.trim();
  record.priority = Number.isFinite(priority) ? priority : 0;
  return record;
}

/**
 * Applies the structured site form to the YAML document while preserving the
 * original document structure and formatting of untouched keys.
 */
export function serializeSiteModel(
  baseRaw: string,
  model: SiteFormModel
): string {
  const doc = siteDocument(baseRaw);
  const baseData = (doc.toJS() ?? {}) as Record<string, unknown>;

  for (const key of SITE_FIELD_KEYS) {
    const value = model.fields[key] ?? '';
    const original = toStringValue(baseData[key]);
    if (value === original) continue;
    if (key === 'gpgPublicKey') {
      const normalized = normalizeGpgPublicKey(value);
      if (!normalized) {
        if (doc.has(key)) doc.delete(key);
      } else if (normalized !== original) {
        doc.set(key, normalized);
      }
      continue;
    }
    if (doc.has(key) || value.trim() !== '') {
      doc.set(key, value);
    }
  }

  const originalLinks = Array.isArray(baseData.links)
    ? baseData.links.map((link) => linkFromRaw(link))
    : [];
  if (JSON.stringify(model.links) !== JSON.stringify(originalLinks)) {
    if (doc.has('links') || model.links.length) {
      doc.set('links', model.links.map((link) => siteLinkRecord(link)));
    }
  }

  return doc.toString();
}
