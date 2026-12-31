/** Why the API did not accept a new audit, in words for the dashboard. */
export interface AuditRefusal {
  readonly title: string;
  readonly message: string;
  /** The user's own audit that is in the way, to link to it. */
  readonly runningAuditId?: string;
}

interface RefusalBody {
  readonly code?: string;
  readonly error?: string;
  readonly freesAt?: string;
  readonly auditId?: string;
}

export function describeRefusal(body: RefusalBody, locale?: string): AuditRefusal {
  switch (body.code) {
    case 'paused':
      return {
        title: 'Audits are paused',
        message: 'New audits are switched off for now. Your existing reports still work.',
      };
    case 'busy':
      return body.auditId === undefined
        ? {
            title: 'Another audit is running',
            message: 'Audits run one at a time. Try again in a few minutes.',
          }
        : {
            title: 'You already have an audit running',
            message: 'Wait for it to finish, or open it and stop it.',
            runningAuditId: body.auditId,
          };
    case 'quota':
      return { title: 'No audits left', message: quotaMessage(body.freesAt, locale) };
    default:
      return { title: 'Audit not started', message: body.error ?? 'Could not create audit.' };
  }
}

function quotaMessage(freesAt: string | undefined, locale?: string): string {
  const date = new Date(freesAt ?? '');
  if (Number.isNaN(date.getTime())) return 'The audit quota is used up. Try again later.';
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' });
  return `The audit quota is used up. You can run the next one on ${when.format(date)}. Deleting audits does not bring it forward.`;
}
