/** Path helpers for absolute POSIX paths returned by the remote file reader. */
export function remoteDirectory(path: string): string {
  const value = path.replace(/\/+$/, "");
  const home = value === "~" || value.startsWith("~/");
  const slash = value.lastIndexOf("/");
  if (slash < 0) return home ? "~" : "/";
  if (slash === 0) return home ? "~" : "/";
  return value.slice(0, slash);
}

export function remoteJoin(directory: string, name: string): string {
  if (name.startsWith("/")) return name;
  if (directory === "/" || directory === "") return `/${name}`;
  return `${directory.replace(/\/+$/, "")}/${name}`;
}

export function remoteBreadcrumbs(path: string): { name: string; path: string }[] {
  const value = path.replace(/\/+$/, "");
  const home = value === "~" || value.startsWith("~/");
  const parts = (home ? value.slice(1) : value).split("/").filter(Boolean);
  const crumbs: { name: string; path: string }[] = [];
  let current = home ? "~" : "";
  crumbs.push(home ? { name: "~", path: "~" } : { name: "/", path: "/" });
  for (const part of parts) {
    if (current === "/") current = `/${part}`;
    else if (current === "~") current = `~/${part}`;
    else current = `${current}/${part}`;
    crumbs.push({ name: part, path: current });
  }
  return crumbs;
}
