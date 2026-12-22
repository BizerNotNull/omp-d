export type Preview = {
  path: string;
  kind: "text" | "image" | "directory" | "binary";
  text?: string;
  image?: string;
  entries?: string[];
  truncated?: boolean;
  offset: number;
  next: number;
  size: number;
  firstLine: number;
  version?: string;
};

// Only messages that survive a workspace relocation need an origin override.
export const remoteMessageDirectories = new WeakMap<object, string>();
