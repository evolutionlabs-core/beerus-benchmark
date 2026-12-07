import fs from "node:fs";
import http from "node:http";

export type ReceivedHook = { at: string; path: string; headers: Record<string, string>; body: unknown };

export class Receiver {
  private server: http.Server | undefined;

  constructor(readonly port: number, readonly file: string) {}

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let body: unknown = text;
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
          fs.appendFileSync(this.file, JSON.stringify({ at: new Date().toISOString(), path: req.url ?? "", headers, body } satisfies ReceivedHook) + "\n");
          res.writeHead(200).end();
        });
      });
      this.server.once("error", reject);
      this.server.listen(this.port, () => resolve());
    });
  }

  stop(): Promise<void> {
    const server = this.server;
    if (!server) return Promise.resolve();
    this.server = undefined;
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

export function readReceived(file: string): ReceivedHook[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ReceivedHook);
}
