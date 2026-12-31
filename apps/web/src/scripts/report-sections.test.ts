import { describe, expect, test } from 'vitest';
import {
  aiNotice,
  extrasMarkdown,
  renderAaaFindings,
  renderManualReview,
  renderMarkupValidation,
  missingEnginesMessage,
  renderOmittedFindings,
} from './report-sections';

const engines = [
  { status: 'ok' as const, engine: { name: 'axe-core' } },
  { status: 'failed' as const, engine: { name: 'HTML_CodeSniffer' } },
];

describe('hosted report sections', () => {
  test('warns by name when an engine is missing, and stays quiet when none is', () => {
    expect(missingEnginesMessage({ engines })).toContain(
      '1 of 2 engines did not run: HTML_CodeSniffer.',
    );
    expect(missingEnginesMessage({ engines: engines.slice(0, 1) })).toBeUndefined();
  });

  test('lists manual review questions with how often and where', () => {
    const html = renderManualReview({
      manualReview: [
        {
          title: 'Check that <b>text</b> has contrast',
          engineId: 'htmlcs',
          rawSeverity: 'warning',
          occurrences: 12,
          wcag: [{ id: '1.4.3' }],
          targets: [{ selector: '#a' }],
        },
      ],
    });

    expect(html).toContain('12 places · WCAG 1.4.3 · htmlcs (warning)');
    expect(html).toContain('first 1 of 12');
    expect(html).toContain('&lt;b&gt;');
    expect(html).not.toContain('<b>');
  });

  test('shows the markup result, including why it did not run', () => {
    expect(
      renderMarkupValidation({
        markupValidation: {
          status: 'ok',
          errors: [{ severity: 'error', message: 'Stray end tag', line: 4, column: 2 }],
          warnings: [],
        },
      }),
    ).toContain('(line 4, column 2): Stray end tag');

    expect(
      renderMarkupValidation({
        markupValidation: { status: 'failed', error: { message: 'needs Java' } },
      }),
    ).toContain('did not run: needs Java');
  });

  test('renders nothing for a report stored before these lists existed', () => {
    expect(
      [renderManualReview, renderAaaFindings, renderMarkupValidation].map((render) => render({})),
    ).toEqual(['', '', '']);
    expect(missingEnginesMessage({})).toBeUndefined();
    expect(extrasMarkdown({})).toEqual([]);
  });

  test('exports the same information as Markdown', () => {
    const markdown = extrasMarkdown({
      engines,
      aaaFindings: [{ title: 'Enhanced contrast' }],
      markupValidation: { status: 'ok', errors: [], warnings: [] },
    }).join('\n');

    expect(markdown).toContain('Incomplete audit');
    expect(markdown).toContain('- Enhanced contrast');
    expect(markdown).toContain('No problems found in the HTML.');
  });
});

describe('aiNotice', () => {
  test('says how much of a partial review is missing', () => {
    const reviews = [{ status: 'failed' }, { status: 'reviewed' }, { status: 'reviewed' }];
    expect(aiNotice({ status: 'partial', reviews })).toContain('1 of 3 questions got no answer');
  });

  test('never lets a pending or failed review pass for a finished one', () => {
    for (const status of ['pending', 'failed', 'unavailable', 'disabled']) {
      expect(aiNotice({ status, reviews: [] }), status).not.toBe('');
    }
    expect(aiNotice({ status: 'completed', reviews: [] })).toBe('');
  });
});

describe('omitted findings', () => {
  const omittedFindings = {
    limit: 100,
    rules: [{ title: 'Low <contrast>', stored: 100, total: 1500 }],
  };

  test('are announced on the page and in the export', () => {
    expect(renderOmittedFindings({ omittedFindings })).toContain(
      'Low &lt;contrast&gt;: showing 100 of 1500',
    );
    expect(extrasMarkdown({ omittedFindings }).join('\n')).toContain('showing 100 of 1500');
    expect(renderOmittedFindings({})).toBe('');
  });
});
