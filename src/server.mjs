import http from 'node:http';
import https from 'node:https';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { Store } from './store.mjs';
import { Sessions, pairingCode, hashPassword, verifyPassword } from './auth.mjs';
import { activeStageMessage, displayState, overrideKey, pcoFresh, sampleService, serviceOnStage, stageMessageItem, updateProtection, STAGE_MESSAGE_LIMIT, STAGE_MESSAGE_MODES } from './model.mjs';
import { PlanningCenter, connectionInfo, CALLBACK_PATH } from './pco.mjs';
import { physicalOutputs } from './hardware.mjs';
import { LiveSync } from './pco-live.mjs';
import { createPanelUpdater, createUpdateCheck, createUpdateMonitor } from './updates.mjs';
import { ProPresenter, proPresenterAddress } from './propresenter.mjs';
import { GrassValleyT2, t2Settings } from './grass-valley-t2.mjs';
import { SlideCues } from './slide-cues.mjs';
import { timerDiagnostics } from './timer-diagnostics.mjs';
import { manualTakeover } from './manual-takeover.mjs';
import { connectionNames, createToolsLog } from './tools.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const appVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const text = (value, maximum = 120) => typeof value === 'string' && value.trim().length <= maximum ? value.trim() : fail(400, 'Invalid text value.');
const choice = (value, choices) => choices.includes(value) ? value : fail(400, 'Invalid setting.');
const loopback = request => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
const localHost = request => /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host || '');

export function createDisplayHandler(handler) {
  const paths = new Set(['/display', '/display.css', '/display.mjs', '/stage.mjs', '/lib/model.mjs', '/fonts/AtkinsonHyperlegibleNext.ttf', '/api/display', '/api/pairing', '/api/events', '/api/health']);
  return (request, response) => {
    let path;
    try { path = new URL(request.url, 'http://localhost').pathname; }
    catch { response.writeHead(400); response.end(); return; }
    if (request.method !== 'GET' || !paths.has(path)) { response.writeHead(404); response.end(); return; }
    return handler(request, response);
  };
}

export function createApp({ directory = process.env.FOLDBACK_DATA_DIR || join(root, 'data'), secure = false, pcoFetch, pcoNow, pcoAutomatic = true, updateFetch, proPresenterFetch, t2Connect, updateRuntimeDir } = {}) {
  const store = new Store(directory);
  const toolsLog = createToolsLog(directory);
  toolsLog.record('Server', `Foldback v${appVersion} started.`);
  const checks = new Map();
  const checking = new Map();
  const sessions = new Sessions();
  const manual = manualTakeover(store, pcoNow);
  const requirePcoSelectionChange = () => {
    if (store.state.manualTakeover) fail(409, 'Return to PCO Live or stop local control before changing the Planning Center connection or gathering.');
  };
  const pco = new PlanningCenter(store, { fetchImpl: pcoFetch, now: pcoNow });
  const appliance = process.env.FOLDBACK_APPLIANCE === '1';
  const panelUpdater = createPanelUpdater(directory, updateRuntimeDir ?? (appliance ? '/run/foldback-web-update' : null));
  const code = pairingCode();
  const clients = new Map();
  const updateEvent = result => `event: update-availability\ndata: ${JSON.stringify(result)}\n\n`;
  const updates = createUpdateMonitor(createUpdateCheck(appVersion, updateFetch), {
    directory, installedVersion: appVersion,
    onScheduledError: () => toolsLog.record('Updates', 'The scheduled GitHub update check failed. Check the internet connection or try again from Updates.', 'warning'),
    onChange(result) {
      const message = result.update ? `${result.update.tag} is available to install.`
        : result.blockingRelease ? 'An update is waiting for a prerequisite package.' : 'Foldback is up to date.';
      toolsLog.observe('update-check', 'Updates', message, result.blockingRelease ? 'warning' : 'info');
      const event = updateEvent(result);
      for (const [response, client] of clients) {
        if (client.producer && sessions.valid(client.request) && response.writableLength <= 256000) response.write(event);
      }
    },
  });
  let displayCount = 0;
  const attempts = new Map();
  let hashing = false;
  let expiryTimer;
  const status = () => ({ configured: Boolean(store.state.auth), serverTime: Date.now() });
  const display = () => displayState({ ...store.state, playback: grassValleyT2.playback() ?? propresenter.playback() });
  const diagnostics = view => ({ ...timerDiagnostics(view, {
    t2: { name: 'Grass Valley T2', configured: grassValleyT2.settings(), reason: grassValleyT2.diagnostic() },
    propresenter: { name: 'ProPresenter', configured: propresenter.address(), reason: propresenter.diagnostic() },
  }), slideAdvance: slides.info() });
  const diagnosticEvent = view => `event: diagnostics\ndata: ${JSON.stringify(diagnostics(view))}\n\n`;
  const adminState = (view = display()) => ({
    settings: store.state.settings, service: serviceOnStage(store.state), overrides: store.state.overrides,
    manualRevision: store.state.manualTakeover?.revision ?? null,
    slideLinks: Object.fromEntries((view.service?.items ?? []).flatMap(item => {
      const link = store.state.slideLinks?.[overrideKey(view.service.id, item.id)];
      return link ? [[item.id, { name: link.name, index: link.index, label: link.label,
        connected: propresenter.address() === link.address }]] : [];
    })),
    view, timerDiagnostics: diagnostics(view),
    displayCount,
    pco: connectionInfo(store.state),
    pcoLive: live.info(),
    system: { version: appVersion, appliance, outputs: physicalOutputs(), webUpdate: panelUpdater.status(), updateAvailability: updates.status() },
    propresenter: store.state.propresenter ?? null,
    grassValleyT2: grassValleyT2.settings(),
    integrations: { pco: 'Planning Center Live synchronization with opt-in slide advance', propresenter: 'Read-only presentation-layer video timing', grassValleyT2: 'Read-only AMP clip timing' },
  });
  const displayEvent = () => `event: displays\ndata: ${displayCount}\n\n`;
  const publishDisplays = () => {
    for (const [response, client] of clients) {
      if (client.producer && sessions.valid(client.request) && response.writableLength <= 256000) {
        response.write(displayEvent());
      }
    }
  };
  const publish = () => {
    if (store.state.stageMessage && !activeStageMessage(store.state)) store.state.stageMessage = null;
    observeTools();
    const view = display();
    const event = `event: state\ndata: ${JSON.stringify(view)}\n\n`;
    let details;
    for (const [response, client] of clients) {
      if (response.writableLength > 256000) response.destroy();
      else {
        response.write(event);
        if (client.producer && sessions.valid(client.request)) response.write(details ??= diagnosticEvent(view));
      }
    }
  };
  const scheduleMessageExpiry = () => {
    clearTimeout(expiryTimer);
    const expiresAt = store.state.stageMessage?.expiresAt;
    if (expiresAt == null) return;
    expiryTimer = setTimeout(() => { publish(); scheduleMessageExpiry(); }, Math.max(0, expiresAt - Date.now()));
    expiryTimer.unref();
  };
  scheduleMessageExpiry();
  const heartbeat = setInterval(() => { observeUpdateJob(); publish(); }, 10000);
  heartbeat.unref();
  const propresenter = new ProPresenter(store, { publish, fetchImpl: proPresenterFetch });
  const grassValleyT2 = new GrassValleyT2(store, { publish, connect: t2Connect });
  const live = new LiveSync(store, pco, { publish, ...(pcoNow ? { now: pcoNow } : {}), automatic: pcoAutomatic });
  const slides = new SlideCues(store, propresenter, live, { publish, now: pcoNow });
  const configured = {
    pco: () => Boolean(store.state.pco),
    propresenter: () => Boolean(propresenter.address()),
    'grass-valley-t2': () => Boolean(grassValleyT2.settings()),
  };
  const connectionTests = {
    pco: () => pco.read(async get => {
      const result = await get('/services/v2/service_types?per_page=1');
      if (!Array.isArray(result.data)) fail(502, 'Planning Center returned an unexpected response.');
    }),
    propresenter: () => propresenter.test(),
    'grass-valley-t2': () => grassValleyT2.test(),
  };
  function resetCheck(source) {
    checks.delete(source);
    checking.delete(source);
  }
  async function checkConnection(source, operation = connectionTests[source]) {
    if (!configured[source]()) fail(400, `Configure ${connectionNames[source]} in Connections first.`);
    if (checking.has(source)) fail(409, 'A connection check is already in progress.');
    const attempt = {};
    checking.set(source, attempt);
    const save = ok => {
      checks.set(source, { ok, checkedAt: new Date().toISOString() });
      toolsLog.record(connectionNames[source], ok ? 'Connection test passed.' : 'Connection test failed. Check the settings in Connections.', ok ? 'info' : 'warning');
    };
    try {
      await operation();
      if (checking.get(source) !== attempt) fail(409, 'The connection changed. Run the check again.');
      save(true);
    } catch (error) {
      if (checking.get(source) === attempt && ![409, 429].includes(error.status)) save(false);
      throw error;
    } finally {
      if (checking.get(source) === attempt) checking.delete(source);
    }
  }
  function observeTools() {
    const { service, pcoSelection } = store.state;
    const fresh = pcoFresh(service, (pcoNow ?? Date.now)());
    toolsLog.observe('pco-sync', 'Planning Center', pcoSelection
      ? fresh ? 'Selected gathering is syncing.' : 'The selected gathering has stale sync data. Foldback will retry.' : null,
    fresh ? 'info' : 'warning');
    const { armed, message } = slides.info();
    toolsLog.observe('slide-control', 'Slide control', message || null,
      armed || message === 'Slide advancement is off.' ? 'info' : 'warning');
    for (const [source, player] of [['propresenter', propresenter], ['grass-valley-t2', grassValleyT2]]) {
      const playback = player.playback();
      const missed = !playback && player.diagnostic();
      toolsLog.observe(source + '-timing', connectionNames[source], playback ? 'Reading linked clip timing.'
        : missed ? 'Linked clip timing is unavailable. See Timer diagnostics for the current item.' : null, missed ? 'warning' : 'info');
    }
  }
  function observeUpdateJob() {
    const job = panelUpdater.status().job;
    const phase = { queued: 'queued', installing: 'installing', installed: 'installed', blocked: 'blocked by an active gathering', failed: 'failed' };
    if (job && Object.hasOwn(phase, job.state)) {
      toolsLog.observe('update-job', 'Updates', `${job.tag} update ${phase[job.state]}.`,
        ['failed', 'blocked'].includes(job.state) ? 'warning' : 'info');
    }
  }
  function toolsStatus() {
    observeTools();
    observeUpdateJob();
    const { service, pcoSelection } = store.state;
    const players = { propresenter, 'grass-valley-t2': grassValleyT2 };
    const connections = Object.entries(connectionNames).map(([id, name]) => {
      const check = checks.get(id);
      const base = { id, name, configured: configured[id](), checkedAt: check?.checkedAt ?? null };
      if (!base.configured) return { ...base, status: 'Not configured', detail: 'Set up this connection in Connections.' };
      if (id === 'pco' && pcoSelection) {
        const fresh = pcoFresh(service, (pcoNow ?? Date.now)());
        return { ...base, status: fresh ? 'Syncing' : 'Sync delayed', checkedAt: service?.lastSuccessAt ?? base.checkedAt,
          detail: fresh ? 'Foldback is receiving data for the selected gathering.' : service?.syncMessage || 'Waiting for fresh data for the selected gathering.' };
      }
      if (players[id]?.playback()) return { ...base, status: 'Reading playback', detail: 'Foldback is reading live clip timing.' };
      if (players[id]?.diagnostic()) return { ...base, status: 'Playback timing unavailable', detail: players[id].diagnostic() };
      return { ...base, status: check ? check.ok ? 'Last check passed' : 'Last check failed' : 'Ready to check',
        detail: check ? '' : 'Run a connection check to verify reachability.' };
    });
    return { connections, logs: toolsLog.entries() };
  }
  const json = (response, data, statusCode = 200, headers = {}) => {
    response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    response.end(JSON.stringify(data));
  };
  const cookie = (token, age = 43200) => `foldback_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secure ? '; Secure' : ''}`;
  const oauthCookie = (state, age = 600) => `foldback_pco_oauth=${state}; HttpOnly; SameSite=Lax; Path=${CALLBACK_PATH}; Max-Age=${age}${secure ? '; Secure' : ''}`;
  const originOf = request => {
    try {
      const origin = new URL(`${secure ? 'https' : 'http'}://${request.headers.host}`);
      if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) fail(400, 'Invalid server address.');
      return origin.origin;
    } catch { fail(400, 'Invalid server address.'); }
  };
  const requirePrivateTransport = request => {
    if (!secure && !(loopback(request) && localHost(request))) fail(403, 'Use HTTPS or open the control panel on the server itself to set up Planning Center.');
  };
  const readBody = async request => {
    if (!request.headers['content-type']?.startsWith('application/json')) fail(415, 'Send JSON.');
    let body = '';
    for await (const chunk of request) { body += chunk; if (Buffer.byteLength(body) > 32768) fail(413, 'Request too large.'); }
    try { const value = JSON.parse(body); if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Invalid request.'); return value; }
    catch { fail(400, 'Invalid JSON.'); }
  };
  const limitAuth = request => {
    const now = Date.now();
    for (const [ip, entry] of attempts) if (entry.until < now) attempts.delete(ip);
    const ip = request.socket.remoteAddress;
    const entry = attempts.get(ip) ?? { count: 0, until: now + 15 * 60000 };
    if (entry.count >= 8 || attempts.size > 1000) fail(429, 'Too many attempts. Try again in 15 minutes.');
    entry.count++;
    attempts.set(ip, entry);
  };
  const files = new Map([
    ['/', ['public/index.html', 'text/html']], ['/admin', ['public/index.html', 'text/html']],
    ['/display', ['public/display.html', 'text/html']],
    ...['app.mjs', 'pco.mjs', 'propresenter.mjs', 'service-picker.mjs', 'slide-linking.mjs', 'rehearsal.mjs', 'stage.mjs', 'display.mjs', 'tools.mjs', 'styles.css', 'display.css'].map(name => [`/${name}`, [`public/${name}`, name.endsWith('.css') ? 'text/css' : 'text/javascript']]),
    ['/lib/model.mjs', ['src/model.mjs', 'text/javascript']],
    ['/fonts/AtkinsonHyperlegibleNext.ttf', ['public/fonts/AtkinsonHyperlegibleNext.ttf', 'font/ttf']],
  ]);

  const handler = async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'; object-src 'none'");
    try {
      const url = new URL(request.url, 'http://localhost');
      const path = url.pathname;
      if (request.method === 'GET') {
        if (path === '/api/health') return json(response, { ok: true, version: appVersion });
        if (path === '/ca.crt' && process.env.FOLDBACK_CA_CERT) {
          response.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="foldback-campus-ca.crt"' });
          return response.end(readFileSync(process.env.FOLDBACK_CA_CERT));
        }
        if (path === CALLBACK_PATH) {
          requirePrivateTransport(request);
          const binding = /(?:^|;\s*)foldback_pco_oauth=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
          try {
            await live.manual(async () => {
              requirePcoSelectionChange();
              slides.disarm('Disarmed because the Planning Center connection changed.');
              await pco.callback(url.searchParams, binding, token => sessions.validToken(token), originOf(request));
              resetCheck('pco');
              // A completed sign-in is distinct from proof that Services is accessible.
              await checkConnection('pco', () => pco.verify());
            });
            publish();
            response.writeHead(303, { Location: '/admin#connections', 'Set-Cookie': oauthCookie('', 0) });
            return response.end();
          } catch (error) {
            response.writeHead(error.status || 502, { 'Content-Type': 'text/plain; charset=utf-8', 'Set-Cookie': oauthCookie('', 0) });
            return response.end(`${error.status ? error.message : 'Planning Center sign-in failed.'}\n\nReturn to /admin#connections to try again.`);
          }
        }
        if (path === '/api/auth/status') return json(response, { ...status(), loggedIn: sessions.valid(request) });
        if (path === '/api/display') return json(response, display());
        if (path === '/api/pairing') {
          if (!loopback(request) || !localHost(request)) fail(403, 'Read the pairing code on the server screen.');
          return json(response, { code: store.state.auth ? null : code });
        }
        if (path === '/api/events' || path === '/api/producer/events') {
          const producer = path === '/api/producer/events';
          if (producer && !sessions.valid(request)) fail(401, 'Please log in.');
          const displayClient = !producer && url.searchParams.has('display');
          if (clients.size >= 100) fail(503, 'Too many displays connected.');
          response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
          clients.set(response, { producer, request });
          if (displayClient) displayCount++;
          response.on('close', () => {
            clients.delete(response);
            if (displayClient) {
              displayCount--;
              publishDisplays();
            }
          });
          response.write(`retry: 2000\nevent: state\ndata: ${JSON.stringify(display())}\n\n`);
          if (producer) response.write(displayEvent() + diagnosticEvent(display()) + updateEvent(updates.status()));
          if (displayClient) publishDisplays();
          return;
        }
        if (path === '/api/admin') {
          if (!sessions.valid(request)) fail(401, 'Please log in.');
          return json(response, adminState());
        }
        if (path === '/api/updates/status') {
          if (!sessions.valid(request)) fail(401, 'Please log in.');
          observeUpdateJob();
          return json(response, panelUpdater.status());
        }
        if (path === '/api/tools') {
          if (!sessions.valid(request)) fail(401, 'Please log in.');
          return json(response, toolsStatus());
        }
        const file = files.get(path);
        if (!file) fail(404, 'Not found.');
        const content = readFileSync(join(root, file[0]));
        response.writeHead(200, { 'Content-Type': `${file[1]}${file[1].startsWith('text/') ? '; charset=utf-8' : ''}` });
        return response.end(content);
      }
      if (request.method !== 'POST') fail(405, 'Method not allowed.');
      // JSON alone is insufficient: also reject foreign browser origins and cross-site requests.
      if (request.headers['sec-fetch-site'] === 'cross-site') fail(403, 'Cross-site request rejected.');
      if (request.headers.origin) {
        const expected = `${secure ? 'https' : 'http'}://${request.headers.host}`;
        if (request.headers.origin !== expected) fail(403, 'Cross-site request rejected.');
      }
      if (path === '/api/auth/setup' || path === '/api/auth/login') {
        limitAuth(request);
        if (hashing) fail(429, 'Another login is in progress. Try again shortly.');
        hashing = true;
        try {
          const body = await readBody(request);
          if (path.endsWith('/setup')) {
            if (store.state.auth) fail(409, 'This server is already set up.');
            if (body.code !== code) fail(403, 'Pairing code does not match.');
            const auth = await hashPassword(body.password);
            store.update(state => { state.auth = auth; });
          } else if (!(await verifyPassword(body.password, store.state.auth))) fail(401, 'Password does not match.');
          attempts.delete(request.socket.remoteAddress);
          publish();
          return json(response, { ok: true }, 200, { 'Set-Cookie': cookie(sessions.create()) });
        } finally { hashing = false; }
      }
      if (!sessions.valid(request)) fail(401, 'Please log in.');
      const body = await readBody(request);
      if (path === '/api/tools/check') {
        const source = choice(body.source, Object.keys(connectionNames));
        if (source === 'pco') requirePrivateTransport(request);
        await checkConnection(source);
        if (!sessions.valid(request)) fail(401, 'Please log in.');
        return json(response, toolsStatus());
      }
      if (path === '/api/updates/check' || path === '/api/updates/install') {
        let releases;
        try { releases = await updates.check(); }
        catch {
          toolsLog.record('Updates', 'Could not check GitHub. Verify the server’s internet connection.', 'warning');
          fail(502, 'Could not check GitHub for updates. Check the server’s internet connection and try again.');
        }
        if (path.endsWith('/check')) return json(response, { ...releases, ...panelUpdater.status() });
        if (!sessions.valid(request)) fail(401, 'Please log in.');
        if (!releases.update || body.tag !== releases.update.tag) fail(409, 'Check for updates again and select the available release.');
        const protection = updateProtection(serviceOnStage(store.state));
        if (protection && body.maintenanceFor !== protection.gathering) {
          fail(409, `${protection.message} Use the maintenance override to install now.`);
        }
        const job = panelUpdater.enqueue(releases.update.tag, protection?.gathering);
        observeUpdateJob();
        return json(response, { job }, 202);
      }
      if (path.startsWith('/api/pco/')) {
        if (path !== '/api/pco/defer') requirePrivateTransport(request);
        return await live.manual(async () => {
          if (pco.busy) fail(409, 'Another Planning Center request is in progress. Try again shortly.');
          const kind = path.slice('/api/pco/'.length);
          if (['select', 'stop', 'save', 'test', 'disconnect', 'authorize'].includes(kind)) {
            requirePcoSelectionChange();
            slides.disarm('Disarmed while the Planning Center connection or gathering was being checked or changed.');
          }
          if (['service-types', 'plans', 'times'].includes(kind)) return json(response, await live.browse(kind, body));
          if (path === '/api/pco/select') await live.select(body);
          else if (path === '/api/pco/stop') live.stop();
          else if (path === '/api/pco/save') { pco.save(body, originOf(request)); resetCheck('pco'); }
          else if (path === '/api/pco/test') await checkConnection('pco', () => pco.verify());
          else if (path === '/api/pco/disconnect') { pco.disconnect(); resetCheck('pco'); }
          else if (path === '/api/pco/defer') store.update(state => { state.pcoDeferred = true; });
          else if (path === '/api/pco/authorize') {
            const started = pco.start(sessions.token(request), originOf(request));
            return json(response, { authorizeUrl: started.url }, 200, { 'Set-Cookie': oauthCookie(started.state) });
          } else fail(404, 'Not found.');
          publish();
          return json(response, adminState());
        });
      }
      if (path === '/api/auth/logout') {
        sessions.remove(request);
        return json(response, { ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
      }
      if (path === '/api/auth/password') {
        limitAuth(request);
        if (hashing) fail(429, 'Another login is in progress.');
        hashing = true;
        try {
          if (!(await verifyPassword(body.currentPassword, store.state.auth))) fail(401, 'Current password does not match.');
          const auth = await hashPassword(body.password);
          store.update(state => { state.auth = auth; });
          sessions.records.clear();
          return json(response, { ok: true }, 200, { 'Set-Cookie': cookie(sessions.create()) });
        } finally { hashing = false; }
      }
      if (path === '/api/slide-advance/arm') {
        await slides.arm(body, () => sessions.valid(request));
      } else if (path === '/api/slide-advance/disarm') {
        slides.disarm();
      } else if (path === '/api/manual/start') {
        manual.start(body);
        toolsLog.record('Local control', Object.hasOwn(body, 'advanceFrom') ? 'Took local control and advanced one item.' : 'Took local control.');
        slides.disarm('Disarmed because local control took over.');
      } else if (path === '/api/manual/move') {
        choice(body.direction, ['previous', 'next']);
        manual.move(body);
        toolsLog.record('Local control', body.direction === 'next' ? 'Advanced the local running order.' : 'Moved to the previous local item.');
      } else if (path === '/api/manual/preview') {
        return json(response, manual.preview(body));
      } else if (path === '/api/manual/resume') {
        manual.resume(body);
        toolsLog.record('Local control', 'Returned to PCO Live.');
      } else if (path === '/api/manual/stop') {
        await live.manual(() => {
          if (!sessions.valid(request)) fail(401, 'Please log in.');
          manual.requireRevision(body.revision);
          live.stop();
        });
      } else if (path === '/api/stage-message/show') {
        const message = text(body.text, STAGE_MESSAGE_LIMIT);
        if (!message) fail(400, 'Enter a stage message.');
        const mode = choice(body.mode, Object.keys(STAGE_MESSAGE_MODES));
        const expiresAt = mode === 'manual' || mode === 'next' ? null : Date.now() + Number(mode) * 60000;
        store.update(state => {
          state.stageMessage = { text: message, mode, expiresAt, item: stageMessageItem(serviceOnStage(state)) };
        });
        scheduleMessageExpiry();
      } else if (path === '/api/stage-message/clear') {
        if (store.state.stageMessage) store.update(state => { state.stageMessage = null; });
        scheduleMessageExpiry();
      } else if (path === '/api/settings') {
        const peopleBefore = JSON.stringify([store.state.settings.personMode, store.state.settings.personNote]);
        store.update(state => {
          state.settings.campus = text(body.campus, 60) || fail(400, 'Enter a campus name.');
          state.settings.output = choice(body.output, ['direct', 'propresenter']);
          const connector = body.connector ?? state.settings.connector ?? 'auto';
          if (connector !== 'auto' && connector !== state.settings.connector && !physicalOutputs().some(output => output.name === connector)) fail(400, 'Choose a detected display output.');
          state.settings.connector = connector;
          state.settings.personMode = choice(body.personMode, ['note', 'scheduled', 'scheduled-fallback']);
          state.settings.personNote = text(body.personNote, 80);
          state.settings.networkPreference = choice(body.networkPreference, ['ethernet', 'wifi']);
        });
        if (peopleBefore !== JSON.stringify([store.state.settings.personMode, store.state.settings.personNote])) live.invalidate();
      } else if (path === '/api/demo/load') {
        if (store.state.service && store.state.service.source !== 'sample') fail(409, 'A real service is selected.');
        store.update(state => { state.service = sampleService(); state.playback = null; });
      } else if (path === '/api/demo/advance') {
        if (store.state.service?.source !== 'sample') fail(409, 'Load the sample service first.');
        const item = store.state.service.items.find(item => item.id === body.itemId);
        if (!item) fail(400, 'Unknown item.');
        store.update(state => {
          state.service.currentItemId = item.id;
          state.service.liveStart = new Date().toISOString();
          state.playback = null;
        });
      } else if (path === '/api/demo/duration') {
        if (store.state.service?.source !== 'sample') fail(409, 'Sample service only.');
        if (!Number.isInteger(body.duration) || body.duration < 0 || body.duration > 86400) fail(400, 'Enter a duration from 0 to 1,440 minutes.');
        store.update(state => {
          const item = state.service.items.find(item => item.id === body.itemId);
          if (!item) fail(400, 'Unknown item.');
          item.duration = body.duration;
        });
      } else if (path === '/api/propresenter/settings') {
        const host = text(body.host, 15);
        if (host && !proPresenterAddress(host, body.port)) fail(400, 'Enter a private IPv4 address and a port from 1 to 65535.');
        store.update(state => { state.propresenter = host ? { host, port: body.port } : null; });
        resetCheck('propresenter');
        slides.disarm('Disarmed because the ProPresenter connection changed.');
      } else if (path === '/api/propresenter/test') {
        await checkConnection('propresenter');
        return json(response, { ok: true });
      } else if (path === '/api/propresenter/test-playback') {
        const address = propresenter.address();
        const selectedLink = () => {
          const service = serviceOnStage(store.state);
          if (service?.id !== body.serviceId || service?.timeId !== body.timeId ||
              !service?.items.some(item => item.id === body.itemId)) return null;
          const link = store.state.overrides[overrideKey(service.id, body.itemId)];
          return link?.video && link.source === 'auto' ? link : null;
        };
        const link = selectedLink();
        if (!link) fail(409, 'Choose a running-order item with a linked ProPresenter video.');
        const playback = await propresenter.testPlayback(address, link);
        if (!sessions.valid(request)) fail(401, 'Please log in.');
        if (address !== propresenter.address() || selectedLink()?.mediaId !== link.mediaId) {
          fail(409, 'The ProPresenter connection or video link changed. Test timing again.');
        }
        return json(response, playback);
      } else if (['/api/propresenter/playlists', '/api/propresenter/clips', '/api/propresenter/libraries',
        '/api/propresenter/library-playlists'].includes(path)) {
        const address = propresenter.address();
        let result;
        if (path.endsWith('/playlists')) result = await propresenter.playlists(address);
        else if (path.endsWith('/libraries')) result = {
          choices: (await propresenter.presentationLibraries(address)).map(({ id, name }) => ({ id, name })),
        };
        else if (path.endsWith('/library-playlists')) result = await propresenter.libraryPlaylists(address, body.libraryId);
        else result = { choices: await propresenter.clips(address, body.playlistId, body.library) };
        if (address !== propresenter.address()) fail(409, 'The connection changed. Open the video picker again.');
        return json(response, result);
      } else if (path === '/api/grass-valley-t2/settings') {
        const host = text(body.host, 15);
        const config = host ? t2Settings(host, body.channel, body.frameRate) : null;
        if (host && !config) fail(400, 'Enter a private IPv4 address, an AMP player channel, and a frame rate.');
        store.update(state => { state.grassValleyT2 = config; });
        resetCheck('grass-valley-t2');
      } else if (path === '/api/grass-valley-t2/test') {
        await checkConnection('grass-valley-t2');
        return json(response, { ok: true });
      } else if (['/api/propresenter/slides', '/api/propresenter/slide-playlists', '/api/propresenter/slide-presentations'].includes(path)) {
        const address = propresenter.address();
        let result;
        if (path.endsWith('/slide-playlists')) result = await propresenter.playlists(address, 'presentation');
        else if (path.endsWith('/slide-presentations')) result = await propresenter.playlistPresentations(address, body.playlistId);
        else {
          const { choices, ...presentation } = await propresenter.presentationSlides(address, body.presentationId);
          result = { ...presentation, choices: choices.map(({ text, ...choice }) => choice) };
        }
        if (!sessions.valid(request)) fail(401, 'Please log in.');
        if (address !== propresenter.address()) fail(409, 'The ProPresenter connection changed. Refresh slides.');
        return json(response, result);
      } else if (path === '/api/propresenter/slide/link' || path === '/api/propresenter/slide/unlink') {
        const selected = () => {
          const service = serviceOnStage(store.state);
          return service && service.id === body.serviceId && service.timeId === body.timeId &&
            service.items.some(item => item.id === body.itemId) ? service : null;
        };
        const service = selected();
        if (!service) fail(409, 'The selection changed. Choose a running-order item again.');
        const key = overrideKey(service.id, body.itemId);
        if (path.endsWith('/unlink')) {
          store.update(state => { delete state.slideLinks?.[key]; });
        } else {
          const address = propresenter.address();
          if (!address) fail(400, 'Save the ProPresenter connection first.');
          const previous = JSON.stringify(store.state.slideLinks?.[key]);
          let slide;
          try {
            slide = Object.hasOwn(body, 'slide')
              ? await propresenter.selectedSlide(address, body.slide) : await propresenter.activeSlide(address);
          } catch (error) {
            if (error.status) throw error;
            fail(502, 'Could not read the ProPresenter slide. Check the connection.');
          }
          if (!sessions.valid(request)) fail(401, 'Please log in.');
          if (!slide) fail(409, 'Put the intended slide on the presentation layer, then try again.');
          const current = selected();
          if (address !== propresenter.address() || !current || previous !== JSON.stringify(store.state.slideLinks?.[key])) {
            fail(409, 'The connection, selection, or slide link changed. Try linking again.');
          }
          if (current.items.some(item => {
            if (item.id === body.itemId) return false;
            const linked = store.state.slideLinks?.[overrideKey(service.id, item.id)];
            return linked?.address === address && linked.presentationId === slide.presentationId && linked.slideId === slide.slideId;
          })) fail(409, 'This slide is already linked to another item in the running order.');
          store.update(state => {
            state.slideLinks ??= {};
            state.slideLinks[key] = { ...slide, address };
          });
        }
        slides.disarm('Disarmed because a slide link changed.');
      } else if (path === '/api/propresenter/link' || path === '/api/grass-valley-t2/link') {
        const fromT2 = path === '/api/grass-valley-t2/link';
        const source = fromT2 ? 't2' : 'auto';
        const address = () => fromT2 ? grassValleyT2.settings() : propresenter.address();
        const connection = address();
        const current = () => {
          const { overrides } = store.state;
          const service = serviceOnStage(store.state);
          if (service?.id !== body.serviceId || service?.timeId !== body.timeId ||
              !service?.items.some(item => item.id === body.itemId)) return null;
          return overrides[overrideKey(service.id, body.itemId)];
        };
        const canLink = () => {
          const override = current();
          return override?.video && override.source === source;
        };
        if (!canLink()) fail(409, 'Flag this item as video and select its playback source first.');
        const clip = fromT2 ? await grassValleyT2.capture(connection)
          : body.playlistId
            ? (await propresenter.clips(connection, body.playlistId, body.library)).find(clip => clip.mediaId === body.mediaId)
            : await propresenter.capture(connection);
        if (!clip) fail(409, 'This clip is no longer in the selected playlist. Open the video picker again.');
        if (!sessions.valid(request)) fail(401, 'Please log in.');
        if (JSON.stringify(connection) !== JSON.stringify(address()) || !canLink()) fail(409, 'The connection or video item changed. Try linking again.');
        store.update(state => {
          Object.assign(state.overrides[overrideKey(body.serviceId, body.itemId)], {
            mediaId: clip.mediaId, mediaName: clip.name,
          });
        });
        publish();
        return json(response, { ...adminState(), linkedVideoName: clip.name });
      } else if (path === '/api/overrides') {
        const service = serviceOnStage(store.state);
        if (!service || !service.items.some(item => item.id === body.itemId)) fail(400, 'Unknown item.');
        if (typeof body.video !== 'boolean') fail(400, 'Invalid video flag.');
        const source = choice(body.source, ['auto', 'estimate', 't2']);
        store.update(state => {
          const key = overrideKey(service.id, body.itemId);
          const previous = state.overrides[key];
          const samePlayer = (previous?.source === 't2') === (source === 't2');
          const mediaId = Object.hasOwn(body, 'mediaId')
            ? (source === 't2' ? '' : text(body.mediaId ?? '', 200))
            : (samePlayer ? previous?.mediaId ?? '' : '');
          state.overrides[key] = { video: body.video, source, mediaId };
          if (previous?.mediaName && previous.mediaId === mediaId) state.overrides[key].mediaName = previous.mediaName;
        });
      } else fail(404, 'Not found.');
      publish();
      return json(response, adminState());
    } catch (error) {
      if (response.headersSent) return response.destroy();
      if (!error.status) {
        console.error('Request failed:', error.message);
        toolsLog.record('Server', 'A control panel request encountered an internal error.', 'error');
      }
      json(response, { error: error.status ? error.message : 'Server error. Check the server log.' }, error.status || 500);
    }
  };
  return { handler, store, code, live, propresenter, grassValleyT2, slides, close: () => { updates.close(); slides.close(); live.close(); pco.close(); propresenter.close(); grassValleyT2.close(); clearTimeout(expiryTimer); clearInterval(heartbeat); for (const client of clients.keys()) client.end(); } };
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const tlsKey = process.env.FOLDBACK_TLS_KEY;
  const tlsCert = process.env.FOLDBACK_TLS_CERT;
  if (Boolean(tlsKey) !== Boolean(tlsCert)) throw new Error('Set both FOLDBACK_TLS_KEY and FOLDBACK_TLS_CERT.');
  if (process.env.FOLDBACK_DISPLAY_PORT && !tlsKey) throw new Error('The local display listener requires a separate HTTPS admin listener.');
  const app = createApp({ secure: Boolean(tlsKey) });
  const server = tlsKey ? https.createServer({ key: readFileSync(tlsKey), cert: readFileSync(tlsCert) }, app.handler) : http.createServer(app.handler);
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  const port = Number(process.env.PORT || 3210);
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Foldback Server: ${tlsKey ? 'https' : 'http'}://localhost:${server.address().port}/admin`);
    if (!app.store.state.auth) console.log(`First setup pairing code: ${app.code}`);
  });
  let displayServer;
  if (process.env.FOLDBACK_DISPLAY_PORT) {
    displayServer = http.createServer(createDisplayHandler(app.handler));
    displayServer.listen(Number(process.env.FOLDBACK_DISPLAY_PORT), '127.0.0.1');
  }
  const stop = () => { app.close(); server.close(); displayServer?.close(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
