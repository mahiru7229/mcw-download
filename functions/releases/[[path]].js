/**
 * Cloudflare Pages Function: /releases/*
 * Edge Cache Proxy & Dynamic Release Manifest Sync for MCW Launcher (Rust Primary + Python Legacy)
 */

const EDITIONS = {
  rust: {
    id: 'rust',
    repo: 'mahiru7229/mcw-launcher-rust',
    cdnPrefix: '/releases/rust',
    namePrefix: 'MCW Launcher: Rust Edition',
  },
  python: {
    id: 'python',
    repo: 'mahiru7229/mcw-launcher',
    coreRepo: 'mahiru7229/mcw-launcher-core',
    cdnPrefix: '/releases',
    namePrefix: 'MCW Launcher',
  },
};

const USER_AGENT = 'MCW-Launcher-CDN-Proxy/2.0 (+https://mcwlauncher.pages.dev)';

function isNewer(tagA, tagB) {
  if (!tagA) return false;
  if (!tagB) return true;
  const cleanA = String(tagA).replace(/^v/i, '');
  const cleanB = String(tagB).replace(/^v/i, '');
  const parse = (v) => {
    const [main, ...preParts] = v.split('-');
    const parts = (main || '').split('.').map((n) => parseInt(n, 10) || 0);
    return { parts, pre: preParts.join('-') || '' };
  };
  const pa = parse(cleanA);
  const pb = parse(cleanB);
  for (let i = 0; i < Math.max(pa.parts.length, pb.parts.length); i++) {
    const na = pa.parts[i] || 0;
    const nb = pb.parts[i] || 0;
    if (na > nb) return true;
    if (na < nb) return false;
  }
  if (!pa.pre && pb.pre) return true;
  if (pa.pre && !pb.pre) return false;
  return pa.pre.localeCompare(pb.pre, undefined, { numeric: true }) > 0;
}

function extractSha256(asset) {
  const raw = String(asset?.sha256 || asset?.digest || '').trim().toLowerCase();
  if (raw.startsWith('sha256:') && raw.length === 71) {
    return raw.slice(7);
  }
  if (/^[0-9a-f]{64}$/.test(raw)) {
    return raw;
  }
  return undefined;
}

function normalizeGitHubRelease(release, origin, cfg) {
  const tag = String(release?.tag_name || '').trim();

  const assets = Array.isArray(release?.assets)
    ? release.assets
        .filter((a) => a && a.name)
        .map((a) => {
          const cdnUrl = `${origin}${cfg.cdnPrefix}/${tag}/${a.name}`;
          const ghUrl =
            a.browser_download_url ||
            `https://github.com/${cfg.repo}/releases/download/${tag}/${encodeURIComponent(a.name)}`;
          const sha256 = extractSha256(a);
          const normalizedAsset = {
            name: a.name,
            size: Number(a.size || 0),
            browser_download_url: cdnUrl,
            mirror_urls: ghUrl && ghUrl !== cdnUrl ? [ghUrl] : [],
          };
          if (sha256) {
            normalizedAsset.sha256 = sha256;
          }
          return normalizedAsset;
        })
    : [];

  const bodyText = String(release?.body || release?.notes || '').trim();
  const rawName = String(release?.name || '').trim();
  return {
    tag_name: tag,
    name: rawName || `${cfg.namePrefix} ${tag}`,
    notes: bodyText,
    body: bodyText,
    html_url: release?.html_url || `https://github.com/${cfg.repo}/releases/tag/${tag}`,
    published_at: release?.published_at || new Date().toISOString(),
    prerelease: Boolean(release?.prerelease),
    draft: Boolean(release?.draft),
    assets,
  };
}

function jsonErrorResponse(status, payload, request) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-MCW-CDN-Cache': 'BYPASS',
      'X-MCW-Edge-Colo': request.cf?.colo || 'UNKNOWN',
    },
  });
}

async function buildEditionReleases(context, origin, cfg) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
  };
  if (context.env?.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${context.env.GITHUB_TOKEN}`;
  }

  let ghRes;
  try {
    ghRes = await fetch(`https://api.github.com/repos/${cfg.repo}/releases?per_page=15`, {
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 504 : 502,
      error: isAbort
        ? `GitHub API request timed out after 8000ms for ${cfg.repo}`
        : `Network error contacting GitHub API for ${cfg.repo}: ${err?.message || 'Unknown error'}`,
      repo: cfg.repo,
    };
  } finally {
    clearTimeout(timeoutId);
  }

  if (!ghRes.ok) {
    let upstreamMessage = ghRes.statusText || '';
    try {
      const errBody = await ghRes.json();
      if (errBody?.message) {
        upstreamMessage = String(errBody.message);
      }
    } catch (_) {
      // Ignore non-JSON error body
    }
    return {
      ok: false,
      status: ghRes.status,
      error: `GitHub API HTTP ${ghRes.status}${upstreamMessage ? `: ${upstreamMessage}` : ''}`,
      repo: cfg.repo,
    };
  }

  let ghList;
  try {
    ghList = await ghRes.json();
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: `Invalid JSON from GitHub API for ${cfg.repo}: ${err?.message || 'Parse error'}`,
      repo: cfg.repo,
    };
  }

  if (!Array.isArray(ghList)) {
    return {
      ok: false,
      status: 502,
      error: `GitHub API returned non-array payload for ${cfg.repo}`,
      repo: cfg.repo,
    };
  }

  const liveReleases = [];
  for (const ghRelease of ghList) {
    if (!ghRelease || ghRelease.draft || !ghRelease.tag_name) continue;
    const normalized = normalizeGitHubRelease(ghRelease, origin, cfg);
    if (normalized.assets.length > 0) {
      liveReleases.push(normalized);
    }
  }

  if (liveReleases.length === 0) {
    return {
      ok: false,
      status: 502,
      error: `No non-draft GitHub releases with downloadable assets found for ${cfg.repo}`,
      repo: cfg.repo,
    };
  }

  const sortedReleases = liveReleases.sort((a, b) =>
    isNewer(a.tag_name, b.tag_name) ? -1 : isNewer(b.tag_name, a.tag_name) ? 1 : 0
  );

  return {
    ok: true,
    releases: sortedReleases,
    manifestSource: 'github-live-edge',
    updatedAt: sortedReleases[0].published_at,
  };
}

async function handleEditionManifest(context, cfg) {
  const { request } = context;
  const url = new URL(request.url);
  const origin = url.origin;
  const forceRefresh = url.searchParams.get('refresh') === '1';

  const cache = caches.default;
  const cachePath = `${cfg.cdnPrefix}/manifest.json`;
  const cacheKey = new Request(new URL(cachePath, origin).toString(), { method: 'GET' });

  if (!forceRefresh && request.method === 'GET') {
    const cached = await cache.match(cacheKey);
    if (cached && cached.ok) {
      const hit = new Response(cached.body, cached);
      hit.headers.set('X-MCW-CDN-Cache', 'HIT');
      hit.headers.set('X-MCW-Edge-Colo', request.cf?.colo || 'UNKNOWN');
      return hit;
    }
  }

  const result = await buildEditionReleases(context, origin, cfg);
  if (!result.ok) {
    return jsonErrorResponse(
      502,
      {
        error: result.error,
        edition: cfg.id,
        repository: cfg.repo,
        upstream_status: result.status || null,
      },
      request
    );
  }

  const { releases, manifestSource, updatedAt } = result;

  const payload = {
    schema_version: 1,
    service: 'mcw-releases-network',
    edition: cfg.id,
    repository: cfg.repo,
    updated_at: updatedAt,
    releases,
  };

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Cache-Control': 'public, max-age=60, s-maxage=120, stale-while-revalidate=60',
    'X-MCW-CDN-Cache': 'MISS',
    'X-MCW-Manifest-Source': manifestSource,
    'X-MCW-Edge-Colo': request.cf?.colo || 'UNKNOWN',
  });

  const response = new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers,
  });

  if (request.method === 'GET' && releases.length > 0) {
    context.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}

async function handleCatalogRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const origin = url.origin;
  const forceRefresh = url.searchParams.get('refresh') === '1';

  const cache = caches.default;
  const cacheKey = new Request(new URL('/releases/catalog.json', origin).toString(), { method: 'GET' });

  if (!forceRefresh && request.method === 'GET') {
    const cached = await cache.match(cacheKey);
    if (cached && cached.ok) {
      const hit = new Response(cached.body, cached);
      hit.headers.set('X-MCW-CDN-Cache', 'HIT');
      hit.headers.set('X-MCW-Edge-Colo', request.cf?.colo || 'UNKNOWN');
      return hit;
    }
  }

  const [rustResult, pythonResult] = await Promise.all([
    buildEditionReleases(context, origin, EDITIONS.rust),
    buildEditionReleases(context, origin, EDITIONS.python),
  ]);

  if (!rustResult.ok) {
    return jsonErrorResponse(
      502,
      {
        error: 'Failed to fetch live releases from GitHub',
        errors: {
          rust: rustResult.error,
          python: pythonResult.ok ? null : pythonResult.error,
        },
        upstream_status: {
          rust: rustResult.status || null,
          python: pythonResult.ok ? 200 : pythonResult.status || null,
        },
      },
      request
    );
  }

  const payload = {
    schema_version: 2,
    service: 'mcw-releases-network',
    primary_edition: 'rust',
    updated_at: rustResult.updatedAt || (pythonResult.ok ? pythonResult.updatedAt : null) || new Date().toISOString(),
    editions: {
      rust: {
        repo: EDITIONS.rust.repo,
        releases: rustResult.releases,
      },
      python: pythonResult.ok
        ? {
            repo: EDITIONS.python.repo,
            releases: pythonResult.releases,
          }
        : {
            repo: EDITIONS.python.repo,
            releases: [],
            error: pythonResult.error,
          },
    },
  };

  const cacheControl = pythonResult.ok
    ? 'public, max-age=60, s-maxage=120, stale-while-revalidate=60'
    : 'no-store, no-cache, must-revalidate';

  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Cache-Control': cacheControl,
    'X-MCW-CDN-Cache': 'MISS',
    'X-MCW-Manifest-Source': pythonResult.ok
      ? `${rustResult.manifestSource}+${pythonResult.manifestSource}`
      : `${rustResult.manifestSource}+python-error`,
    'X-MCW-Edge-Colo': request.cf?.colo || 'UNKNOWN',
  });

  const response = new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers,
  });

  if (request.method === 'GET' && rustResult.ok && pythonResult.ok) {
    context.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}

async function proxyReleaseAsset(context, cfg, tag, filenameSegments) {
  const { request } = context;
  const filename = filenameSegments.join('/');
  const safeBasename = filenameSegments[filenameSegments.length - 1].replace(/["\r\n]/g, '_');

  let repo = cfg.repo;
  if (
    cfg.coreRepo &&
    (filename.toLowerCase().includes('mcw_core') || filename.toLowerCase().includes('mcw-core'))
  ) {
    repo = cfg.coreRepo;
  }

  const encodedPath = filenameSegments.map((s) => encodeURIComponent(s)).join('/');
  const upstreamUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodedPath}`;

  const cache = caches.default;
  const cacheKeyUrl = new URL(request.url);
  cacheKeyUrl.search = '';
  const cacheKey = new Request(cacheKeyUrl.toString(), { method: 'GET' });

  const isRangeRequest = request.headers.has('range');
  const isGetRequest = request.method === 'GET';

  if (!isRangeRequest && isGetRequest) {
    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      const response = new Response(cachedResponse.body, cachedResponse);
      response.headers.set('X-MCW-CDN-Cache', 'HIT');
      response.headers.set('X-MCW-Edge-Colo', request.cf?.colo || 'UNKNOWN');
      return response;
    }
  }

  const upstreamHeaders = {
    'User-Agent': USER_AGENT,
    Accept: '*/*',
  };
  if (isRangeRequest) {
    upstreamHeaders.Range = request.headers.get('range');
  }

  try {
    const upstreamResponse = await fetch(upstreamUrl, {
      method: request.method,
      headers: upstreamHeaders,
      redirect: 'follow',
    });

    if (!upstreamResponse.ok && upstreamResponse.status !== 206) {
      return new Response(
        JSON.stringify(
          {
            error: 'Release asset not found on upstream GitHub',
            status: upstreamResponse.status,
            tag,
            filename,
            upstream_repo: repo,
            upstream_url: upstreamUrl,
          },
          null,
          2
        ),
        {
          status: upstreamResponse.status,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
          },
        }
      );
    }

    const headers = new Headers(upstreamResponse.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set(
      'Access-Control-Expose-Headers',
      'Content-Length, Content-Range, Accept-Ranges, Content-Disposition'
    );
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Disposition', `attachment; filename="${safeBasename}"`);
    headers.set('X-MCW-CDN-Cache', 'MISS');
    headers.set('X-MCW-Edge-Colo', request.cf?.colo || 'UNKNOWN');
    headers.set('X-MCW-Upstream-Repo', repo);
    headers.set('Cache-Control', 'public, max-age=2592000, s-maxage=2592000, immutable');

    const clientResponse = new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers,
    });

    if (!isRangeRequest && isGetRequest && upstreamResponse.status === 200) {
      context.waitUntil(cache.put(cacheKey, clientResponse.clone()));
    }

    return clientResponse;
  } catch (err) {
    return new Response(
      JSON.stringify(
        {
          error: 'Upstream gateway error fetching release asset',
          message: err.message,
          target: upstreamUrl,
        },
        null,
        2
      ),
      {
        status: 502,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        },
      }
    );
  }
}

export async function onRequest(context) {
  const { request, params, next } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Accept, Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  const pathSegments = params.path || [];
  let cleanSegments = [...pathSegments];
  if (cleanSegments[0]?.toLowerCase() === 'download') {
    cleanSegments.shift();
  }

  // Unified Rust + Python release catalog
  if (cleanSegments.length === 1 && cleanSegments[0].toLowerCase() === 'catalog.json') {
    return handleCatalogRequest(context);
  }

  // Rust Edition routes (/releases/rust/manifest.json and /releases/rust/:tag/:filename)
  if (cleanSegments[0]?.toLowerCase() === 'rust') {
    const rustSub = cleanSegments.slice(1);
    if (rustSub.length === 1 && rustSub[0].toLowerCase() === 'manifest.json') {
      return handleEditionManifest(context, EDITIONS.rust);
    }
    if (rustSub.length >= 2) {
      return proxyReleaseAsset(context, EDITIONS.rust, rustSub[0], rustSub.slice(1));
    }
  }

  // Dynamic Edge-Synced Manifest for Python (/releases/manifest.json)
  if (cleanSegments.length === 1 && cleanSegments[0].toLowerCase() === 'manifest.json') {
    return handleEditionManifest(context, EDITIONS.python);
  }

  // Legacy alias /releases/rust-manifest.json -> live Rust manifest sync
  if (cleanSegments.length === 1 && cleanSegments[0].toLowerCase() === 'rust-manifest.json') {
    return handleEditionManifest(context, EDITIONS.rust);
  }

  // Direct static JSON files in public/releases/ (excluding live-synced manifests above)
  if (cleanSegments.length === 1 && cleanSegments[0].endsWith('.json')) {
    const response = await next();
    if (response.status === 200) {
      const newHeaders = new Headers(response.headers);
      newHeaders.set('Access-Control-Allow-Origin', '*');
      newHeaders.set('Cache-Control', 'public, max-age=60, s-maxage=60, stale-while-revalidate=30');
      return new Response(response.body, {
        status: response.status,
        headers: newHeaders,
      });
    }
  }

  if (cleanSegments.length < 2) {
    return new Response(
      JSON.stringify(
        {
          error: 'Invalid release path format',
          expected_rust: '/releases/rust/<tag>/<filename>',
          expected_python: '/releases/<tag>/<filename>',
          catalog: '/releases/catalog.json',
        },
        null,
        2
      ),
      {
        status: 400,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        },
      }
    );
  }

  return proxyReleaseAsset(context, EDITIONS.python, cleanSegments[0], cleanSegments.slice(1));
}
