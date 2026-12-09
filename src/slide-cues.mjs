import { overrideKey, pcoFresh, slideCueKey, slideCuesStarted } from './model.mjs';

const START_BUFFER_MS = 3000;
const cueFor = ({ key, service, nextId }) => JSON.stringify([key, service.activeItemTimeId, service.liveStart, nextId]);
const observationFor = (key, slide) => JSON.stringify([key, slide.presentationId, slide.slideId]);
const matches = (slide, link) => slide && link &&
  slide.presentationId === link.presentationId && slide.slideId === link.slideId;
const conflict = message => { throw Object.assign(new Error(message), { status: 409 }); };
const incomplete = context => context.service.items.some(item => !context.getLink(item.id));

export class SlideCues {
  constructor(store, propresenter, live, { now = Date.now, publish } = {}) {
    this.store = store;
    this.propresenter = propresenter;
    this.live = live;
    this.now = now;
    this.publish = publish;
    this.timer = setInterval(() => { void this.poll(); }, 1000);
    this.timer.unref();
  }

  context() {
    const { service, pcoSelection, manualTakeover, slideLinks } = this.store.state;
    const address = this.propresenter.address();
    if (manualTakeover || !address || service?.status !== 'live' || !pcoFresh(service, this.now()) ||
        !pcoSelection || service.timeId !== pcoSelection.timeId ||
        service.id !== `pco:${pcoSelection.organizationId}:${pcoSelection.serviceTypeId}:${pcoSelection.planId}`) return null;
    const index = service.items.findIndex(item => item.id === service.currentItemId);
    if (index < 0) return null;
    const getLink = itemId => {
      const link = slideLinks?.[overrideKey(service.id, itemId)];
      return link?.address === address ? link : null;
    };
    const nextId = service.items[index + 1]?.id;
    const link = getLink(service.currentItemId);
    const nextLink = getLink(nextId);
    const key = JSON.stringify([service.id, service.timeId, service.scheduledStart, address]);
    return { service, address, key, link, nextId, nextLink, getLink };
  }

  info() {
    const service = this.store.state.service;
    const startsAt = Date.parse(service?.scheduledStart);
    return { armed: Boolean(this.armed), mode: this.armed?.mode ?? 'pco',
      ready: Number.isFinite(startsAt) && Boolean(this.context()) && this.live.ready(),
      scheduledStart: Number.isFinite(startsAt) ? service.scheduledStart : null,
      waitingForStart: Number.isFinite(startsAt) && !slideCuesStarted(service, this.now()),
      awaitingBaseline: Boolean(this.armed && this.baseline?.key !== this.armed.key),
      message: this.message ?? '', pending: Boolean(this.pending) };
  }

  async arm(body, canArm) {
    const context = this.context();
    const mode = body.mode ?? 'hybrid';
    if (!['hybrid', 'propresenter'].includes(mode)) conflict('Choose Hybrid or ProPresenter control to arm slide advancement.');
    if (this.pending || this.arming || this.armed) conflict('Slide advancement is already armed or changing.');
    if (!context || context.service.id !== body.serviceId || context.service.timeId !== body.timeId ||
        !this.live.ready()) conflict('Select a live gathering and connect ProPresenter before arming slide advancement.');
    if (!Number.isFinite(Date.parse(context.service.scheduledStart))) conflict('This gathering has no scheduled start for slide advancement.');
    const checkLinks = candidate => {
      if (!candidate.service.items.some(item => candidate.getLink(item.id))) conflict('Link at least one item before arming.');
      if (mode === 'propresenter' && incomplete(candidate)) conflict('Link every included item before arming ProPresenter control.');
    };
    checkLinks(context);
    const attempt = {};
    this.arming = attempt;
    try {
      let baseline = null;
      if (slideCuesStarted(context.service, this.now())) {
        let slide;
        try { slide = await this.propresenter.activeSlide(context.address); }
        catch { conflict('Could not read the current ProPresenter slide. Check the connection.'); }
        if (!slide) conflict('Put a slide on the ProPresenter presentation layer before arming.');
        baseline = { key: context.key, observation: observationFor(context.key, slide) };
      }
      const latest = this.context();
      if (this.arming !== attempt || !canArm() || latest?.key !== context.key) conflict('The armed gathering or producer session changed.');
      checkLinks(latest);
      this.armed = { key: context.key, mode };
      this.baseline = slideCuesStarted(context.service, this.now()) ? baseline : null;
      this.message = 'Armed for this gathering. A linked slide can advance its exact next PCO Live item.';
    } finally {
      if (this.arming === attempt) this.arming = null;
    }
  }

  disarm(message = 'Slide advancement is off.') {
    if (!this.armed && !this.arming) return;
    this.armed = null;
    this.arming = null;
    this.baseline = null;
    this.message = message;
    this.publish?.();
  }

  async poll() {
    if (this.busy || this.closed) return;
    const context = this.context();
    const armed = this.armed;
    if (armed && context?.key !== armed.key) this.disarm('Disarmed because the gathering or a connection changed.');
    else if (armed?.mode === 'propresenter' && incomplete(context)) this.disarm('Disarmed because an included item needs a slide link.');
    if (!context || (!context.link && !this.armed)) {
      this.baseline = null;
      return;
    }
    const armedAtRead = this.armed;
    const startsAt = Date.parse(context.service.scheduledStart);
    const readAt = this.now();
    const early = !slideCuesStarted(context.service, readAt);
    if (early) {
      this.baseline = null;
      if (!armedAtRead || !(startsAt - readAt <= START_BUFFER_MS)) {
        if (armedAtRead) armedAtRead.startBaseline = null;
        return;
      }
    }

    this.busy = true;
    try {
      const slide = await this.propresenter.activeSlide(context.address);
      if (this.closed || this.armed !== armedAtRead) return;
      const latest = this.context();
      const observedAt = this.now();
      const sameCue = latest?.key === context.key && cueFor(latest) === cueFor(context);
      if (latest?.key !== context.key || !slide) {
        this.baseline = null;
        if (armedAtRead) armedAtRead.startBaseline = null;
        return;
      }

      const observation = observationFor(latest.key, slide);
      if (early) {
        // Observe the held slide near the boundary without triggering either timer or PCO.
        armedAtRead.startBaseline = sameCue && observedAt < startsAt
          ? { observation, at: observedAt, cue: cueFor(latest) } : null;
        return;
      }
      if (!slideCuesStarted(latest.service, observedAt)) {
        this.baseline = null;
        if (armedAtRead) armedAtRead.startBaseline = null;
        return;
      }

      const previous = this.baseline;
      const startBaseline = armedAtRead?.startBaseline;
      const cue = cueFor(latest);
      const changed = previous?.key === latest.key && previous.observation !== observation;
      const bufferedStart = !previous && startBaseline?.cue === cue &&
        startBaseline.at >= startsAt - START_BUFFER_MS && observedAt <= startsAt + START_BUFFER_MS &&
        startBaseline.observation !== observation;
      this.baseline = { key: latest.key, observation };
      if (armedAtRead) armedAtRead.startBaseline = null;
      if (armedAtRead && !previous) this.publish?.();
      if (!sameCue || (!changed && !bufferedStart)) return;

      const { service, link, nextLink, nextId } = latest;
      const onCurrent = slideCueKey(service, link);
      const recorded = this.store.state.slideStart;
      const alreadyStarted = recorded?.key === onCurrent && slideCuesStarted(service, Date.parse(recorded.at));
      if (changed && matches(slide, link) && onCurrent && !alreadyStarted) {
        this.store.update(state => { state.slideStart = { key: onCurrent, at: new Date(this.now()).toISOString() }; });
        this.publish?.();
      }
      if (!armedAtRead || !matches(slide, nextLink)) return;
      if (armedAtRead.attempted === cue) return;
      armedAtRead.attempted = cue;
      this.pending = true;
      this.publish?.();
      try {
        const stillArmed = () => {
          if (this.closed || this.armed !== armedAtRead ||
              (bufferedStart && this.now() > startsAt + START_BUFFER_MS)) return false;
          const current = this.context();
          return current?.key === latest.key && slideCuesStarted(current.service, this.now()) &&
            (armedAtRead.mode !== 'propresenter' || !incomplete(current)) &&
            current.service.activeItemTimeId === service.activeItemTimeId &&
            current.service.liveStart === service.liveStart && current.nextId === nextId && matches(slide, current.nextLink);
        };
        const verifySlide = async () => stillArmed() && matches(await this.propresenter.activeSlide(latest.address), nextLink);
        await this.live.advanceFromSlide({
          activeItemTimeId: service.activeItemTimeId, currentId: service.currentItemId, start: service.liveStart, nextId,
        }, verifySlide, stillArmed);
        if (this.armed === armedAtRead) this.message = 'Planning Center confirmed the next item.';
      } catch (error) {
        if (this.armed === armedAtRead) this.disarm(error.status === 409 ? error.message
          : 'Could not confirm the slide advance. Check Planning Center Live before rearming.');
      } finally {
        this.pending = false;
        this.publish?.();
      }
    } catch {
      this.baseline = null;
      if (this.armed === armedAtRead) this.disarm('Disarmed because ProPresenter could not be read.');
    } finally {
      this.busy = false;
    }
  }

  close() {
    this.closed = true;
    this.armed = null;
    this.arming = null;
    clearInterval(this.timer);
  }
}
