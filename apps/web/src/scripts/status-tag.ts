import { escapeHtml } from './report-sections';

/** Green for what went well, red for what is broken, amber for what needs a look. */
export type TagTone = 'success' | 'danger' | 'warning' | 'neutral';

/** The icon says the same as the colour, for whoever does not see the colour. */
const ICONS: Readonly<Record<TagTone, string>> = {
  success: 'success',
  danger: 'alert-circle',
  warning: 'warning',
  neutral: 'info',
};

export function renderTag(tone: TagTone, text: string): string {
  return `<span class="tag tag-${tone}"><and-icon name="${ICONS[tone]}" size="14" aria-hidden="true"></and-icon>${escapeHtml(text)}</span>`;
}

const SEVERITY_TONES: Readonly<Record<string, TagTone>> = {
  critical: 'danger',
  serious: 'danger',
  moderate: 'warning',
};

export function renderSeverity(severity: string): string {
  return renderTag(SEVERITY_TONES[severity] ?? 'neutral', capitalize(severity));
}

const STATUS_TAGS: Readonly<Record<string, readonly [TagTone, string]>> = {
  completed: ['success', 'Completed'],
  failed: ['danger', 'Failed'],
  timed_out: ['danger', 'Timed out'],
  cancelled: ['neutral', 'Cancelled'],
};

/** The status of an audit in the list. */
export function renderStatus(status: string): string {
  const [tone, text] = STATUS_TAGS[status] ?? ['neutral', capitalize(status)];
  return renderTag(tone, text);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
