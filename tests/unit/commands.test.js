import { describe, it, expect } from 'vitest';
import { parseCommand, parseShortcuts, BUILTIN_COMMANDS, suggestCommands } from '../../extension/lib/commands.js';

const shortcuts = parseShortcuts('clean: Trim spaces and fix capitalization in the selection\n\nbad line\ndupes : Highlight duplicate values in the selection');

describe('parseShortcuts', () => {
  it('parses "name: prompt" lines and skips junk', () => {
    expect(shortcuts).toEqual({ clean: 'Trim spaces and fix capitalization in the selection', dupes: 'Highlight duplicate values in the selection' });
  });
});

describe('parseCommand', () => {
  it('recognises built-ins', () => {
    expect(parseCommand('/compact', shortcuts)).toEqual({ type: 'builtin', name: 'compact', arg: '' });
    expect(parseCommand('/model claude-haiku-5-5', shortcuts)).toEqual({ type: 'builtin', name: 'model', arg: 'claude-haiku-5-5' });
  });

  it('expands shortcuts, appending any extra text', () => {
    expect(parseCommand('/dupes', shortcuts)).toEqual({ type: 'prompt', text: 'Highlight duplicate values in the selection' });
    expect(parseCommand('/clean only column A', shortcuts)).toEqual({ type: 'prompt', text: 'Trim spaces and fix capitalization in the selection\n\nonly column A' });
  });

  it('treats ordinary text and unknown commands as prompts', () => {
    expect(parseCommand('sum column B', shortcuts)).toEqual({ type: 'prompt', text: 'sum column B' });
    expect(parseCommand('/nope', shortcuts)).toEqual({ type: 'unknown', name: 'nope' });
  });
});

describe('suggestCommands', () => {
  it('filters built-ins and shortcuts by prefix', () => {
    const s = suggestCommands('/c', shortcuts).map((x) => x.name);
    expect(s).toContain('compact');
    expect(s).toContain('clear');
    expect(s).toContain('clean');
    expect(s).not.toContain('usage');
    expect(suggestCommands('hello', shortcuts)).toEqual([]);
  });

  it('documents every built-in', () => {
    for (const c of BUILTIN_COMMANDS) expect(c.description).toBeTruthy();
  });
});

describe('check command', () => {
  it('is a documented built-in', () => {
    expect(parseCommand('/check', {})).toEqual({ type: 'builtin', name: 'check', arg: '' });
  });
});
