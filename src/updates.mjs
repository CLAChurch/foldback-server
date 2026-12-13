import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, linkSync, openSync, readFileSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAMPUS_ZONE } from './model.mjs';

const repository = 'CLAChurch/foldback-server';
const releases = `https://api.github.com/repos/${repository}/releases`;
const parts = version => /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(version)?.slice(1).map(Number);
const day = 24 * 60 * 60 * 1000;
const campusClock = new Intl.DateTimeFormat('en-GB', { timeZone: CAMPUS_ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

function compare(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function updateRelease(release) {
  const tag = release?.tag_name;
  if (release?.draft !== false || typeof tag !== 'string' || !tag.startsWith('v') || !parts(tag)) return null;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const manifests = assets.filter(asset => ['update.json', 'update-v2.json'].includes(asset?.name));
  if (manifests.length !== 1 || manifests[0].state !== 'uploaded' ||
      !assets.some(asset => asset?.name === `foldback-server-${tag.slice(1)}-update.tar.gz` && asset.state === 'uploaded')) return null;
  const notes = typeof release.body === 'string' ? release.body.trim().slice(0, 24000) : '';
  return { tag, version: parts(tag), prerelease: release.prerelease === true, staged: manifests[0].name === 'update-v2.json', notes };
}

function readJob(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 1024) return null;
    const bytes = Buffer.alloc(1024);
    const job = JSON.parse(bytes.toString('utf8', 0, readSync(fd, bytes)));
    if (typeof job?.id !== 'string' || !/^[a-f0-9-]{36}$/.test(job.id) ||
        typeof job.tag !== 'string' || !parts(job.tag) || !Number.isSafeInteger(job.at)) return null;
    return { id: job.id, tag: job.tag, at: job.at, state: job.state };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function createPanelUpdater(directory, runtime) {
  const queuePath = join(directory, 'web-update-request.json');
  const status = () => {
    if (!runtime || !existsSync(runtime)) return { available: false, job: null };
    const result = readJob(join(runtime, 'status.json'));
    const queued = readJob(queuePath);
    const pending = queued && Date.now() - queued.at < 30000 ? { ...queued, state: 'queued' } : null;
    const job = result?.state === 'installing' || (pending && pending.id === result?.id)
      ? result : pending ?? result;
    return { available: true, job };
  };
  const enqueue = (tag, maintenanceFor) => {
    const current = status();
    if (!current.available) throw Object.assign(new Error('Panel installation is unavailable on this appliance.'), { status: 503 });
    if (['queued', 'installing'].includes(current.job?.state)) {
      throw Object.assign(new Error('An update is already in progress.'), { status: 409 });
    }
    const job = { id: randomUUID(), tag, at: Date.now() };
    const incoming = join(directory, `.update-${job.id}.tmp`);
    try {
      writeFileSync(incoming, JSON.stringify({ ...job, maintenanceFor }), { flag: 'wx', mode: 0o600 });
      linkSync(incoming, queuePath);
    } catch (error) {
      if (error.code === 'EEXIST') throw Object.assign(new Error('An update is already queued.'), { status: 409 });
      throw error;
    } finally {
      unlinkSync(incoming, { throwIfNoEntry: false });
    }
    return { ...job, state: 'queued' };
  };
  return { status, enqueue };
}

export function createUpdateCheck(installedVersion, fetchImpl = fetch) {
  let pending;
  let cached;
  let expiresAt = 0;
  const installed = parts(installedVersion);

  async function check() {
    const options = {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Foldback-Server' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    };
    const response = await fetchImpl(releases + '?per_page=30', options);
    if (!response.ok) throw new Error('GitHub release lookup failed');
    const results = await response.json();
    if (!Array.isArray(results)) throw new Error('Invalid GitHub release response');

    const candidates = results.map(updateRelease)
      .filter(release => release && compare(release.version, installed) > 0)
      .sort((a, b) => compare(b.version, a.version));
    let next = candidates[0];
    const targetTag = next?.tag;
    let update = null;
    let blockingRelease;
    while (next?.staged) {
      const manifestUrl = `https://github.com/${repository}/releases/download/${next.tag}/update-v2.json`;
      const manifestResponse = await fetchImpl(manifestUrl, { ...options, redirect: 'follow' });
      if (!manifestResponse.ok) throw new Error('Could not read the update prerequisites');
      const manifest = await manifestResponse.json();
      const minimumTag = `v${manifest?.minimumInstalledVersion}`;
      const minimum = parts(minimumTag);
      if (manifest?.format !== 2 || manifest.application !== 'foldback-server' ||
          manifest.version !== next.tag.slice(1) || typeof manifest.minimumInstalledVersion !== 'string' ||
          !minimum || compare(minimum, next.version) >= 0) {
        throw new Error('Invalid update prerequisite manifest');
      }
      if (compare(installed, minimum) >= 0) break;
      next = candidates.find(release => release.tag === minimumTag);
      if (!next) {
        const prerequisite = await fetchImpl(`${releases}/tags/${minimumTag}`, options);
        if (!prerequisite.ok && prerequisite.status !== 404) throw new Error('Could not check the prerequisite release');
        if (prerequisite.ok) next = updateRelease(await prerequisite.json());
      }
      if (next?.tag !== minimumTag) {
        blockingRelease = minimumTag;
        next = null;
      }
    }
    if (next) {
      const { tag, prerelease, notes } = next;
      update = {
        tag,
        prerelease,
        url: `https://github.com/${repository}/releases/tag/${tag}`,
        command: `sudo foldback-update --repository ${repository} --install ${tag}`,
        ...(notes ? { notes } : {}),
        ...(tag !== targetTag ? { targetTag } : {}),
      };
    }
    cached = { installedVersion, update, ...(blockingRelease ? { blockingRelease, targetTag } : {}) };
    expiresAt = Date.now() + 60000;
    return cached;
  }

  return async () => {
    if (Date.now() < expiresAt) return cached;
    pending ??= check().finally(() => { pending = null; });
    return pending;
  };
}

export function createUpdateMonitor(checkRelease, { directory, installedVersion, onChange, onScheduledError, now = Date.now, schedule = setTimeout }) {
  const path = join(directory, 'update-availability.json');
  let result = null;
  let saved = '';
  let timer;
  let closed = false;
  try {
    const snapshot = readFileSync(path, 'utf8');
    const previous = JSON.parse(snapshot);
    if (previous?.installedVersion === installedVersion) {
      result = previous;
      saved = snapshot;
    }
  } catch { /* A missing or damaged cache will be replaced by the next successful check. */ }

  async function check() {
    const next = await checkRelease();
    if (closed) return next;
    const snapshot = JSON.stringify(next);
    if (snapshot !== saved) {
      try {
        writeFileSync(`${path}.tmp`, snapshot, { mode: 0o600 });
        renameSync(`${path}.tmp`, path);
        saved = snapshot;
      } catch (error) {
        console.warn('Could not save the update check result:', error.message);
      }
    }
    if (next !== result) {
      result = next;
      onChange(next);
    }
    return next;
  }

  function scheduleNext() {
    const time = now();
    const [hour, minute, second] = campusClock.format(time).split(':').map(Number);
    // The campus clock has a fixed offset, so its days always have 24 hours.
    const elapsed = ((hour * 60 + minute) * 60 + second) * 1000 + time % 1000;
    const untilTwo = 2 * 60 * 60 * 1000 - elapsed;
    timer = schedule(async () => {
      if (closed) return;
      scheduleNext();
      try { await check(); }
      catch (error) {
        console.warn('Scheduled update check failed:', error.message);
        if (!closed) onScheduledError?.();
      }
    }, untilTwo > 0 ? untilTwo : untilTwo + day);
    timer.unref();
  }

  scheduleNext();
  return { check, status: () => result, close: () => { closed = true; clearTimeout(timer); } };
}
