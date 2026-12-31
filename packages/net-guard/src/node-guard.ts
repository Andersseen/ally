import { isIP } from 'node:net';
import { resolveAllAddresses } from './dns.js';
import { SsrfBlockedError } from './errors.js';
import { isBlockedIpAddress } from './ip-ranges.js';
import { assertSyntacticallyPublicUrl } from './url-guard.js';
import type { UrlGuardOptions } from './url-guard.js';

export interface AssertPublicUrlOptions extends UrlGuardOptions {
  /**
   * Overrides DNS resolution. Tests inject a fake resolver here so the SSRF
   * suite never touches the network; the Node runner uses the default.
   */
  readonly resolve?: (hostname: string) => Promise<readonly string[]>;
}

/** A URL that passed the checks, with the addresses that were checked. */
export interface PublicTarget {
  readonly url: URL;
  /**
   * Connect to one of these and never to the name, which may answer something
   * else the next time. For an allowlisted host it is the host itself.
   */
  readonly addresses: readonly [string, ...string[]];
}

/**
 * The full SSRF check: syntax (see `assertSyntacticallyPublicUrl`) plus DNS
 * resolution, with every resolved address checked against the same
 * private/reserved ranges.
 *
 * A public-looking hostname can resolve to a private address, so a resolution
 * failure is treated as blocked, not as "assume it's fine": this fails closed.
 */
export async function resolvePublicUrl(
  input: string,
  options: AssertPublicUrlOptions = {},
): Promise<PublicTarget> {
  const url = assertSyntacticallyPublicUrl(input, options);
  const hostname = url.hostname.replace(/^\[|\]$/g, '');

  if (options.allowHostnames?.has(url.host) === true || isIP(hostname) !== 0) {
    return { url, addresses: [hostname] };
  }

  let addresses: readonly string[];
  try {
    addresses = await (options.resolve ?? resolveAllAddresses)(hostname);
  } catch (cause) {
    throw new SsrfBlockedError('dns-resolution-failed', `Could not resolve ${hostname}.`, {
      cause,
    });
  }

  const [first, ...rest] = addresses;
  if (first === undefined) {
    throw new SsrfBlockedError(
      'dns-resolution-failed',
      `${hostname} did not resolve to any address.`,
    );
  }
  // One private address is enough to refuse: a mixed answer is how rebinding looks.
  if (addresses.some((address) => isIP(address) === 0 || isBlockedIpAddress(address))) {
    throw new SsrfBlockedError(
      'private-network-address',
      'The target resolved to a private or reserved network address and cannot be audited.',
    );
  }

  return { url, addresses: [first, ...rest] };
}
