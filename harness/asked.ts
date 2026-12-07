const trailing = /[\s"'”’)\]*_`]+$/;

export function asksQuestion(message: string): boolean {
  const lines = message.split("\n").map((l) => l.replace(trailing, "")).filter((l) => l !== "");
  const lastLine = lines[lines.length - 1];
  if (lastLine === undefined) return false;
  if (lastLine.endsWith("?")) return true;
  const sentences = lastLine.split(/(?<=[.!?])\s+/);
  return (sentences[sentences.length - 1] ?? "").endsWith("?");
}
