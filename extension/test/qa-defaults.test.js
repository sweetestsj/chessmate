import test from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS, DEFAULT_SETTINGS } from '../src/rationale.js';

test('PROVIDERS default model ids and opt-in AI default', () => {
  assert.equal(PROVIDERS.openai.model, 'gpt-6-luna');
  assert.equal(PROVIDERS.anthropic.model, 'claude-haiku-5-5');
  assert.equal(PROVIDERS.gemini.model, 'gemini-flash-lite-latest');
  assert.equal(DEFAULT_SETTINGS.useAi, false);
});
