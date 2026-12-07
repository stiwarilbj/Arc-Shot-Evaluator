export function formatUiStatement(text: string) {
  return text.trim().replace(/(?<!\.)\.(?=\s+[A-Z])/g, " ·").replace(/(?<!\.)\.$/, "");
}
