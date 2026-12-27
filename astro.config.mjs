import { defineConfig } from 'astro/config';
import { unified } from '@astrojs/markdown-remark';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeHighlight from 'rehype-highlight';

/**
 * Add native lazy-loading to images that come from Markdown content.
 * It keeps article pages lighter without an extra image service.
 */
function rehypeLazyImages() {
  return (tree) => {
    const visit = (node) => {
      if (node.type === 'element' && node.tagName === 'img') {
        node.properties = node.properties || {};
        if (node.properties.loading == null) node.properties.loading = 'lazy';
        if (node.properties.decoding == null) node.properties.decoding = 'async';
      }
      if (Array.isArray(node.children)) node.children.forEach(visit);
    };
    visit(tree);
  };
}

const markdownProcessor = unified({
  remarkPlugins: [remarkGfm],
  rehypePlugins: [rehypeRaw, rehypeHighlight, rehypeLazyImages],
});

const base = process.env.ASTRO_BASE || '/';
const cmsPath = `${base.replace(/\/$/, '')}/cms`;

/**
 * Astro's dev server responds with a 404 when trailingSlash is "always" and a
 * directory route is requested without its trailing slash. Redirect /cms to
 * /cms/ during local development so bookmarks and copied links still work.
 */
const cmsDevRedirect = {
  name: 'cms-dev-trailing-slash-redirect',
  configureServer(server) {
    return () => {
      server.middlewares.stack.unshift({
        route: '',
        handle(req, res, next) {
          const pathname = req.url?.split('?')[0];
          if (pathname === cmsPath || pathname === `${cmsPath}/index.html`) {
            res.statusCode = 301;
            res.setHeader('Location', `${cmsPath}/`);
            res.end();
            return;
          }
          next();
        },
      });
    };
  },
};

export default defineConfig({
  site: 'https://www.ewgsta.me',
  base,
  // Full static output: every page and endpoint is written to dist/ at build time.
  output: 'static',
  trailingSlash: 'always',
  compressHTML: true,
  prefetch: {
    prefetchAll: false,
    defaultStrategy: 'hover',
  },
  build: {
    format: 'directory',
  },
  markdown: {
    processor: markdownProcessor,
    shikiConfig: {
      // Shiki ships a `dotenv` grammar; map the commonly used `env` fence to it.
      langAlias: {
        env: 'dotenv',
      },
    },
  },
  vite: {
    plugins: [cmsDevRedirect],
  },
});
