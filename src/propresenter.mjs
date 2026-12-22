import { isIPv4 } from 'node:net';
import { createHash } from 'node:crypto';
import { itemOverride, pcoFresh, playbackCueKey, preServicePlaybackItems, serviceOnStage } from './model.mjs';

const CURRENT = '/v1/transport/presentation/current';
const POSITION = '/v1/transport/presentation/time';
const LIBRARIES = Object.freeze({
  presentation: { list: '/v1/playlists', items: '/v1/playlist/' },
  media: { list: '/v1/media/playlists', items: '/v1/media/playlist/' },
});
const POLL_MS = 1000;
const REQUEST_MS = 2000;
const CATALOG_MS = 5000;
const CATALOG_LIMIT = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fail = (message, status) => Object.assign(new Error(message), { status });
const slideText = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 100) : '';
const uuid = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
const presentationData = payload => payload && Object.hasOwn(payload, 'presentation') ? payload.presentation : payload;
const deckId = deck => uuid(deck?.id?.uuid) ?? uuid(deck?.uuid);

export function proPresenterAddress(host, port) {
  if (typeof host !== 'string' || !isIPv4(host) || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const [a, b] = host.split('.').map(Number);
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return `http://${host}:${port}`;
  return null;
}

function video(payload) {
  const validDuration = value => Number.isFinite(value) && value > 0 && value <= 86400;
  const duration = [payload?.duration, payload?.length].find(validDuration);
  if (payload?.audio_only !== false || typeof payload.is_playing !== 'boolean' ||
      typeof payload.uuid !== 'string' || !UUID.test(payload.uuid) ||
      duration === undefined) return null;
  return { mediaId: payload.uuid.toLowerCase(), playing: payload.is_playing, duration,
    name: typeof payload.name === 'string' ? payload.name.slice(0, 160) : '' };
}

function transportPosition(value) {
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)) value = Number(value);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function catalogClip(item, library) {
  const duration = item?.duration;
  const name = item?.id?.name;
  const videoItem = library === 'media' ? item?.type === 'video'
    : item?.type === 'media' && item.is_hidden !== true && Number.isFinite(duration) && duration > 0;
  const uuid = library === 'media' ? item?.id?.uuid : item?.target_uuid;
  if (!videoItem || typeof uuid !== 'string' || !UUID.test(uuid)) return null;
  return {
    mediaId: uuid.toLowerCase(),
    name: typeof name === 'string' ? name.slice(0, 160) : 'Untitled video',
    duration: Number.isFinite(duration) && duration >= 0 ? duration : null,
  };
}

export class ProPresenter {
  constructor(store, { publish, fetchImpl = fetch, now = Date.now } = {}) {
    this.store = store;
    this.publish = publish;
    this.fetch = fetchImpl;
    this.now = now;
    this.stopped = new AbortController();
    this.timer = setInterval(() => { void this.poll(); }, POLL_MS);
    this.timer.unref();
  }

  address() {
    const { host, port } = this.store.state.propresenter ?? {};
    return proPresenterAddress(host, port);
  }

  context() {
    const address = this.address();
    const now = this.now();
    const service = serviceOnStage(this.store.state, now);
    if (!address || !service) return null;
    if (service.source === 'pco' && !service.localControl && !pcoFresh(service, now)) return null;
    const itemIds = service.currentItemId && service.liveStart ? [service.currentItemId] : preServicePlaybackItems(service, now);
    const links = itemIds.flatMap(itemId => {
      const { video, source, mediaId, mediaName } = itemOverride(this.store.state, itemId);
      return video && source === 'auto' && typeof mediaId === 'string' && UUID.test(mediaId)
        ? [{ itemId, mediaId, mediaName }] : [];
    });
    if (!links.length) return null;
    return { address, links, key: JSON.stringify([address, playbackCueKey(service), links.map(({ itemId, mediaId }) => [itemId, mediaId])]) };
  }

  signal() {
    return AbortSignal.any([this.stopped.signal, AbortSignal.timeout(REQUEST_MS)]);
  }

  async read(address, path, signal, limit = 8192) {
    const response = await this.fetch(address + path, { method: 'GET', redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) return null;
      throw new Error('ProPresenter request failed');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > limit) throw new Error('ProPresenter response is too large');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  async catalog(address, path, signal) {
    if (!address) throw fail('Save the ProPresenter IP address and port first.', 400);
    try {
      return await this.read(address, path, signal, CATALOG_LIMIT);
    } catch {
      throw fail('Could not read this playlist from ProPresenter. Refresh the picker and try again.', 502);
    }
  }

  async presentationLibraries(address) {
    const result = await this.catalog(address, '/v1/libraries', AbortSignal.any([this.stopped.signal, AbortSignal.timeout(CATALOG_MS)]));
    if (!Array.isArray(result)) throw fail('ProPresenter did not return its presentation libraries.', 502);
    return result.flatMap(entry => {
      const id = entry?.id;
      if (typeof id?.uuid !== 'string' || !UUID.test(id.uuid) || typeof id.name !== 'string') return [];
      const index = Number.isSafeInteger(id.index) && id.index >= 0 ? id.index : id.uuid;
      return [{ id: id.uuid.toLowerCase(), name: id.name.slice(0, 160), index }];
    });
  }

  async playlists(address, onlyLibrary) {
    if (!address) throw fail('Save the ProPresenter IP address and port first.', 400);
    const signal = AbortSignal.any([this.stopped.signal, AbortSignal.timeout(CATALOG_MS)]);
    const focused = this.catalog(address, '/v1/playlist/focused', this.signal()).catch(() => null);
    const sources = onlyLibrary ? [[onlyLibrary, LIBRARIES[onlyLibrary]]] : Object.entries(LIBRARIES);
    const groups = await Promise.all(sources.map(async ([library, paths]) => {
      const result = await this.catalog(address, paths.list, signal).catch(() => null);
      const playlists = new Map();
      const visit = (nodes, folder = '', depth = 0) => {
        if (depth > 32) return;
        for (const node of nodes) {
          const { uuid, name } = node?.id ?? {};
          const label = [folder, typeof name === 'string' ? name.slice(0, 160) : 'Untitled'].filter(Boolean).join(' / ').slice(-320);
          const children = [node?.playlists, node?.children].filter(Array.isArray);
          for (const entries of children) visit(entries, label, depth + 1);
          if (node?.type !== 'group' && !children.some(entries => entries.length) &&
              typeof uuid === 'string' && UUID.test(uuid) && (library === 'presentation' || node.type === 'playlist')) {
            playlists.set(uuid.toLowerCase(), { id: uuid, name: label, library });
          }
        }
      };
      if (Array.isArray(result)) visit(result);
      if (library === 'presentation') {
        const { uuid, name } = (await focused)?.playlist ?? {};
        if (typeof uuid === 'string' && UUID.test(uuid) && !playlists.has(uuid.toLowerCase())) {
          playlists.set(uuid.toLowerCase(), { id: uuid,
            name: `${typeof name === 'string' ? name.slice(0, 160) : 'Playlist'} (selected in ProPresenter)`, library });
        }
      }
      return { choices: [...playlists.values()], unavailable: Array.isArray(result) ? [] : [library] };
    }));
    return { choices: groups.flatMap(group => group.choices), unavailable: groups.flatMap(group => group.unavailable) };
  }

  async libraryPlaylists(address, libraryId) {
    if (typeof libraryId !== 'string' || !UUID.test(libraryId)) throw fail('Choose a ProPresenter library.', 400);
    const [libraries, catalog] = await Promise.all([
      this.presentationLibraries(address), this.playlists(address, 'presentation'),
    ]);
    const library = libraries.find(choice => choice.id === libraryId.toLowerCase());
    if (!library) throw fail('This library is no longer available. Refresh the picker.', 409);
    const signal = AbortSignal.any([this.stopped.signal, AbortSignal.timeout(12000)]);
    const contents = await this.catalog(address, `/v1/library/${library.index}?chunked=false`, signal);
    if (!Array.isArray(contents?.items)) throw fail('ProPresenter did not return the selected library’s presentations.', 502);
    const ids = new Set(contents.items.flatMap(item => typeof item?.uuid === 'string' && UUID.test(item.uuid)
      ? [item.uuid.toLowerCase()] : []));
    const entries = catalog.choices.entries();
    const matched = new Set();
    let incomplete = catalog.unavailable.length > 0;
    if (ids.size) {
      await Promise.all(Array.from({ length: Math.min(4, catalog.choices.length) }, async () => {
        for (const [index, playlist] of entries) {
          if (signal.aborted) { incomplete = true; break; }
          const result = await this.catalog(address, LIBRARIES.presentation.items + playlist.id, signal).catch(() => null);
          if (!Array.isArray(result?.items)) { incomplete = true; continue; }
          if (result.items.some(item => {
            const uuid = item?.presentation_info?.presentation_uuid ?? item?.target_uuid;
            return item?.type === 'presentation' && typeof uuid === 'string' && ids.has(uuid.toLowerCase());
          })) matched.add(index);
        }
      }));
    }
    return { choices: catalog.choices.filter((_, index) => matched.has(index)), incomplete };
  }

  async clips(address, playlistId, library = 'media') {
    if (typeof playlistId !== 'string' || !UUID.test(playlistId) ||
        typeof library !== 'string' || !Object.hasOwn(LIBRARIES, library)) {
      throw fail('Choose a ProPresenter playlist.', 400);
    }
    const path = LIBRARIES[library].items + playlistId;
    const signal = AbortSignal.any([this.stopped.signal, AbortSignal.timeout(CATALOG_MS)]);
    const clips = new Map();
    for (let start = 0; start < 2000; start += 100) {
      const result = await this.catalog(address, library === 'media' ? `${path}?start=${start}` : path, signal);
      if (result === null && library === 'presentation') {
        throw fail('ProPresenter did not expose the items for this playlist. Use Link playing video when the video is running in ProPresenter.', 502);
      }
      if (!Array.isArray(result?.items)) throw fail('ProPresenter did not return the selected playlist.', 502);
      for (const item of result.items) {
        const clip = catalogClip(item, library);
        if (clip) clips.set(clip.mediaId, clip);
      }
      if (library === 'presentation' || result.items.length < 100) return [...clips.values()];
    }
    throw fail('This playlist is too large. Choose a smaller playlist or link the current video.', 502);
  }

  async playlistPresentations(address, playlistId) {
    if (!uuid(playlistId)) throw fail('Choose a ProPresenter playlist.', 400);
    const signal = AbortSignal.any([this.stopped.signal, AbortSignal.timeout(CATALOG_MS)]);
    const playlist = await this.catalog(address, LIBRARIES.presentation.items + playlistId, signal);
    if (!Array.isArray(playlist?.items)) throw fail('Could not read the presentations in this playlist.', 502);
    const choices = new Map();
    for (const item of playlist.items) {
      if (item?.type !== 'presentation' || item.is_hidden === true) continue;
      const id = uuid(item.presentation_info?.presentation_uuid) ?? uuid(item.target_uuid);
      if (id && !choices.has(id)) choices.set(id, { id, name: slideText(item.id?.name) || 'Presentation' });
    }
    return { choices: [...choices.values()] };
  }

  async presentationSlides(address, presentationId) {
    if (!address) throw fail('Save the ProPresenter connection first.', 400);
    if (presentationId !== undefined && !uuid(presentationId)) throw fail('Choose a valid ProPresenter presentation.', 400);
    const signal = AbortSignal.any([this.stopped.signal, AbortSignal.timeout(CATALOG_MS)]);
    let readFailed = false;
    const read = async path => {
      try { return await this.read(address, path, signal, CATALOG_LIMIT); }
      catch { readFailed = true; return null; }
    };
    const focus = presentationId === undefined ? presentationData(await read('/v1/presentation/focused')) : null;
    let id = uuid(presentationId) ?? deckId(focus);
    let result = Array.isArray(focus?.groups) && id ? focus : null;
    if (!result && id) {
      const deck = presentationData(await read('/v1/presentation/' + id));
      const returnedId = deck?.id?.uuid ?? deck?.uuid;
      if (Array.isArray(deck?.groups) && (returnedId == null || uuid(returnedId) === id)) result = deck;
    }
    if (!result) {
      const active = presentationData(await read('/v1/presentation/active'));
      const activeId = deckId(active);
      if (activeId && (!id || id === activeId) && Array.isArray(active.groups)) {
        id = activeId;
        result = active;
      }
    }
    if (!result && !id && !readFailed) throw fail('Choose a presentation from a playlist or select one in ProPresenter.', 409);
    if (!result) throw fail('Could not load the selected presentation’s slides. Check the connection or use Link active slide.', 502);
    const choices = result.groups.flatMap(group => Array.isArray(group?.slides)
      ? group.slides.map(slide => ({ slide, group: slideText(group.name) })) : []);
    return {
      presentationId: id,
      name: slideText(result.id?.name || result.name || focus?.name || focus?.id?.name) || 'Presentation',
      choices: choices.flatMap(({ slide, group }, index) => {
        if (!slide || slide.enabled === false) return [];
        const uuid = slide.uuid ?? slide.id?.uuid;
        const slideId = typeof uuid === 'string' && UUID.test(uuid) ? uuid.toLowerCase() : null;
        const label = slideText(slide.label) || slideText(slide.text) || group;
        const revision = slideId ? null : createHash('sha256')
          .update(JSON.stringify([group, slide.label, slide.text])).digest('hex');
        return [{ index, slideId, label, revision, text: slideText(slide.text) }];
      }),
    };
  }

  async selectedSlide(address, selection) {
    const { presentationId, index, slideId, revision } = selection ?? {};
    if (typeof presentationId !== 'string' || !UUID.test(presentationId) || !Number.isSafeInteger(index) || index < 0 ||
        (slideId !== null && (typeof slideId !== 'string' || !UUID.test(slideId)))) {
      throw fail('Choose a slide from the ProPresenter list.', 400);
    }
    const catalog = await this.presentationSlides(address, presentationId);
    const choice = catalog.choices.find(row => row.index === index && row.slideId === slideId);
    if (!choice || (!choice.slideId && choice.revision !== revision)) {
      throw fail('The ProPresenter slide list changed. Refresh slides and choose again.', 409);
    }
    if (choice.slideId) return { presentationId: catalog.presentationId, name: catalog.name,
      index, slideId: choice.slideId, label: choice.label };
    const active = await this.activeSlide(address);
    if (active?.presentationId !== catalog.presentationId || active.index !== index || (choice.text && active.label !== choice.text)) {
      throw fail('Put the selected slide on ProPresenter’s presentation layer, then save its link.', 409);
    }
    return active;
  }

  async activeSlide(address) {
    if (!address) return null;
    const signal = this.signal();
    const position = async () => {
      const payload = await this.read(address, '/v1/presentation/slide_index', signal);
      const index = payload?.presentation_index ?? payload?.presentation;
      const id = index?.presentation_id;
      if (!UUID.test(typeof id?.uuid === 'string' ? id.uuid : '') ||
          !Number.isSafeInteger(index.index) || index.index < 0) return null;
      return { presentationId: id.uuid.toLowerCase(), index: index.index,
        name: typeof id.name === 'string' ? id.name.slice(0, 160) : 'Presentation' };
    };
    const before = await position();
    if (!before) return null;
    const slide = (await this.read(address, '/v1/status/slide', signal, CATALOG_LIMIT))?.current;
    if (!UUID.test(typeof slide?.uuid === 'string' ? slide.uuid : '')) return null;
    const after = await position();
    if (!after || before.presentationId !== after.presentationId || before.index !== after.index) return null;
    return { ...after, slideId: slide.uuid.toLowerCase(),
      label: slideText(slide.text) };
  }

  async capture(address) {
    if (!address) throw fail('Save the ProPresenter IP address and port first.', 400);
    if (!this.capturePending) {
      this.capturePending = this.read(address, CURRENT, this.signal())
        .then(video)
        .catch(() => { throw fail('Could not read ProPresenter. Check its network settings and connection.', 502); })
        .finally(() => { this.capturePending = null; });
    } else {
      throw fail('Another ProPresenter video is being linked. Try again shortly.', 409);
    }
    const clip = await this.capturePending;
    if (this.stopped.signal.aborted) throw fail('The ProPresenter connection is stopping.', 503);
    if (!clip) throw fail('Play a video on ProPresenter’s presentation layer, then try again.', 409);
    return clip;
  }

  async test() {
    const address = this.address();
    if (!address) throw fail('Save the ProPresenter IP address and port first.', 400);
    try {
      const result = await this.read(address, '/version', this.signal());
      if (result?.api_version !== 'v1') throw new Error('Unsupported API');
    } catch {
      throw fail('Could not connect to the ProPresenter v1 API. Check its network settings and port.', 502);
    }
  }

  playback() {
    return this.frame && this.context()?.key === this.frame.key ? this.frame.data : null;
  }

  diagnostic() {
    const context = this.context();
    return context && context.key === this.report?.key ? this.report.reason : null;
  }

  async readPlayback(address, links) {
    const signal = this.signal();
    const read = async path => {
      try { return await this.read(address, path, signal); }
      catch { throw fail('Could not read ProPresenter playback. Check the connection and try again.', 502); }
    };
    const current = await read(CURRENT);
    const before = video(current);
    const hasVideoData = current?.audio_only === false &&
      (current.duration > 0 || current.length > 0 || current.is_playing === true);
    if (!before) throw fail(hasVideoData
      ? 'ProPresenter reported video without a usable clip ID, duration or playback state.'
      : 'ProPresenter has no video on the presentation layer.', 409);
    const matches = links.filter(link => link.mediaId.toLowerCase() === before.mediaId);
    if (matches.length > 1) throw fail('This clip is linked to multiple pre-service items.', 409);
    if (!matches.length) {
      if (links.length > 1) throw fail('ProPresenter is playing a different clip from the linked pre-service videos.', 409);
      const reported = before.name ? `“${before.name}”` : 'a different clip';
      const linked = links[0].mediaName ? `“${links[0].mediaName}”` : 'the linked clip';
      throw fail(`ProPresenter reported ${reported} with a different clip ID from ${linked}.`, 409);
    }
    const position = transportPosition(await read(POSITION));
    const observedAt = new Date(this.now()).toISOString();
    if (position === null) throw fail('ProPresenter identified the linked clip but did not return a usable playback position.', 409);
    const after = video(await read(CURRENT));
    if (after?.mediaId !== before.mediaId || after.duration !== before.duration || after.playing !== before.playing) {
      throw fail('ProPresenter changed clips or playback state while Foldback was reading the timer.', 409);
    }
    return { link: matches[0], observedAt, remaining: Math.max(0, after.duration - position), playing: after.playing };
  }

  async testPlayback(address, link) {
    if (!address) throw fail('Save the ProPresenter connection first.', 400);
    if (typeof link?.mediaId !== 'string' || !UUID.test(link.mediaId)) throw fail('Link a ProPresenter video first.', 409);
    const { remaining, playing } = await this.readPlayback(address, [link]);
    return { remaining, playing };
  }

  async poll() {
    if (this.busy || this.stopped.signal.aborted) return;
    const context = this.context();
    let data = null;
    let reason = null;
    if (context) {
      this.busy = true;
      try {
        const { link, ...playback } = await this.readPlayback(context.address, context.links);
        data = { ...playback, connected: true, identified: true, ambiguous: false,
          itemId: link.itemId, mediaId: link.mediaId };
      } catch (error) {
        reason = error.status ? error.message : 'Could not read ProPresenter playback.';
      } finally {
        this.busy = false;
      }
    }
    if (this.stopped.signal.aborted || this.context()?.key !== context?.key) return;
    const changed = this.report?.key !== context?.key || this.report?.reason !== reason;
    this.report = context ? { key: context.key, reason } : null;
    const previous = this.frame;
    this.frame = data ? { key: context.key, data } : null;
    if (data || previous || (context && changed)) this.publish?.();
  }

  close() {
    clearInterval(this.timer);
    this.stopped.abort();
  }
}
