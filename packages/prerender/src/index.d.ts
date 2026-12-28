export interface PrerenderRouteEntry {
  path: string;
  label?: string;
  lastmod?: string;
  changefreq?: string;
  priority?: string;
  sitemap?: boolean;
}

export type PrerenderRoute = string | PrerenderRouteEntry;

export interface SitemapOptions {
  path?: string;
  defaultLastmod?: string;
}

export interface TransformHtmlContext {
  route: string;
  origin: string;
}

export interface PrerenderOptions {
  routes: PrerenderRoute[];
  siteUrl: string;
  distDir?: string;
  waitFor?: string;
  apiPatterns?: string[] | false;
  retries?: number;
  audit?: boolean;
  sitemap?: boolean | SitemapOptions;
  transformHtml?: (html: string, context: TransformHtmlContext) => string | Promise<string>;
  isReady?: (page: unknown, route: string) => unknown | Promise<unknown>;
}

export interface PrerenderedPage {
  route: string;
  html: string;
}

export interface PrerenderResult {
  pages: PrerenderedPage[];
  warnings: string[];
  sitemap: string | null;
}

export interface AuditPagesOptions {
  minWords?: number;
  similarityThreshold?: number;
}

export interface AuditPagesReport {
  errors: string[];
  warnings: string[];
}

export interface BuildSitemapOptions {
  siteUrl: string;
  defaultLastmod?: string;
}

/** Prerenders static SEO HTML for each route and injects `<meta name="generator" content="Astratra">` into `<head>` (preserving any existing generator tag alongside it, except when Humalis or Astratra is already declared). */
export function prerender(options: PrerenderOptions): Promise<PrerenderResult>;
export function dependency(name: string): Promise<unknown>;
export function buildSitemap(routes: PrerenderRoute[], options: BuildSitemapOptions): string;
export function sitemapPaths(xml: string, siteUrl: string): string[];
export function auditSitemap(xml: string, renderedPaths: string[], siteUrl: string): string[];
export function auditPages(pages: PrerenderedPage[], options?: AuditPagesOptions): AuditPagesReport;
export function extractVisibleText(html: string): string;
