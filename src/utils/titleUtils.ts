
export function generateDefaultChatTitle(): string {
  const now = new Date();
  return `Chat ${now.toLocaleDateString()} ${now.toLocaleTimeString()}`;
}

export function isGeneratedChatTitle(title: string): boolean {
  return /^Chat \d/.test(title.trim());
}

export function normalizeChatTitle(title: string): string {
  return title.replace(/\s+/g, " ").trim();
}

export function chatTitleFromMessage(text: string): string {
  const readable = text.replace(
    /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g,
    (_link, target: string, alias?: string) => alias?.trim() || target.split("/").pop()!.replace(/\.md$/i, ""),
  );
  const firstLine = normalizeChatTitle(readable.replace(/^\s*#+\s*/, "").split("\n")[0]);
  const compact = firstLine.length > 64 ? `${firstLine.slice(0, 61).trimEnd()}…` : firstLine;
  return compact || generateDefaultChatTitle();
}

export function sanitizeChatTitle(title: string): string {
  return title.replace(/[\\/:*?"<>|]/g, "");
} 