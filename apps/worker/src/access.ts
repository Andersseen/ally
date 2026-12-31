import type { AuthUser } from './auth.js';

/**
 * The identity provider says who someone is. This list says who may use the
 * deployment, and it is checked on the server for every request.
 *
 * `ALLY_ALLOWED_USERS` is comma-separated. An entry with `@` is compared with
 * the email (case-insensitive), anything else with the provider's user id
 * (`sub`, exact). Prefer ids when the provider does not verify emails. Empty or
 * unset lets nobody in: an open deployment spends its owner's money on whoever
 * finds it.
 */
export function isAllowedUser(
  user: Pick<AuthUser, 'id' | 'email'>,
  allowedUsers: string | undefined,
): boolean {
  const email = user.email.trim().toLowerCase();

  return (allowedUsers ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .some((entry) =>
      entry.includes('@') ? email !== '' && entry.toLowerCase() === email : entry === user.id,
    );
}
