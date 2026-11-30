import { createStage } from '/stage.mjs';
import { displayState, durationText, overrideKey, sampleService, STAGE_MESSAGE_LIMIT, STAGE_MESSAGE_MODES } from '/lib/model.mjs';

export function createRehearsal(element, getAdmin) {
  element.innerHTML = `
    <section class="panel rehearsal-controls">
      <p class="hint">Practice in this tab. The stage display and Planning Center continue independently.</p>
      <div class="pco-actions">
        <button type="button" class="primary" data-load>Load selected gathering</button>
        <button type="button" data-sample>Try sample</button>
      </div>
    </section>
    <div data-loaded hidden>
      <section class="panel rehearsal-controls">
        <h2 data-title></h2>
        <label>Rehearsal item<select data-item></select></label>
        <div class="pco-actions">
          <button type="button" data-previous>Previous item</button>
          <button type="button" data-next>Next item</button>
          <button type="button" data-restart>Restart rehearsal</button>
        </div>
        <p class="hint" data-video></p>
        <p class="hint" data-slide></p>
      </section>
      <div class="preview-heading"><h2>Rehearsal stage</h2><span>1920 × 1080 · scaled to fit</span></div>
      <section class="preview-wrap"><div data-preview></div></section>
      <p class="overflow-warning" data-overflow role="status" hidden></p>
      <section class="panel stage-message-panel rehearsal-controls">
        <h2>Test a stage message</h2>
        <form>
          <label>Message<textarea name="text" rows="2" maxlength="${STAGE_MESSAGE_LIMIT}" required></textarea></label>
          <label>Clear message<select name="mode">
            ${Object.entries(STAGE_MESSAGE_MODES).map(([mode, name]) => `<option value="${mode}" ${mode === 'manual' ? 'selected' : ''}>${name}</option>`).join('')}
          </select></label>
          <div class="pco-actions">
            <button type="submit" class="primary">Show in rehearsal</button>
            <button type="button" data-clear>Clear</button>
          </div>
        </form>
        <p class="hint" data-message-status role="status"></p>
      </section>
    </div>`;

  const find = selector => element.querySelector(selector);
  const load = find('[data-load]');
  const items = find('[data-item]');
  const messageForm = find('form');
  const clear = find('[data-clear]');
  const overflow = find('[data-overflow]');
  const display = find('[data-preview]');
  const stage = createStage(display, { preview: true });
  let source;
  let view;
  let currentIndex;
  let messageTimer;
  let videoLinks;
  let slideLinks;

  function redraw(now = Date.now()) {
    view.serverTime = now;
    stage.update(view);

    const message = view.stageMessage;
    clear.disabled = !message;
    find('[data-message-status]').textContent = message
      ? `Shown in rehearsal · ${STAGE_MESSAGE_MODES[message.mode]}` : 'No rehearsal message.';
  }

  function clearMessage() {
    clearTimeout(messageTimer);
    view.stageMessage = null;
    redraw();
  }

  function goTo(index, restart = false) {
    const { service } = view;
    const item = service.items[index];
    if (!item || (index === currentIndex && !restart)) return;
    const now = Date.now();
    currentIndex = index;
    service.currentItemId = item.id;
    service.liveStart = new Date(now).toISOString();
    if (restart || view.stageMessage?.mode === 'next') {
      clearTimeout(messageTimer);
      view.stageMessage = null;
    }
    items.value = String(index);
    find('[data-previous]').disabled = index === 0;
    find('[data-next]').disabled = index === service.items.length - 1;
    find('[data-video]').textContent = videoLinks[item.id];
    const slide = slideLinks[item.id];
    find('[data-slide]').textContent = slide
      ? `Slide link · ${slide.name}, slide ${slide.index + 1}${slide.connected ? '' : ' · Reconnect or relink'}`
      : 'No ProPresenter slide linked.';
    redraw(now);
  }

  function start(snapshot) {
    const now = Date.now();
    const total = snapshot.service.items.reduce((seconds, item) => seconds + item.duration, 0);
    view = structuredClone(snapshot);
    view.service.source = 'rehearsal';
    view.service.scheduledEnd = new Date(now + total * 1000).toISOString();
    find('[data-loaded]').hidden = false;
    goTo(0, true);
  }

  function loadSnapshot(snapshot, admin, sample = false) {
    if (!snapshot.service?.items.length) return;
    source = { ...structuredClone(snapshot), playback: null, stageMessage: null };
    const { id, title, timeName } = snapshot.service;
    find('[data-title]').textContent = [title, timeName].filter(Boolean).join(' · ');
    items.replaceChildren(...snapshot.service.items.map((item, index) =>
      new Option(`${index + 1}. ${item.title} · ${durationText(item.duration)}`, String(index))));
    slideLinks = sample ? {} : structuredClone(admin.slideLinks ?? {});
    videoLinks = Object.fromEntries(snapshot.service.items.map(item => {
      const override = snapshot.overrides[item.id];
      if (!override?.video) return [item.id, ''];
      if (override.source === 'estimate') return [item.id, 'Video · estimate only'];
      const isT2 = override.source === 't2';
      const player = isT2 ? 'Grass Valley T2' : 'ProPresenter';
      const label = admin.overrides[overrideKey(id, item.id)]?.mediaName;
      const connected = isT2 ? admin.grassValleyT2 : admin.propresenter;
      let detail = override.mediaId ? (label || 'Saved clip link') : 'No clip linked';
      if (!connected) detail += ' · Set up the player in Connections';
      return [item.id, `${player} · ${detail}`];
    }));
    messageForm.reset();
    start(source);
  }

  load.onclick = () => {
    const admin = getAdmin();
    loadSnapshot(admin.view, admin);
  };
  find('[data-sample]').onclick = () => {
    const admin = getAdmin();
    const view = displayState({ auth: true, settings: admin.settings, service: sampleService(), overrides: {} });
    loadSnapshot(view, admin, true);
  };
  items.onchange = () => goTo(Number(items.value));
  find('[data-previous]').onclick = () => goTo(currentIndex - 1);
  find('[data-next]').onclick = () => goTo(currentIndex + 1);
  find('[data-restart]').onclick = () => start(source);
  messageForm.onsubmit = event => {
    event.preventDefault();
    const text = messageForm.elements.text.value.trim();
    if (!text || !view) return;
    const mode = messageForm.elements.mode.value;
    if (!Object.hasOwn(STAGE_MESSAGE_MODES, mode)) return;
    const now = Date.now();
    const expiresAt = mode === 'manual' || mode === 'next' ? null : now + Number(mode) * 60000;
    clearTimeout(messageTimer);
    view.stageMessage = { text, mode, expiresAt };
    if (expiresAt !== null) messageTimer = setTimeout(clearMessage, expiresAt - now);
    redraw(now);
  };
  clear.onclick = clearMessage;
  display.addEventListener('overflowchange', event => {
    overflow.hidden = !event.detail;
    overflow.textContent = event.detail ? `Text exceeds the stage layout in ${event.detail.replaceAll('-', ' ')}.` : '';
  });

  return {
    update(admin) { load.disabled = !admin.view.service?.items.length; },
    destroy() { clearTimeout(messageTimer); stage.destroy(); },
  };
}
