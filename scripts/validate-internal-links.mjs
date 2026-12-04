/**
 * Validates same-origin page links in the prerendered site.
 *
 * Runtime-only XML endpoints are explicitly allowlisted because they are
 * served by Vercel rather than generated as HTML in dist/.
 *
 * Broken links that appear only inside WordPress CMS post bodies are reported
 * as warnings instead of failing the build: that content is edited outside
 * this repo, so one bad link in a post must not block every deploy.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";
import { fileURLToPath } from "url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const DIST_DIR = join(ROOT, "dist");
const BLOG_CONTENT_DIR = join(ROOT, "src", "data", "blog-content");
const BASE_URL = "https://spiderenergy.in";
const RUNTIME_ONLY_PATHS = new Set(["/news-sitemap.xml"]);
const NON_PAGE_EXTENSIONS = /\.(?:css|csv|eot|gif|ico|jpeg|jpg|js|json|map|mp3|mp4|pdf|png|svg|txt|webm|webp|woff2?|xml)$/i;
const HREF_PATTERN = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;

function collectHtmlFiles(directory) {
  const files = [];

  for (const name of readdirSync(directory)) {
    const fullPath = join(directory, name);
    if (statSync(fullPath).isDirectory()) {
      files.push(...collectHtmlFiles(fullPath));
    } else if (name.endsWith(".html")) {
      files.push(fullPath);
    }
  }

  return files;
}

function getPagePath(href) {
  if (
    !href ||
    href.startsWith("#") ||
    (href.startsWith("/") === false && !/^https?:\/\//i.test(href))
  ) {
    return null;
  }

  let url;
  try {
    url = new URL(href, BASE_URL);
  } catch {
    return null;
  }

  if (url.origin !== BASE_URL) return null;

  const pathname = decodeURIComponent(url.pathname);
  if (RUNTIME_ONLY_PATHS.has(pathname) || NON_PAGE_EXTENSIONS.test(pathname)) {
    return null;
  }

  return pathname === "" ? "/" : pathname.replace(/\/+$/, "") || "/";
}

function routeExists(pathname) {
  if (pathname === "/") return existsSync(join(DIST_DIR, "index.html"));

  const relativePath = pathname.replace(/^\/+/, "");
  return [
    join(DIST_DIR, relativePath),
    join(DIST_DIR, relativePath, "index.html"),
    join(DIST_DIR, relativePath + ".html"),
  ].some(existsSync);
}

if (!existsSync(DIST_DIR)) {
  console.error("Internal-link validation failed: dist/ does not exist.");
  process.exit(1);
}

function loadCmsPostFiles() {
  const files = new Set();
  if (!existsSync(BLOG_CONTENT_DIR)) return files;

  for (const name of readdirSync(BLOG_CONTENT_DIR)) {
    if (!name.endsWith(".json")) continue;
    try {
      const { meta } = JSON.parse(readFileSync(join(BLOG_CONTENT_DIR, name), "utf-8"));
      if (meta?.source === "wordpress" && meta.slug) {
        files.add(join(DIST_DIR, "blog", meta.slug, "index.html"));
      }
    } catch {
      // Unreadable content file: treat its page as repo-owned (strict).
    }
  }

  return files;
}

const cmsPostFiles = loadCmsPostFiles();
const routeCache = new Map();
// pagePath -> { repo: string[], cms: string[] } source files linking to it
const missing = new Map();

for (const file of collectHtmlFiles(DIST_DIR)) {
  const html = readFileSync(file, "utf-8");
  const isCmsPost = cmsPostFiles.has(file);

  for (const match of html.matchAll(HREF_PATTERN)) {
    const pagePath = getPagePath(match[1] || match[2]);
    if (!pagePath) continue;

    if (!routeCache.has(pagePath)) routeCache.set(pagePath, routeExists(pagePath));
    if (routeCache.get(pagePath)) continue;

    if (!missing.has(pagePath)) missing.set(pagePath, { repo: new Set(), cms: new Set() });
    missing.get(pagePath)[isCmsPost ? "cms" : "repo"].add(relative(ROOT, file));
  }
}

const errors = [...missing].filter(([, sources]) => sources.repo.size > 0);
const warnings = [...missing].filter(([, sources]) => sources.repo.size === 0);

if (warnings.length > 0) {
  console.warn(
    "Warning: " + warnings.length + " broken link(s) found only in WordPress CMS posts " +
    "(not failing the build — fix the link in WordPress):"
  );
  for (const [pagePath, sources] of warnings) {
    for (const sourceFile of sources.cms) console.warn("  " + sourceFile + " -> " + pagePath);
  }
}

if (errors.length > 0) {
  console.error(
    "Internal-link validation failed: " + errors.length + " missing page route(s)."
  );
  for (const [pagePath, sources] of errors) {
    for (const sourceFile of sources.repo) console.error("  " + sourceFile + " -> " + pagePath);
  }
  process.exit(1);
}

console.log("Checked " + routeCache.size + " same-origin page link target(s).");
console.log("All repo-owned internal page links resolve to generated routes.");
