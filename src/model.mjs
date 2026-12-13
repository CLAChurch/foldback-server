// Shared by the server, TV renderer, and acceptance tests. All timestamps are UTC.
export const CAMPUS_ZONE = 'Etc/GMT+7'; // IANA Etc/GMT signs are reversed: UTC−07:00.
export const STALE_AFTER_MS = 15000;
export const STAGE_MESSAGE_LIMIT = 120;
export const STAGE_MESSAGE_MODES = Object.freeze({
  manual: 'Manual', next: 'Till next item', '1': '1 min', '2': '2 min', '5': '5 min',
});

export function initialState() {
  return {
    version: 1,
    settings: {
      campus: 'My campus', output: 'direct', connector: 'auto', timezone: CAMPUS_ZONE,
      personMode: 'scheduled-fallback', personNote: 'Person',
      networkPreference: 'ethernet', serviceTypeId: '',
    },
    auth: null, service: null, overrides: {}, playback: null, pco: null, pcoDeferred: false, pcoSelection: null,
  };
}

export function sampleService(now = Date.now()) {
  return {
    id: 'sample-abby', source: 'sample', title: 'Sample service',
    timeId: 'sample-time', scheduledEnd: new Date(now + 18 * 60000).toISOString(),
    currentItemId: 'welcome', liveStart: new Date(now).toISOString(),
    lastSuccessAt: new Date(now).toISOString(), connected: true,
    items: [
      { id: 'welcome', title: 'Welcome', description: 'Welcome guests and online viewers.\nInvite everyone to stand for\nthe first song.', duration: 300, scheduledPerson: 'Graham Caesar', notes: { Person: 'Graham Caesar' } },
      { id: 'opening-song', title: 'Opening Song', description: '', duration: 300, scheduledPerson: 'Worship Team', notes: {} },
      { id: 'campus-video', title: 'Campus Update', description: 'Introduce this week’s campus update.', duration: 300, scheduledPerson: '', notes: { Person: 'Campus Host' } },
      { id: 'closing', title: 'Closing', description: 'Thank everyone for joining us.', duration: 300, scheduledPerson: 'Campus Host', notes: {} },
    ],
  };
}

export function overrideKey(serviceId, itemId) { return `${serviceId}:${itemId}`; }
export function itemOverride(state, itemId) {
  return state.overrides[overrideKey(state.service.id, itemId)] ?? { video: false, source: 'auto', mediaId: '' };
}
export function personFor(item, settings) {
  if (!item) return '';
  const note = item.notes && Object.hasOwn(item.notes, settings.personNote) && typeof item.notes[settings.personNote] === 'string' ? item.notes[settings.personNote] : '';
  if (settings.personMode === 'note') return note;
  if (settings.personMode === 'scheduled') return item.scheduledPerson ?? '';
  return item.scheduledPerson || note;
}

export function slideCueKey(service, link) {
  return service?.status === 'live' && link && service.liveStart
    ? JSON.stringify([service.id, service.timeId, service.currentItemId, service.activeItemTimeId,
      service.liveStart, link.address, link.presentationId, link.slideId]) : null;
}

export function slideCuesStarted(service, now = Date.now()) {
  const startsAt = Date.parse(service?.scheduledStart);
  return Number.isFinite(startsAt) && now >= startsAt;
}

export function playbackCueKey(service) {
  if (!service) return null;
  // PCO can edit the live start of a cue while the linked video keeps playing.
  const cueId = service.source === 'pco' && !service.localControl ? service.activeItemTimeId : null;
  return JSON.stringify([service.id, service.timeId, service.currentItemId, cueId ?? service.liveStart,
    Boolean(service.localControl)]);
}

export function serviceOnStage({ service, manualTakeover, slideStart, slideLinks, propresenter }, now = Date.now()) {
  if (service?.source !== 'pco') return service;
  if (manualTakeover) return { ...manualTakeover.service, connected: service.connected,
    lastSuccessAt: service.lastSuccessAt, syncMessage: service.syncMessage };
  const link = slideLinks?.[overrideKey(service.id, service.currentItemId)];
  if (slideStart?.key && slideStart.key === slideCueKey(service, link) &&
      slideCuesStarted(service, now) && slideCuesStarted(service, Date.parse(slideStart.at)) &&
      link.address === `http://${propresenter?.host}:${propresenter?.port}`) {
    return { ...service, liveStart: slideStart.at, slideTriggered: true };
  }
  return service;
}

export function updateProtection(service) {
  if (service?.source !== 'pco' || service.status === 'complete') return null;
  if (!service.localControl && !['live', 'outside-service'].includes(service.status) && !service.currentItemId) return null;
  return {
    gathering: JSON.stringify([service.id, service.timeId]),
    message: service.localControl ? 'Local takeover is active.' : 'The selected Planning Center gathering is live.',
  };
}

export function pcoFresh(service, now) {
  const age = now - Date.parse(service?.lastSuccessAt);
  return service?.source === 'pco' && service.connected && age >= 0 && age <= STALE_AFTER_MS;
}

export function stageMessageItem(service) {
  return service?.currentItemId
    ? JSON.stringify([service.id, service.timeId, service.currentItemId]) : null;
}

export function activeStageMessage(state, now = Date.now()) {
  const message = state.stageMessage;
  if (!message || (message.expiresAt != null && now >= message.expiresAt)) return null;
  const item = stageMessageItem(serviceOnStage(state));
  if (message.mode === 'next' && item !== null && item !== message.item) return null;
  return message;
}

export function displayState(state, now = Date.now()) {
  const service = serviceOnStage(state, now);
  const message = activeStageMessage(state, now);
  return {
    configured: Boolean(state.auth), serverTime: now,
    settings: { campus: state.settings.campus, timezone: state.settings.timezone },
    service: service ? structuredClone(service) : null,
    overrides: service ? Object.fromEntries(service.items.map(item => {
      const { video, source, mediaId } = itemOverride(state, item.id);
      return [item.id, { video, source, mediaId }];
    })) : {},
    people: service ? Object.fromEntries(service.items.map(item => [item.id, personFor(item, state.settings)])) : {},
    playback: state.playback ? structuredClone(state.playback) : null,
    stageMessage: message ? { text: message.text, mode: message.mode, expiresAt: message.expiresAt } : null,
  };
}

function waitingForService(service) {
  return service?.source === 'pco' && !service.localControl && !service.currentItemId &&
    ['waiting', 'other-service'].includes(service.status);
}

export function preServicePlaybackItems(service, now) {
  const start = Date.parse(service?.preServiceCue?.startsAt);
  const end = Date.parse(service?.scheduledStart);
  if (!waitingForService(service) || service.status !== 'waiting' || !pcoFresh(service, now) ||
      !(now >= start && now < end)) return [];
  const cue = service.preServiceCue;
  return cue.itemIds ?? (cue.itemId ? [cue.itemId] : []);
}

function linkedVideoRemaining(view, itemId, now) {
  const override = view.overrides[itemId] ?? {};
  const playback = view.playback;
  const observedAt = Date.parse(playback?.observedAt);
  // A producer mapping and a unique active media match are both mandatory.
  const actual = override.video && override.source !== 'estimate' && Boolean(override.mediaId) &&
    playback?.connected && playback.itemId === itemId && playback.mediaId === override.mediaId &&
    playback.identified === true && playback.ambiguous !== true &&
    Number.isFinite(playback.remaining) && now - observedAt <= STALE_AFTER_MS && now >= observedAt;
  return actual ? Math.max(0, playback.remaining - (playback.playing ? (now - observedAt) / 1000 : 0)) : null;
}

export function preServiceCountdown(view, now = view.serverTime) {
  const service = view.service;
  if (!waitingForService(service)) return null;
  const cue = service.preServiceCue;
  const startsAt = Date.parse(cue?.startsAt);
  if (!Number.isFinite(startsAt)) return null;
  const playingId = view.playback?.itemId;
  if (preServicePlaybackItems(service, now).includes(playingId)) {
    const item = service.items.find(candidate => candidate.id === playingId);
    const remaining = item ? linkedVideoRemaining(view, playingId, now) : null;
    if (remaining !== null) return { item, startsAt, remaining, actualVideo: true };
  }
  const item = service.items.find(item => item.id === cue.itemId);
  return { item, startsAt, remaining: Math.max(0, (startsAt - now) / 1000) };
}

const preServiceIds = service => new Set(service.preServiceCue?.itemIds ?? [service.preServiceCue?.itemId]);
const plannedSeconds = items => items.some(item => item.durationUnavailable) ? null
  : items.reduce((sum, item) => sum + item.duration, 0);

export function serviceFinishTarget(service) {
  if (!service) return null;
  if (service.source !== 'pco') {
    const end = Date.parse(service.scheduledEnd);
    return Number.isFinite(end) ? end : null;
  }
  const start = Date.parse(service.scheduledStart);
  if (!Number.isFinite(start)) return null;
  const pre = preServiceIds(service);
  const length = plannedSeconds(service.items.filter(item => !pre.has(item.id)));
  return length === null ? null : start + length * 1000;
}

export function clocks(view, now = view.serverTime) {
  const service = view.service;
  if (!service) return null;
  const index = service.items.findIndex(item => item.id === service.currentItemId);
  const item = service.items[index];
  const started = Date.parse(service.liveStart);
  if (!item || !Number.isFinite(started)) return null;
  const elapsed = Math.max(0, (now - started) / 1000);
  const plannedRemaining = item.durationUnavailable ? null : item.duration - elapsed;
  const later = service.items.slice(index + 1);
  const laterSeconds = plannedSeconds(later);
  const override = view.overrides[item.id] ?? { video: false };
  const actualRemaining = linkedVideoRemaining(view, item.id, now);
  const actual = actualRemaining !== null;
  const remaining = actual ? actualRemaining : (override.video && plannedRemaining !== null ? Math.max(0, plannedRemaining) : plannedRemaining);
  const finishTarget = serviceFinishTarget(service);
  let available = finishTarget === null || laterSeconds === null ? null : (finishTarget - now) / 1000 - laterSeconds;
  let budgetTarget = finishTarget;
  let budgetLaterSeconds = laterSeconds;
  let preService = false;
  const scheduledStart = Date.parse(service.scheduledStart);
  if (service.source === 'pco' && Number.isFinite(scheduledStart)) {
    const pre = preServiceIds(service);
    if (pre.has(item.id)) {
      preService = true;
      budgetTarget = scheduledStart;
      budgetLaterSeconds = plannedSeconds(later.filter(cue => pre.has(cue.id)));
      available = budgetLaterSeconds === null ? null : (scheduledStart - now) / 1000 - budgetLaterSeconds;
      if (available !== null && !item.durationUnavailable) available = Math.min(available, item.duration);
    } else if (available !== null && now < scheduledStart) {
      available -= (scheduledStart - now) / 1000;
    }
  }
  return {
    item, next: service.items[index + 1] ?? null, remaining, available, laterSeconds, finishTarget,
    preService, budgetTarget, budgetLaterSeconds,
    label: remaining === null ? 'Item length unavailable' : override.video ? (actual ? 'Video remaining' : 'Video estimate') : 'Item time left',
    actualVideo: Boolean(actual), video: override.video, over: !override.video && plannedRemaining < 0,
    flash: !override.video && plannedRemaining < -(item.duration * 0.1),
    projectedEnd: remaining === null || laterSeconds === null ? null : now + (Math.max(0, remaining) + laterSeconds) * 1000,
    stale: service.source === 'pco' && !service.localControl && !pcoFresh(service, now),
  };
}

export function durationText(seconds) {
  const total = seconds < 0 ? Math.floor(Math.abs(seconds) + 1e-7) : Math.ceil(seconds - 1e-7);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
export function localTime(timestamp, timezone = CAMPUS_ZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, hour: 'numeric', minute: '2-digit', hour12: true }).format(timestamp).replace(/a\.m\./i, 'AM').replace(/p\.m\./i, 'PM');
}
