/** Stands in for `audit-process.ts`: does what the URL of the job says. */
process.once('message', (job: { url: string }) => {
  if (job.url === 'finish') process.exit(0);
  if (job.url === 'crash') process.exit(134);
  if (job.url === 'ignore-everything') {
    process.on('SIGTERM', () => undefined);
    setInterval(() => undefined, 1_000);
  }
  if (job.url === 'hang') setInterval(() => undefined, 1_000);
});
