import type { Page, Request } from 'playwright';
import { SsrfBlockedError } from './errors.js';

/** Redirects one navigation may follow. Bounds how long a chain can stall a job. */
export const DEFAULT_MAX_REDIRECTS = 5;

export interface NavigationWatch {
  /** The last URL the main frame tried to load, redirects included. */
  lastUrl(): string | undefined;
  /** Set once a navigation followed more redirects than allowed. */
  tooManyRedirects(): SsrfBlockedError | undefined;
}

/**
 * Follows where the main frame goes and closes the page when it is sent around
 * too many times.
 *
 * It only counts. Whether an address may be reached is decided by the egress
 * proxy, which sees every connection and not only the ones Playwright reports.
 */
export function watchNavigation(
  page: Page,
  maxRedirects: number = DEFAULT_MAX_REDIRECTS,
): NavigationWatch {
  let lastUrl: string | undefined;
  let failure: SsrfBlockedError | undefined;

  page.on('request', (request) => {
    if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) return;
    lastUrl = request.url();

    if (failure === undefined && redirectsBefore(request) > maxRedirects) {
      failure = new SsrfBlockedError(
        'too-many-redirects',
        `The target redirected more than ${String(maxRedirects)} times.`,
      );
      page.close().catch(() => undefined);
    }
  });

  return { lastUrl: () => lastUrl, tooManyRedirects: () => failure };
}

function redirectsBefore(request: Request): number {
  let count = 0;
  for (let from = request.redirectedFrom(); from !== null; from = from.redirectedFrom()) count += 1;
  return count;
}
