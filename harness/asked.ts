const trailing = /[\s"'”’)\]*_`]+$/;

export function asksQuestion(message: string): boolean {
  const lines = message.split("\n").map((l) => l.replace(trailing, "")).filter((l) => l !== "");
  const lastLine = lines[lines.length - 1];
  if (lastLine === undefined) return false;
  return lastLine.split(/(?<=[.!?])\s+/).some((sentence) => sentence.replace(trailing, "").endsWith("?"));
}
