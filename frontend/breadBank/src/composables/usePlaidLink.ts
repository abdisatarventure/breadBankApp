import { ref, onMounted } from 'vue';
import { api } from 'src/services/api';

// Plaid Link is a drop-in widget loaded from Plaid's CDN at runtime.
declare global {
  interface Window {
    Plaid?: { create: (cfg: Record<string, unknown>) => { open: () => void } };
  }
}

// The active link token is stashed here so an OAuth flow can resume the SAME Link
// session after the bank redirects the browser back to us (see resumeIfOAuthRedirect).
const LINK_TOKEN_KEY = 'bb_plaid_link_token';

function loadPlaidScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.Plaid) { resolve(); return; }
    const s = document.createElement('script');
    s.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Failed to load Plaid Link'));
    document.head.appendChild(s);
  });
}

/**
 * Opens the Plaid Link flow and runs `onLinked` once an account is connected
 * and exchanged. Shared by the dashboard, investments and settings pages.
 *
 * Handles OAuth banks (Wells Fargo, Chase, …): they redirect the browser out to
 * the bank and back to our redirect_uri with `?oauth_state_id=…`. On return we
 * re-open Link with `receivedRedirectUri` to finish — without this, web OAuth
 * verifies you at the bank but never hands control back to the app.
 */
export function usePlaidLink(onLinked: () => Promise<void> | void) {
  const connecting = ref(false);
  const error = ref('');

  function build(token: string, receivedRedirectUri?: string) {
    return window.Plaid!.create({
      token,
      ...(receivedRedirectUri ? { receivedRedirectUri } : {}),
      onSuccess: async (publicToken: string) => {
        try {
          localStorage.removeItem(LINK_TOKEN_KEY);
          await api.exchangePlaidToken(publicToken);
          await onLinked();
        } catch (e) {
          error.value = e instanceof Error ? e.message : 'Failed to import account';
        } finally {
          connecting.value = false;
        }
      },
      onExit: () => {
        localStorage.removeItem(LINK_TOKEN_KEY);
        connecting.value = false;
      },
    });
  }

  async function connect() {
    error.value = '';
    connecting.value = true;
    try {
      await loadPlaidScript();
      const { link_token } = await api.createPlaidLinkToken();
      // Persist so an OAuth redirect can resume this exact session on return.
      localStorage.setItem(LINK_TOKEN_KEY, link_token);
      build(link_token).open();
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to start bank linking';
      connecting.value = false;
    }
  }

  // After an OAuth bank redirects back, the URL carries `?oauth_state_id=…`.
  // Re-open Link with the stored token + the full return URL to complete linking.
  async function resumeIfOAuthRedirect() {
    const params = new URLSearchParams(window.location.search);
    if (!params.get('oauth_state_id')) return;
    const token = localStorage.getItem(LINK_TOKEN_KEY);
    if (!token) return; // nothing to resume (e.g. token cleared or different device)

    const receivedRedirectUri = window.location.href; // capture BEFORE cleaning
    // Strip oauth_state_id so a refresh doesn't try to resume a spent flow.
    params.delete('oauth_state_id');
    const clean = window.location.pathname
      + (params.toString() ? `?${params.toString()}` : '')
      + window.location.hash;
    window.history.replaceState({}, '', clean);

    try {
      connecting.value = true;
      await loadPlaidScript();
      build(token, receivedRedirectUri).open();
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to finish bank linking';
      connecting.value = false;
    }
  }

  onMounted(() => { void resumeIfOAuthRedirect(); });

  return { connecting, error, connect };
}
