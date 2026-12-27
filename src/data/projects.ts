import { getCollection } from 'astro:content';
import type { CollectionEntry } from 'astro:content';

export type Project = CollectionEntry<'projects'>;

export const PROJECTS_PER_PAGE = 5;

export interface ProjectView extends Project {
  slug: string;
}

export const slugOf = (id: string): string => String(id).replace(/\.(md|mdx)$/, '');

const TECH_BADGE_COLORS: Record<string, string> = {
  vue: '#42b883',
  vuejs: '#42b883',
  'vue.js': '#42b883',
  'vue.js 3': '#42b883',
  javascript: '#3178c6',
  js: '#3178c6',
  typescript: '#3178c6',
  ts: '#3178c6',
  css: '#1572b6',
  css3: '#1572b6',
  'vanilla css': '#1572b6',
  html: '#e34f26',
  html5: '#e34f26',
  python: '#3776ab',
  react: '#087ea4',
  'next.js': '#2f3338',
  nextjs: '#2f3338',
  hono: '#e36002',
  fastapi: '#009688',
  expo: '#2f3338',
  'express.js': '#4b5563',
  express: '#4b5563',
  astro: '#ff5d01',
  svelte: '#ff3e00',
  'tailwind css': '#06b6d4',
  tailwind: '#06b6d4',
  vite: '#646cff',
  node: '#5fa04e',
  'node.js': '#5fa04e',
  go: '#00add8',
  golang: '#00add8',
  rust: '#b7410e',
  ruby: '#cc342d',
  php: '#777bb4',
  java: '#b07219',
  kotlin: '#7f52ff',
  'c#': '#512bd4',
  csharp: '#512bd4',
  'c++': '#00599c',
  c: '#64748b',
  docker: '#2496ed',
  bash: '#4eaa25',
  shell: '#4eaa25',
  git: '#f05032',
  sass: '#cc6699',
  scss: '#cc6699',
  markdown: '#4b5563',
  md: '#4b5563',
  postgres: '#4169e1',
  postgresql: '#4169e1',
  mysql: '#4479a1',
  mongodb: '#47a248',
  redis: '#dc382d',
};

/** Returns the shield-style accent color for a project's tech tag. */
export function techBadgeColor(name: string): string {
  return TECH_BADGE_COLORS[name.trim().toLowerCase()] ?? '#475569';
}

export interface ProjectLink {
  kind: 'website' | 'github';
  href: string;
  label: string;
  icon: string;
}

/**
 * Resolves a project's external links in display order: website first, then
 * GitHub. Explicit `website` / `github` fields win over the legacy `link`.
 */
export function projectLinks(project: Project): ProjectLink[] {
  const legacy = (project.data.link ?? '').trim();
  const legacyIsGithub = /github\.com/i.test(legacy);
  const website =
    (project.data.website ?? '').trim() ||
    (legacy && !legacyIsGithub ? legacy : '');
  const github =
    (project.data.github ?? '').trim() ||
    (legacy && legacyIsGithub ? legacy : '');

  const links: ProjectLink[] = [];
  if (website) {
    links.push({
      kind: 'website',
      href: website,
      label: 'Visit website',
      icon: 'globe',
    });
  }
  if (github) {
    links.push({
      kind: 'github',
      href: github,
      label: 'Visit GitHub',
      icon: 'github',
    });
  }
  return links;
}

export async function getProjects(): Promise<ProjectView[]> {
  const projects = await getCollection('projects');
  return projects
    .filter((project) => !project.data.draft)
    .sort((a, b) => {
      if (a.data.featured !== b.data.featured) {
        return a.data.featured ? -1 : 1;
      }
      if (a.data.priority !== b.data.priority) {
        return b.data.priority - a.data.priority;
      }
      return a.id.localeCompare(b.id);
    })
    .map((project) => ({ ...project, slug: slugOf(project.id) }));
}