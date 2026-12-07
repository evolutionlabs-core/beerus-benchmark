import { jsonLines, textOf, type Parsed, type Parser, type TraceRow } from "./types.js";

export const parseClaude: Parser = (lines) => {
  const out: Parsed = { finalMessage: "", rows: [], tokensIn: 0, tokensOut: 0 };
  let lastAssistantText = "";
  for (const e of jsonLines(lines)) {
    if (e.type === "system" && e.subtype === "init") {
      out.sessionId = e.session_id;
      out.modelId ??= e.model;
    } else if (e.type === "assistant") {
      out.modelId ??= e.message?.model;
      for (const block of e.message?.content ?? []) {
        if (block.type === "text") {
          out.rows.push({ type: "message", text: block.text });
          lastAssistantText = block.text;
        } else if (block.type === "tool_use") {
          out.rows.push({ type: "tool_call", tool: block.name, input: block.input });
        }
      }
    } else if (e.type === "user") {
      for (const block of e.message?.content ?? []) {
        if (block.type === "tool_result") out.rows.push({ type: "tool_result", text: textOf(block.content) });
      }
    } else if (e.type === "result") {
      out.sessionId = e.session_id ?? out.sessionId;
      if (typeof e.result === "string") out.finalMessage = e.result;
      const u = e.usage ?? {};
      out.tokensIn = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
      out.tokensOut = u.output_tokens ?? 0;
    }
  }
  if (out.finalMessage === "") out.finalMessage = lastAssistantText;
  return out;
};

export const parseOpencode: Parser = (lines) => {
  const out: Parsed = { finalMessage: "", rows: [], tokensIn: 0, tokensOut: 0 };
  for (const e of jsonLines(lines)) {
    out.sessionId ??= e.sessionID;
    const part = e.part ?? {};
    if (e.type === "text") {
      out.rows.push({ type: "message", text: part.text });
      out.finalMessage = part.text ?? "";
    } else if (e.type === "tool_use") {
      out.rows.push({ type: "tool_call", tool: part.tool, input: part.state?.input });
      const output = part.state?.output ?? part.state?.error;
      out.rows.push({ type: "tool_result", text: textOf(output) });
    } else if (e.type === "step_finish") {
      const t = part.tokens ?? {};
      out.tokensIn += (t.input ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0);
      out.tokensOut += (t.output ?? 0) + (t.reasoning ?? 0);
    }
  }
  return out;
};

export const parseCodex: Parser = (lines) => {
  const out: Parsed = { finalMessage: "", rows: [], tokensIn: 0, tokensOut: 0 };
  for (const e of jsonLines(lines)) {
    if (e.type === "thread.started") out.sessionId = e.thread_id;
    else if (e.type === "turn.completed") {
      out.tokensIn += e.usage?.input_tokens ?? 0;
      out.tokensOut += (e.usage?.output_tokens ?? 0) + (e.usage?.reasoning_output_tokens ?? 0);
    } else if (e.type === "item.completed") {
      const item = e.item ?? {};
      if (item.type === "error") continue;
      if (item.type === "agent_message") {
        out.rows.push({ type: "message", text: item.text });
        out.finalMessage = item.text ?? "";
      } else if (item.type === "command_execution") {
        out.rows.push({ type: "tool_call", tool: "shell", input: { command: item.command } });
        out.rows.push({ type: "tool_result", text: textOf(item.aggregated_output) });
      } else if (item.type !== "reasoning") {
        const { id: _id, type, ...rest } = item;
        const row: TraceRow = { type: "tool_call", tool: String(type), input: rest };
        out.rows.push(row);
      }
    }
  }
  return out;
};

export const parsers = { claude: parseClaude, opencode: parseOpencode, codex: parseCodex } as const;
