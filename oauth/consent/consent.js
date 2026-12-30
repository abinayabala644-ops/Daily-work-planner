(() => {
  'use strict';

  const loadingEl = document.getElementById('consent-loading');
  const errorEl = document.getElementById('consent-error');
  const detailsEl = document.getElementById('consent-details');
  const actionsEl = document.getElementById('consent-actions');
  const clientNameEl = document.getElementById('client-name');
  const redirectUriEl = document.getElementById('client-redirect-uri');
  const scopesEl = document.getElementById('client-scopes');
  const approveBtn = document.getElementById('btn-approve');
  const denyBtn = document.getElementById('btn-deny');

  let isSubmitting = false;

  const UNSAFE_SCHEMES = new Set([
    'javascript:',
    'data:',
    'vbscript:',
    'file:',
    'blob:',
    'about:',
  ]);

  function isSafeCallbackUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;
    try {
      const parsed = new URL(trimmed);
      if (parsed.username || parsed.password) return false;
      if (parsed.hash) return false;
      const proto = (parsed.protocol || '').toLowerCase();
      if (!proto || UNSAFE_SCHEMES.has(proto)) return false;
      if (proto === 'https:') return Boolean(parsed.hostname);
      if (proto === 'http:') {
        const host = (parsed.hostname || '').toLowerCase();
        return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
      }
      return /^[a-z][a-z0-9+.-]*:$/.test(proto);
    } catch (e) {
      return false;
    }
  }

  function matchesRegisteredRedirect(returnedUrl, expectedRedirectUri) {
    if (!isSafeCallbackUrl(returnedUrl) || !isSafeCallbackUrl(expectedRedirectUri)) {
      return false;
    }
    try {
      const ret = new URL(returnedUrl.trim());
      const exp = new URL(expectedRedirectUri.trim());
      return (
        ret.protocol.toLowerCase() === exp.protocol.toLowerCase() &&
        ret.host.toLowerCase() === exp.host.toLowerCase() &&
        ret.pathname === exp.pathname
      );
    } catch (e) {
      return false;
    }
  }

  function showError(message) {
    if (loadingEl) loadingEl.style.display = 'none';
    if (detailsEl) detailsEl.style.display = 'none';
    if (actionsEl) actionsEl.style.display = 'none';
    if (errorEl) {
      errorEl.textContent = message;
      errorEl.style.display = 'block';
    }
  }

  function setButtonsDisabled(disabled) {
    if (approveBtn) approveBtn.disabled = disabled;
    if (denyBtn) denyBtn.disabled = disabled;
  }

  async function initConsent() {
    try {
      const params = new URLSearchParams(window.location.search);
      const authorizationId = (params.get('authorization_id') || '').trim();

      if (!authorizationId) {
        showError('Missing authorization_id parameter. Please restart the authorization flow from your application.');
        return;
      }

      if (typeof window.supabase === 'undefined' || typeof SUPABASE_URL === 'undefined' || typeof SUPABASE_ANON_KEY === 'undefined') {
        showError('Authentication client failed to load. Please refresh and try again.');
        return;
      }

      const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      if (!supabaseClient || !supabaseClient.auth || !supabaseClient.auth.oauth) {
        showError('OAuth consent APIs are unavailable in this client.');
        return;
      }

      const { data: userData, error: userError } = await supabaseClient.auth.getUser();
      if (userError || !userData || !userData.user) {
        const returnPath = `/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}`;
        window.location.replace(`/login.html?redirect=${encodeURIComponent(returnPath)}`);
        return;
      }

      const { data: authDetails, error: detailsError } = await supabaseClient.auth.oauth.getAuthorizationDetails(authorizationId);
      if (detailsError || !authDetails || typeof authDetails !== 'object') {
        showError((detailsError && detailsError.message) || 'Invalid or expired authorization request.');
        return;
      }

      if (!('authorization_id' in authDetails)) {
        if (typeof authDetails.redirect_url === 'string' && isSafeCallbackUrl(authDetails.redirect_url)) {
          window.location.replace(authDetails.redirect_url);
          return;
        }
        showError('Invalid or unsafe authorization redirect response.');
        return;
      }

      const validAuthId = typeof authDetails.authorization_id === 'string' && authDetails.authorization_id.trim() === authorizationId;
      const validClient = Boolean(authDetails.client && typeof authDetails.client === 'object' && typeof authDetails.client.name === 'string' && authDetails.client.name.trim().length > 0);
      const expectedRedirectUri = typeof authDetails.redirect_uri === 'string' ? authDetails.redirect_uri.trim() : '';
      const validRedirectUri = isSafeCallbackUrl(expectedRedirectUri);
      const validScope = authDetails.scope === undefined || authDetails.scope === null || typeof authDetails.scope === 'string';

      if (!validAuthId || !validClient || !validRedirectUri || !validScope) {
        showError('Malformed authorization details received. Please restart the authorization flow.');
        return;
      }

      const clientName = authDetails.client.name.trim();
      const scopeStr = typeof authDetails.scope === 'string' ? authDetails.scope.trim() : '';
      const scopes = scopeStr ? scopeStr.split(/\s+/) : [];

      if (clientNameEl) clientNameEl.textContent = clientName;
      if (redirectUriEl) redirectUriEl.textContent = expectedRedirectUri;
      if (scopesEl) {
        scopesEl.innerHTML = '';
        if (scopes.length === 0) {
          const li = document.createElement('li');
          li.textContent = 'No additional scopes requested.';
          scopesEl.appendChild(li);
        } else {
          scopes.forEach((sc) => {
            const li = document.createElement('li');
            li.textContent = sc;
            scopesEl.appendChild(li);
          });
        }
      }

      if (loadingEl) loadingEl.style.display = 'none';
      if (detailsEl) detailsEl.style.display = 'block';
      if (actionsEl) actionsEl.style.display = 'flex';

      async function handleDecision(action) {
        if (isSubmitting) return;
        isSubmitting = true;
        setButtonsDisabled(true);

        try {
          const fn = action === 'approve'
            ? supabaseClient.auth.oauth.approveAuthorization.bind(supabaseClient.auth.oauth)
            : supabaseClient.auth.oauth.denyAuthorization.bind(supabaseClient.auth.oauth);

          const { data, error } = await fn(authorizationId, { skipBrowserRedirect: true });
          if (error || !data || typeof data.redirect_url !== 'string' || !matchesRegisteredRedirect(data.redirect_url, expectedRedirectUri)) {
            showError((error && error.message) || 'Invalid or unsafe redirect URL returned by authorization server.');
            isSubmitting = false;
            setButtonsDisabled(false);
            return;
          }
          window.location.replace(data.redirect_url);
        } catch (err) {
          showError((err && err.message) || 'Unexpected error during authorization.');
          isSubmitting = false;
          setButtonsDisabled(false);
        }
      }

      if (approveBtn) approveBtn.addEventListener('click', () => handleDecision('approve'));
      if (denyBtn) denyBtn.addEventListener('click', () => handleDecision('deny'));
    } catch (err) {
      showError((err && err.message) || 'Unexpected error loading authorization request.');
    }
  }

  initConsent();
})();
