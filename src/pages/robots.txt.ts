import type { APIRoute } from 'astro';
import { getSite, url } from '../data/site';
import { absoluteUrl } from '../utils/seo';

export const prerender = true;

export const GET: APIRoute = async () => {
  const site = await getSite();
  const sitemap = absoluteUrl(url('/sitemap.xml'), site.siteUrl);

  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /searchindex.json',
    'Disallow: /cms',
    '',
    `Sitemap: ${sitemap}`,
    '',
  ].join('\n');

  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
};
