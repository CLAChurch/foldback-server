import { clocks, pcoFresh, preServiceCountdown } from './model.mjs';

export function timerDiagnostics(view, players) {
  const { service, serverTime } = view;
  const timing = clocks(view);
  const pcoStale = service?.source === 'pco' && !pcoFresh(service, serverTime);
  const sync = service?.source === 'pco'
    ? pcoStale ? 'Planning Center is stale.' : 'Planning Center is synced.'
    : '';
  if (!timing) {
    const countdown = preServiceCountdown(view);
    return {
      source: countdown?.actualVideo ? players.propresenter.name : countdown ? 'Scheduled countdown' : 'No active timer',
      detail: countdown?.actualVideo ? 'Using the linked pre-service video while waiting for PCO Live.' : sync,
      finishVariance: null,
    };
  }

  const override = view.overrides[timing.item.id] ?? {};
  const player = override.source === 't2' ? players.t2 : players.propresenter;
  const finishVariance = timing.projectedEnd === null ? null : Math.round((timing.projectedEnd - Date.parse(service.scheduledEnd)) / 1000);
  const endOnTime = { scheduledEnd: service.scheduledEnd, laterSeconds: timing.laterSeconds };
  const source = service.localControl ? 'Local manual timing' : service.slideTriggered ? 'ProPresenter slide timing' : service.source === 'sample' ? 'Sample timing' : 'Planning Center Live';
  let detail = pcoStale && !service.localControl ? 'Using the last known Planning Center start.' : sync;
  if (timing.remaining === null) return { source: 'Item length unavailable', detail: 'Planning Center did not provide a usable planned duration for this item.', finishVariance, endOnTime };
  if (timing.actualVideo) return {
    source: player.name, detail: view.playback.playing ? 'Linked clip playing.' : 'Linked clip paused or cued.', finishVariance, endOnTime,
  };
  if (timing.video) {
    if (override.source === 'estimate') detail = 'This item is set to estimate only.';
    else if (!override.mediaId) detail = 'No video clip is linked.';
    else if (!player.configured) detail = `Set up ${player.name} in Connections.`;
    else if (!pcoStale || service.localControl) detail = player.reason || 'Waiting for fresh linked playback timing.';
    return { source: 'Running-order estimate', detail, finishVariance, endOnTime };
  }
  return { source, detail, finishVariance, endOnTime };
}
