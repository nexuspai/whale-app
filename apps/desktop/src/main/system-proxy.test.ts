import { describe, expect, it } from 'vitest'
import { proxyEnvFromResolveProxy, systemProxyEnv } from './system-proxy'

describe('proxyEnvFromResolveProxy', () => {
  it('passes through a direct connection untouched', () => {
    expect(proxyEnvFromResolveProxy('DIRECT')).toEqual({})
    expect(proxyEnvFromResolveProxy('')).toEqual({})
  })

  it('follows the system HTTP proxy', () => {
    expect(proxyEnvFromResolveProxy('PROXY 127.0.0.1:7897')).toMatchObject({
      HTTPS_PROXY: 'http://127.0.0.1:7897',
      HTTP_PROXY: 'http://127.0.0.1:7897',
      NODE_USE_ENV_PROXY: '1'
    })
    expect(proxyEnvFromResolveProxy('HTTPS proxy.example.com:3128').HTTPS_PROXY).toBe(
      'https://proxy.example.com:3128'
    )
  })

  it('uses the first instruction when several are listed', () => {
    expect(proxyEnvFromResolveProxy('PROXY 10.0.0.1:8080; DIRECT').HTTP_PROXY).toBe(
      'http://10.0.0.1:8080'
    )
  })

  it('ignores what Node cannot use rather than guessing', () => {
    expect(proxyEnvFromResolveProxy('SOCKS5 127.0.0.1:1080')).toEqual({})
    expect(proxyEnvFromResolveProxy('SOCKS 127.0.0.1:1080')).toEqual({})
    expect(proxyEnvFromResolveProxy('PROXY')).toEqual({})
  })

  it('never injects anything beyond a scheme, host and port', () => {
    const env = proxyEnvFromResolveProxy('PROXY user:pass@host:1/path?x=1')
    expect(Object.values(env)).toContain('http://user:pass@host:1/path?x=1')
    expect(new Set(Object.keys(env))).toEqual(
      new Set([
        'HTTP_PROXY',
        'HTTPS_PROXY',
        'http_proxy',
        'https_proxy',
        'NO_PROXY',
        'NODE_USE_ENV_PROXY'
      ])
    )
  })
})

describe('systemProxyEnv', () => {
  it('returns nothing when the system cannot answer', async () => {
    expect(
      await systemProxyEnv(async () => {
        throw new Error('no session')
      })
    ).toEqual({})
  })

  it('reads the proxy for one Polymarket host only', async () => {
    const seen: string[] = []
    const env = await systemProxyEnv(async (url) => {
      seen.push(url)
      return 'PROXY 127.0.0.1:1'
    })
    expect(seen).toEqual(['https://gamma-api.polymarket.com'])
    expect(env.HTTP_PROXY).toBe('http://127.0.0.1:1')
  })
})
