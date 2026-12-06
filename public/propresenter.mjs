import { durationText } from '/lib/model.mjs';

export function createProPresenterPicker(container, { request, linked }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'panel pro-picker';
  dialog.setAttribute('aria-labelledby', 'pro-picker-title');
  dialog.innerHTML = `
    <h2 id="pro-picker-title">Choose a ProPresenter video</h2>
    <p class="hint" data-item-title></p>
    <form>
      <label>Source<select name="library">
        <option value="presentation">Presentation playlists</option>
        <option value="media">Media Bin</option>
      </select></label>
      <label data-presentation-library>Library<select name="presentationLibrary"></select></label>
      <label>Playlist<select name="playlist"></select></label>
      <label>Item<select name="clip"></select></label>
      <p class="hint" role="status"></p>
      <div class="pco-actions">
        <button class="primary" type="submit">Link selected video</button>
        <button type="button" data-current-video>Link playing video</button>
        <button type="button" data-refresh-playlists>Refresh playlists</button>
        <button type="button" data-close-picker>Close</button>
      </div>
    </form>`;
  container.append(dialog);
  const form = dialog.querySelector('form');
  const { library, presentationLibrary, playlist, clip } = form.elements;
  const libraryField = form.querySelector('[data-presentation-library]');
  const status = form.querySelector('[role=status]');
  const submit = form.querySelector('[type=submit]');
  const current = form.querySelector('[data-current-video]');
  const refresh = form.querySelector('[data-refresh-playlists]');
  let target;
  let revision = 0;
  let playlists = [];
  let unavailable = [];
  let libraryUnavailable = false;
  const selectedPlaylist = () => ({ library: library.value, playlistId: playlist.value });
  function reset(select, label) {
    select.replaceChildren(new Option(label, ''));
    select.disabled = true;
  }

  async function showPlaylists() {
    const id = ++revision;
    reset(playlist, 'Select a playlist');
    reset(clip, 'Select a video');
    submit.disabled = true;
    libraryField.hidden = library.value !== 'presentation';
    if (library.value === 'presentation' && presentationLibrary.value) {
      status.textContent = 'Finding playlists for this library…';
      try {
        const { choices, incomplete } = await request('/api/propresenter/library-playlists', { libraryId: presentationLibrary.value });
        if (id !== revision || !dialog.open) return;
        for (const choice of choices) playlist.add(new Option(choice.name, choice.id));
        playlist.disabled = choices.length === 0;
        status.textContent = incomplete ? 'Some playlists could not be checked. Choose All libraries to see the full playlist list available from ProPresenter.'
          : choices.length ? '' : 'No playlists reference presentations from this library.';
      } catch (error) {
        if (id === revision && dialog.open) status.textContent = error.message;
      }
      return;
    }
    const choices = playlists.filter(choice => choice.library === library.value);
    for (const choice of choices) playlist.add(new Option(choice.name, choice.id));
    playlist.disabled = choices.length === 0;
    if (unavailable.includes(library.value)) {
      status.textContent = library.value === 'presentation'
        ? 'ProPresenter did not return its full presentation playlist list. Select the playlist in ProPresenter, then refresh.'
        : 'ProPresenter did not return its Media Bin playlists. Refresh to try again.';
    } else if (library.value === 'presentation' && libraryUnavailable) {
      status.textContent = 'ProPresenter did not return its library names. Refresh to try again.';
    } else {
      status.textContent = choices.length ? '' : library.value === 'presentation'
        ? 'No presentation playlists were returned. Select the playlist in ProPresenter, then refresh.'
        : 'No Media Bin playlists were returned.';
    }
  }

  async function loadClips() {
    const id = ++revision;
    reset(clip, 'Select a video');
    submit.disabled = true;
    if (!playlist.value) { status.textContent = ''; return; }
    status.textContent = 'Loading videos…';
    try {
      const { choices } = await request('/api/propresenter/clips', selectedPlaylist());
      if (id !== revision || !dialog.open) return;
      for (const [index, video] of choices.entries()) {
        const duration = Number.isFinite(video.duration) ? ` · ${durationText(video.duration)}` : '';
        clip.add(new Option(`${index + 1}. ${video.name}${duration}`, video.mediaId));
      }
      clip.disabled = choices.length === 0;
      status.textContent = choices.length ? '' : 'This playlist has no video clips.';
    } catch (error) {
      if (id === revision && dialog.open) status.textContent = error.message;
    }
  }

  async function save(selection) {
    const id = ++revision;
    refresh.disabled = current.disabled = submit.disabled = library.disabled = presentationLibrary.disabled = playlist.disabled = clip.disabled = true;
    status.textContent = 'Linking video…';
    try {
      const result = await request('/api/propresenter/link', { ...target, ...selection });
      if (id === revision && dialog.open) dialog.close();
      linked(result);
    } catch (error) {
      if (id !== revision || !dialog.open) return;
      status.textContent = error.message;
      library.disabled = false;
      presentationLibrary.disabled = presentationLibrary.options.length <= 1;
      playlist.disabled = playlist.options.length <= 1;
      clip.disabled = clip.options.length <= 1;
      submit.disabled = !clip.value;
      current.disabled = false;
      refresh.disabled = false;
    }
  }

  library.onchange = () => { void showPlaylists(); };
  presentationLibrary.onchange = () => { void showPlaylists(); };
  playlist.onchange = loadClips;
  clip.onchange = () => { submit.disabled = !clip.value; };
  form.onsubmit = event => {
    event.preventDefault();
    if (playlist.value && clip.value) void save({ ...selectedPlaylist(), mediaId: clip.value });
  };
  current.onclick = () => save({});
  form.querySelector('[data-close-picker]').onclick = () => dialog.close();

  async function loadPlaylists() {
    const id = ++revision;
    const selectedLibrary = presentationLibrary.value;
    library.disabled = true;
    reset(presentationLibrary, 'All libraries');
    reset(playlist, 'Select a playlist');
    reset(clip, 'Select a video');
    refresh.disabled = true;
    submit.disabled = true;
    status.textContent = 'Loading playlists…';
    try {
      const [result, libraries] = await Promise.all([
        request('/api/propresenter/playlists', {}),
        request('/api/propresenter/libraries', {}).catch(() => null),
      ]);
      if (id !== revision || !dialog.open) return;
      playlists = result.choices;
      unavailable = result.unavailable ?? [];
      libraryUnavailable = !libraries;
      for (const choice of libraries?.choices ?? []) presentationLibrary.add(new Option(choice.name, choice.id));
      presentationLibrary.disabled = presentationLibrary.options.length <= 1;
      if ([...presentationLibrary.options].some(option => option.value === selectedLibrary)) {
        presentationLibrary.value = selectedLibrary;
      }
      library.disabled = refresh.disabled = false;
      await showPlaylists();
    } catch (error) {
      if (id !== revision || !dialog.open) return;
      status.textContent = error.message;
      refresh.disabled = false;
    }
  }
  refresh.onclick = () => { void loadPlaylists(); };

  return async (selection, title) => {
    target = selection;
    library.value = 'presentation';
    presentationLibrary.value = '';
    current.disabled = false;
    dialog.querySelector('[data-item-title]').textContent = title;
    dialog.showModal();
    await loadPlaylists();
  };
}
