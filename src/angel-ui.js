const defaultSymbols = 'SBIN, RELIANCE, HDFCBANK, ICICIBANK, INFY, TCS';
const maxSymbols = 500;
const streamLabels = {
  disconnected: 'Connected',
  connected: 'Waiting for quotes',
  connecting: 'Connecting quotes',
  live: 'Live quotes',
  reconnecting: 'Reconnecting quotes',
  stale: 'Quotes stale',
  expired: 'Session expired',
  error: 'Quotes unavailable',
};

async function request(path, fallback, body) {
  let response;
  try {
    response = await fetch(`/api/angel/${path}`, body === undefined ? { cache: 'no-store' } : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OB-Request': '1' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(fallback);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const message = data?.message || data?.error;
    throw new Error(typeof message === 'string' ? message : fallback);
  }
  return data;
}

export function mountAngel({ onDataset, onDisconnect, onStatus, onQuote } = {}) {
  const connect = document.createElement('button');
  connect.id = 'angel-connect';
  connect.type = 'button';
  connect.setAttribute('aria-haspopup', 'dialog');
  connect.setAttribute('aria-controls', 'angel-dialog');
  document.querySelector('.top-actions').prepend(connect);

  const dialog = document.createElement('dialog');
  dialog.id = 'angel-dialog';
  dialog.setAttribute('aria-labelledby', 'angel-title');
  dialog.innerHTML = `
    <div class="dialog-head angel-head">
      <div>
        <h2 id="angel-title">Angel One SmartAPI</h2>
        <p class="angel-connection" data-connection></p>
      </div>
      <button type="button" aria-label="Close Angel One settings" data-close>✕</button>
    </div>
    <form id="angel-login" class="angel-form" autocomplete="off">
      <p class="angel-help">Create an API key in the SmartAPI portal and enable TOTP. Enter the current six-digit code from your authenticator and keep its setup key private.</p>
      <div class="angel-fields">
        <label>API key <input name="apiKey" type="password" required spellcheck="false"></label>
        <label>Client code <input name="clientCode" required autocapitalize="characters" spellcheck="false"></label>
        <label>MPIN <input name="pin" type="password" inputmode="numeric" required></label>
        <label>TOTP code <input name="totp" type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>
      </div>
      <details class="angel-advanced">
        <summary>Advanced connection settings</summary>
        <label>Public IPv4 address <input name="publicIp" aria-describedby="angel-ip-help" placeholder="203.0.113.10" inputmode="decimal" spellcheck="false"></label>
        <p id="angel-ip-help" class="angel-help">Enter the public IPv4 address registered with SmartAPI if automatic detection fails.</p>
      </details>
      <div class="angel-actions"><button class="angel-primary" type="submit">Connect</button></div>
    </form>
    <form id="angel-load" class="angel-form" hidden>
      <div class="angel-actions"><button type="button" data-universe>All NSE F&amp;O stocks</button><button type="button" data-defaults>Six starter stocks</button></div>
      <label>NSE symbols
        <textarea name="symbols" rows="3" aria-describedby="angel-symbol-help" required>${defaultSymbols}</textarea>
      </label>
      <p id="angel-symbol-help" class="angel-help">Separate up to ${maxSymbols} symbols with commas or spaces. Larger lists take longer to load. The full board can take 10?30 minutes on its first load. Charts use completed 5-minute candles from the last load; reload to refresh charts. Quotes update prices and liquidity between candles.</p>
      <div class="angel-actions">
        <button class="angel-primary" type="submit">Load market data</button>
        <button type="button" data-disconnect>Disconnect</button>
      </div>
    </form>
    <p class="angel-status" role="status" hidden></p>
    <p class="angel-failures" hidden></p>`;
  document.body.append(dialog);

  const find = selector => dialog.querySelector(selector);
  const login = find('#angel-login');
  const load = find('#angel-load');
  const connection = find('[data-connection]');
  const notice = find('.angel-status');
  const failures = find('.angel-failures');
  const logIn = login.querySelector('[type=submit]');
  const loadData = load.querySelector('[type=submit]');
  const disconnect = find('[data-disconnect]');

  find('[data-defaults]').addEventListener('click', () => { load.elements.symbols.value = defaultSymbols; render(); });
  find('[data-universe]').addEventListener('click', async () => {
    if (busy || status.loading) return;
    busy = 'universe'; error = ''; render();
    try {
      const { instruments } = await request('instruments', 'Unable to load the NSE instrument list.');
      const symbols = [...new Set(instruments.filter(i => i.fno).map(i => i.symbol))];
      if (!symbols.length) throw new Error('No NSE F&O equities found in the provider master.');
      if (symbols.length > maxSymbols) throw new Error(`The provider lists ${symbols.length} F&O stocks; this app supports ${maxSymbols} per load. Enter a smaller list manually.`);
      load.elements.symbols.value = symbols.join(', ');
    } catch (cause) { error = cause.message; }
    finally { busy = ''; render(); }
  });

  let status = { connected: false, stream: 'disconnected' };
  let statusVersion = 0;
  let datasetVersion = 0;
  let busy = '';
  let error = '';
  let statusCheckError = '';
  let events;
  let transportDown = false;
  let retryTimer;
  let autoLoadAttempted = false;

  function effectiveStatus() {
    return transportDown && status.stream === 'live' ? { ...status, stream: 'reconnecting' } : status;
  }

  function render() {
    const { connected, stream, loading, progress, loadedSymbols, lastTickAt } = effectiveStatus();
    const label = connected ? (loading || busy === 'load' ? 'Loading market data' : streamLabels[stream] || 'Connected') : stream === 'expired' ? streamLabels.expired : 'Disconnected';
    connect.textContent = connected ? `Angel One · ${label}` : 'Connect Angel One';
    connect.classList.toggle('angel-live', connected && stream === 'live');
    const symbolCount = Array.isArray(loadedSymbols) ? loadedSymbols.length : Number(loadedSymbols) || 0;
    const tick = lastTickAt && Number.isFinite(Date.parse(lastTickAt)) ? new Date(lastTickAt) : null;
    const tickTime = tick?.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    connection.textContent = [label, symbolCount ? `${symbolCount} loaded` : '', tickTime ? `Last quote ${tickTime} IST` : ''].filter(Boolean).join(' · ');
    login.hidden = connected;
    load.hidden = !connected;
    logIn.disabled = Boolean(busy);
    loadData.disabled = Boolean(busy || loading);
    disconnect.disabled = Boolean(busy);
    find('[data-universe]').disabled = Boolean(busy || loading);
    find('[data-defaults]').disabled = Boolean(busy || loading);
    const selected = load.elements.symbols.value.split(/[\s,]+/).filter(Boolean).length;
    find('[data-universe]').textContent = busy === 'universe' ? 'Finding F&O stocks?' : 'All NSE F&O stocks';
    logIn.textContent = busy === 'login' ? 'Connecting…' : 'Connect';
    loadData.textContent = busy === 'load' || loading ? 'Loading…' : 'Load market data';
    const pending = loading || busy === 'load';
    const message = error || statusCheckError || (pending ? `${progress || 'Loading candle history'}. This may take a few minutes.` : status.message) || '';
    if (notice.textContent !== message) notice.textContent = message;
    notice.hidden = !message;
    notice.classList.toggle('angel-error', Boolean(error || statusCheckError || status.error));
    const skipped = Array.isArray(status.failures) ? status.failures : [];
    failures.textContent = skipped.length ? skipped.map(f => typeof f === 'string' ? f : `${f.symbol}: ${f.error || 'Load failed'}`).join('; ') : '';
    failures.hidden = !skipped.length || pending;
  }

  function stopEvents() {
    events?.close();
    events = undefined;
    transportDown = false;
  }

  function updateRetryTimer() {
    const shouldPoll = !status.connected || transportDown || status.loading;
    if (shouldPoll && !retryTimer) {
      retryTimer = setInterval(() => { void refreshStatus(); }, 3000);
    } else if (!shouldPoll && retryTimer) {
      clearInterval(retryTimer);
      retryTimer = undefined;
    }
  }

  function setStatus(next) {
    const wasConnected = status.connected;
    status = { ...status, error: false, ...next };
    statusCheckError = '';
    statusVersion++;
    if (!status.connected) {
      autoLoadAttempted = false;
      stopEvents();
      status = { ...status, stream: next.stream || 'disconnected', loading: false, progress: '', loadedSymbols: [], lastTickAt: null, failures: [] };
    }
    updateRetryTimer();
    render();
    onStatus?.(effectiveStatus());
    if (wasConnected && !status.connected) onDisconnect?.();
    if (status.connected && !busy && !status.loading && !status.loadedSymbols && !autoLoadAttempted) {
      autoLoadAttempted = true;
      void loadSymbols(defaultSymbols.split(',').map(symbol => symbol.trim()));
    }
  }

  function deliverDataset(payload) {
    if (!status.connected || !Array.isArray(payload.dataset) || !payload.dataset.length) return;
    datasetVersion++;
    onDataset?.(payload);
  }

  async function restoreDataset() {
    const version = datasetVersion;
    const snapshot = await request('data', 'Unable to restore Angel One market data.');
    if (datasetVersion === version) deliverDataset(snapshot);
  }

  async function refreshStatus(restore = false) {
    const version = statusVersion;
    try {
      const next = await request('status', 'Unable to reach the Angel One connection service.');
      if (statusVersion !== version) return;
      const finished = status.loading && !next.loading;
      setStatus(next);
      if (!next.connected) return;
      startEvents();
      if (restore || finished) await restoreDataset();
    } catch (cause) {
      if (dialog.open) {
        statusCheckError = cause.message;
        render();
      }
    }
  }

  function startEvents() {
    if (events) return;
    events = new EventSource('/api/angel/events');
    const connectionEvents = events;
    function receive(type, handle) {
      connectionEvents.addEventListener(type, event => {
        if (events !== connectionEvents) return;
        let payload;
        try { payload = JSON.parse(event.data); } catch { return; }
        if (payload) handle(payload);
      });
    }
    receive('status', setStatus);
    receive('dataset', deliverDataset);
    receive('quote', quote => onQuote?.(quote));
    connectionEvents.addEventListener('error', () => {
      if (events !== connectionEvents || transportDown) return;
      transportDown = true;
      updateRetryTimer();
      render();
      onStatus?.(effectiveStatus());
      void refreshStatus();
    });
    connectionEvents.addEventListener('open', () => {
      if (events !== connectionEvents || !transportDown) return;
      transportDown = false;
      updateRetryTimer();
      render();
      onStatus?.(effectiveStatus());
      void restoreDataset().catch(() => {});
    });
  }

  connect.addEventListener('click', () => {
    error = '';
    statusCheckError = '';
    render();
    dialog.showModal();
    if (!status.connected && !busy) void refreshStatus(true);
  });
  find('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => login.reset());

  login.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const fields = login.elements;
    const credentials = {
      apiKey: fields.apiKey.value.trim(),
      clientCode: fields.clientCode.value.trim(),
      password: fields.pin.value,
      totp: fields.totp.value,
    };
    const publicIp = fields.publicIp.value.trim();
    if (publicIp) credentials.publicIp = publicIp;
    login.reset();
    busy = 'login';
    error = '';
    statusCheckError = '';
    render();
    try {
      const next = await request('login', 'Unable to connect to Angel One.', credentials);
      setStatus(next);
      if (status.connected) {
        startEvents();
        if (dialog.open) load.elements.symbols.focus();
      }
    } catch (cause) {
      error = cause.message;
    } finally {
      busy = '';
      setStatus(status);
    }
  });

  async function loadSymbols(symbols) {
    if (busy || status.loading) return;
    if (!symbols.length || symbols.length > maxSymbols) {
      error = `Enter between 1 and ${maxSymbols} NSE symbols.`;
      render();
      return;
    }
    const version = statusVersion;
    busy = 'load';
    error = '';
    statusCheckError = '';
    render();
    try {
      const result = await request('load', 'Unable to start loading Angel One market data.', { symbols });
      if (version === statusVersion) setStatus(result);
      if (result.dataset) deliverDataset(result);
    } catch (cause) {
      error = cause.message;
    } finally {
      busy = '';
      render();
    }
  }

  load.addEventListener('submit', event => {
    event.preventDefault();
    void loadSymbols([...new Set(load.elements.symbols.value.toUpperCase().split(/[\s,]+/).filter(Boolean))]);
  });

  disconnect.addEventListener('click', async () => {
    if (busy) return;
    busy = 'disconnect';
    error = '';
    statusCheckError = '';
    render();
    try {
      await request('disconnect', 'Unable to disconnect Angel One.', {});
      setStatus({ connected: false, stream: 'disconnected', message: '', error: false });
    } catch (cause) {
      error = cause.message;
    } finally {
      busy = '';
      render();
    }
  });

  load.elements.symbols.addEventListener('input', render);
  render();
  void refreshStatus(true);
  return { refreshStatus };
}
