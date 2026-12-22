import { SlideCues } from '../src/slide-cues.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createConnection, createServer } from 'node:net';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, createDisplayHandler } from '../src/server.mjs';
import { Store } from '../src/store.mjs';
import { createUpdateMonitor } from '../src/updates.mjs';
import { createToolsLog } from '../src/tools.mjs';
import { activeStageMessage, clocks, preServiceCountdown, slideCueKey } from '../src/model.mjs';
import { PcoFixture, SELECTION } from './fixtures/pco.mjs';

async function setup(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'foldback-test-'));
  const app = createApp({ directory, ...options });
  const server = http.createServer(app.handler);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { app.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); rmSync(directory, { recursive: true, force: true }); });
  const send = async (path, body, cookie = '', headers = {}) => {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json(), cookie: response.headers.get('set-cookie'), headers: response.headers };
  };
  const auth = async () => {
    const result = await send('/api/auth/setup', { code: app.code, password: 'sample test password 123' });
    assert.equal(result.status, 200); return result.cookie.split(';')[0];
  };
  return { app, directory, send, auth, url };
}

test('first setup, password protection, CSRF rejection, logout and login', async t => {
  const { send, auth, url } = await setup(t);
  assert.equal((await send('/api/admin')).status, 401);
  assert.equal((await send('/api/demo/load', {})).status, 401);
  // Fetch normalizes Host. Exercise the actual HTTP header with the native client.
  const foreignPairing = await new Promise((resolve, reject) => {
    http.get(url + '/api/pairing', { headers: { Host: 'foreign.example' } }, response => {
      response.resume(); resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(foreignPairing, 403);
  assert.equal((await send('/api/auth/setup', { code: 'wrong', password: 'password long enough' })).status, 403);
  const cookie = await auth();
  assert.equal((await send('/api/admin', undefined, cookie)).status, 200);
  assert.equal((await send('/api/demo/load', {}, cookie, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await send('/api/demo/load', {}, cookie, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const display = await send('/api/display');
  assert.equal(display.status, 200); assert.equal(display.body.auth, undefined);
  assert.deepEqual((await send('/api/health')).body, { ok: true, version: JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version });
  assert.equal((await send('/api/auth/setup', { code: 'x', password: 'another password' })).status, 409);
  await send('/api/auth/logout', {}, cookie);
  assert.equal((await send('/api/admin', undefined, cookie)).status, 401);
  assert.equal((await send('/api/auth/login', { password: 'wrong' })).status, 401);
  const login = await send('/api/auth/login', { password: 'sample test password 123' });
  assert.equal(login.status, 200); assert.match(login.cookie, /HttpOnly/); assert.match(login.cookie, /SameSite=Strict/);
});

test('Tools reports connection checks and saves a private activity log', async t => {
  const fixture = new PcoFixture();
  let reachable = true;
  const { send, auth, directory } = await setup(t, {
    pcoAutomatic: false, pcoFetch: (url, options) => {
      assert.equal(options.method, 'GET');
      return fixture.fetch(url, options);
    },
    proPresenterFetch: async () => {
      if (!reachable) throw new Error('private-upstream-diagnostic');
      return Response.json({ api_version: 'v1' });
    },
  });
  assert.equal((await send('/api/tools')).status, 401);
  assert.equal((await send('/api/tools/check', { source: 'pco' })).status, 401);
  const cookie = await auth();
  const post = (path, body) => send('/api/' + path, body, cookie);
  assert.equal((await post('tools/check', { source: 'unknown' })).status, 400);
  await post('pco/save', { method: 'pat', clientId: 'test-id', clientSecret: 'fixture-private-secret', contactEmail: 'test@example.org' });
  await post('propresenter/settings', { host: '172.16.50.30', port: 50001 });
  const before = readFileSync(join(directory, 'state.json'), 'utf8');
  assert.equal((await post('tools/check', { source: 'pco' })).status, 200);
  assert.equal((await post('tools/check', { source: 'propresenter' })).status, 200);
  reachable = false;
  assert.equal((await post('tools/check', { source: 'propresenter' })).status, 502);
  assert.equal(readFileSync(join(directory, 'state.json'), 'utf8'), before);
  const snapshot = (await send('/api/tools', undefined, cookie)).body;
  assert.deepEqual(snapshot.connections.map(row => row.status), ['Last check passed', 'Last check failed', 'Not configured']);
  assert.equal(snapshot.logs[0].source, 'ProPresenter');
  assert.equal(snapshot.logs[0].level, 'warning');
  assert.ok(snapshot.logs.some(log => log.source === 'Server'));
  assert.doesNotMatch(JSON.stringify(snapshot), /fixture-private-secret|private-upstream-diagnostic/);
  assert.deepEqual(createToolsLog(directory).entries(), snapshot.logs);
  assert.equal(statSync(join(directory, 'tools-log.json')).mode & 0o777, 0o600);
  await post('propresenter/settings', { host: '', port: 50001 });
  assert.equal((await send('/api/tools', undefined, cookie)).body.connections[1].status, 'Not configured');
});

test('authenticated producers can check for published application updates and read their release notes', async t => {
  const installedVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;
  const [major, minor, patch] = installedVersion.split('.').map(Number);
  const available = `${major}.${minor}.${patch + 2}`;
  const notes = '## Changes\n\n- Improved video timing.';
  const release = (version, overrides = {}) => ({
    tag_name: `v${version}`, draft: false, prerelease: true,
    assets: ['update.json', `foldback-server-${version}-update.tar.gz`].map(name => ({ name, state: 'uploaded' })),
    ...overrides,
  });
  let calls = 0;
  const { send, auth, directory } = await setup(t, { updateFetch: async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.github.com/repos/CLAChurch/foldback-server/releases?per_page=30');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, undefined);
    return Response.json([
      release(`${major + 1}.0.0`, { draft: true }),
      release(`${major}.${minor + 1}.0`, { assets: [] }),
      release(installedVersion), release(available, { body: notes }), release(`${major}.${minor}.${patch + 1}`),
    ]);
  } });
  const path = '/api/updates/check';
  assert.equal((await send(path, {})).status, 401);
  const cookie = await auth();
  assert.equal((await send(path, {}, cookie, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal(calls, 0);
  const saved = readFileSync(join(directory, 'state.json'), 'utf8');
  const { status, body } = await send(path, {}, cookie);
  assert.equal(status, 200);
  assert.deepEqual(body, {
    available: false, job: null,
    installedVersion, update: {
      tag: `v${available}`, prerelease: true,
      url: `https://github.com/CLAChurch/foldback-server/releases/tag/v${available}`,
      command: `sudo foldback-update --repository CLAChurch/foldback-server --install v${available}`,
      notes,
    },
  });
  assert.deepEqual((await send(path, {}, cookie)).body, body);
  assert.equal(calls, 1);
  assert.equal(readFileSync(join(directory, 'state.json'), 'utf8'), saved);
  assert.equal((await send('/api/admin', undefined, cookie)).body.system.updateAvailability.update.notes, notes);
  assert.equal(existsSync(join(directory, 'web-update-request.json')), false);
});

test('scheduled checks run at 2 a.m. campus time and retain availability until a successful check clears it', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'foldback-update-monitor-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  t.mock.method(console, 'warn', () => {});
  const installedVersion = '0.6.4';
  const offer = { installedVersion, update: { tag: 'v0.6.5', notes: 'Update notes' } };
  let time = Date.parse('2026-12-06T08:59:59.900Z');
  let nextCheck;
  let delay;
  let response = offer;
  let checks = 0;
  const changes = [];
  const options = {
    directory, installedVersion, onChange: result => changes.push(result), now: () => time,
    schedule(callback, milliseconds) {
      nextCheck = callback;
      delay = milliseconds;
      return { unref() {} };
    },
  };
  const check = async () => {
    checks++;
    if (!response) throw new Error('Offline');
    return response;
  };
  const monitor = createUpdateMonitor(check, options);
  assert.equal(checks, 0);
  assert.equal(delay, 100);
  time += delay;
  await nextCheck();
  assert.equal(delay, 86400000);
  assert.deepEqual(changes, [offer]);
  assert.equal(existsSync(join(directory, 'web-update-request.json')), false);
  monitor.close();

  const upgraded = createUpdateMonitor(check, { ...options, installedVersion: '0.6.5' });
  assert.equal(upgraded.status(), null);
  upgraded.close();

  const restarted = createUpdateMonitor(check, options);
  t.after(restarted.close);
  assert.deepEqual(restarted.status(), offer);
  response = null;
  time += delay;
  await nextCheck();
  assert.deepEqual(restarted.status(), offer);
  response = { installedVersion, update: null };
  time += delay;
  await nextCheck();
  assert.equal(checks, 3);
  assert.deepEqual(changes, [offer, response]);
  assert.deepEqual(restarted.status(), response);
});

test('update check handles an unavailable GitHub and shows when no newer package exists', async t => {
  let offline = true;
  const { send, auth } = await setup(t, { updateFetch: async () => {
    if (offline) throw new Error('internal network detail');
    return Response.json([]);
  } });
  const cookie = await auth();
  const path = '/api/updates/check';
  const failed = await send(path, {}, cookie);
  assert.equal(failed.status, 502);
  assert.match(failed.body.error, /Could not check GitHub/);
  assert.ok(!failed.body.error.includes('internal network detail'));
  offline = false;
  const recovered = await send(path, {}, cookie);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.update, null);
});

test('panel installation queues only the available GitHub update and exposes progress to producers', async t => {
  const runtime = mkdtempSync(join(tmpdir(), 'foldback-update-status-'));
  t.after(() => rmSync(runtime,{recursive:true,force:true}));
  const [major, minor, patch] = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version.split('.').map(Number);
  const version = `${major}.${minor}.${patch + 1}`;
  const tag = `v${version}`;
  const { send, auth, directory } = await setup(t, { updateRuntimeDir: runtime, updateFetch: async () => Response.json([{
    tag_name: tag, draft: false, prerelease: true,
    assets: ['update.json', `foldback-server-${version}-update.tar.gz`].map(name => ({ name, state: 'uploaded' })),
  }]) });
  const path = '/api/updates/install';
  assert.equal((await send(path, { tag })).status, 401);
  const cookie = await auth();
  assert.equal((await send(path, { tag }, cookie, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await send(path, { tag: '--rollback' }, cookie)).status, 409);
  const attempts = await Promise.all([send(path, { tag }, cookie), send(path, { tag }, cookie)]);
  assert.deepEqual(attempts.map(result => result.status).sort(), [202, 409]);
  const job = attempts.find(result => result.status === 202).body.job;
  const request = join(directory, 'web-update-request.json');
  assert.deepEqual(JSON.parse(readFileSync(request, 'utf8')), { id: job.id, tag, at: job.at });
  assert.equal(statSync(request).mode & 0o777, 0o600);
  assert.equal((await send('/api/updates/status')).status, 401);
  assert.deepEqual((await send('/api/updates/status', undefined, cookie)).body, { available: true, job });
  unlinkSync(request);
  writeFileSync(join(runtime, 'status.json'), JSON.stringify({ ...job, state: 'installing' }));
  assert.equal((await send(path, { tag }, cookie)).status, 409);
  writeFileSync(join(runtime, 'status.json'), JSON.stringify({ ...job, state: 'installed' }));
  assert.equal((await send('/api/updates/status', undefined, cookie)).body.job.state, 'installed');
});

test('update discovery follows two prerequisite releases and queues only the earliest missing step', async t => {
  const runtime = mkdtempSync(join(tmpdir(), 'foldback-update-prerequisites-'));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  const [major, minor, patch] = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version.split('.').map(Number);
  const [bridge, migration, target] = [1, 2, 3].map(increment => `${major}.${minor}.${patch + increment}`);
  const release = (version, staged) => ({
    tag_name: 'v' + version, draft: false, prerelease: true,
    body: `Changes in ${version}`,
    assets: [staged ? 'update-v2.json' : 'update.json', `foldback-server-${version}-update.tar.gz`]
      .map(name => ({ name, state: 'uploaded' })),
  });
  const { send, auth, directory } = await setup(t, { updateRuntimeDir: runtime, updateFetch: async (url, options) => {
    if (url.endsWith('?per_page=30')) return Response.json([release(migration, true), release(target, true)]);
    if (url.endsWith(`/tags/v${bridge}`)) return Response.json(release(bridge, false));
    assert.equal(options.redirect, 'follow');
    assert.equal(options.headers.Authorization, undefined);
    const version = url.endsWith(`/v${target}/update-v2.json`) ? target : migration;
    assert.equal(url, `https://github.com/CLAChurch/foldback-server/releases/download/v${version}/update-v2.json`);
    return Response.json({ format: 2, application: 'foldback-server', version,
      minimumInstalledVersion: version === target ? migration : bridge });
  } });
  const cookie = await auth();
  const check = await send('/api/updates/check', {}, cookie);
  assert.equal(check.status, 200);
  assert.equal(check.body.update.tag, 'v' + bridge);
  assert.equal(check.body.update.notes, `Changes in ${bridge}`);
  assert.equal(check.body.update.targetTag, 'v' + target);
  assert.equal((await send('/api/updates/install', { tag: 'v' + target }, cookie)).status, 409);
  assert.equal((await send('/api/updates/install', { tag: 'v' + bridge }, cookie)).status, 202);
  assert.equal(JSON.parse(readFileSync(join(directory, 'web-update-request.json'), 'utf8')).tag, 'v' + bridge);
});

test('update discovery reports a missing prerequisite without offering the dependent package', async t => {
  const { send, auth } = await setup(t, { updateFetch: async url => {
    if (url.endsWith('?per_page=30')) return Response.json([{
      tag_name: 'v2.1.0', draft: false,
      assets: ['update-v2.json', 'foldback-server-2.1.0-update.tar.gz'].map(name => ({ name, state: 'uploaded' })),
    }]);
    if (url.endsWith('/tags/v2.0.0')) return new Response(null, { status: 404 });
    return Response.json({ format: 2, application: 'foldback-server', version: '2.1.0', minimumInstalledVersion: '2.0.0' });
  } });
  const cookie = await auth();
  const check = await send('/api/updates/check', {}, cookie);
  assert.equal(check.status, 200);
  assert.equal(check.body.update, null);
  assert.equal(check.body.blockingRelease, 'v2.0.0');
  assert.equal(check.body.targetTag, 'v2.1.0');
});

test('browser updates need a gathering-specific maintenance confirmation while service is active', async t => {
  const runtime = mkdtempSync(join(tmpdir(), 'foldback-guarded-update-'));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  const tag = 'v7.0.0';
  const { app, send, auth, directory } = await setup(t, {
    updateRuntimeDir: runtime,
    updateFetch: async () => Response.json([{
      tag_name: tag, draft: false, prerelease: true,
      assets: ['update.json', 'foldback-server-7.0.0-update.tar.gz'].map(name => ({ name, state: 'uploaded' })),
    }]),
  });
  const cookie = await auth();
  const service = { id: 'pco:900:10:20', timeId: '30', source: 'pco', status: 'live', items: [] };
  app.store.update(state => { state.service = service; });
  const request = join(directory, 'web-update-request.json');
  const install = (body = {}) => send('/api/updates/install', { tag, ...body }, cookie);
  const check = await send('/api/updates/check', {}, cookie);
  assert.equal(check.status, 200);
  assert.equal(check.body.update.tag, tag);
  assert.equal((await install()).status, 409);
  assert.equal((await install({maintenanceFor:true})).status, 409);
  assert.equal((await install({maintenanceFor:JSON.stringify([service.id, '31'])})).status, 409);
  assert.throws(() => readFileSync(request), {code:'ENOENT'});
  const maintenanceFor = JSON.stringify([service.id, service.timeId]);
  assert.equal((await install({maintenanceFor})).status, 202);
  assert.equal(JSON.parse(readFileSync(request)).maintenanceFor, maintenanceFor);
  unlinkSync(request);
  app.store.update(state => {
    state.service.status = 'waiting';
    state.manualTakeover = { service: { ...state.service, localControl: true } };
  });
  const protectedLocal = await install();
  assert.equal(protectedLocal.status, 409);
  assert.match(protectedLocal.body.error, /Local takeover/);
  app.store.update(state => { state.manualTakeover.service.status = 'complete'; });
  assert.equal((await install({maintenanceFor})).status, 202);
  assert.equal(JSON.parse(readFileSync(request)).maintenanceFor, undefined);
});

test('stage messages are producer-controlled and clear on demand, at a deadline, or on a different item', async t => {
  const { app, send, auth, directory } = await setup(t);
  const show = '/api/stage-message/show';
  const clear = '/api/stage-message/clear';
  const display = async () => (await send('/api/display')).body.stageMessage;
  assert.equal((await send(show, { mode: 'manual', text: 'Test' })).status, 401);
  assert.equal((await send(clear, {})).status, 401);
  const cookie = await auth();
  assert.equal((await send(show, { mode: 'manual', text: 'Test' }, cookie, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await send(show, { mode: 'manual', text: '   ' }, cookie)).status, 400);
  assert.equal((await send(show, { mode: '30', text: 'Test' }, cookie)).status, 400);
  assert.equal((await send(show, { mode: 'manual', text: 'x'.repeat(121) }, cookie)).status, 400);
  await send('/api/demo/load', {}, cookie);
  const showMessage = async mode => {
    const response = await send(show, { mode, text: '  Check mic <A>  ' }, cookie);
    assert.equal(response.status, 200);
    return response.body.view.stageMessage;
  };
  assert.deepEqual(await showMessage('manual'), { text: 'Check mic <A>', mode: 'manual', expiresAt: null });
  const reopened = new Store(directory);
  assert.equal(activeStageMessage(reopened.state).text, 'Check mic <A>');
  await send('/api/demo/advance', { itemId: 'opening-song' }, cookie);
  assert.equal((await display()).mode, 'manual');
  assert.equal((await send(clear, {}, cookie)).body.view.stageMessage, null);
  for (const mode of ['1', '2', '5']) {
    const earliest = Date.now() + Number(mode) * 60000;
    const { expiresAt } = await showMessage(mode);
    assert.ok(expiresAt >= earliest && expiresAt <= Date.now() + Number(mode) * 60000);
    assert.equal(activeStageMessage(app.store.state, expiresAt - 1).mode, mode);
    assert.equal(activeStageMessage(app.store.state, expiresAt), null);
  }
  await showMessage('next');
  await send('/api/demo/advance', { itemId: 'opening-song' }, cookie);
  assert.equal((await display()).mode, 'next');
  await send('/api/demo/advance', { itemId: 'campus-video' }, cookie);
  assert.equal(await display(), null);
  await send('/api/demo/advance', { itemId: 'opening-song' }, cookie);
  assert.equal(await display(), null);
});

test('ProPresenter can link a specific video and falls back for other media or a lost connection', async t => {
  const mediaId = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5d';
  const otherId = 'ad19b83b-ee4d-4cfe-9280-220cc9330264';
  const playlistId = 'c49a250a-3e32-4c26-a220-46d6596426b5';
  const presentationId = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5a';
  let clip = { uuid: mediaId, name: 'Welcome video', duration: 120, audio_only: false, is_playing: true };
  let position = 40;
  let offline = false;
  let switchDuringSample = false;
  const calls = [];
  const { app, send, auth, directory } = await setup(t, {
    proPresenterFetch: async (url, options) => {
      calls.push(url);
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'error');
      const { pathname: path, searchParams } = new URL(url);
      if (offline) throw new Error('network failure');
      if (path === '/version') return Response.json({ api_version: 'v1' });
      if (path === '/v1/playlist/focused') return new Response(null, { status: 404 });
      if (path === '/v1/playlists') return Response.json([{
        id: { name: 'Gatherings' }, type: 'group', playlists: [{
          id: { uuid: presentationId, name: 'Sunday Presentation' }, type: 'playlist',
        }],
      }]);
      if (path === `/v1/playlist/${presentationId}`) return Response.json({ items: [
        { id: { uuid: otherId, name: 'Welcome video' }, type: 'media', target_uuid: mediaId, duration: 120 },
        { id: { uuid: otherId, name: 'Slide with no media ID' }, type: 'presentation', duration: 150 },
        { id: { uuid: otherId, name: 'Still image' }, type: 'media', target_uuid: otherId, duration: 0 },
      ] });
      if (path === '/v1/media/playlists') return Response.json([{
        id: { name: 'Sunday' }, type: 'group', children: [{
          id: { uuid: playlistId, name: 'Service clips' }, type: 'playlist',
        }],
      }]);
      if (path === `/v1/media/playlist/${playlistId}`) {
        const audio = { id: { uuid: otherId, name: 'Music bed' }, type: 'audio' };
        return Response.json({ items: searchParams.get('start') === '0'
          ? Array.from({ length: 100 }, () => audio)
          : [{ id: { uuid: mediaId, name: 'Welcome video' }, type: 'video', duration: 120 }] });
      }
      if (path.endsWith('/time')) {
        if (switchDuringSample) clip.uuid = otherId;
        return Response.json(position);
      }
      assert.equal(path, '/v1/transport/presentation/current');
      return Response.json(clip);
    },
  });
  const settings = '/api/propresenter/settings';
  const configuration = { host: '172.16.50.30', port: 50001 };
  assert.equal((await send(settings, configuration)).status, 401);
  const cookie = await auth();
  for (const host of ['127.0.0.1', '169.254.169.254', 'example.com', '172.16.50.30/path', '8.8.8.8']) {
    assert.equal((await send(settings, { ...configuration, host }, cookie)).status, 400);
  }
  assert.equal(calls.length, 0);
  assert.equal((await send(settings, configuration, cookie)).status, 200);
  assert.equal((await send('/api/propresenter/test', {}, cookie)).status, 200);
  const sample = (await send('/api/demo/load', {}, cookie)).body.service;
  const item = { itemId: 'welcome', video: true, source: 'auto' };
  const link = { itemId: 'welcome', serviceId: sample.id, timeId: sample.timeId };
  assert.equal((await send('/api/propresenter/link', link, cookie)).status, 409);
  await send('/api/overrides', item, cookie);
  const playlists = await send('/api/propresenter/playlists', {}, cookie);
  assert.deepEqual(playlists.body.choices, [
    { id: presentationId, name: 'Gatherings / Sunday Presentation', library: 'presentation' },
    { id: playlistId, name: 'Sunday / Service clips', library: 'media' },
  ]);
  assert.deepEqual(playlists.body.unavailable, []);
  assert.equal((await send('/api/propresenter/clips', { playlistId: 'active/trigger' }, cookie)).status, 400);
  const clips = await send('/api/propresenter/clips', { playlistId }, cookie);
  assert.deepEqual(clips.body.choices, [{ mediaId, name: 'Welcome video', duration: 120 }]);
  const presentation = { playlistId: presentationId, library: 'presentation' };
  assert.deepEqual((await send('/api/propresenter/clips', presentation, cookie)).body.choices, clips.body.choices);
  assert.equal((await send('/api/propresenter/link', { ...link, ...presentation, mediaId: otherId }, cookie)).status, 409);
  const linked = await send('/api/propresenter/link', { ...link, ...presentation, mediaId }, cookie);
  assert.equal(linked.status, 200);
  assert.equal(linked.body.linkedVideoName, 'Welcome video');
  assert.equal(linked.body.view.overrides.welcome.mediaId, mediaId);
  assert.equal(linked.body.view.overrides.welcome.mediaName, undefined);

  const display = async () => (await send('/api/display')).body;
  await app.propresenter.poll();
  let view = await display();
  assert.equal(view.propresenter, undefined);
  assert.equal(view.playback.remaining, 80);
  assert.equal(clocks(view).label, 'Video remaining');
  assert.equal(clocks(view, Date.parse(view.playback.observedAt) + 2000).remaining, 78);
  clip.is_playing = false;
  clip.duration = 0;
  clip.length = 120;
  position = '110.25';
  await app.propresenter.poll();
  view = await display();
  assert.equal(clocks(view, view.serverTime + 5000).remaining, 9.75);
  position = '01:00';
  await app.propresenter.poll();
  assert.equal((await display()).playback, null);
  assert.match((await send('/api/admin', undefined, cookie)).body.timerDiagnostics.detail, /did not return a usable playback position/);
  position = 120;
  await app.propresenter.poll();
  assert.equal(clocks(await display()).remaining, 0);

  switchDuringSample = true;
  await app.propresenter.poll();
  assert.equal(clocks(await display()).label, 'Video estimate');
  const fallback = await display();
  const later = Date.parse(fallback.service.liveStart) + 90000;
  assert.equal(clocks(fallback, later).remaining, 210);
  switchDuringSample = false;
  await app.propresenter.poll();
  assert.equal((await display()).playback, null);
  const mismatch = (await send('/api/admin', undefined, cookie)).body.timerDiagnostics.detail;
  assert.match(mismatch, /different clip ID/);
  assert.equal((await send('/api/propresenter/test-playback', link, cookie)).status, 409);
  assert.equal((await send('/api/propresenter/link', link, cookie)).status, 200);
  await app.propresenter.poll();
  assert.equal(clocks(await display()).label, 'Video remaining');
  clip = { ...clip, uuid: mediaId, audio_only: true };
  await app.propresenter.poll();
  assert.equal((await display()).playback, null);
  clip.audio_only = false;
  assert.equal((await send('/api/propresenter/link', link, cookie)).status, 200);
  await app.propresenter.poll();
  assert.equal(clocks(await display()).label, 'Video remaining');
  assert.equal((await send('/api/admin', undefined, cookie)).body.timerDiagnostics.source, 'ProPresenter');
  offline = true;
  await app.propresenter.poll();
  assert.equal(clocks(await display()).label, 'Video estimate');
  const diagnostics = (await send('/api/admin', undefined, cookie)).body.timerDiagnostics;
  assert.equal(diagnostics.source, 'Running-order estimate');
  assert.match(diagnostics.detail, /Could not read ProPresenter/);
  assert.ok(Number.isFinite(diagnostics.finishVariance));
  assert.equal((await display()).timerDiagnostics, undefined);
  offline = false;

  await send('/api/overrides', { ...item, source: 'estimate' }, cookie);
  await app.propresenter.poll();
  assert.equal((await display()).playback, null);
  await send('/api/overrides', item, cookie);
  await app.propresenter.poll();
  assert.equal(clocks(await display()).label, 'Video remaining');
  const saved = JSON.parse(readFileSync(join(directory, 'state.json'), 'utf8'));
  assert.equal(saved.playback, null);
  assert.deepEqual(saved.propresenter, configuration);
  assert.equal(clocks(await display()).label, 'Video remaining');
  assert.equal((await send('/api/propresenter/test-playback', link)).status, 401);
  await send('/api/demo/advance', { itemId: 'opening-song' }, cookie);
  const beforeTest = readFileSync(join(directory, 'state.json'), 'utf8');
  const savedClip = clip;
  clip = { uuid: '', name: '', audio_only: false, duration: 0, is_playing: false };
  const idle = await send('/api/propresenter/test-playback', link, cookie);
  assert.equal(idle.status, 409);
  assert.match(idle.body.error, /no video on the presentation layer/);
  clip = savedClip;
  position = 45;
  const tested = await send('/api/propresenter/test-playback', link, cookie);
  assert.equal(tested.status, 200);
  assert.deepEqual(tested.body, { remaining: 75, playing: false });
  assert.equal(readFileSync(join(directory, 'state.json'), 'utf8'), beforeTest);
  assert.equal((await display()).service.currentItemId, 'opening-song');
  await send('/api/auth/logout', {}, cookie);
  assert.ok(calls.every(url => url.startsWith('http://172.16.50.30:50001/')));
});

test('ProPresenter reads playlist catalogs independently and refreshes the selected presentation playlist', async t => {
  const mediaId = 'c49a250a-3e32-4c26-a220-46d6596426b5';
  const standard = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5a';
  const focusedId = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5b';
  let listStatus = 404;
  let focus = false;
  let mediaStatus = 200;
  const { send, auth } = await setup(t, { proPresenterFetch: async (url, options) => {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    switch (new URL(url).pathname) {
      case '/version': return Response.json({ api_version: 'v1' });
      case '/v1/playlists': return listStatus === 200 ? Response.json([{
        type: 'group', id: { name: 'Sunday' }, children: [{
          type: 'playlist', id: { uuid: standard, name: 'Service' },
        }],
      }]) : new Response(null, { status: listStatus });
      case '/v1/media/playlists': return mediaStatus === 200 ? Response.json([{
        type: 'playlist', id: { uuid: mediaId, name: 'Media' },
      }]) : new Response(null, { status: mediaStatus });
      case '/v1/playlist/focused': return Response.json({
        playlist: focus ? { uuid: focusedId, name: 'Planning Center service' } : null,
      });
      case `/v1/playlist/${focusedId}`: return new Response(null, { status: 404 });
      default: assert.fail(`Unexpected ProPresenter request to ${url}`);
    }
  } });
  const cookie = await auth();
  await send('/api/propresenter/settings', { host: '172.16.50.30', port: 50001 }, cookie);
  assert.equal((await send('/api/propresenter/test', {}, cookie)).status, 200);
  const playlists = async () => (await send('/api/propresenter/playlists', {}, cookie)).body;
  assert.deepEqual(await playlists(), {
    choices: [{ id: mediaId, name: 'Media', library: 'media' }], unavailable: ['presentation'],
  });
  focus = true;
  const refreshed = await playlists();
  assert.deepEqual(refreshed.unavailable, ['presentation']);
  assert.deepEqual(refreshed.choices[0], {
    id: focusedId, name: 'Planning Center service (selected in ProPresenter)', library: 'presentation',
  });
  const contents = await send('/api/propresenter/clips', { playlistId: focusedId, library: 'presentation' }, cookie);
  assert.equal(contents.status, 502);
  assert.match(contents.body.error, /Link playing video/);

  listStatus = 200;
  mediaStatus = 503;
  const recovered = await playlists();
  assert.deepEqual(recovered.unavailable, ['media']);
  assert.deepEqual(recovered.choices.map(({ name }) => name), [
    'Sunday / Service', 'Planning Center service (selected in ProPresenter)',
  ]);
});

test('linked video timing works before PCO Live and survives edits to the current PCO cue', async t => {
  const fixture = new PcoFixture();
  fixture.now = Date.now();
  fixture.times[0].attributes.starts_at = new Date(fixture.now + 290000).toISOString();
  fixture.times[0].attributes.ends_at = new Date(fixture.now + 3900000).toISOString();
  fixture.current = null;
  fixture.items.find(item => item.id === '4').attributes.service_position = 'pre';
  const linked = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5d';
  const other = 'ad19b83b-ee4d-4cfe-9280-220cc9330264';
  let clipId = other;
  const { app, send, auth } = await setup(t, {
    pcoNow: () => fixture.now, pcoAutomatic: false, pcoFetch: fixture.fetch,
    proPresenterFetch: async (url, options) => {
      assert.equal(options.method, 'GET');
      const { pathname } = new URL(url);
      if (pathname === '/v1/transport/presentation/time') return Response.json(22);
      assert.equal(pathname, '/v1/transport/presentation/current');
      return Response.json({ uuid: clipId, name: 'Countdown', duration: 300, audio_only: false, is_playing: true });
    },
  });
  clearInterval(app.propresenter.timer);
  const cookie = await auth();
  const post = (path, body) => send('/api/' + path, body, cookie);
  await post('pco/save', { method: 'pat', clientId: 'fixture-id', clientSecret: 'fixture-token', contactEmail: 'fixture@example.org' });
  await post('pco/test', {});
  const selected = await post('pco/select', SELECTION);
  assert.equal(selected.status, 200);
  assert.equal(selected.body.service.status, 'waiting');
  assert.deepEqual(selected.body.service.preServiceCue.itemIds, ['4', '5']);
  await post('propresenter/settings', { host: '172.16.50.30', port: 50001 });
  await post('overrides', { itemId: '3', video: true, source: 'auto', mediaId: other });
  await post('overrides', { itemId: '5', video: true, source: 'auto', mediaId: linked });
  const stage = async () => (await send('/api/display')).body;

  await app.propresenter.poll();
  assert.equal((await stage()).playback, null); // A video linked to a during-service item cannot take over.
  clipId = linked;
  await app.propresenter.poll();
  const observed = await stage();
  assert.equal(observed.service.currentItemId, null);
  assert.equal(observed.playback.itemId, '5');
  const countdown = preServiceCountdown(observed, Date.parse(observed.playback.observedAt));
  assert.equal(countdown.item.id, '5');
  assert.equal(countdown.remaining, 278);
  assert.equal(countdown.actualVideo, true);
  assert.equal(preServiceCountdown(observed, Date.parse(observed.service.scheduledStart)).actualVideo, undefined);

  await post('overrides', { itemId: '4', video: true, source: 'auto', mediaId: linked });
  await app.propresenter.poll();
  assert.equal((await stage()).playback, null); // A repeated clip ID is ambiguous.
  await post('overrides', { itemId: '4', video: false, source: 'auto', mediaId: '' });
  fixture.advance('301', fixture.now);
  await app.live.poll();
  await app.propresenter.poll();
  const live = await stage();
  assert.equal(live.service.currentItemId, '1');
  assert.equal(preServiceCountdown(live), null);
  assert.equal(live.playback, null);

  clipId = other;
  fixture.advance('303', fixture.now);
  await app.live.poll();
  await app.propresenter.poll();
  const linkedLive = await stage();
  assert.equal(linkedLive.service.currentItemId, '3');
  assert.equal(clocks(linkedLive).label, 'Video remaining');
  const updatedStart = new Date(fixture.now - 40000).toISOString();
  Object.assign(fixture.itemTimes.find(item => item.id === '303').attributes, { live_start_at: updatedStart, length: 420 });
  app.live.invalidate();
  await app.live.poll();
  const edited = await stage();
  assert.equal(edited.service.liveStart, updatedStart);
  assert.equal(edited.service.items.find(item => item.id === '3').duration, 420);
  assert.deepEqual(edited.playback, linkedLive.playback);
  assert.equal(clocks(edited, Date.parse(edited.playback.observedAt)).remaining, 278);
  assert.equal(clocks(edited).label, 'Video remaining');

  clipId = linked;
  await app.propresenter.poll();
  const fallback = await stage();
  assert.equal(fallback.playback, null);
  assert.equal(clocks(fallback).label, 'Video estimate');
  assert.equal(clocks(fallback, fixture.now).remaining, 380);

  clipId = other;
  await app.propresenter.poll();
  assert.equal(clocks(await stage()).label, 'Video remaining');
  fixture.advance('304', fixture.now);
  await app.live.poll();
  assert.equal((await stage()).playback, null);
  assert.ok(fixture.calls.every(call => call.options.method === 'GET'));
});

test('ProPresenter filters presentation playlists by the chosen library’s presentation IDs', async t => {
  const east = 'c49a250a-3e32-4c26-a220-46d6596426b5';
  const west = 'c49a250a-3e32-4c26-a220-46d6596426b6';
  const eastSong = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5a';
  const westSong = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5b';
  const local = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5c';
  const shared = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5d';
  const unassigned = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5e';
  const { send, auth } = await setup(t, { proPresenterFetch: async (url, options) => {
    assert.equal(options.method, 'GET');
    const { pathname, search } = new URL(url);
    const choice = (uuid, name) => ({ type: 'playlist', id: { uuid, name } });
    const presentation = uuid => ({ type: 'presentation', presentation_info: { presentation_uuid: uuid } });
    switch (pathname) {
      case '/v1/libraries': return Response.json([
        { id: { uuid: east, name: 'East Campus', index: 0 } },
        { id: { uuid: west, name: 'West Campus', index: 1 } },
      ]);
      case '/v1/playlists': return Response.json([
        choice(local, 'West Sunday'), choice(shared, 'Joint service'), choice(unassigned, 'Video-only playlist'),
      ]);
      case '/v1/playlist/focused': return new Response(null, { status: 404 });
      case '/v1/library/0': case '/v1/library/1':
        assert.equal(search, '?chunked=false');
        return Response.json({ updateType: 'all', items: [{ uuid: pathname.endsWith('/0') ? eastSong : westSong }] });
      case `/v1/playlist/${local}`: return Response.json({ items: [presentation(westSong)] });
      case `/v1/playlist/${shared}`: return Response.json({ items: [presentation(eastSong.toUpperCase()), presentation(westSong)] });
      case `/v1/playlist/${unassigned}`: return Response.json({ items: [{ type: 'media', target_uuid: eastSong }] });
      default: assert.fail(`Unexpected ProPresenter request to ${url}`);
    }
  } });
  const cookie = await auth();
  await send('/api/propresenter/settings', { host: '172.16.50.30', port: 50001 }, cookie);
  const libraries = await send('/api/propresenter/libraries', {}, cookie);
  assert.deepEqual(libraries.body.choices, [{ id: east, name: 'East Campus' }, { id: west, name: 'West Campus' }]);
  const playlists = id => send('/api/propresenter/library-playlists', { libraryId: id }, cookie);
  assert.equal((await playlists('active/trigger')).status, 400);
  assert.equal((await playlists(westSong)).status, 409);
  const eastResult = await playlists(east);
  assert.equal(eastResult.status, 200);
  assert.equal(eastResult.body.incomplete, false);
  assert.deepEqual(eastResult.body.choices.map(({ id }) => id), [shared]);
  assert.deepEqual((await playlists(west)).body.choices.map(({ id }) => id), [local, shared]);
});

test('Grass Valley T2 reads the linked clip over AMP and falls back if it changes or disconnects', async t => {
  let name = 'Bumper video';
  let playing = false;
  let offline = false;
  const requests = [];
  const amp = createServer(socket => {
    socket.setNoDelay(true);
    let pending = '';
    socket.on('error', () => {});
    socket.on('data', chunk => {
      pending += chunk.toString();
      let end;
      while ((end = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        const command = line.slice(8);
        requests.push(line);
        assert.equal(Number(line.slice(4, 8)), command.length);
        if (offline) { socket.destroy(); return; }
        let reply;
        if (line.startsWith('CRAT')) {
          assert.equal(command, '204vtr2');
          reply = '1001';
        } else if (command === 'a016') {
          const id = Buffer.from(name);
          reply = '8a16' + (id.length + 2).toString(16).padStart(4, '0') +
            id.length.toString(16).padStart(4, '0') + id.toString('hex');
        } else if (command === '612002') {
          reply = playing ? '72200001' : '72200000';
        } else if (command === '610c04') {
          reply = '740000100001'; // 01:00:10:00
        } else if (command.startsWith('a217') || command.startsWith('a225')) {
          const id = Buffer.from(name);
          assert.equal(command.slice(4), (id.length + 2).toString(16).padStart(4, '0') +
            id.length.toString(16).padStart(4, '0') + id.toString('hex'));
          reply = command.startsWith('a217') ? '841700250000' : '842500000001';
        } else {
          assert.fail('Unexpected AMP command ' + command);
        }
        socket.write(reply.slice(0, 3));
        setImmediate(() => socket.write(reply.slice(3) + '\r\n'));
      }
    });
  });
  amp.listen(0, '127.0.0.1');
  await once(amp, 'listening');
  t.after(() => new Promise(resolve => amp.close(resolve)));
  const { send, auth, app } = await setup(t, { t2Connect: options => {
    assert.equal(options.host, '172.16.50.10');
    assert.equal(options.port, 3811);
    return createConnection({ ...options, host: '127.0.0.1', port: amp.address().port });
  } });
  const cookie = await auth();
  const base = '/api/grass-valley-t2';
  const config = { host: '172.16.50.10', channel: 'vtr2', frameRate: 30 };
  assert.equal((await send(base + '/settings', config)).status, 401);
  assert.equal((await send(base + '/settings', { ...config, host: '127.0.0.1' }, cookie)).status, 400);
  assert.equal((await send(base + '/settings', config, cookie)).status, 200);
  assert.equal((await send(base + '/test', {}, cookie)).status, 200);
  const { service } = (await send('/api/demo/load', {}, cookie)).body;
  const itemId = service.currentItemId;
  const selection = { serviceId: service.id, timeId: service.timeId, itemId };
  assert.equal((await send('/api/overrides', { itemId, video: true, source: 't2' }, cookie)).status, 200);
  const linked = await send(base + '/link', selection, cookie);
  assert.equal(linked.status, 200, linked.body.error);
  assert.equal(linked.body.linkedVideoName, name);
  await app.grassValleyT2.poll();
  const getView = async () => (await send('/api/display')).body;
  let view = await getView();
  assert.equal(view.grassValleyT2, undefined);
  assert.equal(view.playback.remaining, 15);
  assert.equal(view.playback.playing, false);
  assert.equal(clocks(view).remaining, 15);
  playing = true;
  await app.grassValleyT2.poll();
  view = await getView();
  assert.equal(view.playback.playing, true);
  assert.equal(clocks(view).label, 'Video remaining');
  name = 'Different clip';
  await app.grassValleyT2.poll();
  assert.equal(clocks(await getView()).label, 'Video estimate');
  assert.match((await send('/api/admin', undefined, cookie)).body.timerDiagnostics.detail, /different clip loaded/);
  offline = true;
  await app.grassValleyT2.poll();
  assert.equal((await getView()).playback, null);
  assert.ok(requests.some(request => request.startsWith('CMDS')));
  assert.equal((await send('/api/overrides', { itemId, video: true, source: 'auto' }, cookie)).body.view.overrides[itemId].mediaId, '');
});

test('simultaneous first-setup requests cannot overwrite the campus password', async t => {
  const { send, app } = await setup(t);
  const results = await Promise.all([
    send('/api/auth/setup', { code: app.code, password: 'first valid sample password' }),
    send('/api/auth/setup', { code: app.code, password: 'second valid sample password' }),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 429]);
  const winner = results.findIndex(result => result.status === 200);
  const password = winner === 0 ? 'first valid sample password' : 'second valid sample password';
  assert.equal((await send('/api/auth/login', { password })).status, 200);
});

test('settings, video overrides, item start and later edits survive server restart', async t => {
  const { send, auth, directory } = await setup(t); const cookie = await auth();
  const settings = { campus: 'Langley', output: 'propresenter', personMode: 'note', personNote: 'Host', networkPreference: 'wifi' };
  assert.equal((await send('/api/settings', settings, cookie)).status, 200);
  await send('/api/demo/load', {}, cookie);
  const before = (await send('/api/display')).body;
  await send('/api/overrides', { itemId: 'welcome', video: true, source: 'estimate' }, cookie);
  await send('/api/demo/duration', { itemId: 'closing', duration: 420 }, cookie);
  const after = (await send('/api/display')).body;
  assert.equal(after.service.liveStart, before.service.liveStart);
  assert.equal(after.overrides.welcome.video, true);
  const restarted = createApp({ directory }); t.after(restarted.close);
  assert.equal(restarted.store.state.service.liveStart, before.service.liveStart);
  assert.equal(restarted.store.state.settings.networkPreference, 'wifi');
  assert.equal(restarted.store.state.settings.output, 'propresenter');
  assert.equal(restarted.store.state.overrides['sample-abby:welcome'].video, true);
  const stored = readFileSync(join(directory, 'state.json'), 'utf8');
  assert.ok(!stored.includes('sample test password'));
  assert.equal(statSync(join(directory, 'state.json')).mode & 0o777, 0o600);
  assert.equal(statSync(directory).mode & 0o777, 0o700);
});

test('updates stream independently of admin session and current item changes', async t => {
  const { send, auth, url } = await setup(t); const cookie = await auth();
  await send('/api/demo/load', {}, cookie);
  const controller = new AbortController(); t.after(() => controller.abort());
  const response = await fetch(url + '/api/events', { signal: controller.signal });
  assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader(); const decoder = new TextDecoder();
  assert.match(decoder.decode((await reader.read()).value), /"currentItemId":"welcome"/);
  await send('/api/demo/advance', { itemId: 'opening-song' }, cookie);
  assert.match(decoder.decode((await reader.read()).value), /"currentItemId":"opening-song"/);
  await send('/api/auth/logout', {}, cookie);
  assert.equal((await send('/api/display')).body.service.currentItemId, 'opening-song');
  controller.abort();
});

test('producer preflight counts only stage displays and updates on disconnect', async t => {
  const { send, auth, url } = await setup(t);
  assert.equal((await send('/api/producer/events')).status, 401);
  const cookie = await auth();
  const signal = AbortSignal.timeout(3000);
  const producer = await fetch(url + '/api/producer/events', { headers: { Cookie: cookie }, signal });
  const reader = producer.body.getReader();
  const decoder = new TextDecoder();
  const expectCount = async count => {
    const expected = `event: displays\ndata: ${count}\n\n`;
    let data = '';
    while (!data.includes(expected)) {
      const next = await reader.read();
      assert.ok(!next.done);
      data += decoder.decode(next.value, { stream: true });
    }
  };
  await expectCount(0);
  const publicClient = await fetch(url + '/api/events', { signal });
  assert.equal((await send('/api/admin', undefined, cookie)).body.displayCount, 0);
  const display = await fetch(url + '/api/events?display', { signal });
  await expectCount(1);
  assert.equal((await send('/api/admin', undefined, cookie)).body.displayCount, 1);
  assert.equal((await send('/api/display')).body.displayCount, undefined);
  await display.body.cancel();
  await expectCount(0);
  await publicClient.body.cancel();
  await reader.cancel();
});

test('input validation is atomic; unknown items and invalid settings do not change state', async t => {
  const { send, auth, app } = await setup(t); const cookie = await auth();
  const original = structuredClone(app.store.state.settings);
  assert.equal((await send('/api/settings', { ...original, campus: 'Changed', output: 'invalid' }, cookie)).status, 400);
  assert.deepEqual(app.store.state.settings, original);
  await send('/api/demo/load', {}, cookie);
  assert.equal((await send('/api/demo/duration', { itemId: 'welcome', duration: -5 }, cookie)).status, 400);
  assert.equal((await send('/api/demo/advance', { itemId: 'missing' }, cookie)).status, 400);
  assert.equal((await send('/api/overrides', { itemId: 'welcome', video: 'yes', source: 'auto' }, cookie)).status, 400);
});

test('login throttling and password rotation revoke previous sessions', async t => {
  const { send, auth } = await setup(t); const cookie = await auth();
  const rotated = await send('/api/auth/password', { currentPassword: 'sample test password 123', password: 'new sample test password 456' }, cookie);
  assert.equal(rotated.status, 200);
  assert.equal((await send('/api/admin', undefined, cookie)).status, 401);
  for (let i = 0; i < 7; i++) assert.equal((await send('/api/auth/login', { password: 'wrong' })).status, 401);
  assert.equal((await send('/api/auth/login', { password: 'wrong' })).status, 429);
});

test('corrupt persisted state is not silently discarded', () => {
  const directory = mkdtempSync(join(tmpdir(), 'foldback-corrupt-'));
  try {
    const store = new Store(directory); store.save({ ...store.state, version: 99 });
    assert.throws(() => new Store(directory), /Unsupported state/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Planning Center setup is optional, password protected, private and saved per installation', async t => {
  const requests = [];
  const { send, auth, directory, url } = await setup(t, { pcoFetch: async (url, options) => {
    requests.push({ url, options });
    return new Response(JSON.stringify({ data: { type: 'Organization', id: 'test-org', attributes: { name: 'Test Church', secret: 'provider-organization-secret' } } }));
  } });
  const credentials = { method: 'pat', clientId: 'test-app-id', clientSecret: 'private-pco-test-secret', contactEmail: 'admin@example.org' };
  assert.equal((await send('/api/pco/save', credentials)).status, 401);
  const cookie = await auth();
  assert.equal((await send('/api/pco/defer', {}, cookie)).body.pco.deferred, true);
  let result = await send('/api/pco/save', credentials, cookie);
  assert.equal(result.status, 200);
  assert.equal(result.body.pco.configured, true);
  assert.equal(result.body.pco.deferred, false);
  assert.equal(result.body.pco.verifiedAt, null);
  result = await send('/api/pco/test', {}, cookie);
  assert.equal(result.status, 200);
  assert.equal(result.body.pco.organization.name, 'Test Church');
  assert.equal(requests[0].options.method, 'GET');
  for (const path of ['/api/admin', '/api/display']) {
    const value = await send(path, undefined, cookie);
    assert.ok(!JSON.stringify(value.body).includes('private-pco-test-secret'));
    assert.ok(!JSON.stringify(value.body).includes('provider-organization-secret'));
  }
  assert.equal((await send('/data/state.json')).status, 404);
  assert.equal((await send('/src/pco.mjs')).status, 404);
  assert.equal(new Store(directory).state.pco.clientSecret, credentials.clientSecret);
  // A loopback TCP connection alone cannot permit secret entry through a hostile hostname.
  const foreign = await new Promise((resolve, reject) => {
    const request = http.request(url + '/api/pco/save', { method: 'POST', headers: { Host: 'foreign.example', Cookie: cookie, 'Content-Type': 'application/json' } }, response => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject); request.end(JSON.stringify(credentials));
  });
  assert.equal(foreign, 403);
  await send('/api/pco/disconnect', {}, cookie);
  assert.equal((await send('/api/admin', undefined, cookie)).body.pco.configured, false);
  assert.equal(new Store(directory).state.pco, null);
});

test('OAuth callback binds to initiating browser and session without requiring cross-site Strict cookie', async t => {
  const calls = [];
  const { send, auth, url } = await setup(t, { pcoFetch: async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify(url.endsWith('/oauth/token')
      ? { access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 7200, token_type: 'bearer', scope: 'services' }
      : { data: { type: 'Organization', id: 'org', attributes: { name: 'OAuth Test Church' } } }));
  } });
  const cookie = await auth();
  await send('/api/pco/save', { method: 'oauth', clientId: 'test-oauth-id', clientSecret: 'test-oauth-secret', contactEmail: 'admin@example.org' }, cookie);
  const started = await send('/api/pco/authorize', {}, cookie);
  const state = new URL(started.body.authorizeUrl).searchParams.get('state');
  assert.match(started.cookie, /SameSite=Lax/);
  const callback = `${url}/auth/pco/callback?state=${encodeURIComponent(state)}&code=test-code`;
  const noBinding = await fetch(callback, { redirect: 'manual' });
  assert.equal(noBinding.status, 400); assert.equal(calls.length, 0);
  const response = await fetch(callback, { redirect: 'manual', headers: { Cookie: started.cookie.split(';')[0] } });
  assert.equal(response.status, 303); assert.equal(response.headers.get('location'), '/admin#connections');
  assert.equal(calls.length, 2);
  const info = (await send('/api/admin', undefined, cookie)).body.pco;
  assert.equal(info.organization.name, 'OAuth Test Church');
  assert.ok(info.verifiedAt);
  const replay = await fetch(callback, { redirect: 'manual', headers: { Cookie: started.cookie.split(';')[0] } });
  assert.equal(replay.status, 400);
});

test('loopback kiosk listener serves display data but no admin or credential routes', async t => {
  const { app } = await setup(t);
  const server = http.createServer(createDisplayHandler(app.handler));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(origin + '/display')).status, 200);
  assert.equal((await fetch(origin + '/api/display')).status, 200);
  assert.equal((await fetch(origin + '/api/pairing')).status, 200);
  for (const path of ['/admin', '/api/admin', '/api/tools', '/api/producer/events', '/api/auth/status', '/ca.crt', '/auth/pco/callback', '/data/state.json']) {
    assert.equal((await fetch(origin + path)).status, 404);
  }
  assert.equal((await fetch(origin + '/api/auth/setup', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await fetch(origin + '/api/display', { method: 'POST', body: '{}' })).status, 404);
});

test('authenticated PCO catalogs/selection drive the public display independently of producer login', async t => {
  const fixture = new PcoFixture();
  const { send, auth, app, directory } = await setup(t, { pcoFetch: fixture.fetch, pcoNow: () => fixture.now, pcoAutomatic: false });
  assert.equal((await send('/api/pco/service-types', {})).status,401);
  const cookie=await auth();
  await send('/api/pco/save',{method:'pat',clientId:'fixture-id',clientSecret:'fixture-private-credential',contactEmail:'fixture@example.org'},cookie);
  await send('/api/pco/test',{},cookie);
  assert.deepEqual((await send('/api/pco/service-types',{},cookie)).body.choices,[{id:'10',name:'Fixture campus'}]);
  assert.equal((await send('/api/pco/plans',{serviceTypeId:'10'},cookie)).body.choices[0].id,'20');
  assert.deepEqual((await send('/api/pco/times',{serviceTypeId:'10',planId:'20'},cookie)).body.choices.map(time=>time.id),['30','31']);
  assert.equal((await send('/api/pco/select',SELECTION,cookie,{Origin:'https://foreign.example'})).status,403);
  const selected=await send('/api/pco/select',SELECTION,cookie);assert.equal(selected.status,200);assert.equal(selected.body.service.source,'pco');
  assert.equal((await send('/api/demo/advance',{itemId:'1'},cookie)).status,409);
  assert.equal((await send('/api/demo/load',{},cookie)).status,409);
  await send('/api/auth/logout',{},cookie);
  fixture.advance('302',fixture.now-10000);await app.live.poll();
  const display=await send('/api/display');assert.equal(display.body.service.currentItemId,'2');assert.equal(display.body.people['2'],'Leader Early');
  assert.ok(!JSON.stringify(display.body).includes('fixture-private'));
  assert.equal(JSON.parse(readFileSync(join(directory,'state.json'))).pcoSelection.timeId,'30');
  assert.ok(fixture.calls.every(call=>call.options.method==='GET'));
  const login=await send('/api/auth/login',{password:'sample test password 123'});const again=login.cookie.split(';')[0];
  assert.equal((await send('/api/pco/stop',{},again)).body.service,null);
  assert.equal((await send('/api/demo/load',{},again)).status,200);
});


test('local takeover preserves the cached cue, survives restart, and confirms a fresh handoff', async t => {
  const fixture = new PcoFixture();
  fixture.now = Date.now();
  fixture.advance('301', fixture.now - 20000);
  const options = { pcoFetch: fixture.fetch, pcoNow: () => fixture.now, pcoAutomatic: false };
  const { send, auth, app, directory } = await setup(t, options);
  const cookie = await auth();
  const get = async () => (await send('/api/admin', undefined, cookie)).body;
  const post = (path, body) => send('/api/' + path, body, cookie);
  await post('pco/save', {method:'pat', clientId:'test-id', clientSecret:'test-secret', contactEmail:'fixture@example.org'});
  await post('pco/test', {});
  const original = (await post('pco/select', SELECTION)).body.service;
  const selection = { serviceId: original.id, timeId: original.timeId };
  assert.equal((await send('/api/manual/start', selection)).status, 401);
  assert.equal((await post('manual/start', selection)).status, 409);
  fixture.failure = { matches: () => true, status: 503 };
  await app.live.poll();
  const takeover = await post('manual/start', selection);
  assert.equal(takeover.status, 200);
  assert.equal(takeover.body.view.service.localControl, true);
  assert.equal(takeover.body.view.service.liveStart, original.liveStart);
  const firstRevision = takeover.body.manualRevision;
  await post('stage-message/show', { text: 'Hold', mode: 'next' });
  const advanced = await post('manual/move', { revision: firstRevision, direction: 'next' });
  assert.equal(advanced.body.view.service.currentItemId, '2');
  assert.equal(advanced.body.view.stageMessage, null);
  assert.equal(advanced.body.timerDiagnostics.source, 'Local manual timing');
  assert.equal((await post('manual/move', { revision: firstRevision, direction: 'next' })).status, 409);
  assert.equal((await post('pco/stop', {})).status, 409);
  const revision = advanced.body.manualRevision;
  assert.equal((await post('manual/preview', { revision })).status, 409);

  const restarted = createApp({ directory, ...options });
  assert.equal(restarted.store.state.manualTakeover.service.currentItemId, '2');
  assert.equal(restarted.store.state.manualTakeover.service.liveStart, advanced.body.service.liveStart);
  restarted.close();

  fixture.failure = null;
  fixture.now = Date.now();
  fixture.advance('303', fixture.now - 1000);
  await app.live.poll();
  assert.equal((await get()).view.service.currentItemId, '2');
  const preview = await post('manual/preview', { revision });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.title, 'Campus video');
  fixture.advance('304', fixture.now);
  await app.live.poll();
  assert.equal((await post('manual/resume', { revision, key: preview.body.key })).status, 409);
  const refreshed = await post('manual/preview', { revision });
  const returned = await post('manual/resume', { revision, key: refreshed.body.key });
  assert.equal(returned.body.view.service.localControl, undefined);
  assert.equal(returned.body.view.service.currentItemId, '4');
  assert.equal(returned.body.view.service.liveStart, new Date(fixture.now).toISOString());
  fixture.advance('301', fixture.now);
  await app.live.poll();
  assert.equal((await post('manual/start', { ...selection, advanceFrom: '2', advanceTo: '3' })).status, 409);
  assert.equal((await post('manual/start', { ...selection, advanceFrom: '1', advanceTo: '3' })).status, 409);
  const quick = await post('manual/start', { ...selection, advanceFrom: '1', advanceTo: '2' });
  assert.equal(quick.status, 200);
  assert.equal(quick.body.view.service.localControl, true);
  assert.equal(quick.body.view.service.currentItemId, '2');
  assert.equal(fixture.current, '301');
  assert.ok(fixture.calls.every(call => call.options.method === 'GET'));
});


test('links a stable active ProPresenter slide to an item without changing its timer', async t => {
  const presentation = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5a';
  const playlist = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5c';
  const entry = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5d';
  const slide = '1c43092a-b254-45f0-8f8a-9a8fee26f4de';
  let unstable = false;
  let reads = 0;
  let catalogText = 'Good morning';
  let byIdMissing = false;
  let focused = true;
  let focusFails = false;
  let activePresentationId = presentation;
  const { send, auth, directory } = await setup(t, { proPresenterFetch: async (url, options) => {
    assert.equal(options.method, 'GET');
    const path = new URL(url).pathname;
    const deck = { id: { uuid: activePresentationId, name: 'Welcome slides' }, groups: [
      { name: 'Intro', slides: [{ enabled: false }, null, { text: catalogText }] },
    ] };
    if (path === '/v1/playlists') return Response.json([{ id: { uuid: playlist, name: 'Sunday' }, type: 'playlist' }]);
    if (path === '/v1/playlist/focused') return Response.json(null);
    if (path === '/v1/playlist/' + playlist) return Response.json({ items: [
      { type: 'presentation', id: { uuid: entry, name: 'Welcome slides' }, presentation_info: { presentation_uuid: presentation.toUpperCase() } },
      { type: 'media', id: { uuid: entry, name: 'Video' }, target_uuid: entry },
    ] });
    if (path === '/v1/presentation/focused') {
      return focusFails ? new Response(null, { status: 500 }) : Response.json(focused ? { uuid: presentation } : null);
    }
    if (path === '/v1/presentation/active') return Response.json({ presentation: deck });
    if (path === `/v1/presentation/${presentation}`) return byIdMissing
      ? new Response(null, { status: 404 }) : Response.json({ presentation: deck });
    if (path === '/v1/presentation/slide_index') {
      return Response.json({ presentation_index: { presentation_id: { uuid: presentation, name: 'Welcome slides' }, index: unstable ? reads++ : 2 } });
    }
    assert.equal(path, '/v1/status/slide');
    return Response.json({ current: { uuid: slide, text: 'Good morning', notes: 'n'.repeat(10000) } });
  } });
  const cookie = await auth();
  const post = (path, body) => send('/api/' + path, body, cookie);
  await post('propresenter/settings', { host: '172.16.50.30', port: 50001 });
  const { service } = (await post('demo/load', {})).body;
  const item = { serviceId: service.id, timeId: service.timeId, itemId: 'welcome' };
  assert.equal((await send('/api/propresenter/slide/link', item)).status, 401);
  assert.equal((await send('/api/propresenter/slides', {})).status, 401);
  assert.equal((await send('/api/propresenter/slide-playlists', {})).status, 401);
  assert.equal((await post('propresenter/slide-playlists', {})).body.choices[0].id, playlist);
  assert.deepEqual((await post('propresenter/slide-presentations', { playlistId: playlist })).body.choices,
    [{ id: presentation, name: 'Welcome slides' }]);
  assert.equal((await post('propresenter/slide-presentations', { playlistId: 'active/trigger' })).status, 400);
  const catalog = (await post('propresenter/slides', {})).body;
  assert.equal(catalog.presentationId, presentation);
  assert.deepEqual(catalog.choices.map(({ index, slideId, label }) => ({ index, slideId, label })), [
    { index: 2, slideId: null, label: 'Good morning' },
  ]);
  const choice = { ...catalog.choices[0], presentationId: presentation };
  focusFails = true;
  assert.equal((await post('propresenter/slides', { presentationId: presentation })).body.presentationId, presentation);
  assert.deepEqual((await post('propresenter/slides', {})).body, catalog);
  focusFails = false;
  byIdMissing = true;
  assert.deepEqual((await post('propresenter/slides', {})).body, catalog);
  activePresentationId = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5b';
  assert.equal((await post('propresenter/slide/link', { ...item, slide: choice })).status, 502);
  activePresentationId = presentation;
  focused = false;
  assert.deepEqual((await post('propresenter/slides', {})).body, catalog);
  focused = true;
  catalogText = 'Updated slide';
  assert.equal((await post('propresenter/slide/link', { ...item, slide: choice })).status, 409);
  catalogText = 'Good morning';
  assert.equal((await post('propresenter/slide/link', { ...item, slide: { ...choice, presentationId: 'active/trigger' } })).status, 400);
  assert.equal((await post('propresenter/slide/link', { ...item, slide: choice })).status, 200);
  const link = await post('propresenter/slide/link', item);
  assert.equal(link.status, 200);
  assert.deepEqual(link.body.slideLinks.welcome, { name:'Welcome slides', index:2, label:'Good morning', connected:true });
  assert.equal(link.body.service.liveStart, service.liveStart);
  assert.equal(link.body.view.slideLinks, undefined);
  assert.equal((await post('propresenter/slide/link', {...item, itemId:'opening-song'})).status, 409);
  unstable = true;
  assert.equal((await post('propresenter/slide/link', item)).status, 409);
  await post('overrides', { itemId: 'welcome', video: true, source: 'estimate' });
  const saved = new Store(directory).state.slideLinks['sample-abby:welcome'];
  assert.equal(saved.slideId, slide);
  assert.equal(saved.presentationId, presentation);
  assert.deepEqual((await post('propresenter/slide/unlink', item)).body.slideLinks, {});
});


test('slide timing stays local by default and armed advancement requires the confirmed PCO next cue', async t => {
  const fixture = new PcoFixture();
  const scheduledStart = Date.now() - 1000;
  fixture.now = scheduledStart - 20000;
  fixture.times[0].attributes.starts_at = new Date(scheduledStart).toISOString();
  fixture.advance('301', fixture.now - 20000);
  const presentation = '942c3fc3-c4b2-44f7-a55d-4cc913bb8a5a';
  const ids = ['1c43092a-b254-45f0-8f8a-9a8fee26f4d0', '1c43092a-b254-45f0-8f8a-9a8fee26f4d1',
    '1c43092a-b254-45f0-8f8a-9a8fee26f4d2', '1c43092a-b254-45f0-8f8a-9a8fee26f4d3',
    '1c43092a-b254-45f0-8f8a-9a8fee26f4d4'];
  let index = 0;
  let commandCount = 0;
  let slideReads = 0;
  let permission = true;
  let failPost = false;
  let remoteNext = '302';
  const ref = id => ({ data: id ? { type: 'ItemTime', id } : null });
  fixture.handlers.set('/services/v2/service_types/10/plans/20/live', () => Response.json({
    data: { type: 'Live', id: '40', attributes: { can_control: permission },
      relationships: { current_item_time: ref(fixture.current), next_item_time: ref(remoteNext) } },
    included: fixture.itemTimes.filter(item => [fixture.current, remoteNext].includes(item.id)),
  }));
  const { send, auth, app } = await setup(t, {
    pcoNow: () => fixture.now, pcoAutomatic: false,
    pcoFetch: async (url, options) => {
      if (options.method === 'GET') return fixture.fetch(url, options);
      assert.equal(options.method, 'POST');
      assert.equal(new URL(url).pathname, '/services/v2/series/10/plans/20/live/40/go_to_next_item');
      commandCount++;
      if (failPost) throw new Error('simulated lost response');
      fixture.advance(remoteNext, fixture.now);
      remoteNext = '303';
      return new Response(null, { status: 204 });
    },
    proPresenterFetch: async (url, options) => {
      slideReads++;
      assert.equal(options.method, 'GET');
      const path = new URL(url).pathname;
      if (path === '/v1/presentation/focused') return Response.json({ uuid: presentation });
      if (path === `/v1/presentation/${presentation}`) return Response.json({
        name: 'Service', groups: [{ slides: ids.map((uuid, i) => ({ uuid, text: 'Cue ' + i })) }],
      });
      if (path === '/v1/presentation/slide_index') return Response.json({ presentation_index: {
        presentation_id: { uuid: presentation, name: 'Service' }, index,
      } });
      assert.equal(path, '/v1/status/slide');
      return Response.json({ current: { uuid: ids[index], text: 'Cue ' + index } });
    },
  });
  clearInterval(app.slides.timer);
  const cookie = await auth();
  const post = (path, body) => send('/api/' + path, body, cookie);
  await post('pco/save', {method:'pat', clientId:'test-id', clientSecret:'test-secret', contactEmail:'fixture@example.org'});
  await post('pco/test', {});
  const service = (await post('pco/select', SELECTION)).body.service;
  const selection = { serviceId: service.id, timeId: service.timeId };
  await post('propresenter/settings', { host: '172.16.50.30', port: 50001 });
  const addLink = async (itemId, slideIndex) => {
    index = slideIndex;
    assert.equal((await post('propresenter/slide/link', { ...selection, itemId })).status, 200);
  };
  await addLink('1', 1);
  const catalog = (await post('propresenter/slides', {})).body;
  assert.equal(catalog.choices[2].slideId, ids[2]);
  assert.equal((await post('propresenter/slide/link', {
    ...selection, itemId: '2', slide: { presentationId: catalog.presentationId, ...catalog.choices[2] },
  })).status, 200);
  assert.equal(index, 1); // Browsing and linking never takes a slide live.
  await addLink('3', 3);
  const incomplete = await post('slide-advance/arm', { ...selection, mode: 'propresenter' });
  assert.equal(incomplete.status, 409);
  assert.match(incomplete.body.error, /Link every included item/);
  assert.equal(app.slides.info().mode, 'pco');
  const readsAfterLinking = slideReads;
  const earlyArm = await post('slide-advance/arm', { ...selection, mode: 'hybrid' });
  assert.equal(earlyArm.status, 200);
  assert.equal(earlyArm.body.timerDiagnostics.slideAdvance.mode, 'hybrid');
  assert.equal(earlyArm.body.timerDiagnostics.slideAdvance.waitingForStart, true);
  index = 1;
  await app.slides.poll();
  assert.equal(slideReads, readsAfterLinking);
  index = 2;
  fixture.now = scheduledStart - 1;
  await app.live.poll();
  await app.slides.poll();
  assert.ok(slideReads > readsAfterLinking); // A read-only baseline near start.
  assert.equal(commandCount, 0);
  assert.equal(app.store.state.slideStart, undefined);

  fixture.now = scheduledStart;
  await app.live.poll();
  await app.slides.poll(); // The pre-service slide is only the first post-start observation.
  await app.slides.poll();
  assert.equal(commandCount, 0);
  assert.equal(app.slides.info().armed, true);
  assert.equal(app.slides.info().waitingForStart, false);
  assert.equal(app.store.state.slideStart, undefined);
  await post('slide-advance/disarm', {});
  app.store.update(state => {
    const link = state.slideLinks[state.service.id + ':1'];
    state.slideStart = { key: slideCueKey(state.service, link), at: new Date(scheduledStart - 1).toISOString() };
  });
  assert.equal((await send('/api/display')).body.service.slideTriggered, undefined);

  index = 0;
  await app.slides.poll();
  index = 1;
  await app.slides.poll();
  const first = (await send('/api/display')).body.service;
  assert.equal(first.slideTriggered, true);
  assert.notEqual(first.liveStart, service.liveStart);
  index = 2;
  await app.slides.poll();
  assert.equal(commandCount, 0);
  assert.equal((await send('/api/slide-advance/arm', selection)).status, 401);
  assert.equal((await post('slide-advance/arm', selection)).status, 200);
  await app.slides.poll(); // The slide that was already active when armed cannot advance.
  index = 3;
  await app.slides.poll(); // A later item cannot skip the exact next cue.
  assert.equal(commandCount, 0);
  index = 2;
  await app.slides.poll();
  await app.slides.poll();
  assert.equal(commandCount, 1);
  await app.live.poll();
  assert.equal((await send('/api/display')).body.service.currentItemId, '2');
  assert.equal(app.slides.info().armed, true);

  permission = false;
  index = 3;
  await app.slides.poll();
  assert.equal(commandCount, 1);
  assert.equal(app.slides.info().armed, false);
  assert.match(app.slides.info().message, /does not currently have Live control/);
  permission = true;
  index = 2;
  await post('slide-advance/arm', selection);
  remoteNext = '313'; // Same plan item in the later gathering.
  index = 3;
  await app.slides.poll();
  assert.equal(commandCount, 1);
  assert.equal(app.slides.info().armed, false);

  remoteNext = '303';
  index = 2;
  assert.equal((await post('slide-advance/arm', selection)).status, 200);
  fixture.advance('304', fixture.now); // A manual advance wins before fresh verification.
  index = 3;
  await app.slides.poll();
  assert.equal(commandCount, 1);
  assert.equal(app.slides.info().armed, false);
  fixture.advance('302', fixture.now);
  await app.live.poll();

  remoteNext = '303';
  index = 2;
  await post('slide-advance/arm', selection);
  failPost = true;
  index = 3;
  await app.slides.poll();
  await app.slides.poll();
  assert.equal(commandCount, 2);
  assert.equal(app.slides.info().armed, false);
  assert.equal(fixture.current, '302');

  // Full control uses the same confirmed next-item command and stops if a plan edit leaves a gap.
  failPost = false;
  await addLink('4', 4);
  await addLink('5', 0);
  index = 2;
  const full = await post('slide-advance/arm', { ...selection, mode: 'propresenter' });
  assert.equal(full.status, 200);
  assert.equal(full.body.timerDiagnostics.slideAdvance.mode, 'propresenter');
  index = 3;
  await app.slides.poll();
  assert.equal(commandCount, 3);
  assert.equal(fixture.current, '303');
  await app.live.poll();
  app.store.update(state => { state.service.items.push({ id: '9', title: 'New announcement' }); });
  remoteNext = '304';
  index = 4;
  await app.slides.poll();
  assert.equal(commandCount, 3);
  assert.equal(app.slides.info().mode, 'pco');
  assert.match(app.slides.info().message, /needs a slide link/);

  fixture.now += 11000;
  fixture.times[0].attributes.starts_at = null;
  await app.live.poll();
  assert.equal(app.slides.info().ready, false);
  assert.equal((await post('slide-advance/arm', selection)).status, 409);
  assert.equal(commandCount, 3);
});


test('an armed first slide may advance only with fresh evidence on both sides of the scheduled start', async t => {
  const startsAt = Date.parse('2026-11-22T17:30:00Z');
  const address = 'http://172.16.50.30:50001';
  const deck = 'presentation';
  const held = 'held';
  const target = 'linked';
  const scenarios = [
    { name: 'new linked slide at start', before: -1000, after: 0, first: held, sends: 1 },
    { name: 'held rehearsal slide is suppressed', before: -1000, after: 0, first: target, sends: 0 },
    { name: 'old pre-start observation is ignored', before: -3001, after: 0, first: held, sends: 0 },
    { name: 'first observation after the buffer is a baseline', before: -1000, after: 3001, first: held, sends: 0 },
    { name: 'a delayed PCO check cannot send outside the buffer', before: -1000, after: 1000, first: held, delay: 2100, sends: 0 },
  ];
  for (const scenario of scenarios) await t.test(scenario.name, async sub => {
    let now = startsAt - 5000;
    let slide;
    let sent = 0;
    const service = {
      id: 'pco:900:10:20', source: 'pco', timeId: '30', status: 'live', connected: true,
      scheduledStart: new Date(startsAt).toISOString(), currentItemId: '1', activeItemTimeId: '301',
      liveStart: new Date(startsAt - 10000).toISOString(), lastSuccessAt: new Date(now).toISOString(),
      items: [{id:'1'}, {id:'2'}],
    };
    const store = { state: { service, pcoSelection: { ...SELECTION, organizationId: '900' },
      slideLinks: { [service.id + ':2']: { address, presentationId: deck, slideId: target } } } };
    const prop = { address: () => address,
      activeSlide: async () => ({ presentationId: deck, slideId: slide }) };
    const live = { ready: () => true, advanceFromSlide: async (expected, verify, stillArmed) => {
      assert.equal(expected.nextId, '2');
      assert.ok(await verify());
      now += scenario.delay ?? 0;
      if (stillArmed()) sent++;
      else throw Object.assign(new Error('The buffered cue expired.'), { status: 409 });
    } };
    const cues = new SlideCues(store, prop, live, { now: () => now });
    clearInterval(cues.timer);
    sub.after(() => cues.close());
    await cues.arm({ serviceId: service.id, timeId: service.timeId }, () => true);
    slide = scenario.first;
    now = startsAt + scenario.before;
    await cues.poll();
    assert.equal(sent, 0);
    assert.equal(cues.info().awaitingBaseline, true);
    slide = target;
    now = startsAt + scenario.after;
    await cues.poll();
    await cues.poll();
    assert.equal(sent, scenario.sends);
  });
});
