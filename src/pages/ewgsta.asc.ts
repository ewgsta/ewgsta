import type { APIRoute } from 'astro';
import { getSite } from '../data/site';

export const prerender = true;

export const GET: APIRoute = async () => {
  const site = await getSite();
  const key = site.gpgPublicKey.replace(/\r\n?/g, '\n').trim();
  if (!key) {
    return new Response('No GPG public key configured.\n', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  return new Response(`${key}\n`, {
    headers: {
      'Content-Type': 'application/pgp-keys; charset=utf-8',
      'Content-Disposition': 'attachment; filename="ewgsta.asc"',
    },
  });
};
