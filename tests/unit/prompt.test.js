import { describe, it, expect } from 'vitest';
import { buildSystemPrompt } from '../../extension/lib/prompt.js';

describe('buildSystemPrompt', () => {
  it('teaches run_script when scripts are available', () => {
    const p = buildSystemPrompt({ canRunScript: true });
    expect(p).toContain('run_script');
    expect(p).toContain('getValues');
    expect(p).not.toContain('format_cells');
  });

  it('describes the dedicated tools otherwise', () => {
    const p = buildSystemPrompt({ canRunScript: false });
    expect(p).toContain('format_cells');
    expect(p).not.toContain('run_script');
  });
});

describe('script know-how', () => {
  it('includes an Apps Script reference and a verify-before-done rule', () => {
    const p = buildSystemPrompt({ canRunScript: true });
    expect(p).toContain('requireValueInList');
    expect(p).toContain('newConditionalFormatRule');
    expect(p).toContain('createPivotTable');
    expect(p).toMatch(/verify/i);
  });
});

describe('coloured dropdowns', () => {
  it('explains the chip-colour limit and both workarounds', () => {
    const p = buildSystemPrompt({ canRunScript: true });
    expect(p).toContain('whenTextEqualTo');
    expect(p).toContain('PASTE_DATA_VALIDATION');
    expect(p).toMatch(/cannot set .*chip/i);
  });
});
