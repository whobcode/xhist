/** URL helpers shared by the CLI and the browser extension. Pure. */

export function isLoginWall(url) {
  const u = new URL(url);
  return /\/i\/flow\/login|\/login(?:[/?]|$)|\/i\/flow\/signup/.test(u.pathname + u.search);
}
