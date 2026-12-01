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

export default defineConfig({
  site: 'https://www.ewgsta.me',
  base: process.env.ASTRO_BASE || '/',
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
  },
});
