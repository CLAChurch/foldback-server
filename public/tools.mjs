import { CAMPUS_ZONE } from '/lib/model.mjs';

const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: CAMPUS_ZONE, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
});
const formatTime = value => Number.isFinite(Date.parse(value)) ? clock.format(new Date(value)) : '';

export function createToolsPage(section, request, signal) {
  section.innerHTML = `
    <section class="panel" aria-labelledby="tools-connections-heading">
      <h2 id="tools-connections-heading">Connection status</h2>
      <div class="tools-connections"></div>
      <p><a href="#connections">Manage connections</a></p>
    </section>
    <section class="panel" aria-labelledby="tools-logs-heading">
      <h2 id="tools-logs-heading">Recent logs</h2>
      <p class="hint">Connection checks, slide control, updates and server events. Times use the campus clock.</p>
      <div class="pco-actions">
        <button type="button" data-tools-refresh>Refresh</button>
        <button type="button" data-tools-download disabled>Download log</button>
      </div>
      <p class="hint" data-tools-status role="status"></p>
      <div class="table-scroll tools-log-scroll"><table>
        <thead><tr><th scope="col">Time</th><th scope="col">Level</th><th scope="col">Source</th><th scope="col">Event</th></tr></thead>
        <tbody></tbody>
      </table></div>
    </section>`;
  const connections = section.querySelector('.tools-connections');
  const rows = section.querySelector('tbody');
  const status = section.querySelector('[data-tools-status]');
  const refreshButton = section.querySelector('[data-tools-refresh]');
  const download = section.querySelector('[data-tools-download]');
  const cards = new Map();
  let logs = [];
  let previousLogs = '';
  let interval;
  let pending = false;
  let testing = false;

  function render(snapshot) {
    if (signal.aborted) return;
    for (const connection of snapshot.connections) {
      if (!cards.has(connection.id)) {
        const card = document.createElement('div');
        card.className = 'tools-connection';
        const name = document.createElement('h3');
        name.textContent = connection.name;
        const state = document.createElement('strong');
        const detail = document.createElement('p');
        detail.className = 'hint';
        const observed = document.createElement('p');
        observed.className = 'hint';
        const check = document.createElement('button');
        check.type = 'button';
        check.textContent = 'Check connection';
        check.setAttribute('aria-label', 'Check ' + connection.name + ' connection');
        check.onclick = () => void testConnection(connection.id);
        card.append(name, state, detail, observed, check);
        connections.append(card);
        cards.set(connection.id, { name: connection.name, state, detail, observed, check });
      }
      const card = cards.get(connection.id);
      card.state.textContent = connection.status;
      card.detail.textContent = connection.detail;
      card.detail.hidden = !connection.detail;
      card.observed.textContent = connection.checkedAt ? 'Last checked ' + formatTime(connection.checkedAt) : '';
      card.observed.hidden = !connection.checkedAt;
      card.configured = connection.configured;
      card.check.disabled = testing || !connection.configured;
    }

    const signature = JSON.stringify(snapshot.logs);
    if (signature === previousLogs) return;
    previousLogs = signature;
    logs = snapshot.logs;
    download.disabled = !logs.length;
    rows.replaceChildren(...logs.map(log => {
      const row = document.createElement('tr');
      for (const value of [formatTime(log.at), log.level, log.source, log.message]) row.insertCell().textContent = value;
      return row;
    }));
  }

  async function refresh() {
    if (pending || testing || signal.aborted) return;
    pending = true;
    refreshButton.disabled = true;
    try {
      render(await request('/api/tools'));
      return true;
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
      return false;
    } finally {
      pending = false;
      refreshButton.disabled = false;
    }
  }

  async function testConnection(source) {
    if (testing || pending || signal.aborted) return;
    testing = true;
    for (const card of cards.values()) card.check.disabled = true;
    status.textContent = 'Checking ' + cards.get(source).name + '…';
    try {
      render(await request('/api/tools/check', { source }));
      status.textContent = 'Connection check passed.';
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    } finally {
      testing = false;
      for (const card of cards.values()) card.check.disabled = !card.configured;
      await refresh();
    }
  }

  refreshButton.onclick = async () => {
    if (await refresh()) status.textContent = 'Tools refreshed.';
  };
  download.onclick = () => {
    const content = logs.map(log => [log.at, log.level, log.source, log.message].join('  ')).join('\n') + '\n';
    const url = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'foldback-log.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  signal.addEventListener('abort', () => clearInterval(interval), { once: true });
  return {
    show(visible) {
      clearInterval(interval);
      if (!visible) return;
      void refresh();
      interval = setInterval(refresh, 5000);
    },
  };
}
