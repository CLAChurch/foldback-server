import { overrideKey, pcoFresh, slideCueKey } from './model.mjs';

const observationFor = (key, slide) => JSON.stringify([key, slide.presentationId, slide.slideId]);
const matches = (slide, link) => slide && link &&
  slide.presentationId === link.presentationId && slide.slideId === link.slideId;
const conflict = message => { throw Object.assign(new Error(message), { status: 409 }); };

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
    const key = JSON.stringify([service.id, service.timeId, address]);
    return { service, address, key, link, nextId, nextLink };
  }

  info() {
    return { armed: Boolean(this.armed), ready: Boolean(this.context()), message: this.message ?? '',
      pending: Boolean(this.pending) };
  }

  async arm(body, canArm) {
    const context = this.context();
    if (this.pending || this.arming || this.armed) conflict('Slide advancement is already armed or changing.');
    if (!context || context.service.id !== body.serviceId || context.service.timeId !== body.timeId ||
        !this.live.ready()) conflict('Select a live gathering and connect ProPresenter before arming slide advancement.');
    const attempt = {};
    this.arming = attempt;
    try {
      let slide;
      try { slide = await this.propresenter.activeSlide(context.address); }
      catch { conflict('Could not read the current ProPresenter slide. Check the connection.'); }
      if (this.arming !== attempt || !canArm() || this.context()?.key !== context.key) conflict('The armed gathering or producer session changed.');
      if (!slide) conflict('Put a slide on the ProPresenter presentation layer before arming.');
      this.armed = { key: context.key };
      this.baseline = { key: context.key, observation: observationFor(context.key, slide) };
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
    if (!context || (!context.link && !this.armed)) { this.baseline = null; return; }
    const armedAtRead = this.armed;
    this.busy = true;
    try {
      const slide = await this.propresenter.activeSlide(context.address);
      if (this.closed || this.armed !== armedAtRead) return;
      const latest = this.context();
      if (latest?.key !== context.key) return;
      if (!slide) { this.baseline = null; return; }
      const observation = observationFor(latest.key, slide);
      const previous = this.baseline;
      this.baseline = { key: latest.key, observation };
      if (latest.service.activeItemTimeId !== context.service.activeItemTimeId ||
          latest.service.liveStart !== context.service.liveStart ||
          previous?.key !== latest.key || previous.observation === observation) return;

      const { service, link, nextLink, nextId } = latest;
      const onCurrent = slideCueKey(service, link);
      if (matches(slide, link) && onCurrent && this.store.state.slideStart?.key !== onCurrent) {
        this.store.update(state => { state.slideStart = { key: onCurrent, at: new Date().toISOString() }; });
        this.publish?.();
      }
      if (!armedAtRead || !matches(slide, nextLink)) return;
      const cue = JSON.stringify([latest.key, service.activeItemTimeId, service.liveStart, nextId]);
      if (armedAtRead.attempted === cue) return;
      armedAtRead.attempted = cue;
      this.pending = true;
      this.publish?.();
      try {
        const stillArmed = () => {
          if (this.closed || this.armed !== armedAtRead) return false;
          const current = this.context();
          return current?.key === latest.key && current.service.activeItemTimeId === service.activeItemTimeId &&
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
