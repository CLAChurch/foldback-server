const repository = 'CLAChurch/foldback-server';
const releases = `https://api.github.com/repos/${repository}/releases?per_page=30`;
const parts = version => /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/.exec(version)?.slice(1).map(Number);

function compare(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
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
