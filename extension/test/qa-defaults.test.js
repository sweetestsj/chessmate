import test from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS } from '../src/rationale.js';

test('PROVIDERS default model ids', () => {
  assert.equal(PROVIDERS.openai.model, 'gpt-6-luna');
  assert.equal(PROVIDERS.anthropic.model, 'claude-haiku-5-5');
  assert.equal(PROVIDERS.gemini.model, 'gemini-3.5-flash-lite');
});
