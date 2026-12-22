import { localTime } from '/lib/model.mjs';

const MODES = {
  pco: 'The producer advances every item in PCO Live.',
  hybrid: 'Linked slides advance their matching next item. The producer advances the rest in PCO Live.',
  propresenter: 'The slide operator advances the service. Link a slide to every included item.',
};
const describeLink = link => link
  ? `${link.name} · Slide ${link.index + 1}${link.label ? ' · ' + link.label : ''}${link.connected ? '' : ' · Relink for this connection'}`
  : 'Unlinked';

export function createSlideLinking(section, { request, changed, showTab, toast }) {
  section.innerHTML = `
    <section class="panel" aria-labelledby="slide-control-heading">
      <h2 id="slide-control-heading">Who advances PCO Live?</h2>
      <label>Control mode<select id="slide-mode">
        <option value="pco">PCO Live control</option>
        <option value="hybrid">Hybrid control</option>
        <option value="propresenter">ProPresenter control</option>
      </select></label>
      <p class="hint" id="slide-mode-help"></p>
      <p id="slide-control-status" role="status"></p>
      <div class="pco-actions">
        <button type="button" class="primary" id="slide-arm" hidden>Arm for this gathering</button>
        <button type="button" id="slide-disarm" hidden>Return to PCO Live control</button>
      </div>
    </section>
    <form class="panel" id="slide-link-form" aria-labelledby="slide-links-heading">
      <h2 id="slide-links-heading">Link a slide</h2>
      <p class="hint">Browse presentation playlists, load the presentation selected in ProPresenter, or link the slide currently on the presentation layer.</p>
      <div class="slide-advance-fields">
        <label>ProPresenter playlist<select name="playlist"></select></label>
        <label>Presentation<select name="presentation"></select></label>
      </div>
      <div class="slide-advance-fields">
        <label>PCO running-order item<select name="itemId"></select></label>
        <label>ProPresenter slide<select name="slide"></select></label>
      </div>
      <p class="hint" id="slide-picker-status" role="status"></p>
      <div class="pco-actions">
        <button type="button" id="slide-browse">Browse playlists</button>
        <button type="button" id="slide-refresh">Load slides</button>
        <button type="submit" id="slide-save">Save slide link</button>
        <button type="button" id="slide-link-active">Link active slide</button>
        <button type="button" id="slide-unlink">Unlink slide</button>
      </div>
    </form>
    <section class="panel" aria-labelledby="slide-order-heading">
      <h2 id="slide-order-heading">Running-order links</h2>
      <p id="slide-coverage"></p>
      <div class="table-scroll"><table>
        <thead><tr><th scope="col">PCO item</th><th scope="col">ProPresenter slide</th></tr></thead>
        <tbody id="slide-link-rows"></tbody>
      </table></div>
    </section>`;
  const find = id => section.querySelector('#' + id);
  const form = find('slide-link-form');
  const { itemId, playlist, presentation, slide } = form.elements;
  const mode = find('slide-mode');
  const arm = find('slide-arm');
  const disarm = find('slide-disarm');
  const refresh = find('slide-refresh');
  const browse = find('slide-browse');
  const save = find('slide-save');
  const linkActive = find('slide-link-active');
  const unlink = find('slide-unlink');
  let data, advance, catalog;
  let context = '';
  let orderKey = '';
  let catalogStatus = '';
  let busy = false;
  let linked = 0;
  const choice = () => catalog?.choices.find(row => String(row.index) === slide.value);
  const selection = () => ({ serviceId: data.service.id, timeId: data.service.timeId });
  function setOptions(select, placeholder, choices = []) {
    select.replaceChildren(new Option(placeholder, ''), ...choices.map(row => new Option(row.name, row.id)));
  }

  function setCatalog(value) {
    catalog = value;
    slide.replaceChildren(new Option('Choose a slide', ''), ...(value?.choices ?? []).map(row =>
      new Option(`Slide ${row.index + 1}${row.label ? ' · ' + row.label : ''}`, String(row.index))));
  }

  function render() {
    const items = data?.service?.items ?? [];
    const selected = choice();
    const editable = !busy && !advance?.armed && !advance?.pending;
    mode.disabled = !editable;
    find('slide-mode-help').textContent = MODES[mode.value];
    find('slide-control-status').textContent = advance?.pending ? 'Waiting for PCO Live to confirm the cue.'
      : advance?.armed && advance.waitingForStart ? `Armed. Slide cues activate at ${localTime(Date.parse(advance.scheduledStart), data.settings.timezone)}.`
      : advance?.awaitingBaseline ? 'Armed. Waiting to identify the current ProPresenter slide.'
      : advance?.message || (!advance?.ready && mode.value !== 'pco'
        ? 'Start the selected gathering in PCO Live to arm slide control.' : 'PCO Live is in manual control.');
    arm.hidden = Boolean(advance?.armed) || mode.value === 'pco';
    arm.disabled = !editable || !advance?.ready || !linked || (mode.value === 'propresenter' && linked !== items.length);
    disarm.hidden = !advance?.armed;
    disarm.disabled = busy;
    itemId.disabled = !editable || !items.length;
    browse.disabled = linkActive.disabled = !editable || !itemId.value;
    playlist.disabled = !editable || playlist.options.length < 2;
    presentation.disabled = !editable || !playlist.value || presentation.options.length < 2;
    refresh.disabled = !editable || !itemId.value || Boolean(playlist.value && !presentation.value);
    slide.disabled = !editable || !catalog?.choices.length;
    save.disabled = !editable || !itemId.value || !selected;
    const link = data?.slideLinks?.[itemId.value];
    unlink.disabled = !editable || !link;
    find('slide-picker-status').textContent = selected && !selected.slideId
      ? 'Put this slide on the ProPresenter presentation layer to verify it before saving.'
      : catalogStatus || (catalog ? `${catalog.name} · ${catalog.choices.length} available slides`
        : link ? describeLink(link) : '');
  }

  async function run(operation) {
    if (busy) return;
    busy = true;
    const current = context;
    render();
    try {
      const result = await operation();
      if (context !== current) return false;
      if (result) changed(result);
      return true;
    } catch (error) {
      if (context === current) toast(error.message, true);
    } finally {
      busy = false;
      render();
    }
  }

  mode.onchange = itemId.onchange = slide.onchange = render;
  function loadCatalog(path, body, message, apply) {
    const current = context;
    setCatalog(null);
    catalogStatus = message;
    void run(async () => {
      try {
        const value = await request(path, body);
        if (context === current) {
          catalogStatus = '';
          apply(value);
        }
      } catch (error) {
        if (context === current) catalogStatus = error.message;
      }
    });
  }
  browse.onclick = () => {
    setOptions(playlist, 'Use selection in ProPresenter');
    setOptions(presentation, 'Choose a presentation');
    loadCatalog('/api/propresenter/slide-playlists', {}, 'Loading presentation playlists…', ({ choices, unavailable }) => {
      setOptions(playlist, 'Use selection in ProPresenter', choices);
      if (!choices.length) catalogStatus = unavailable?.length
        ? 'Could not read presentation playlists. Check the ProPresenter connection.'
        : 'ProPresenter returned no presentation playlists.';
    });
  };
  playlist.onchange = () => {
    setCatalog(null);
    setOptions(presentation, 'Choose a presentation');
    catalogStatus = '';
    if (playlist.value) {
      loadCatalog('/api/propresenter/slide-presentations', { playlistId: playlist.value }, 'Loading presentations…', ({ choices }) => {
        setOptions(presentation, 'Choose a presentation', choices);
        if (!choices.length) catalogStatus = 'This playlist has no presentations available for slide linking.';
      });
    } else render();
  };
  presentation.onchange = () => {
    setCatalog(null);
    catalogStatus = '';
    render();
  };
  refresh.onclick = () => {
    loadCatalog('/api/propresenter/slides', { presentationId: presentation.value || undefined },
      'Loading ProPresenter slides…', setCatalog);
  };
  const setLink = (operation, extra = {}) => run(() => request('/api/propresenter/slide/' + operation,
    { ...selection(), itemId: itemId.value, ...extra }));
  form.onsubmit = event => {
    event.preventDefault();
    const row = choice();
    if (save.disabled || !row) return;
    const { index, slideId, revision } = row;
    void setLink('link', { slide: { presentationId: catalog.presentationId, index, slideId, revision } }).then(saved => {
      if (saved && choice() === row) {
        slide.value = '';
        render();
      }
    });
  };
  linkActive.onclick = () => setLink('link');
  unlink.onclick = () => setLink('unlink');
  arm.onclick = () => {
    if (confirm('Allow linked ProPresenter slides to advance this gathering in Planning Center Live?')) {
      void run(() => request('/api/slide-advance/arm', { ...selection(), mode: mode.value }));
    }
  };
  disarm.onclick = () => {
    mode.value = 'pco';
    void run(() => request('/api/slide-advance/disarm', {}));
  };

  function updateStatus(value) {
    const wasArmed = advance?.armed;
    advance = value;
    if (advance?.armed) mode.value = advance.mode;
    else if (wasArmed) mode.value = 'pco';
    render();
  }

  function update(value) {
    data = value;
    const { service, propresenter } = value;
    const visible = Boolean(propresenter && service?.source === 'pco' && value.pcoLive?.selection);
    showTab(visible);
    const next = visible ? JSON.stringify([service.id, service.timeId, propresenter.host, propresenter.port]) : '';
    if (next !== context) {
      context = next;
      orderKey = '';
      mode.value = 'pco';
      setCatalog(null);
      setOptions(playlist, 'Use selection in ProPresenter');
      setOptions(presentation, 'Choose a presentation');
      catalogStatus = '';
    }
    if (!visible) return;
    const order = service.items.map(item => [item.id, item.title, data.slideLinks[item.id]]);
    const key = JSON.stringify(order);
    if (key !== orderKey) {
      orderKey = key;
      const previousItem = itemId.value;
      itemId.replaceChildren(...order.map(([id, title]) => new Option(title, id)));
      if (order.some(([id]) => id === previousItem)) itemId.value = previousItem;
      linked = order.filter(([, , link]) => link?.connected).length;
      find('slide-coverage').textContent = `${linked} of ${order.length} items linked`;
      find('slide-link-rows').replaceChildren(...order.map(([, title, link]) => {
        const row = document.createElement('tr');
        row.insertCell().textContent = title;
        row.insertCell().textContent = describeLink(link);
        return row;
      }));
    }
    updateStatus(value.timerDiagnostics?.slideAdvance);
  }

  setCatalog(null);
  return { update, updateStatus };
}
