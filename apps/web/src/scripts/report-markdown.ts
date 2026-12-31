import { failureText } from '@ally/report-ui';
import { elements, groupsOf } from './report-findings';
import { extrasMarkdown } from './report-sections';
import type { AuditResultJson } from './report-types';

/** The whole report as Markdown, for the export. */
export function toMarkdown(result: AuditResultJson): string {
  const findings = result.findings ?? [];
  const engines = result.engines ?? [];
  const remediations = result.remediations ?? {};
  const wcag = result.wcagReview;
  const ai = result.aiReview;

  const lines: string[] = [];

  lines.push(`# Accessibility audit — ${result.target.url}`);
  lines.push('');
  lines.push(`Audited ${new Date(result.finishedAt).toUTCString()}`);
  lines.push('');
  lines.push(
    '> Automated testing only. This report does not establish WCAG conformance, and manual review is still required.',
  );
  lines.push('');

  lines.push('## Summary');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('| --- | --- |');
  lines.push(`| Score | ${result.score.value} / 100 |`);
  lines.push(`| Unique findings | ${result.summary.uniqueFindings} |`);
  lines.push(
    `| Engines | ${result.coverage.enginesSucceeded} / ${result.coverage.enginesConfigured} |`,
  );
  lines.push(`| Keyboard | ${result.coverage.keyboardAnalysis} |`);
  lines.push('');

  if (wcag !== undefined) {
    lines.push(`## WCAG ${wcag.standard.version} ${wcag.standard.levels.join('/')} Review`);
    lines.push('');
    lines.push(`Dataset ${wcag.standard.datasetRevision} · AI review ${ai?.status ?? 'disabled'}`);
    lines.push('');
    lines.push('| Criterion | Level | Status | Automated evidence | AI reviews | Manual review |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const criterion of wcag.criteria) {
      lines.push(
        `| ${criterion.criterion.id} ${criterion.criterion.title} | ${criterion.criterion.level} | ${criterion.statuses.join(', ') || '—'} | ${criterion.automatedFindingCount} | ${criterion.aiReviewCount} | ${criterion.manualReviewRequired ? 'Yes' : 'No'} |`,
      );
    }
    lines.push('');

    const flagged = (ai?.reviews ?? []).filter(
      (review) => review.status === 'reviewed' && review.result?.outcome === 'potential-issue',
    );
    if (flagged.length > 0) {
      lines.push('### AI-flagged potential issues');
      lines.push('');
      for (const review of flagged) {
        lines.push(
          `- **${review.task.criterion} ${review.task.rule.title}** (confidence: ${review.result?.confidence}) — ${review.result?.summary}`,
        );
      }
      lines.push('');
    }
  }

  lines.push('## Engine runs');
  lines.push('');
  for (const run of engines) {
    lines.push(
      run.status === 'ok'
        ? `- **${run.engine.name}**: ok, ${run.findingCount ?? 0} normalized findings`
        : `- **${run.engine.name}**: failed — ${failureText(run.error).summary}`,
    );
  }
  lines.push('');

  lines.push(`## Findings (${findings.length})`);
  lines.push('');
  if (findings.length === 0) {
    lines.push('No automated findings were reported.');
    lines.push('');
  }
  for (const group of groupsOf(result)) {
    const [example] = group.findings;
    lines.push(`### ${group.title} · ${elements(group.findings.length)}`);
    lines.push('');
    lines.push(`Severity: ${group.severity}`);
    lines.push('');
    if (example?.description !== undefined && example.description !== '') {
      lines.push(example.description);
      lines.push('');
    }
    for (const { target, engineIds } of group.findings) {
      const place = target?.selector ?? target?.path ?? '';
      lines.push(`- ${place === '' ? 'The whole page' : `\`${place}\``} (${engineIds.join(', ')})`);
    }
    lines.push('');

    const remediation = group.findings.map((finding) => remediations[finding.id]).find(Boolean);
    if (remediation !== undefined) {
      lines.push(`**Fix recommendation** (confidence: ${remediation.confidence})`);
      lines.push('');
      lines.push(remediation.summary);
      lines.push('');
      lines.push(remediation.why);
      lines.push('');
      for (const [index, step] of remediation.steps.entries()) {
        lines.push(`${index + 1}. ${step}`);
      }
      lines.push('');
      for (const reference of remediation.references ?? []) {
        lines.push(`- [${reference.label}](${reference.url})`);
      }
      lines.push('');
    }
  }

  lines.push(...extrasMarkdown(result));

  return lines.join('\n');
}
