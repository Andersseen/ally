/** Longer than this is a trace, whatever it says. */
const SUMMARY_LENGTH = 200;

/** What broke in one line, and apart the rest, which only helps whoever debugs it. */
export function failureText(
  error: { readonly message: string; readonly stack?: string | undefined } | undefined,
): { readonly summary: string; readonly trace?: string } {
  const message = error?.message.trim() ?? '';
  const [line = ''] = message.split('\n');
  const summary = line.length > SUMMARY_LENGTH ? `${line.slice(0, SUMMARY_LENGTH)}…` : line;
  const trace = error?.stack ?? (summary === message ? undefined : message);
  return {
    summary: summary === '' ? 'The engine failed.' : summary,
    ...(trace === undefined ? {} : { trace }),
  };
}
