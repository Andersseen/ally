import { describe, expect, test } from 'vitest';
import { failureText } from './failure-text.js';

describe('failureText', () => {
  test('leaves a short message as it is', () => {
    expect(failureText({ message: 'No Java.' })).toEqual({ summary: 'No Java.' });
    expect(failureText(undefined)).toEqual({ summary: 'The engine failed.' });
  });

  test('puts the trace apart', () => {
    const message = 'page.evaluate: x is not a function\n    at eval (<anonymous>:1:2)';
    expect(failureText({ message })).toEqual({
      summary: 'page.evaluate: x is not a function',
      trace: message,
    });
    expect(failureText({ message: 'Broke', stack: 'Error: Broke\n at a.js' }).trace).toContain(
      'a.js',
    );
    expect(failureText({ message: 'x'.repeat(500) }).summary.length).toBeLessThan(210);
  });
});
