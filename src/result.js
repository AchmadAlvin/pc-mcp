import { config } from './config.js';
import { auditSafe, requestContext, summarizeArgs } from './safety.js';

function cap(text) {
  if (text.length <= config.maxOutputChars) return text;
  const omitted = text.length - config.maxOutputChars;
  return (
    text.slice(0, config.maxOutputChars) +
    `\n\n[truncated: ${omitted} characters omitted. Narrow the request with a smaller path, offset/limit, or max_results.]`
  );
}

export function ok(text) {
  return { content: [{ type: 'text', text: cap(String(text)) }] };
}

// Compact JSON on purpose: indentation costs the model tokens and carries no information.
export function json(value) {
  return ok(JSON.stringify(value));
}

// Text block (metadata) plus a real MCP image block. Image bytes are never written to the audit log:
// tool() only records the arguments, not the result.
export function imageResult(buffer, mimeType, info) {
  return {
    content: [
      { type: 'text', text: typeof info === 'string' ? info : JSON.stringify(info) },
      { type: 'image', data: buffer.toString('base64'), mimeType },
    ],
  };
}

export function fail(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: String(message).slice(0, 2000) }],
  };
}

export function tool(name, handler) {
  return async (args, extra) => {
    const started = Date.now();
    const ip = requestContext.getStore()?.ip ?? 'local';
    try {
      const result = await handler(args, extra);
      auditSafe({
        tool: name,
        args: summarizeArgs(args),
        ok: !result?.isError,
        ms: Date.now() - started,
        ip,
      });
      return result;
    } catch (error) {
      auditSafe({
        tool: name,
        args: summarizeArgs(args),
        ok: false,
        error: error?.message ?? String(error),
        ms: Date.now() - started,
        ip,
      });
      return fail(error?.message ?? String(error));
    }
  };
}

export function formatBytes(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Number(bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}
