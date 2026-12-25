// Slash commands and user-defined prompt shortcuts.

export const BUILTIN_COMMANDS = [
  { name: 'compact', description: 'Summarize the conversation to free up context' },
  { name: 'clear', description: 'Start a new chat' },
  { name: 'undo', description: 'Undo the last change the assistant made' },
  { name: 'usage', description: 'Show usage and remaining limits' },
  { name: 'check', description: 'Test every kind of change the panel can make in this spreadsheet' },
  { name: 'model', description: 'Switch model, e.g. /model claude-haiku-5-5' },
  { name: 'settings', description: 'Open settings' },
  { name: 'help', description: 'List commands and shortcuts' },
];

const BUILTIN_NAMES = new Set(BUILTIN_COMMANDS.map((c) => c.name));

/** "name: prompt" per line. */
export function parseShortcuts(text) {
  const out = {};
  for (const line of (text || '').split('\n')) {
    const m = line.match(/^\s*([a-z0-9_-]+)\s*:\s*(.+)$/i);
    if (m) out[m[1].toLowerCase()] = m[2].trim();
  }
  return out;
}

/**
 * @param {string} text
 * @param {Record<string,string>} shortcuts
 */
export function parseCommand(text, shortcuts) {
  const m = text.trim().match(/^\/([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i);
  if (!m) return { type: 'prompt', text };
  const name = m[1].toLowerCase();
  const arg = (m[2] || '').trim();
  if (BUILTIN_NAMES.has(name)) return { type: 'builtin', name, arg };
  if (shortcuts[name]) return { type: 'prompt', text: arg ? `${shortcuts[name]}\n\n${arg}` : shortcuts[name] };
  return { type: 'unknown', name };
}

export function suggestCommands(text, shortcuts) {
  const m = text.match(/^\/([a-z0-9_-]*)$/i);
  if (!m) return [];
  const p = m[1].toLowerCase();
  return [
    ...BUILTIN_COMMANDS.filter((c) => c.name.startsWith(p)),
    ...Object.entries(shortcuts)
      .filter(([n]) => n.startsWith(p) && !BUILTIN_NAMES.has(n))
      .map(([name, prompt]) => ({ name, description: prompt, shortcut: true })),
  ];
}
