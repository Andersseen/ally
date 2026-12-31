import { describe, expect, test } from 'vitest';
import { validateMarkup } from './validator.js';

describe('validateMarkup', () => {
  test('says that Java is missing instead of downloading it', async () => {
    const result = await validateMarkup('<!doctype html>', { java: 'ally-no-such-java' });

    expect(result).toMatchObject({
      status: 'failed',
      error: { message: 'Markup validation needs Java 11 or newer, and none is installed.' },
    });
  });
});
