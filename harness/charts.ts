import { features } from "./schema.js";
import type { Results } from "./results.js";

export const agentColors = ["#257de0", "#f47230", "#00b894", "#f2a600", "#6a4ce2"];
export const dashes = ["", "7 3", "2 3", "9 3 2 3", "1 5"];
const ink = "#24292f";
const muted = "#57606a";
const grid = "#d8dee4";
const font = "font-family=\"-apple-system, Segoe UI, Helvetica, Arial, sans-serif\"";

export const colorOf = (index: number): string => agentColors[index % agentColors.length] as string;

export function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const pct = (rate: number): string => `${Math.round(rate * 100)}%`;

function frame(width: number, height: number, body: string[]): string {
  return [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">`, `<rect width="${width}" height="${height}" fill="#ffffff"/>`, ...body, "</svg>", ""].join("\n");
}

function yAxis(left: number, right: number, top: number, bottom: number): string[] {
  const out: string[] = [];
  for (let p = 0; p <= 100; p += 20) {
    const y = bottom - ((bottom - top) * p) / 100;
    out.push(`<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" stroke="${grid}" stroke-width="1"/>`);
    out.push(`<text x="${left - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="${muted}" ${font}>${p}%</text>`);
  }
  return out;
}

function legend(names: string[], x: number, y: number): string[] {
  const out: string[] = [];
  let cursor = x;
  for (const [i, name] of names.entries()) {
    out.push(`<rect x="${cursor}" y="${y - 9}" width="12" height="12" rx="2" fill="${colorOf(i)}"/>`);
    out.push(`<text x="${cursor + 17}" y="${y + 1}" font-size="12" fill="${ink}" ${font}>${esc(name)}</text>`);
    cursor += 17 + name.length * 7 + 18;
  }
  return out;
}

export function chartTitle(r: Results): string {
  return `${r.label} · ${r.started_at.slice(0, 10)} · Beerus ${r.beerus_version}`;
}

export function barChart(r: Results): string {
  const width = 900;
  const height = 440;
  const left = 56;
  const right = width - 20;
  const top = 76;
  const bottom = height - 56;
  const present = features.filter((f) => r.totals.some((t) => t.by_feature[f] !== undefined));
  const body: string[] = [`<text x="${left}" y="30" font-size="17" font-weight="600" fill="${ink}" ${font}>${esc(chartTitle(r))}</text>`];
  body.push(...legend(r.agents.map((a) => a.id), left, 54));
  body.push(...yAxis(left, right, top, bottom));
  const slot = (right - left) / Math.max(1, present.length);
  const barWidth = Math.min(28, (slot - 16) / Math.max(1, r.totals.length));
  for (const [g, feature] of present.entries()) {
    const groupWidth = barWidth * r.totals.length;
    const start = left + slot * g + (slot - groupWidth) / 2;
    for (const [i, t] of r.totals.entries()) {
      const f = t.by_feature[feature];
      if (f === undefined) continue;
      const rate = f.total === 0 ? 0 : f.passed / f.total;
      const h = (bottom - top) * rate;
      body.push(`<rect class="bar" x="${start + barWidth * i + 1}" y="${bottom - h}" width="${barWidth - 2}" height="${h}" fill="${colorOf(i)}"><title>${esc(`${t.agent} · ${feature}: ${f.passed}/${f.total} (${pct(rate)})`)}</title></rect>`);
    }
    body.push(`<text x="${left + slot * g + slot / 2}" y="${bottom + 20}" text-anchor="middle" font-size="12" fill="${ink}" ${font}>${esc(feature)}</text>`);
  }
  body.push(`<line x1="${left}" y1="${bottom}" x2="${right}" y2="${bottom}" stroke="${muted}" stroke-width="1"/>`);
  return frame(width, height, body);
}

export type HistoryRow = { date: string; label: string; agent: string; pass_rate: number; passed: number; total: number };

export function lineChart(rows: HistoryRow[]): string {
  const width = 900;
  const height = 460;
  const left = 56;
  const right = width - 24;
  const top = 76;
  const bottom = height - 76;
  const runs: string[] = [];
  for (const r of rows) if (!runs.includes(`${r.date}\u0000${r.label}`)) runs.push(`${r.date}\u0000${r.label}`);
  const agents = [...new Set(rows.map((r) => r.agent))];
  const body: string[] = [`<text x="${left}" y="30" font-size="17" font-weight="600" fill="${ink}" ${font}>Pass rate by run</text>`];
  body.push(...yAxis(left, right, top, bottom));
  const xAt = (i: number): number => (runs.length === 1 ? (left + right) / 2 : left + 30 + ((right - left - 60) * i) / (runs.length - 1));
  for (const [i, run] of runs.entries()) {
    const [date, label] = run.split("\u0000") as [string, string];
    body.push(`<text x="${xAt(i)}" y="${bottom + 20}" text-anchor="middle" font-size="11" fill="${ink}" ${font}>${esc(label)}</text>`);
    body.push(`<text x="${xAt(i)}" y="${bottom + 35}" text-anchor="middle" font-size="11" fill="${muted}" ${font}>${esc(date)}</text>`);
  }
  for (const [a, agent] of agents.entries()) {
    const points = rows
      .filter((r) => r.agent === agent)
      .map((r) => ({ x: xAt(runs.indexOf(`${r.date}\u0000${r.label}`)), y: bottom - (bottom - top) * r.pass_rate, row: r }));
    const dash = dashes[a % dashes.length] as string;
    if (points.length > 1) body.push(`<polyline class="line" fill="none" stroke="${colorOf(a)}" stroke-width="2.5"${dash === "" ? "" : ` stroke-dasharray="${dash}"`} points="${points.map((p) => `${p.x},${p.y}`).join(" ")}"/>`);
    for (const p of points) body.push(`<circle class="dot" cx="${p.x}" cy="${p.y}" r="4" fill="${colorOf(a)}" stroke="#ffffff" stroke-width="1"><title>${esc(`${agent} · ${p.row.label} · ${p.row.date}: ${p.row.passed}/${p.row.total} (${pct(p.row.pass_rate)})`)}</title></circle>`);
  }
  let cursor = left;
  for (const [a, agent] of agents.entries()) {
    const dash = dashes[a % dashes.length] as string;
    body.push(`<line x1="${cursor}" y1="${height - 18}" x2="${cursor + 30}" y2="${height - 18}" stroke="${colorOf(a)}" stroke-width="2.5"${dash === "" ? "" : ` stroke-dasharray="${dash}"`}/>`);
    body.push(`<circle cx="${cursor + 15}" cy="${height - 18}" r="4" fill="${colorOf(a)}"/>`);
    body.push(`<text x="${cursor + 36}" y="${height - 14}" font-size="12" fill="${ink}" ${font}>${esc(agent)}</text>`);
    cursor += 36 + agent.length * 7 + 20;
  }
  return frame(width, height, body);
}
