import { createContext, type ReactElement } from "react";
import { ContextMenu } from "@base-ui/react/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { invoke } from "@/lib/diagnostics";
import type { FileTarget } from "@/lib/remote-reference";
import { remoteDirectory } from "./remote-path";

export type RemoteFiles = {
  destination: string;
  cwd: string;
  open: (target: FileTarget) => void;
  add: (text: string) => void;
  error: (error: unknown) => void;
};

export const RemoteFilesContext = createContext<RemoteFiles | undefined>(undefined);

export function RemoteFileLink({ files, target, children }: { files: RemoteFiles; target: FileTarget; children: ReactElement }) {
  const { path } = target;
  return <ContextMenu.Root>
    <ContextMenu.Trigger render={children} aria-haspopup="menu" />
    <ContextMenu.Portal>
      <ContextMenu.Positioner className="z-50 outline-none">
        <ContextMenu.Popup aria-label="Remote file actions" className="max-h-(--available-height) min-w-40 overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none">
          <DropdownMenuItem onClick={() => files.open(target)}>Open preview</DropdownMenuItem>
          <DropdownMenuItem onClick={() => files.open({ path: remoteDirectory(path) })}>Open containing folder</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void invoke("download_remote_file", { destination: files.destination, path }).catch(files.error)}>Download…</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void navigator.clipboard.writeText(path).catch(files.error)}>Copy path</DropdownMenuItem>
          <DropdownMenuItem onClick={() => files.add(path)}>Add path to draft</DropdownMenuItem>
        </ContextMenu.Popup>
      </ContextMenu.Positioner>
    </ContextMenu.Portal>
  </ContextMenu.Root>;
}
