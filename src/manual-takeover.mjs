import { randomUUID } from 'node:crypto';
import { clocks, displayState, pcoFresh, serviceOnStage } from './model.mjs';

const conflict = message => { throw Object.assign(new Error(message), { status: 409 }); };
const setCue = (service, item, start, status, statusMessage = '') => {
  service.currentItemId = item?.id ?? null;
  service.liveStart = start;
  service.status = status;
  service.statusMessage = statusMessage;
};

export function manualTakeover(store, now = Date.now) {
  function requireRevision(revision) {
    const control = store.state.manualTakeover;
    if (!control || revision !== control.revision) conflict('Local control changed. Review the running order and try again.');
    return control;
  }
  function preview() {
    const { service } = store.state;
    if (!pcoFresh(service, now())) conflict('Wait for Planning Center to reconnect before returning to Live.');
    const timing = clocks(displayState({ ...store.state, playback: null, manualTakeover: null, slideStart: null }));
    if (!timing && !(service.status === 'complete' || (service.status === 'waiting' && !service.currentItemId))) {
      conflict('Planning Center has no usable cue for this gathering yet.');
    }
    const key = JSON.stringify([service.id, service.timeId, service.status, service.activeItemTimeId,
      service.liveStart, timing?.item.id, timing?.item.title, timing?.item.duration, timing?.video]);
    return { key, status: service.status, title: timing?.item.title ?? '',
      label: timing?.label ?? '', remaining: timing?.remaining ?? null };
  }
  return {
    start(body) {
      const { service, manualTakeover: control } = store.state;
      if (control) conflict('Local control is already active.');
      if (service?.source !== 'pco' || service.id !== body.serviceId || service.timeId !== body.timeId ||
          service.status === 'complete' || !service.items.length) conflict('Select an active Planning Center gathering with a cached running order.');
      const advance = Object.hasOwn(body, 'advanceFrom');
      const index = service.items.findIndex(item => item.id === service.currentItemId);
      const next = service.items[index + 1];
      if (advance && (body.advanceFrom !== service.currentItemId || body.advanceTo !== next?.id || !next)) {
        conflict('The current or next cue changed. Review the running order before taking over.');
      }
      if (!advance && pcoFresh(service, now())) conflict('Planning Center Live is connected. Advance the service there.');
      store.update(state => {
        const cached = structuredClone(serviceOnStage(state));
        delete cached.slideTriggered;
        cached.localControl = true;
        const item = cached.items.find(item => item.id === cached.currentItemId);
        if (advance) setCue(cached, next, new Date().toISOString(), 'live');
        else if (item) setCue(cached, item, cached.liveStart ?? new Date().toISOString(), 'live');
        else setCue(cached, null, null, 'waiting', 'Start the first item from the producer panel.');
        state.manualTakeover = { service: cached, revision: randomUUID() };
        state.slideStart = null;
        state.playback = null;
      });
    },
    move(body) {
      const { service } = requireRevision(body.revision);
      const index = service.status === 'complete' ? service.items.length
        : service.items.findIndex(item => item.id === service.currentItemId);
      const target = index + (body.direction === 'previous' ? -1 : 1);
      if (target < 0 || target > service.items.length) conflict('There is no item in that direction.');
      store.update(state => {
        const control = state.manualTakeover;
        const item = control.service.items[target];
        setCue(control.service, item, item ? new Date().toISOString() : null,
          item ? 'live' : 'complete', item ? '' : 'The local running order has finished.');
        control.revision = randomUUID();
        state.playback = null;
      });
    },
    preview(body) {
      requireRevision(body.revision);
      return preview();
    },
    resume(body) {
      requireRevision(body.revision);
      if (body.key !== preview().key) conflict('Planning Center advanced after the preview. Preview the handoff again.');
      store.update(state => { state.manualTakeover = null; state.playback = null; });
    },
    requireRevision,
  };
}
