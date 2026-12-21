/**
 * Cloudflare Pages Function: /tournament/*
 * Serves Tournament Manifest and immutable mod/resource-pack archives with CORS & edge caching.
 */

export async function onRequest(context) {
  const { request, params, next } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type, Accept, Cache-Control, If-None-Match',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  const pathSegments = params.path || [];
  const filename = pathSegments.join('/');

  if (!filename || filename === '') {
    return new Response(
      JSON.stringify(
        {
          service: 'MCW Tournament Distribution Channel',
          channel: 'official',
          manifest_url: '/tournament/manifest.json',
          fallback_manifest_url:
            'https://raw.githubusercontent.com/mahiru7229/mcw-download/main/public/tournament/manifest.json',
        },
        null,
        2,
      ),
      {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*',
          'X-MCW-Tournament-Channel': 'active',
          'X-MCW-Edge-Colo': request.cf?.colo || 'UNKNOWN',
        },
      },
    );
  }

  const response = await next();
  if (response.status === 200 || response.status === 206) {
    const newHeaders = new Headers(response.headers);
    newHeaders.set('Access-Control-Allow-Origin', '*');
    newHeaders.set('X-MCW-Tournament-Channel', 'active');
    newHeaders.set('X-MCW-Edge-Colo', request.cf?.colo || 'UNKNOWN');

    if (filename.endsWith('.json')) {
      newHeaders.set(
        'Cache-Control',
        'public, max-age=60, s-maxage=60, stale-while-revalidate=30',
      );
    } else {
      newHeaders.set('Cache-Control', 'public, max-age=2592000, immutable');
    }

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: newHeaders,
    });
  }

  return response;
}
