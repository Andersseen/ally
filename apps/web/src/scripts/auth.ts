import './design-system';

const gate = document.querySelector('#auth-gate');
const authStatus = document.querySelector('#auth-status');
const authLogin = document.querySelector<HTMLAnchorElement>('#auth-login');

const apiBase = gate?.getAttribute('data-api-base') ?? '';

type AuthSession = {
  readonly authenticated: boolean;
  readonly configured: boolean;
  /** Signed in with the provider, but not on this deployment's list. */
  readonly denied?: boolean;
  readonly missingConfiguration?: readonly string[];
  readonly user?: {
    readonly email: string;
    readonly name: string;
  };
  readonly provider?: {
    readonly issuer: string;
  };
};

async function refreshAuth(): Promise<void> {
  if (authStatus === null) return;

  try {
    const response = await fetch(`${apiBase}/api/auth/session`, { credentials: 'include' });
    if (!response.ok) throw new Error('Could not read identity status.');
    const session = (await response.json()) as AuthSession;

    if (!session.configured) {
      authStatus.textContent = authConfigurationMessage(session.missingConfiguration);
      setSignedOut(false);
      return;
    }

    if (session.authenticated) {
      window.location.replace('/dashboard');
      return;
    }

    const problem = session.denied === true ? 'not_allowed' : signInError();
    if (problem !== undefined) {
      authStatus.textContent = signInErrorMessage(problem);
      setSignedOut(true);
      return;
    }

    authStatus.textContent = `Not signed in. Provider: ${session.provider?.issuer ?? 'dev-auth'}.`;
    setSignedOut(true);
  } catch (error) {
    authStatus.textContent = error instanceof Error ? error.message : String(error);
    setSignedOut(false);
  }
}

function signInError(): string | undefined {
  return new URL(window.location.href).searchParams.get('auth_error') ?? undefined;
}

/** The code comes from the address bar, so it is never shown as it is. */
function signInErrorMessage(code: string): string {
  if (code === 'not_allowed') {
    return 'You signed in, but this account is not allowed to use this deployment. Ask its owner to add you.';
  }
  return 'Sign-in did not finish. Try again.';
}

function authConfigurationMessage(missingConfiguration: readonly string[] = []): string {
  const missing =
    missingConfiguration.length > 0
      ? missingConfiguration.join(', ')
      : 'ALLY_SESSION_SECRET, DEV_AUTH_CLIENT_SECRET';
  return `Local auth is not configured. Copy apps/worker/.dev.vars.example to apps/worker/.dev.vars and set: ${missing}.`;
}

function setSignedOut(canLogin: boolean): void {
  authLogin?.classList.remove('hidden');
  authLogin?.setAttribute('aria-disabled', String(!canLogin));
  authLogin?.classList.toggle('is-disabled', !canLogin);
}

authLogin?.addEventListener('click', (event) => {
  if (authLogin.getAttribute('aria-disabled') === 'true') event.preventDefault();
});

void refreshAuth();

export {};
