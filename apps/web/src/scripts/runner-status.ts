/** Which machine runs the audits and whether it is awake, in words for the dashboard. */
export interface RunnersBody {
  readonly target: 'cloudflare' | 'external';
  readonly runners: readonly {
    readonly id: string;
    readonly online: boolean;
    readonly lastSeenAt: string | null;
    readonly activeAudits: number;
    readonly capacity: number;
  }[];
}

export interface RunnerStatus {
  readonly state: 'ready' | 'offline';
  readonly text: string;
}

export function describeRunners(body: RunnersBody, locale?: string): RunnerStatus {
  if (body.target === 'cloudflare') return { state: 'ready', text: 'Audits run on Cloudflare.' };

  const online = body.runners.filter((runner) => runner.online);
  if (online.length > 0) {
    return {
      state: 'ready',
      text: online
        .map(
          (runner) =>
            `${runner.id} is online: ${String(runner.activeAudits)} of ${String(runner.capacity)} audits running.`,
        )
        .join(' '),
    };
  }

  const last = body.runners
    .map((runner) => runner.lastSeenAt)
    .filter((seen) => seen !== null)
    .sort()
    .at(-1);
  const since =
    last === undefined
      ? 'No runner has connected yet.'
      : `The runner is offline, last seen on ${new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(last))}.`;
  return {
    state: 'offline',
    text: `${since} Audits will wait for it, and after 10 minutes you can send them to Cloudflare.`,
  };
}
