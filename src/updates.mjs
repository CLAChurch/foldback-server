import { randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, linkSync, openSync, readSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const repository = 'CLAChurch/foldback-server';
const releases = `https://api.github.com/repos/${repository}/releases?per_page=30`;
const parts = version => /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(version)?.slice(1).map(Number);

function compare(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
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
    const response = await fetchImpl(releases, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Foldback-Server' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('GitHub release lookup failed');
    const results = await response.json();
    if (!Array.isArray(results)) throw new Error('Invalid GitHub release response');

    let latest = installed;
    let update = null;
    for (const release of results) {
      const tag = release?.tag_name;
      const version = typeof tag === 'string' && tag.startsWith('v') && parts(tag);
      if (!version || release.draft !== false || compare(version, latest) <= 0) continue;
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const hasAsset = name => assets.some(asset => asset?.name === name && asset.state === 'uploaded');
      if (!hasAsset('update.json') || !hasAsset(`foldback-server-${tag.slice(1)}-update.tar.gz`)) continue;
      latest = version;
      update = {
        tag,
        prerelease: release.prerelease === true,
        url: `https://github.com/${repository}/releases/tag/${tag}`,
        command: `sudo foldback-update --repository ${repository} --install ${tag}`,
      };
    }
    cached = { installedVersion, update };
    expiresAt = Date.now() + 60000;
    return cached;
  }

  return async () => {
    if (Date.now() < expiresAt) return cached;
    pending ??= check().finally(() => { pending = null; });
    return pending;
  };
}
