import { config } from './config.js';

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

export function json(value) {
  return ok(JSON.stringify(value, null, 2));
}

export function fail(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: String(message).slice(0, 2000) }],
  };
}

export function tool(name, handler) {
  return async (args, extra) => {
    try {
      return await handler(args, extra);
    } catch (error) {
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
