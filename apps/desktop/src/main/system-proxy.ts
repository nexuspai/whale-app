const PROBE_URL = 'https://gamma-api.polymarket.com'

/**
 * Whale has no proxy setting of its own. It only follows the network configuration the
 * operating system already has, the way a browser does, and expresses it in the environment
 * variables Node's fetch understands. Anything Node cannot use (PAC scripts, SOCKS) is ignored
 * and requests simply go out directly.
 */
export function proxyEnvFromResolveProxy(result: string): Record<string, string> {
  const first = result.split(';')[0]?.trim() ?? ''
  const [kind, host] = first.split(/\s+/)
  if (!kind || !host || (kind !== 'PROXY' && kind !== 'HTTPS')) {
    return {}
  }
  const base = `${kind === 'HTTPS' ? 'https' : 'http'}://${host}`
  return {
    HTTP_PROXY: base,
    HTTPS_PROXY: base,
    http_proxy: base,
    https_proxy: base,
    NO_PROXY: 'localhost,127.0.0.1',
    NODE_USE_ENV_PROXY: '1'
  }
}

/** Asks Chromium what proxy the system uses for Polymarket. Never throws. */
export async function systemProxyEnv(
  resolveProxy: (url: string) => Promise<string>
): Promise<Record<string, string>> {
  try {
    return proxyEnvFromResolveProxy(await resolveProxy(PROBE_URL))
  } catch {
    return {}
  }
}
