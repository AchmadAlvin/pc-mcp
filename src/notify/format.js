// Pure payload normalization and notification text formatting shared by all OS adapters.

const PROVIDERS = {
  gemini: { label: 'Gemini', iconFile: 'gemini.png' },
  claude: { label: 'Claude', iconFile: 'claude.png' },
  chatgpt: { label: 'ChatGPT', iconFile: 'chatgpt.png' },
  other: { label: 'AI', iconFile: 'generic.png' },
};

const STATUSES = {
  done: { label: 'Selesai', urgency: 'normal' },
  needs_input: { label: 'Butuh jawaban', urgency: 'normal' },
  failed: { label: 'Gagal', urgency: 'critical' },
};

const MAX_CONVERSATION_CHARS = 120;
const MAX_SUMMARY_CHARS = 200;

export function normalizeText(value, maxLength) {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function normalizeNotification(input = {}) {
  const aiKey = String(input.ai ?? 'other').trim().toLowerCase();
  const statusKey = String(input.status ?? 'done').trim().toLowerCase();
  const conversation = normalizeText(input.conversation, MAX_CONVERSATION_CHARS);
  if (!conversation) throw new Error('conversation is required');

  const provider = PROVIDERS[aiKey] || PROVIDERS.other;
  const status = STATUSES[statusKey] || STATUSES.done;
  return {
    ai: PROVIDERS[aiKey] ? aiKey : 'other',
    aiLabel: provider.label,
    iconFile: provider.iconFile,
    status: STATUSES[statusKey] ? statusKey : 'done',
    statusLabel: status.label,
    urgency: status.urgency,
    conversation,
    summary: normalizeText(input.summary, MAX_SUMMARY_CHARS),
  };
}

export function windowsToastContent(model) {
  const lines = [`${model.aiLabel} · ${model.statusLabel}`];
  if (model.summary) lines.push(model.summary);
  return {
    title: model.conversation,
    lines,
    duration: model.urgency === 'critical' ? 'long' : 'short',
  };
}

export function linuxNotificationContent(model) {
  return {
    summary: `${model.aiLabel} · ${model.conversation}`,
    body: model.summary ? `${model.statusLabel}\n${model.summary}` : model.statusLabel,
    urgency: model.urgency,
  };
}
