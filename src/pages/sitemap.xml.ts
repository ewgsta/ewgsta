import type { APIRoute } from 'astro';
import { getPosts } from '../data/posts';
import { getProjects } from '../data/projects';
import { getSite, url } from '../data/site';
import { pageUrl } from '../utils/seo';

export const prerender = true;

interface SitemapEntry {
  loc: string;
  lastmod?: string;
  changefreq?: string;
  priority?: string;
}

const newest = (dates: Array<Date | undefined>): Date | undefined =>
  dates
    .filter((date): date is Date => Boolean(date))
    .sort((a, b) => b.getTime() - a.getTime())[0];

export const GET: APIRoute = async () => {
  const [site, posts, projects] = await Promise.all([
    getSite(),
    getPosts(),
    getProjects(),
  ]);

  const toEntry = (
    path: string,
    lastmod: Date | undefined,
    changefreq: string,
    priority: string
  ): SitemapEntry => ({
    loc: pageUrl(url(path), site.siteUrl),
    lastmod: lastmod?.toISOString(),
    changefreq,
    priority,
  });

  const linkedProjects = projects.filter((project) => !project.data.redirect);
  const latestPost = newest(posts.map((post) => post.data.updated ?? post.data.date));
  const latestProject = newest(
    linkedProjects.map((project) => project.data.updated)
  );

  const entries: SitemapEntry[] = [
    toEntry('/', newest([latestPost, latestProject]), 'weekly', '1.0'),
    toEntry(`/${site.projectsSlug}`, latestProject, 'weekly', '0.9'),
    ...linkedProjects.map((project) =>
      toEntry(
        `/${site.projectsSlug}/${project.slug}`,
        project.data.updated,
        'yearly',
        '0.7'
      )
    ),
    ...(posts.length
      ? [
          toEntry(`/${site.postsSlug}`, latestPost, 'weekly', '0.9'),
          ...posts.map((post) =>
            toEntry(
              `/${site.postsSlug}/${post.slug}`,
              post.data.updated ?? post.data.date,
              'monthly',
              '0.7'
            )
          ),
        ]
      : []),
  ];

  const items = entries
    .map((entry) => {
      const lastmod = entry.lastmod
        ? `<lastmod>${entry.lastmod}</lastmod>`
        : '';
      return `<url><loc>${entry.loc}</loc>${lastmod}<changefreq>${entry.changefreq}</changefreq><priority>${entry.priority}</priority></url>`;
    })
    .join('');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${items}</urlset>`;

  return new Response(xml, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
