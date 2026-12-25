import { describe, it, expect } from 'vitest';
import { isChatModel, pickDefaultModel, rankModels } from '../../extension/lib/models.js';

const gemini = [
  'gemini-2.0-flash',
  'gemini-3.1-flash',
  'gemini-3.1-flash-lite',
  'gemini-3.1-pro-preview',
  'gemini-3.1-flash-preview-tts',
  'gemini-embedding-001',
  'imagen-4.0-generate-001',
  'gemini-3.1-flash-image',
  'gemini-3.1-flash-live',
];

describe('isChatModel', () => {
  it('filters out embedding, speech, image and moderation models', () => {
    expect(isChatModel('gemini-3.1-flash')).toBe(true);
    expect(isChatModel('openai/gpt-oss-120b')).toBe(true);
    for (const id of ['gemini-embedding-001', 'whisper-large-v3', 'playai-tts', 'imagen-4.0-generate-001', 'meta-llama/llama-guard-4-12b', 'gemini-3.1-flash-live', 'omni-moderation-latest', 'gemini-3.1-flash-image'])
      expect(isChatModel(id)).toBe(false);
  });
});

describe('pickDefaultModel', () => {
  it('picks the newest stable Flash model for Gemini', () => {
    expect(pickDefaultModel('gemini', gemini)).toBe('gemini-3.1-flash');
  });

  it('prefers tool-capable large models on Groq', () => {
    const groq = ['llama-3.1-8b-instant', 'openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'whisper-large-v3', 'meta-llama/llama-guard-4-12b'];
    expect(pickDefaultModel('groq', groq)).toBe('openai/gpt-oss-120b');
  });

  it('keeps the current model when it is available', () => {
    expect(pickDefaultModel('gemini', gemini, 'gemini-2.0-flash')).toBe('gemini-2.0-flash');
  });

  it('falls back to the first chat model for unknown providers', () => {
    expect(pickDefaultModel('custom', ['text-embedding-3', 'my-model'])).toBe('my-model');
    expect(pickDefaultModel('custom', [])).toBeNull();
  });

  it('picks a capable NVIDIA model', () => {
    const nv = ['meta/llama-3.1-8b-instruct', 'meta/llama-3.3-70b-instruct', 'nvidia/nv-embedqa-e5-v5', 'nvidia/llama-3.1-nemotron-ultra-253b-v1'];
    expect(pickDefaultModel('nvidia', nv)).toBe('nvidia/llama-3.1-nemotron-ultra-253b-v1');
  });
});

describe('rankModels', () => {
  it('puts recommended chat models first and drops non-chat models', () => {
    const r = rankModels('gemini', gemini);
    expect(r[0]).toBe('gemini-3.1-flash');
    expect(r).not.toContain('gemini-embedding-001');
    expect(r).toContain('gemini-2.0-flash');
  });
});
