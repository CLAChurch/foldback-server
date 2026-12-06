import { createStage } from '/stage.mjs';
import { createRehearsal } from '/rehearsal.mjs';
import { durationText, localTime, overrideKey, pcoFresh, updateProtection, STAGE_MESSAGE_LIMIT, STAGE_MESSAGE_MODES } from '/lib/model.mjs';
import { renderPlanningCenter } from '/pco.mjs';
import { createServicePicker } from '/service-picker.mjs';
import { createProPresenterPicker } from '/propresenter.mjs';
const app = document.querySelector('#app');
let data;
let stage;
let rehearsal;
let events;
let picker;
let navigation;
let refreshing = false;
let refreshSignature = '';
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/api/auth')) { await boot(); }
    throw new Error(value.error || 'Request failed.');
  }
  return value;
}
let toastTimer;
function toast(message, error = false) {
  const target = document.querySelector('#toast');
  target.textContent = message; target.hidden = false; target.classList.toggle('error', error);
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { target.hidden = true; }, 6000);
}
async function action(button, operation) {
  button.disabled = true;
  try { await operation(); } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; }
}

function renderLogin(configured) {
  app.innerHTML = `<div class="login-shell"><section class="login-intro"><a class="brand" href="/admin"><span class="brand-icon">F</span> CAMPUS FOLDBACK</a><div><div class="eyebrow">ONE SERVICE. ONE CLEAR VIEW.</div><h1>Keep the host<br>in the moment.</h1><p>The next cue, the right person, and the time that matters. All on your campus network.</p></div><div class="login-meta">CAMPUS LOCAL <span>BC PACIFIC · UTC−7</span></div></section><section class="login-panel"><div class="eyebrow">${configured ? 'PRODUCER ACCESS' : 'FIRST-TIME SETUP'}</div><h2>${configured ? 'Welcome back.' : 'Set up this campus.'}</h2><p>${configured ? 'Enter this server’s control panel password.' : 'Use the pairing code shown on the server’s TV or in its startup console, then choose a control panel password.'}</p><form id="auth-form">${configured ? '' : '<label>Pairing code<input name="code" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" autocomplete="off" required></label>'}<label>${configured ? 'Password' : 'Create password'}<input name="password" type="password" autocomplete="${configured ? 'current-password' : 'new-password'}" minlength="12" maxlength="256" required></label>${configured ? '' : '<label>Confirm password<input name="confirm" type="password" autocomplete="new-password" minlength="12" maxlength="256" required></label><div class="hint">Use at least 12 characters.</div>'}<p id="auth-error" class="form-error" role="alert"></p><button class="primary" type="submit">${configured ? 'Open control panel' : 'Create campus password'}</button></form><a class="subtle-link" href="/display" target="_blank" rel="noopener">Open the TV display</a></section></div>`;
  document.querySelector('#auth-form').addEventListener('submit', event => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    if (!configured && values.password !== values.confirm) { document.querySelector('#auth-error').textContent = 'The passwords do not match.'; return; }
    action(form.querySelector('button'), async () => {
      try { await api(`/api/auth/${configured ? 'login' : 'setup'}`, values); await boot(); }
      catch (error) { document.querySelector('#auth-error').textContent = error.message; }
    });
  });
}

function renderAdmin() {
  app.innerHTML = `<div class="admin-shell"><aside class="sidebar"><a class="brand" href="/admin"><span class="brand-icon">F</span> FOLDBACK</a><div class="campus-chip"><span class="eyebrow">YOUR CAMPUS</span><strong id="campus-name"></strong></div><nav aria-label="Control panel">
      <a href="#service">Service preview</a>
      <a href="#rehearsal">Rehearsal</a>
      <a href="#campus-settings">Campus setup</a>
      <a href="#connections">Connections</a>
      <a href="#updates">Updates</a>
      <a href="#access">Password</a>
    </nav><div class="sidebar-bottom"><span>BC PACIFIC</span><strong>UTC−7, year-round</strong><button id="logout" class="text-button">Log out</button></div></aside><main class="workspace"><header><div><div class="eyebrow">PRODUCER CONTROL PANEL</div><h1 id="page-title">Service preview</h1></div><a class="button primary" href="/display" target="_blank" rel="noopener">Open TV display</a></header>
    <section id="service" data-page hidden><div class="service-toolbar"><div><span class="status-pill">SAMPLE MODE</span><strong id="service-title">No service selected</strong><span id="service-end"></span></div><button id="load-sample">Load sample service</button></div><section class="panel service-picker-panel" id="service-picker"></section>
    <section class="panel preflight" aria-labelledby="preflight-heading">
      <h2 id="preflight-heading">Pre-service check</h2>
      <dl>
        <div><dt>Selected gathering</dt><dd id="preflight-gathering"></dd></div>
        <div><dt>First cue</dt><dd id="preflight-cue"></dd></div>
        <div><dt>Planning Center</dt><dd id="preflight-pco"></dd></div>
        <div><dt>Stage display</dt><dd id="preflight-display"></dd></div>
        <div><dt>Video links</dt><dd><span id="preflight-video"></span><ul id="preflight-missing" hidden></ul></dd></div>
      </dl>
    </section>
    <section class="panel preflight" aria-labelledby="timer-diagnostics-heading">
      <h2 id="timer-diagnostics-heading">Timer diagnostics</h2>
      <dl>
        <div><dt>Timer source</dt><dd id="diagnostic-source"></dd></div>
        <div><dt>Status</dt><dd id="diagnostic-detail"></dd></div>
        <div><dt>Projected finish</dt><dd id="diagnostic-finish"></dd></div>
      </dl>
    </section>
    <section class="panel preflight" id="manual-control" aria-labelledby="manual-heading" hidden>
      <h2 id="manual-heading">Local takeover</h2>
      <p id="manual-status" class="hint" role="status"></p>
      <div class="pco-actions">
        <button id="manual-start" type="button">Take local control</button>
        <button id="manual-prev" type="button">Previous item</button>
        <button id="manual-next" type="button" class="primary">Next item</button>
        <button id="manual-preview" type="button">Preview return to PCO Live</button>
        <button id="manual-stop" type="button">Stop local service</button>
      </div>
    </section>
    <section class="panel preflight" id="slide-advance" aria-labelledby="slide-advance-heading" hidden>
      <h2 id="slide-advance-heading">Advance PCO Live from ProPresenter</h2>
      <p class="hint" id="slide-advance-status" role="status"></p>
      <button type="button" id="slide-advance-arm">Arm for this gathering</button>
      <button type="button" id="slide-advance-disarm">Disarm</button>
      <form id="slide-advance-setup" hidden>
        <p class="hint">Select a presentation in ProPresenter. Link its slides to running-order items before arming.</p>
        <div class="slide-advance-fields">
          <label>PCO running-order item<select name="itemId"></select></label>
          <label>ProPresenter slide<select name="slide"></select></label>
        </div>
        <p class="hint" data-slide-picker-status role="status"></p>
        <div class="pco-actions">
          <button type="button" data-refresh-slides>Refresh slides</button>
          <button type="submit">Save slide link</button>
          <button type="button" class="primary" data-confirm-arm>Confirm and arm</button>
          <button type="button" data-cancel-arm>Cancel</button>
        </div>
      </form>
    </section>
    <dialog class="pro-picker" id="manual-handoff">
      <h2>Return to Planning Center Live</h2>
      <p id="manual-handoff-summary"></p>
      <div class="pco-actions">
        <button id="manual-resume" type="button" class="primary">Return to PCO Live</button>
        <form method="dialog"><button type="submit">Keep local control</button></form>
      </div>
    </dialog><div class="preview-heading"><h2>What the host sees</h2><span>1920 × 1080 · scaled to fit</span></div><section class="preview-wrap"><div id="preview"></div></section><p class="overflow-warning" id="overflow-warning" role="status" hidden></p><p class="preview-note">The TV runs independently. Closing this control panel leaves the display running.</p><section class="panel run-panel"><div class="panel-heading"><div><div class="eyebrow">PREPARE THE SERVICE</div><h2>Running order</h2></div><span class="muted">Video flags follow the item</span></div><div id="running-order"></div></section></section>
    <section id="rehearsal" data-page hidden></section>
    <section class="panel admin-settings-page" id="campus-settings" data-page hidden><form id="settings-form"><label>Campus name<input name="campus" required maxlength="60"></label><label>Foldback output<select name="output"><option value="direct">Direct HDMI or DisplayPort</option><option value="propresenter">ProPresenter routing</option></select></label><p class="hint">On the installed appliance, the TV starts automatically in direct mode. ProPresenter mode stops the local renderer and keeps the display URL available.</p><label>Resolve item person from<select name="personMode"><option value="scheduled-fallback">Scheduled person, then item note</option><option value="scheduled">Scheduled person only</option><option value="note">Item note only</option></select></label><label>Person item-note field<input name="personNote" maxlength="80" placeholder="Person"></label><label>Preferred network<select name="networkPreference"><option value="ethernet">Wired Ethernet</option><option value="wifi">Wi-Fi</option></select></label><p class="hint">On the installed server, use the local console and sudo nmtui to connect Ethernet or Wi-Fi. The preference here is saved for campus setup.</p><div class="timezone-field"><span>Campus clock</span><strong>BC Pacific · UTC−7 year-round</strong></div><button class="primary" type="submit">Save campus settings</button></form></section>
    <section class="panel admin-settings-page" id="connections" data-page hidden><div class="eyebrow">CAMPUS CONNECTIONS</div><h2>Service & display</h2><div id="pco-setup"></div><div id="propresenter-setup"></div><div id="t2-setup"></div><label>Stable TV display URL<input id="display-url" readonly></label><button id="copy-url">Copy display URL</button><p class="hint">Use this server’s campus LAN address on another computer. This display URL requires no control panel password.</p></section><section class="panel admin-settings-page" id="access" data-page hidden><div class="eyebrow">PRODUCER ACCESS</div><h2>Change password</h2><form id="password-form"><label>Current password<input type="password" name="currentPassword" autocomplete="current-password" required></label><label>New password<input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="256" required></label><label>Confirm new password<input type="password" name="confirm" autocomplete="new-password" minlength="12" maxlength="256" required></label><button type="submit">Update password</button></form></section>
    <footer>Campus Foldback <span>Planning Center Live sync</span></footer></main></div>`;
  document.querySelector('#access').insertAdjacentHTML('beforebegin', `
    <section class="panel admin-settings-page" id="updates" data-page hidden>
      <p class="hint">Installed version <strong id="installed-version"></strong></p>
      <button type="button" id="check-updates">Check for updates</button>
      <p class="hint" role="status" id="update-status" hidden></p>
      <div id="update-details" hidden>
        <a id="update-release" target="_blank" rel="noopener">Open GitHub release</a>
        <p class="hint" id="update-command"></p>
        <button type="button" class="primary" id="install-update" hidden>Install update</button>
        <button type="button" id="maintenance-update" hidden>Maintenance override…</button>
      </div>
      <p class="hint" id="install-status" role="status" hidden></p>
    </section>`);
  const pages = [...document.querySelectorAll('.workspace > [data-page]')];
  const menu = [...document.querySelectorAll('.sidebar nav a')];
  const heading = document.querySelector('#page-title');
  heading.tabIndex = -1;
  function showPage(focus = false) {
    const destination = document.getElementById(location.hash.slice(1));
    const page = destination?.closest('[data-page]') ?? pages[0];
    for (const section of pages) section.hidden = section !== page;
    for (const link of menu) {
      const selected = link.hash === `#${page.id}`;
      link.classList.toggle('active', selected);
      if (selected) {
        link.setAttribute('aria-current', 'page');
        heading.textContent = link.textContent;
      } else {
        link.removeAttribute('aria-current');
      }
    }
    if (focus) heading.focus({ preventScroll: true });
    if (destination && destination !== page && page.contains(destination)) destination.scrollIntoView();
    else window.scrollTo(0, 0);
  }
  navigation = new AbortController();
  window.addEventListener('hashchange', () => showPage(true), { signal: navigation.signal });
  showPage();
  document.querySelector('#installed-version').textContent = data.system.version;
  const updateStatusText = document.querySelector('#update-status');
  const updateDetails = document.querySelector('#update-details');
  const installButton = document.querySelector('#install-update');
  const maintenanceButton = document.querySelector('#maintenance-update');
  const installStatus = document.querySelector('#install-status');
  const updateCommand = document.querySelector('#update-command');
  const updateView = navigation.signal;
  let installState = data.system.webUpdate;
  let selectedUpdate = null;
  let protection = updateProtection(data.view.service);
  let submitting = false;
  let installError = '';
  const installing = () => ['queued', 'installing'].includes(installState.job?.state);
  const showInstallState = () => {
    const { job, available } = installState;
    const canInstall = available && selectedUpdate && !(job?.state === 'installed' && job.tag === selectedUpdate.tag);
    installButton.hidden = !canInstall || Boolean(protection);
    maintenanceButton.hidden = !canInstall || !protection;
    installButton.disabled = maintenanceButton.disabled = submitting || installing();
    installStatus.hidden = !job && !installError;
    const messages = {
      queued: 'Update queued. Foldback will restart during installation.',
      installing: 'Installing update. Foldback will restart.',
      installed: 'Update installed.',
      blocked: 'Installation stopped because a gathering became active.',
      failed: 'The update did not complete.',
    };
    installStatus.textContent = installError || (job ? `${job.tag} · ${messages[job.state] ?? ''}` : '');
    updateCommand.textContent = !selectedUpdate ? '' : available
      ? protection ? `${protection.message} Installing now will restart Foldback and interrupt the stage display.`
        : 'Install outside service time. Foldback and its displays will restart.'
      : data.system.appliance ? `Run on the server console outside service time: ${selectedUpdate.command}` : '';
  };
  async function monitorInstall() {
    if (updateView.aborted) return;
    try {
      installState = await api('/api/updates/status');
      if (updateView.aborted) return;
      showInstallState();
    } catch {
      if (updateView.aborted) return;
      installStatus.textContent = 'Reconnecting to Foldback…';
    }
    if (installing()) setTimeout(monitorInstall, 2000);
  }
  async function installUpdate(maintenanceFor) {
    if (submitting || installing() || !selectedUpdate) return;
    submitting = true;
    installError = '';
    showInstallState();
    try {
      const { job } = await api('/api/updates/install', { tag: selectedUpdate.tag, maintenanceFor });
      installState = { ...installState, job };
      setTimeout(monitorInstall, 2000);
    } catch (error) {
      installError = error.message;
    } finally {
      submitting = false;
      if (!updateView.aborted) showInstallState();
    }
  }
  installButton.onclick = () => installUpdate();
  maintenanceButton.onclick = () => {
    const current = protection;
    if (current && confirm(`${current.message} Installing will interrupt the stage display. Install now for maintenance?`)) {
      void installUpdate(current.gathering);
    }
  };
  showInstallState();
  if (installing()) setTimeout(monitorInstall, 2000);
  document.querySelector('#check-updates').onclick = event => action(event.currentTarget, async () => {
    updateStatusText.hidden = false;
    updateStatusText.textContent = 'Checking GitHub…';
    updateDetails.hidden = true;
    try {
      const { update, available, job, blockingRelease, targetTag } = await api('/api/updates/check', {});
      installState = { available, job };
      installError = '';
      selectedUpdate = update;
      showInstallState();
      if (blockingRelease) updateStatusText.textContent = `${targetTag} requires ${blockingRelease}, whose update package is unavailable.`;
      else if (update?.targetTag) updateStatusText.textContent = `Install ${update.tag} first. When Foldback restarts, check again to continue toward ${update.targetTag}.`;
      else updateStatusText.textContent = update
        ? `${update.tag} ${update.prerelease ? 'pre-release' : 'update'} is available.`
        : 'You’re running the latest published version.';
      if (!update) return;
      updateDetails.querySelector('#update-release').href = update.url;
      updateDetails.hidden = false;
    } catch (error) {
      updateStatusText.textContent = error.message;
    }
  });
  stage = createStage(document.querySelector('#preview'), { preview: true });
  rehearsal = createRehearsal(document.querySelector('#rehearsal'), () => data);
  document.querySelector('.preview-note').insertAdjacentHTML('afterend', `
    <section class="panel stage-message-panel">
      <h2>Stage message</h2>
      <form id="stage-message-form">
        <label>Message<textarea name="text" rows="2" maxlength="${STAGE_MESSAGE_LIMIT}" required></textarea></label>
        <label>Clear message<select name="mode">
          ${['manual', 'next', '1', '2', '5'].map(mode => `<option value="${mode}">${STAGE_MESSAGE_MODES[mode]}</option>`).join('')}
        </select></label>
        <div class="pco-actions">
          <button type="submit" class="primary">Show on stage</button>
          <button type="button" id="clear-stage-message">Clear</button>
        </div>
      </form>
      <p class="hint" id="stage-message-status" role="status"></p>
    </section>`);
  const messageForm = document.querySelector('#stage-message-form');
  const clearMessage = document.querySelector('#clear-stage-message');
  const messageStatus = document.querySelector('#stage-message-status');
  let activeMessage;
  const showMessageStatus = message => {
    activeMessage = message;
    clearMessage.disabled = !message;
    messageStatus.textContent = message ? `On stage · ${STAGE_MESSAGE_MODES[message.mode]}` : 'No message on stage.';
  };
  const changeMessage = async (operation, body) => {
    data = await api(`/api/stage-message/${operation}`, body);
    stage.update(data.view);
    showMessageStatus(data.view.stageMessage);
  };
  messageForm.addEventListener('submit', event => {
    event.preventDefault();
    const button = messageForm.querySelector('[type=submit]');
    action(button, () => changeMessage('show', Object.fromEntries(new FormData(messageForm))));
  });
  clearMessage.onclick = async () => {
    await action(clearMessage, () => changeMessage('clear', {}));
    showMessageStatus(activeMessage);
  };
  showMessageStatus(data.view.stageMessage);
  const showPco = () => renderPlanningCenter(document.querySelector('#pco-setup'), {
    info: data.pco, request: api, toast,
    changed(value) { data = value; updateService(); showPco(); },
  });
  showPco();
  const proSetup = document.querySelector('#propresenter-setup');
  proSetup.innerHTML = `
    <div class="connection-row"><strong>ProPresenter playback</strong></div>
    <p class="hint">Enable Network in ProPresenter and use the IP and API port shown there.</p>
    <form>
      <label>ProPresenter IPv4 address<input name="host" placeholder="192.168.1.20" required></label>
      <label>API port<input name="port" type="number" min="1" max="65535" required></label>
      <div class="pco-actions">
        <button type="submit">Save connection</button>
        <button type="button" data-test-pro>Test connection</button>
        <button type="button" data-remove-pro>Remove connection</button>
      </div>
    </form>
    <p class="hint" role="status"></p>
    <p class="hint">Flag a running-order item as video and choose its clip from a presentation playlist or the Media Bin.</p>`;
  const proForm = proSetup.querySelector('form');
  const proStatus = proSetup.querySelector('[role=status]');
  const showProSettings = () => {
    proForm.elements.host.value = data.propresenter?.host ?? '';
    proForm.elements.port.value = data.propresenter?.port ?? '50001';
    proForm.querySelector('[data-test-pro]').disabled = !data.propresenter;
    proForm.querySelector('[data-remove-pro]').disabled = !data.propresenter;
  };
  showProSettings();
  async function saveProSettings(host, port) {
    data = await api('/api/propresenter/settings', { host, port });
    showProSettings();
    updateService();
    proStatus.textContent = data.propresenter ? 'ProPresenter address saved.' : 'ProPresenter connection removed.';
  }
  proForm.addEventListener('submit', event => {
    event.preventDefault();
    action(event.submitter ?? proForm.querySelector('[type=submit]'),
      () => saveProSettings(proForm.elements.host.value, proForm.elements.port.valueAsNumber));
  });
  proForm.querySelector('[data-test-pro]').onclick = event => action(event.currentTarget, async () => {
    proStatus.textContent = '';
    await api('/api/propresenter/test', {});
    proStatus.textContent = 'ProPresenter API is reachable. Open the video picker to check playlists.';
  });
  proForm.querySelector('[data-remove-pro]').onclick = () => saveProSettings('', 0)
    .catch(error => toast(error.message, true));
  const t2Setup = document.querySelector('#t2-setup');
  t2Setup.innerHTML = `
    <div class="connection-row"><strong>Grass Valley T2 playback</strong></div>
    <p class="hint">Set the T2 player to AMP Remote mode and enable local operation on the T2.</p>
    <form>
      <label>T2 IPv4 address<input name="host" placeholder="192.168.1.21" required></label>
      <label>AMP player channel<select name="channel">
        <option value="vtr2">P1 · vtr2</option>
        <option value="vtr3">P2 · vtr3</option>
        <option value="vtr4">P3 · vtr4</option>
        <option value="vtr_p1">P1 · vtr_p1</option>
        <option value="vtr_p2">P2 · vtr_p2</option>
        <option value="vtr_p3">P3 · vtr_p3</option>
      </select></label>
      <label>Timecode frame count<select name="frameRate">
        <option value="24">24</option><option value="25">25</option><option value="30">30</option>
        <option value="50">50</option><option value="60">60</option>
      </select></label>
      <div class="pco-actions">
        <button type="submit">Save connection</button>
        <button type="button" data-test-t2>Test connection</button>
        <button type="button" data-remove-t2>Remove connection</button>
      </div>
    </form>
    <p class="hint" role="status"></p>
    <p class="hint">Load the clip on the T2, mark its running-order item as a video, choose Grass Valley T2, and link the loaded clip.</p>`;
  const t2Form = t2Setup.querySelector('form');
  const t2Status = t2Setup.querySelector('[role=status]');
  const t2Test = t2Form.querySelector('[data-test-t2]');
  const t2Remove = t2Form.querySelector('[data-remove-t2]');
  const showT2Settings = () => {
    const config = data.grassValleyT2;
    t2Form.elements.host.value = config?.host ?? '';
    t2Form.elements.channel.value = config?.channel ?? 'vtr2';
    t2Form.elements.frameRate.value = config?.frameRate ?? '30';
    t2Test.disabled = t2Remove.disabled = !config;
  };
  showT2Settings();
  async function saveT2Settings(config) {
    data = await api('/api/grass-valley-t2/settings', config);
    showT2Settings();
    updateService();
    t2Status.textContent = data.grassValleyT2 ? 'Grass Valley T2 connection saved.' : 'Grass Valley T2 connection removed.';
  }
  t2Form.addEventListener('submit', event => {
    event.preventDefault();
    action(event.submitter ?? t2Form.querySelector('[type=submit]'), () => saveT2Settings({
      host: t2Form.elements.host.value,
      channel: t2Form.elements.channel.value,
      frameRate: Number(t2Form.elements.frameRate.value),
    }));
  });
  t2Test.onclick = () => action(t2Test, async () => {
    t2Status.textContent = '';
    await api('/api/grass-valley-t2/test', {});
    t2Status.textContent = 'Connected to the Grass Valley T2 player.';
  });
  t2Remove.onclick = () => saveT2Settings({ host: '' }).catch(error => toast(error.message, true));
  const openProPicker = createProPresenterPicker(app, {
    request: api,
    linked(value) {
      data = value;
      updateService();
      toast(value.linkedVideoName ? `Linked ${value.linkedVideoName}.` : 'ProPresenter video linked.');
    },
  });
  const pickVideo = itemId => {
    const { id: serviceId, timeId, items } = data.service;
    return openProPicker({ itemId, serviceId, timeId }, items.find(item => item.id === itemId)?.title ?? '');
  };
  picker = createServicePicker(document.querySelector('#service-picker'), {
    request: api, toast, changed(value) { data = value; updateService(); },
  });
  document.querySelector('#preview').addEventListener('overflowchange', event => {
    const warning = document.querySelector('#overflow-warning');
    warning.hidden = !event.detail;
    warning.textContent = `Text exceeds the TV layout: ${event.detail.replaceAll('-', ' ')}. Shorten the PCO content before service.`;
  });
  const form = document.querySelector('#settings-form');
  const outputLabel = document.createElement('label');
  outputLabel.textContent = 'Physical TV output';
  const outputSelect = document.createElement('select');
  outputSelect.name = 'connector';
  outputSelect.add(new Option('Automatic / primary output', 'auto'));
  for (const output of data.system.outputs) outputSelect.add(new Option(`${output.name}${output.connected ? '' : ' (disconnected)'}`, output.name));
  if (data.settings.connector && ![...outputSelect.options].some(option => option.value === data.settings.connector)) outputSelect.add(new Option(`${data.settings.connector} (saved)`, data.settings.connector));
  outputLabel.append(outputSelect);
  form.elements.output.parentElement.after(outputLabel);
  for (const [key, value] of Object.entries(data.settings)) if (form.elements[key]) form.elements[key].value = value;
  form.addEventListener('submit', event => {
    event.preventDefault();
    action(form.querySelector('button'), async () => {
      data = await api('/api/settings', Object.fromEntries(new FormData(form))); updateService(); toast('Campus settings saved.');
    });
  });
  const passwordForm = document.querySelector('#password-form');
  passwordForm.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(passwordForm));
    if (values.password !== values.confirm) { toast('The new passwords do not match.', true); return; }
    action(passwordForm.querySelector('button'), async () => { await api('/api/auth/password', values); passwordForm.reset(); toast('Password updated. Other control panel sessions have been logged out.'); });
  });
  document.querySelector('#display-url').value = new URL('/display', location.origin).href;
  document.querySelector('#copy-url').onclick = event => action(event.currentTarget, async () => {
    const input = document.querySelector('#display-url');
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(input.value);
    else { input.focus(); input.select(); toast('Display URL selected. Copy it with your keyboard.'); return; }
    toast('Display URL copied.');
  });
  document.querySelector('#logout').onclick = event => action(event.currentTarget, async () => { await api('/api/auth/logout', {}); await boot(); });
  document.querySelector('#load-sample').onclick = event => action(event.currentTarget, async () => { data = await api('/api/demo/load', {}); updateService(); toast('Sample service loaded. This is not connected to PCO.'); });
  document.querySelector('#running-order').addEventListener('click', event => {
    const button = event.target.closest('button[data-advance]');
    if (button) action(button, async () => { data = await api('/api/demo/advance', { itemId: button.dataset.advance }); updateService(); });
    const slide = event.target.closest('button[data-slide-link], button[data-slide-unlink]');
    if (slide) {
      action(slide, async () => {
        const itemId = slide.closest('[data-item]').dataset.item;
        const { id: serviceId, timeId } = data.service;
        const operation = slide.hasAttribute('data-slide-link') ? 'link' : 'unlink';
        data = await api('/api/propresenter/slide/' + operation, { itemId, serviceId, timeId });
        updateService();
        toast(operation === 'link' ? 'ProPresenter slide linked.' : 'ProPresenter slide unlinked.');
      });
      return;
    }
    const link = event.target.closest('button[data-pro-link], button[data-pro-test-timing], button[data-t2-link], button[data-video-unlink]');
    if (!link) return;
    const row = link.closest('[data-item]');
    const itemId = row.dataset.item;
    if (link.hasAttribute('data-pro-link')) { void pickVideo(itemId); return; }
    if (link.hasAttribute('data-pro-test-timing')) {
      void action(link, async () => {
        const { id: serviceId, timeId } = data.service;
        const { remaining, playing } = await api('/api/propresenter/test-playback', { serviceId, timeId, itemId });
        toast(`ProPresenter matched the clip. ${durationText(remaining)} remaining · ${playing ? 'playing' : 'paused or cued'}.`);
      });
      return;
    }
    action(link, async () => {
      if (link.hasAttribute('data-t2-link')) {
        const { id: serviceId, timeId } = data.service;
        data = await api('/api/grass-valley-t2/link', { serviceId, timeId, itemId });
        toast(`Linked ${data.linkedVideoName}.`);
      } else {
        data = await api('/api/overrides', { itemId, video: true, source: row.querySelector('[name=source]').value, mediaId: '' });
        toast('Video clip unlinked.');
      }
      updateService();
  });
  });
  document.querySelector('#running-order').addEventListener('change', event => {
    const row = event.target.closest('[data-item]'); if (!row) return;
    const itemId = row.dataset.item;
    const toggleVideo = event.target.name === 'video' && event.target.checked;
    action(event.target, async () => {
      if (event.target.name === 'duration') {
        const minutes = Number(event.target.value);
        if (!Number.isFinite(minutes) || minutes < 0 || !Number.isInteger(minutes * 60)) throw new Error('Enter a duration in minutes, in whole seconds.');
        data = await api('/api/demo/duration', { itemId, duration: Math.round(minutes * 60) });
      } else {
        data = await api('/api/overrides', { itemId, video: row.querySelector('[name=video]').checked, source: row.querySelector('[name=source]').value });
      }
      updateService();
      if (toggleVideo && data.propresenter) {
        const { source, mediaId } = data.overrides[overrideKey(data.service.id, itemId)];
        if (source === 'auto' && !mediaId) void pickVideo(itemId);
      }
    });
  });
  const slideSetup = document.querySelector('#slide-advance-setup');
  const slideStatus = slideSetup.querySelector('[data-slide-picker-status]');
  const { itemId: cueItem, slide: cueSlide } = slideSetup.elements;
  const refreshSlides = slideSetup.querySelector('[data-refresh-slides]');
  const saveSlide = slideSetup.querySelector('[type=submit]');
  const confirmArm = slideSetup.querySelector('[data-confirm-arm]');
  let catalog;
  let setupRevision = 0;
  const selectedSlide = () => catalog?.choices.find(choice => String(choice.index) === cueSlide.value);
  const showSetupStatus = () => {
    const choice = selectedSlide();
    const link = data.slideLinks[cueItem.value];
    saveSlide.disabled = !choice || !cueItem.value;
    if (choice && !choice.slideId) slideStatus.textContent = 'Put this slide on the presentation layer in ProPresenter to verify it before saving.';
    else if (choice) slideStatus.textContent = `${catalog.name} · Slide ${choice.index + 1}`;
    else if (link) slideStatus.textContent = `Linked to ${link.name} · Slide ${link.index + 1}.`;
    else if (catalog) slideStatus.textContent = catalog.choices.length
      ? `Choose a slide from ${catalog.name}.` : 'ProPresenter returned no enabled slides for this presentation.';
  };
  const loadSlides = async () => {
    const revision = ++setupRevision;
    catalog = null;
    cueSlide.replaceChildren(new Option('Choose a slide', ''));
    cueSlide.disabled = saveSlide.disabled = refreshSlides.disabled = true;
    slideStatus.textContent = 'Loading ProPresenter slides…';
    try {
      const result = await api('/api/propresenter/slides', {});
      if (revision !== setupRevision || slideSetup.hidden) return;
      catalog = result;
      for (const choice of result.choices) {
        cueSlide.add(new Option(`Slide ${choice.index + 1}${choice.label ? ' · ' + choice.label : ''}`, String(choice.index)));
      }
      cueSlide.disabled = !result.choices.length;
      showSetupStatus();
    } catch (error) {
      if (revision === setupRevision && !slideSetup.hidden) slideStatus.textContent = error.message;
    } finally {
      if (revision === setupRevision) refreshSlides.disabled = false;
    }
  };
  document.querySelector('#slide-advance-arm').onclick = () => {
    const service = data.service;
    slideSetup.dataset.gathering = JSON.stringify([service.id, service.timeId]);
    cueItem.replaceChildren(...service.items.map(item => new Option(item.title, item.id)));
    const index = service.items.findIndex(item => item.id === service.currentItemId);
    cueItem.value = (service.items[index + 1] ?? service.items[index])?.id ?? '';
    slideSetup.hidden = false;
    showTimerDiagnostics(data.timerDiagnostics);
    void loadSlides();
  };
  refreshSlides.onclick = () => { void loadSlides(); };
  cueItem.onchange = cueSlide.onchange = showSetupStatus;
  slideSetup.querySelector('[data-cancel-arm]').onclick = () => {
    ++setupRevision;
    slideSetup.hidden = true;
    showTimerDiagnostics(data.timerDiagnostics);
  };
  slideSetup.onsubmit = event => {
    event.preventDefault();
    const choice = selectedSlide();
    if (!choice || saveSlide.disabled) return;
    const [serviceId, timeId] = JSON.parse(slideSetup.dataset.gathering);
    const revision = setupRevision;
    action(saveSlide, async () => {
      data = await api('/api/propresenter/slide/link', { serviceId, timeId, itemId: cueItem.value,
        slide: { presentationId: catalog.presentationId, index: choice.index, slideId: choice.slideId, revision: choice.revision } });
      if (revision === setupRevision && selectedSlide() === choice) cueSlide.value = '';
      updateService();
      toast('ProPresenter slide linked.');
    }).then(() => { if (revision === setupRevision && !slideSetup.hidden) showSetupStatus(); });
  };
  confirmArm.onclick = async () => {
    if (selectedSlide()) { slideStatus.textContent = 'Save the selected slide link before arming.'; return; }
    if (!Object.values(data.slideLinks).some(link => link.connected)) {
      slideStatus.textContent = 'Save at least one slide link before arming.';
      return;
    }
    const [serviceId, timeId] = JSON.parse(slideSetup.dataset.gathering);
    await action(confirmArm, async () => {
      if (!confirm('Allow linked ProPresenter slides to advance the selected Planning Center Live gathering?')) return;
      data = await api('/api/slide-advance/arm', { serviceId, timeId });
      updateService();
    });
    showTimerDiagnostics(data.timerDiagnostics);
  };
  const disarm = document.querySelector('#slide-advance-disarm');
  disarm.onclick = () => action(disarm, async () => {
    data = await api('/api/slide-advance/disarm', {});
    updateService();
  });
  const manualDialog = document.querySelector('#manual-handoff');
  let handoff;
  const runManual = (id, operation) => {
    const button = document.querySelector('#manual-' + id);
    button.onclick = async () => {
      await action(button, operation);
      updateManualControls(data.view);
    };
  };
  const changeControl = async (operation, body) => {
    data = await api('/api/manual/' + operation, body);
    updateService();
  };
  runManual('start', () => changeControl('start', { serviceId: data.service.id, timeId: data.service.timeId }));
  for (const [button, direction] of [['prev', 'previous'], ['next', 'next']]) {
    runManual(button, () => changeControl('move', { direction, revision: data.manualRevision }));
  }
  runManual('preview', async () => {
    const revision = data.manualRevision;
    const preview = await api('/api/manual/preview', { revision });
    handoff = { revision, key: preview.key };
    document.querySelector('#manual-handoff-summary').textContent = preview.status === 'live'
      ? `${preview.title} · ${preview.label} ${durationText(preview.remaining)}${preview.remaining < 0 ? ' over' : ''} at preview`
      : preview.status === 'complete' ? 'Planning Center marks this gathering complete.'
        : 'Planning Center is waiting for this gathering to start.';
    manualDialog.showModal();
  });
  runManual('resume', async () => {
    manualDialog.close();
    await changeControl('resume', handoff);
  });
  runManual('stop', async () => {
    if (!confirm('Stop this local service and clear the selected gathering from the display?')) return;
    await changeControl('stop', { revision: data.manualRevision });
  });
  updateService();
  events = new EventSource('/api/producer/events');
  events.addEventListener('diagnostics', event => {
    data.timerDiagnostics = JSON.parse(event.data);
    showTimerDiagnostics(data.timerDiagnostics);
  });
  events.addEventListener('displays', event => {
    data.displayCount = JSON.parse(event.data);
    updateDisplayCheck(data.displayCount);
  });
  events.addEventListener('state', async event => {
    const view = JSON.parse(event.data); stage.update(view); picker.status(view); updateStatus(view);
    protection = updateProtection(view.service);
    showInstallState();
    showMessageStatus(view.stageMessage);
    updatePreflight(view);
    updateManualControls(view);
    const signature = JSON.stringify([view.service ? { ...view.service, lastSuccessAt: null } : null, view.overrides, view.people]);
    if (signature !== refreshSignature && !refreshing) {
      refreshing = true;
      refreshSignature = signature;
      try { data = await api('/api/admin'); if (stage) updateService(); } catch (error) { toast(error.message, true); } finally { refreshing = false; }
    }
  });
  events.onerror = () => {
    stage.disconnected();
    updateDisplayCheck(null);
    showTimerDiagnostics(null);
  };
}

function updateStatus(view) {
  const service = view.service;
  const pill = document.querySelector('.status-pill');
  if (!pill) return;
  const stale = !pcoFresh(service, view.serverTime);
  pill.textContent = service?.localControl ? 'LOCAL CONTROL' : service?.source === 'sample' ? 'SAMPLE MODE' : service?.source === 'pco' ? stale ? 'PCO STALE' : service.status === 'live' ? 'PCO LIVE' : service.status === 'complete' ? 'SERVICE COMPLETE' : 'PCO WAITING' : 'NO SERVICE';
}

function showTimerDiagnostics(details) {
  document.querySelector('#diagnostic-source').textContent = details?.source ?? 'Unavailable';
  document.querySelector('#diagnostic-detail').textContent = details?.detail || '—';
  const variance = details?.finishVariance;
  const advance = details?.slideAdvance;
  document.querySelector('#slide-advance').hidden = data.service?.source !== 'pco';
  document.querySelector('#slide-advance-status').textContent = advance?.pending
    ? 'Waiting for Planning Center to confirm the cue.'
    : advance?.waitingForStart
      ? `${advance.armed ? 'Armed. ' : ''}Slide cues become active at ${localTime(Date.parse(advance.scheduledStart), data.settings.timezone)}.`
      : advance?.awaitingBaseline ? 'Armed. Waiting to identify the current ProPresenter slide.'
        : advance?.message || 'Off. Arm this only when the slide operator will advance Planning Center Live.';
  const arm = document.querySelector('#slide-advance-arm');
  const setup = document.querySelector('#slide-advance-setup');
  if (advance?.armed || setup.dataset.gathering !== JSON.stringify([data.service?.id, data.service?.timeId])) setup.hidden = true;
  arm.hidden = Boolean(advance?.armed) || !setup.hidden;
  arm.disabled = !data.propresenter || !data.service?.items?.length || Boolean(advance?.pending);
  setup.querySelector('[data-confirm-arm]').disabled = !advance?.ready || advance.pending;
  document.querySelector('#slide-advance-disarm').hidden = !advance?.armed;
  document.querySelector('#diagnostic-finish').textContent = !Number.isFinite(variance) ? '—'
    : variance === 0 ? 'Projected on time'
      : `Projected ${durationText(Math.abs(variance))} ${variance > 0 ? 'late' : 'early'}`;
}

function updateManualControls(view) {
  const service = view.service;
  const local = Boolean(service?.localControl);
  const connected = pcoFresh(service, view.serverTime);
  const canTakeOver = service?.source === 'pco' && !connected && service.status !== 'complete' && service.items.length > 0;
  document.querySelector('#manual-control').hidden = !local && !canTakeOver;
  document.querySelector('#manual-start').hidden = local || !canTakeOver;
  document.querySelector('#manual-status').textContent = local
    ? connected ? 'Planning Center reconnected. Preview its current state before returning to Live.'
      : 'The stage is following the cached running order on this server.'
    : 'Planning Center Live is unavailable. You can run the cached order from this panel.';
  for (const id of ['prev', 'next', 'preview', 'stop']) document.querySelector('#manual-' + id).hidden = !local;
  if (!local) return;
  const index = service.items.findIndex(item => item.id === service.currentItemId);
  const complete = service.status === 'complete';
  document.querySelector('#manual-prev').disabled = !complete && index <= 0;
  const next = document.querySelector('#manual-next');
  next.disabled = complete;
  next.textContent = index < 0 ? 'Start first item' : index === service.items.length - 1 ? 'Finish locally' : 'Next item';
  document.querySelector('#manual-preview').disabled = !connected;
}

function updateDisplayCheck(count) {
  document.querySelector('#preflight-display').textContent = count == null
    ? 'Connection status unavailable'
    : count === 0 ? 'No stage display connected' : `${count} stage display${count === 1 ? '' : 's'} connected`;
}

function updatePreflight(view) {
  const service = view.service;
  const pco = service?.source === 'pco';
  const time = value => {
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? localTime(timestamp, view.settings.timezone) : '';
  };
  const gathering = document.querySelector('#preflight-gathering');
  gathering.textContent = pco
    ? [service.title, service.timeName, time(service.scheduledStart)].filter(Boolean).join(' · ')
    : service?.source === 'sample' ? 'Sample service' : 'Choose a Planning Center gathering';
  const cue = document.querySelector('#preflight-cue');
  const cueTime = time(service?.preServiceCue?.startsAt);
  const cueItem = service?.items.find(item => item.id === service.preServiceCue?.itemId);
  cue.textContent = cueTime ? `${cueItem?.title || 'Service starts'} · ${cueTime}` : 'No scheduled cue time available';

  const pcoStatus = document.querySelector('#preflight-pco');
  const synced = time(service?.lastSuccessAt);
  const fresh = pcoFresh(service, view.serverTime);
  pcoStatus.textContent = !pco ? 'No Planning Center gathering selected'
    : !synced ? 'Waiting for first sync' : `${fresh ? 'Synced' : 'Stale'} · Last sync ${synced}`;

  const videoItems = service?.items.filter(item => view.overrides[item.id]?.video) ?? [];
  const missing = videoItems.flatMap(item => {
    const { source, mediaId } = view.overrides[item.id];
    if (source === 'estimate') return [];
    const player = source === 't2' ? 'Grass Valley T2' : 'ProPresenter';
    const configured = source === 't2' ? data.grassValleyT2 : data.propresenter;
    if (configured && mediaId) return [];
    const needs = configured ? 'Choose a linked clip' : `Set up ${player} in Connections`;
    return [`${item.title} · ${needs}`];
  });
  const video = document.querySelector('#preflight-video');
  video.textContent = missing.length ? `${missing.length} video item${missing.length === 1 ? '' : 's'} to check`
    : videoItems.length ? 'Video sources set' : 'No items flagged as video';
  const list = document.querySelector('#preflight-missing');
  const signature = JSON.stringify(missing);
  if (list.dataset.signature !== signature) {
    list.dataset.signature = signature;
    list.replaceChildren(...missing.map(label => {
      const row = document.createElement('li');
      row.textContent = label;
      return row;
    }));
    list.hidden = missing.length === 0;
  }
}

function updateService() {
  picker?.update(data);
  rehearsal?.update(data);
  document.querySelector('#campus-name').textContent = data.settings.campus;
  document.querySelector('#service-title').textContent = data.service?.title || 'No service selected';
  document.querySelector('#service-end').textContent = data.service ? `Scheduled finish ${localTime(Date.parse(data.service.scheduledEnd), data.settings.timezone)}` : 'Choose a Planning Center service, or try the sample below.';
  document.querySelector('#load-sample').textContent = data.service?.source === 'sample' ? 'Restart sample service' : 'Load sample service';
  document.querySelector('#load-sample').disabled = data.service?.source === 'pco';
  updateStatus(data.view);
  updatePreflight(data.view);
  updateManualControls(data.view);
  showTimerDiagnostics(data.timerDiagnostics);
  updateDisplayCheck(data.displayCount);
  stage.update(data.view);
  const container = document.querySelector('#running-order');
  if (!data.service) { container.innerHTML = '<div class="empty-order"><strong>Your running order will appear here.</strong><p>Load the sample service to check the layout, names, video estimates, and clocks.</p></div>'; return; }
  container.innerHTML = `<div class="table-scroll"><table><thead><tr><th>Item / person / description</th><th>Minutes</th><th>Video</th><th>Video source</th><th>ProPresenter slide</th><th>${data.service.source === 'sample' ? 'Sample controls' : data.service.localControl ? 'Local control' : 'PCO Live'}</th></tr></thead><tbody>${data.service.items.map((item, index) => {
    const current = item.id === data.service.currentItemId;
    const local = data.service.localControl;
    const override = data.overrides[overrideKey(data.service.id, item.id)] || { video: false, source: 'auto' };
    const isT2 = override.source === 't2';
    const slide = data.slideLinks[item.id];
    const slideActions = `<div class="pco-actions pro-video-actions">
      <button type="button" data-slide-link ${data.propresenter ? '' : 'disabled'}>${slide ? 'Relink active slide' : 'Link active slide'}</button>
      ${slide ? '<button type="button" data-slide-unlink>Unlink slide</button>' : ''}
      </div>${slide ? `<p class="hint">${escapeHTML(slide.name)} · Slide ${slide.index + 1}${slide.label ? ' · ' + escapeHTML(slide.label) : ''}${slide.connected ? '' : ' · Reconnect or relink'}</p>` : ''}`;
    const videoActions = override.video && override.source !== 'estimate' ? `
      <div class="pco-actions pro-video-actions">
        ${isT2
          ? `<button type="button" data-t2-link ${data.grassValleyT2 ? '' : 'disabled'}>Link loaded T2 clip</button>`
          : `<button type="button" data-pro-link ${data.propresenter ? '' : 'disabled'}>${override.mediaId ? 'Change clip' : 'Choose clip'}</button>`}
        ${override.mediaId && !isT2 && data.propresenter ? '<button type="button" data-pro-test-timing>Test timing</button>' : ''}
        ${override.mediaId ? '<button type="button" data-video-unlink>Unlink</button>' : ''}
      </div>` : '';
    const estimateHint = override.video && override.source === 'auto' && !override.mediaId;
    const hintId = `video-source-hint-${index}`;
    const videoSource = `<div class="video-source-control">
      <select name="source" aria-label="${escapeHTML(item.title)} video source" ${estimateHint ? `aria-describedby="${hintId}"` : ''} ${override.video ? '' : 'disabled'}>
        <option value="auto" ${override.source === 'auto' ? 'selected' : ''}>ProPresenter</option>
        <option value="t2" ${isT2 ? 'selected' : ''}>Grass Valley T2</option>
        <option value="estimate" ${override.source === 'estimate' ? 'selected' : ''}>Estimate only</option>
      </select>
      ${estimateHint ? `<span class="muted" id="${hintId}">Estimate until linked</span>` : ''}
    </div>`;
    return `<tr data-item="${escapeHTML(item.id)}" class="${current ? 'current-row' : ''}"><td><div class="row-title"><span class="order-number">${String(index + 1).padStart(2, '0')}</span><strong>${escapeHTML(item.title)}</strong>${current ? '<span class="now-tag">NOW</span>' : ''}</div><div class="row-person">${escapeHTML(data.view.people[item.id] || 'No person assigned')}</div>${item.description ? `<p class="row-description">${escapeHTML(item.description)}</p>` : ''}</td><td><input type="number" name="duration" min="0" max="1440" step="any" aria-label="${escapeHTML(item.title)} duration in minutes" value="${item.duration / 60}" ${data.service.source !== 'sample' ? 'disabled' : ''}></td><td><input type="checkbox" name="video" aria-label="${escapeHTML(item.title)} is a video" ${override.video ? 'checked' : ''}></td><td>${videoSource}${videoActions}${override.mediaName ? `<p class="hint">${escapeHTML(override.mediaName)}</p>` : ''}</td><td>${slideActions}</td><td>${data.service.source !== 'sample' ? `<span class="muted">${local ? current ? 'Live locally' : 'Local running order' : current ? 'Live in PCO' : 'Advance in PCO'}</span>` : `<button data-advance="${escapeHTML(item.id)}" ${data.service.source !== 'sample' || current ? 'disabled' : ''}>${current ? 'Live in sample' : 'Take live in sample'}</button>`}</td></tr>`;
  }).join('')}</tbody></table></div><p class="hint table-note">${data.service.source === 'sample' ? 'Sample controls affect this preview and TV display only.' : data.service.localControl ? 'Use the local takeover controls to move through this cached order.' : 'This running order is read-only. Advance items in PCO Live; changes sync automatically.'}</p>`;
}

async function boot() {
  navigation?.abort(); navigation = null;
  events?.close(); events = null; picker?.destroy(); picker = null; stage?.destroy(); stage = null;
  rehearsal?.destroy(); rehearsal = null; refreshSignature = '';
  const status = await api('/api/auth/status');
  if (!status.configured || !status.loggedIn) return renderLogin(status.configured);
  data = await api('/api/admin'); renderAdmin();
}
boot().catch(error => { app.textContent = `Could not open the control panel: ${error.message}`; });
