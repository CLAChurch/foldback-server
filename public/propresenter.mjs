import { durationText } from '/lib/model.mjs';

export function createProPresenterPicker(container, { request, linked }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'panel pro-picker';
  dialog.setAttribute('aria-labelledby', 'pro-picker-title');
  dialog.innerHTML = `
    <h2 id="pro-picker-title">Choose a ProPresenter video</h2>
    <p class="hint" data-item-title></p>
    <form>
      <label>Library<select name="library">
        <option value="presentation">Presentation playlists</option>
        <option value="media">Media Bin</option>
      </select></label>
      <label>Playlist<select name="playlist"></select></label>
      <label>Item<select name="clip"></select></label>
      <p class="hint" role="status"></p>
      <div class="pco-actions">
        <button class="primary" type="submit">Link selected video</button>
        <button type="button" data-current-video>Link playing video</button>
        <button type="button" data-close-picker>Close</button>
      </div>
    </form>`;
  container.append(dialog);
  const form = dialog.querySelector('form');
  const { library, playlist, clip } = form.elements;
  const status = form.querySelector('[role=status]');
  const submit = form.querySelector('[type=submit]');
  const current = form.querySelector('[data-current-video]');
  let target;
  let revision = 0;
  let playlists = [];
  const selectedPlaylist = () => ({ library: library.value, playlistId: playlist.value });
  function reset(select, label) {
    select.replaceChildren(new Option(label, ''));
    select.disabled = true;
  }

  function showPlaylists() {
    ++revision;
    reset(playlist, 'Select a playlist');
    reset(clip, 'Select a video');
    submit.disabled = true;
    const choices = playlists.filter(choice => choice.library === library.value);
    for (const choice of choices) playlist.add(new Option(choice.name, choice.id));
    playlist.disabled = choices.length === 0;
    status.textContent = choices.length ? '' : 'No playlists found in this library. You can also link a playing video.';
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
    current.disabled = submit.disabled = library.disabled = playlist.disabled = clip.disabled = true;
    status.textContent = 'Linking video…';
    try {
      const result = await request('/api/propresenter/link', { ...target, ...selection });
      if (id === revision && dialog.open) dialog.close();
      linked(result);
    } catch (error) {
      if (id !== revision || !dialog.open) return;
      status.textContent = error.message;
      library.disabled = false;
      playlist.disabled = playlist.options.length <= 1;
      clip.disabled = clip.options.length <= 1;
      submit.disabled = !clip.value;
      current.disabled = false;
    }
  }

  library.onchange = showPlaylists;
  playlist.onchange = loadClips;
  clip.onchange = () => { submit.disabled = !clip.value; };
  form.onsubmit = event => {
    event.preventDefault();
    if (playlist.value && clip.value) void save({ ...selectedPlaylist(), mediaId: clip.value });
  };
  current.onclick = () => save({});
  form.querySelector('[data-close-picker]').onclick = () => dialog.close();

  return async (selection, title) => {
    target = selection;
    playlists = [];
    const id = ++revision;
    library.value = 'presentation';
    library.disabled = true;
    reset(playlist, 'Select a playlist');
    reset(clip, 'Select a video');
    current.disabled = true;
    submit.disabled = true;
    dialog.querySelector('[data-item-title]').textContent = title;
    status.textContent = 'Loading playlists…';
    dialog.showModal();
    try {
      const { choices } = await request('/api/propresenter/playlists', {});
      if (id !== revision || !dialog.open) return;
      current.disabled = false;
      playlists = choices;
      library.disabled = false;
      showPlaylists();
    } catch (error) {
      if (id !== revision || !dialog.open) return;
      status.textContent = error.message;
      current.disabled = false;
    }
  };
}
