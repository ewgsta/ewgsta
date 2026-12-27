import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { getPosts } from '../data/posts';
import { getProjects } from '../data/projects';
import { getSite, url } from '../data/site';
import { pageUrl } from '../utils/seo';

export const prerender = true;

export async function GET(context: APIContext) {
  const [site, posts, projects] = await Promise.all([
    getSite(),
    getPosts(),
    getProjects(),
  ]);

  return rss({
    title: site.siteTitle,
    description: site.siteDescription,
    site: context.site ?? site.siteUrl,
    customData: `<language>${site.siteLanguage}</language>`,
    items: [
      ...posts.map((post) => ({
        title: post.data.title,
        description: post.data.description,
        pubDate: post.data.updated ?? post.data.date,
        link: pageUrl(url(`/${site.postsSlug}/${post.slug}`), site.siteUrl),
      })),
      ...projects.map((project) => ({
        title: project.data.title,
        description: project.data.description,
        pubDate: project.data.updated,
        link:
          project.data.redirect?.trim() ||
          pageUrl(url(`/${site.projectsSlug}/${project.slug}`), site.siteUrl),
      })),
    ],
  });
}
