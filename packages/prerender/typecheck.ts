import {
  auditPages,
  auditSitemap,
  buildSitemap,
  dependency,
  extractVisibleText,
  prerender,
  sitemapPaths
} from './src';
import type {
  AuditPagesReport,
  PrerenderOptions,
  PrerenderResult,
  PrerenderRoute
} from './src';

const routes: PrerenderRoute[] = ['/', { path: '/about', label: 'About', priority: '0.8', sitemap: true }];

const options: PrerenderOptions = {
  routes,
  siteUrl: 'https://example.com',
  distDir: 'dist',
  waitFor: 'meta[name="description"]',
  apiPatterns: ['**/api/**'],
  retries: 1,
  audit: true,
  sitemap: { path: 'sitemap.xml', defaultLastmod: '2026-12-28' },
  transformHtml: (html, ctx) => `${html}<!-- ${ctx.route} -->`,
  isReady: async () => undefined
};

const cleaned = '<html><head><meta name="generator" content="Astratra"><title>Page</title></head><body></body></html>';
const xml: string = buildSitemap(routes, { siteUrl: 'https://example.com' });
const paths: string[] = sitemapPaths(xml, 'https://example.com');
const sitemapIssues: string[] = auditSitemap(xml, ['/', '/about'], 'https://example.com');
const report: AuditPagesReport = auditPages([{ route: '/', html: cleaned }], { minWords: 10, similarityThreshold: 0.9 });
const text: string = extractVisibleText(cleaned);

async function checkPrerender(): Promise<void> {
  const result: PrerenderResult = await prerender(options);
  const mod: unknown = await dependency('vite');
  void [result.pages, result.warnings, result.sitemap, mod];
}

void [paths, sitemapIssues, report.errors, text, checkPrerender];
