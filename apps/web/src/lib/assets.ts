/**
 * URL of a file that ships next to index.html (sounds, icons, the service worker).
 *
 * The web build for Cloudflare is served for ANY path (single-page fallback), so its base is "/" and these resolve to the same file from every URL.
 * The default build keeps the relative base "./" because the desktop packages load the files from a file or custom-protocol origin.
 */
export const asset = (path: string): string => import.meta.env.BASE_URL + path.replace(/^\.?\//, '');
