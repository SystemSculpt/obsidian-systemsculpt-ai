import { DEFAULT_DIRS } from "../../../core/settings/defaultDirectories";

const DEFAULT_CHATS_DIRECTORY = DEFAULT_DIRS.chatsDirectory;

export function resolveChatsDirectory(
  settings: Readonly<{ chatsDirectory?: unknown }>,
): string {
  const configured = typeof settings.chatsDirectory === "string"
    ? settings.chatsDirectory.replace(/\/+$/u, "")
    : "";
  return configured || DEFAULT_CHATS_DIRECTORY;
}

export function resolveKnownChatsDirectories(
  settings: Readonly<{ chatsDirectory?: unknown; knownChatsDirectories?: unknown }>,
): string[] {
  return [...new Set([
    resolveChatsDirectory(settings),
    ...recordedChatsDirectories(settings),
  ])];
}

export function recordedChatsDirectories(
  settings: Readonly<{ knownChatsDirectories?: unknown }>,
): string[] {
  const recorded: unknown[] = Array.isArray(settings.knownChatsDirectories)
    ? settings.knownChatsDirectories
    : [];
  return [
    DEFAULT_CHATS_DIRECTORY,
    ...recorded.map((chatsDirectory) => resolveChatsDirectory({ chatsDirectory })),
  ];
}

export function isPathInDirectory(path: string, directory: string): boolean {
  return path === directory || path.startsWith(`${directory}/`);
}

export function isPathInKnownChatsDirectory(
  path: string,
  settings: Readonly<{ chatsDirectory?: unknown; knownChatsDirectories?: unknown }>,
): boolean {
  return resolveKnownChatsDirectories(settings).some(directory => isPathInDirectory(path, directory));
}
