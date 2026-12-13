import { clocks, durationText, localTime, pcoFresh, preServiceCountdown } from '/lib/model.mjs';

export function createStage(element, { preview = false } = {}) {
  element.classList.add('stage');
  element.innerHTML = `<div class="canvas">
    <div class="stage-notice" hidden></div>
    <section class="stage-message" hidden><div class="stage-message-text stage-text"></div></section>
    <section class="now-band"><div class="now-main"><div class="stage-label">NOW</div><div class="now-title stage-text"></div><div class="now-person stage-text"></div></div><div class="now-description stage-text"></div></section>
    <section class="next-band"><div class="stage-label">NEXT</div><div class="next-main"><div class="next-title stage-text"></div><div class="next-details stage-text"></div></div></section>
    <section class="clock-band"><div class="clock"><div class="clock-label item-label"></div><div class="clock-value item-clock"></div><div class="over-label item-over"></div></div><div class="clock"><div class="clock-label">To end on time</div><div class="clock-value available-clock"></div><div class="over-label available-over"></div></div><div class="clock"><div class="clock-label">Current time</div><div class="clock-value current-clock"></div><div class="over-label"></div></div><div class="clock"><div class="clock-label">Projected end</div><div class="clock-value projected-clock"></div><div class="over-label"></div></div></section>
    <div class="stage-empty" hidden><div class="stage-label">CAMPUS FOLDBACK</div><h1>Ready when you are.</h1><p>Choose a service in the control panel.</p><p class="pairing"></p></div>
  </div>`;
  const canvas = element.querySelector('.canvas');
  const q = selector => element.querySelector(selector);
  const set = (selector, value) => { const target = q(selector); if (target.textContent !== value) target.textContent = value; };
  const resize = () => { const scale = Math.min(element.clientWidth / 1920, element.clientHeight / 1080); canvas.style.transform = `scale(${scale})`; };
  const observer = new ResizeObserver(resize); observer.observe(element); resize();
  let view = null;
  let transportLost = false;
  let syncNow = Date.now();
  let syncAt = performance.now();
  let signature = '';
  let lastOverflow = '';
  function checkOverflow(parts) {
    const newSignature = JSON.stringify(parts);
    if (!preview || !element.clientWidth || signature === newSignature) return;
    signature = newSignature;
    requestAnimationFrame(() => {
      if (!element.clientWidth) { signature = ''; return; }
      const overflow = [...element.querySelectorAll('.stage-text')].filter(node =>
        node.clientWidth && (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1));
      const message = overflow.map(node => node.className.split(' ')[0]).join(', ');
      if (lastOverflow !== message) { lastOverflow = message; element.dispatchEvent(new CustomEvent('overflowchange', { detail: message })); }
    });
  }
  const render = () => {
    if (!view) return;
    const now = syncNow + (performance.now() - syncAt);
    const timing = clocks(view, now);
    const countdown = preServiceCountdown(view, now);
    const message = view.stageMessage;
    const showing = Boolean(message && (message.expiresAt == null || now < message.expiresAt));
    q('.stage-message').hidden = !showing;
    set('.stage-message-text', showing ? message.text : '');
    q('.pairing').hidden = view.configured;
    q('.stage-empty').hidden = Boolean(timing);
    q('.now-band').hidden = !timing; q('.next-band').hidden = !timing; q('.clock-band').hidden = !timing && !countdown;
    canvas.classList.toggle('pre-service-countdown', Boolean(countdown));
    set('.current-clock', localTime(now, view.settings.timezone));
    const notice = q('.stage-notice');
    const notices = [];
    if (view.service?.source === 'sample') notices.push('SAMPLE SERVICE');
    if (view.service?.source === 'rehearsal') notices.push('REHEARSAL PREVIEW');
    if (view.service?.localControl) notices.push('LOCAL CONTROL');
    if (transportLost) notices.push('SERVER CONNECTION LOST · TIMING CONTINUES');
    else if (view.service?.source === 'pco' && !view.service.localControl && !pcoFresh(view.service, now)) notices.push(countdown ? 'PCO DATA STALE · LAST KNOWN SCHEDULE' : 'PCO DATA STALE · LAST KNOWN ITEM');
    notice.hidden = notices.length === 0; notice.textContent = notices.join('  /  ');
    if (!timing) {
      const service = view.service;
      const heading = service?.status === 'complete' ? 'Service complete.'
        : service?.localControl ? 'Waiting for the first local item.'
        : service?.source === 'pco' ? 'Waiting for PCO Live.' : 'Ready when you are.';
      set('.stage-empty h1', heading);
      set('.stage-empty p:not(.pairing)', view.service?.source === 'pco' ? view.service.statusMessage || 'Waiting for the selected service time.' : 'Choose a service in the control panel.');
      if (countdown) {
        const { item, startsAt, remaining, actualVideo } = countdown;
        set('.stage-empty h1', item ? item.title : 'Waiting for service.');
        set('.stage-empty p:not(.pairing)', actualVideo ? 'Waiting for PCO Live to start the gathering.'
          : `Scheduled for ${localTime(startsAt, view.settings.timezone)}. ${view.service.statusMessage}`);
        set('.item-label', actualVideo ? 'Video remaining' : item ? 'Pre-service starts in' : 'Service starts in');
        set('.item-clock', durationText(remaining));
        q('.item-clock').classList.remove('over', 'flashing');
        set('.item-over', '');
      }
      checkOverflow([showing ? message.text : null]);
      return;
    }
    const { item, next } = timing;
    set('.now-title', item.title);
    set('.now-person', view.people[item.id] || '');
    set('.now-description', item.description || '');
    q('.now-band').classList.toggle('no-description', !item.description);
    set('.next-title', next?.title || 'End of service');
    const nextPerson = next ? view.people[next.id] || '' : '';
    const planned = next?.durationUnavailable ? 'Length unavailable' : next ? `${durationText(next.duration)} planned` : '';
    set('.next-details', nextPerson ? `${nextPerson} · ${planned}` : planned);
    set('.item-label', timing.label);
    set('.item-clock', timing.remaining === null ? '—' : durationText(timing.remaining));
    set('.item-over', timing.over ? 'OVER' : '');
    q('.item-clock').classList.toggle('over', timing.over);
    q('.item-over').classList.toggle('over', timing.over);
    q('.item-clock').classList.toggle('flashing', timing.flash);
    set('.available-clock', timing.available === null ? '—' : durationText(timing.available));
    set('.available-over', timing.available < 0 ? 'OVER' : '');
    q('.available-clock').classList.toggle('over', timing.available < 0);
    q('.available-over').classList.toggle('over', timing.available < 0);
    set('.projected-clock', timing.projectedEnd === null ? '—' : localTime(timing.projectedEnd, view.settings.timezone));
    checkOverflow([item.title, item.description, view.people[item.id], next?.title, nextPerson, planned, showing ? message.text : null]);
  };
  document.fonts.ready.then(() => { signature = ''; render(); });
  const timer = setInterval(render, 200);
  return {
    update(value) { view = value; syncNow = value.serverTime; syncAt = performance.now(); transportLost = false; render(); },
    disconnected() { transportLost = true; render(); },
    pairing(code) { set('.pairing', code ? `Setup code: ${code}` : 'Open /admin on your campus server to get started.'); },
    destroy() { clearInterval(timer); observer.disconnect(); },
  };
}
