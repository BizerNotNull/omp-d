const drivePath = /^[a-z]:[\\/]/i;
const scheme = /^[a-z][a-z\d+.-]*:/i;

export function markdownFilePath(href: string, cwd: string): string | undefined {
  let pathname = href.split(/[?#]/, 1)[0];
  const fileUrl = /^file:\/\//i.test(pathname);
  let path: string;
  try {
    if (fileUrl) {
      const url = new URL(pathname);
      if (url.hostname) return;
      pathname = url.pathname;
    }
    path = decodeURIComponent(pathname);
  } catch {
    return;
  }
  // Reject network and device paths, including percent-encoded separators.
  if (!path || /^[\\/]{2}/.test(path) || /[\x00-\x1f\x7f]/.test(path)) return;
  if (fileUrl && !cwd.startsWith("/") && drivePath.test(path.slice(1))) path = path.slice(1);

  if (drivePath.test(path)) {
    return cwd.startsWith("/") ? undefined : path.replaceAll("/", "\\");
  }
  if (scheme.test(path)) return;
  if (drivePath.test(cwd)) {
    const base = /^[\\/]/.test(path) ? cwd.slice(0, 2) : `${cwd.replace(/[\\/]$/, "")}\\`;
    return (base + path).replaceAll("/", "\\");
  }
  if (path.startsWith("/")) return path;
  if (cwd.startsWith("/") && !path.startsWith("\\")) return `${cwd.replace(/\/$/, "")}/${path}`;
}
