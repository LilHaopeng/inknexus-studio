import dns from 'dns'
import net from 'net'
import type { WebSearchProviderId } from '@shared/types'

export type LookupAddressFn = (
  hostname: string,
  options: { all: true }
) => Promise<Array<{ address: string; family: number }>>

const defaultLookup: LookupAddressFn = (hostname, options) =>
  dns.promises.lookup(hostname, options)

function parseIpv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const num = Number(part)
    if (num < 0 || num > 255) return null
    value = ((value << 8) | num) >>> 0
  }
  return value
}

function inCidr4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const base = parseIpv4ToInt(baseIp)
  if (base === null) return false
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0
  return (ipInt & mask) === (base & mask)
}

function parseIpv6ToHextets(rawIp: string): number[] | null {
  const lower = rawIp.toLowerCase()
  const doubleColonParts = lower.split('::')
  if (doubleColonParts.length > 2) return null

  const parseGroupList = (part: string): number[] | null => {
    if (!part) return []
    const tokens = part.split(':')
    const out: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null
        const v4 = parseIpv4ToInt(tok)
        if (v4 === null) return null
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff)
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null
        out.push(parseInt(tok, 16))
      }
    }
    return out
  }

  const head = parseGroupList(doubleColonParts[0] || '')
  if (!head) return null
  if (doubleColonParts.length === 1) {
    return head.length === 8 ? head : null
  }
  const tail = parseGroupList(doubleColonParts[1] || '')
  if (!tail) return null
  const missing = 8 - head.length - tail.length
  if (missing < 1) return null
  return [...head, ...new Array<number>(missing).fill(0), ...tail]
}

function hextetsToIpv4Int(hi: number, lo: number): number {
  return (((hi & 0xffff) << 16) | (lo & 0xffff)) >>> 0
}

function isBlockedIpv4Int(ipInt: number): boolean {
  return (
    inCidr4(ipInt, '0.0.0.0', 8) ||
    inCidr4(ipInt, '10.0.0.0', 8) ||
    inCidr4(ipInt, '100.64.0.0', 10) ||
    inCidr4(ipInt, '127.0.0.0', 8) ||
    inCidr4(ipInt, '169.254.0.0', 16) ||
    inCidr4(ipInt, '172.16.0.0', 12) ||
    inCidr4(ipInt, '192.0.0.0', 24) ||
    inCidr4(ipInt, '192.168.0.0', 16) ||
    inCidr4(ipInt, '198.18.0.0', 15) ||
    inCidr4(ipInt, '224.0.0.0', 4) ||
    inCidr4(ipInt, '240.0.0.0', 4)
  )
}

function isBlockedIpv4(ip: string): boolean {
  const ipInt = parseIpv4ToInt(ip)
  if (ipInt === null) return true
  return isBlockedIpv4Int(ipInt)
}

/**
 * Checks whether an IPv4 or IPv6 literal belongs to loopback, link-local,
 * private, CGNAT, multicast, or unspecified address ranges (SSRF protection).
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const clean = (rawIp || '').trim().replace(/^\[|\]$/g, '').split('%')[0]
  if (!clean) return true
  const ipVer = net.isIP(clean)
  if (ipVer === 4) {
    return isBlockedIpv4(clean)
  }
  if (ipVer === 6) {
    const h = parseIpv6ToHextets(clean)
    if (!h) return true
    const allFirstSixZero = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0
    // :: (unspecified) and ::1 (loopback) in any condensed/expanded notation
    if (allFirstSixZero && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true
    // IPv4-compatible IPv6 (::/96)
    if (allFirstSixZero) {
      return isBlockedIpv4Int(hextetsToIpv4Int(h[6], h[7]))
    }
    // IPv4-mapped IPv6 (::ffff:0:0/96)
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
      return isBlockedIpv4Int(hextetsToIpv4Int(h[6], h[7]))
    }
    // IPv4-translated IPv6 (::ffff:0:0:0/96)
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
      return isBlockedIpv4Int(hextetsToIpv4Int(h[6], h[7]))
    }
    // NAT64 well-known & local-use prefixes (64:ff9b::/96, 64:ff9b:1::/48)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      return isBlockedIpv4Int(hextetsToIpv4Int(h[6], h[7]))
    }
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true
    // Discard-only (100::/64)
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true
    // Teredo (2001::/32), Benchmarking (2001:2::/48), Documentation (2001:db8::/32)
    if (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0002 || h[1] === 0x0db8)) return true
    // 6to4 (2002::/16) embedding private/reserved IPv4
    if (h[0] === 0x2002 && isBlockedIpv4Int(hextetsToIpv4Int(h[1], h[2]))) return true
    // fc00::/7 (Unique local), fe80::/10 (Link-local), fec0::/10 (Site-local), ff00::/8 (Multicast)
    if ((h[0] & 0xfe00) === 0xfc00) return true
    if ((h[0] & 0xffc0) === 0xfe80) return true
    if ((h[0] & 0xffc0) === 0xfec0) return true
    if ((h[0] & 0xff00) === 0xff00) return true
    return false
  }
  return true
}

/**
 * Validates that a URL is public HTTP/HTTPS and resolves exclusively to non-internal IPs.
 */
export async function assertSafePublicHttpUrl(
  rawUrl: string,
  lookupFn: LookupAddressFn = defaultLookup
): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL((rawUrl || '').trim())
  } catch {
    throw new Error('无效的网页 URL 地址')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`已拦截不安全协议 "${parsed.protocol}"：仅支持 http/https 公开网页访问`)
  }
  if (parsed.username || parsed.password) {
    throw new Error('已拦截包含账密凭证的 URL 地址')
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error(`已拦截内网或本机保留主机名：${host || '(empty)'}`)
  }

  if (net.isIP(host) !== 0) {
    if (isBlockedIpAddress(host)) {
      throw new Error(`已拦截内网或回环 IP 地址：${host}`)
    }
    return parsed
  }

  let resolved: Array<{ address: string; family: number }>
  try {
    resolved = await lookupFn(host, { all: true })
  } catch (err) {
    throw new Error(`域名解析失败（${host}）：${err instanceof Error ? err.message : String(err)}`)
  }

  if (!resolved || resolved.length === 0) {
    throw new Error(`域名未返回可用 IP 地址：${host}`)
  }
  for (const rec of resolved) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error(`已拦截解析到内网/保留地址（${rec.address}）的域名：${host}`)
    }
  }
  return parsed
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec)
      return Number.isFinite(code) ? String.fromCharCode(code) : _
    })
}

function stripHtmlToReadableText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = titleMatch?.[1]
    ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
    : ''
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  const text = decodeHtmlEntities(cleaned)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  return { title, text }
}

async function readResponseTextBounded(
  res: Response,
  maxBytes: number
): Promise<string> {
  if (!res.body) {
    const txt = await res.text()
    return txt.slice(0, maxBytes)
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let totalBytes = 0
  let out = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          const allowed = Math.max(0, value.byteLength - (totalBytes - maxBytes))
          if (allowed > 0) {
            out += decoder.decode(value.subarray(0, allowed), { stream: false })
          }
          await reader.cancel().catch(() => {})
          break
        }
        out += decoder.decode(value, { stream: true })
      }
    }
    out += decoder.decode()
    return out
  } finally {
    reader.releaseLock()
  }
}

export interface FetchedWebpageResult {
  url: string
  title: string
  content: string
  contentType: string
}

/**
 * Safely fetches a public webpage with SSRF validation (including redirects),
 * strict timeout (default 10s), and byte-size cap (default 512 KB).
 */
export async function fetchWebpageSafe(
  rawUrl: string,
  opts?: {
    timeoutMs?: number
    maxBytes?: number
    signal?: AbortSignal
    fetchFn?: typeof fetch
    lookupFn?: LookupAddressFn
  }
): Promise<FetchedWebpageResult> {
  const timeoutMs = opts?.timeoutMs ?? 10_000
  const maxBytes = opts?.maxBytes ?? 512 * 1024
  const fetchFn = opts?.fetchFn ?? fetch
  const lookupFn = opts?.lookupFn ?? defaultLookup

  let currentUrl = await assertSafePublicHttpUrl(rawUrl, lookupFn)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('网页请求超时（10s）')), timeoutMs)
  const onParentAbort = () => controller.abort(opts?.signal?.reason)
  opts?.signal?.addEventListener('abort', onParentAbort, { once: true })

  try {
    let response: Response | null = null
    for (let hop = 0; hop <= 3; hop++) {
      response = await fetchFn(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'InkNexusStudio/2.1 (+https://github.com/LilHaopeng/inknexus-studio)',
          Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8'
        }
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        void response.body?.cancel().catch(() => {})
        if (!location) break
        const nextUrl = new URL(location, currentUrl)
        currentUrl = await assertSafePublicHttpUrl(nextUrl.toString(), lookupFn)
        continue
      }
      break
    }

    if (!response) {
      throw new Error('未收到网页响应')
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`)
    }

    const contentType = (response.headers.get('content-type') || 'text/html').toLowerCase()
    const rawBody = await readResponseTextBounded(response, maxBytes)
    if (contentType.includes('html') || contentType.includes('xml')) {
      const { title, text } = stripHtmlToReadableText(rawBody)
      return {
        url: currentUrl.toString(),
        title,
        content: text.slice(0, 12_000),
        contentType
      }
    }
    return {
      url: currentUrl.toString(),
      title: '',
      content: rawBody.slice(0, 12_000),
      contentType
    }
  } finally {
    clearTimeout(timer)
    opts?.signal?.removeEventListener('abort', onParentAbort)
  }
}

export interface WebSearchHit {
  title: string
  url: string
  snippet: string
}

export interface WebSearchResponse {
  providerUsed: string
  query: string
  results: WebSearchHit[]
  summaryText: string
}

function formatSearchHits(providerUsed: string, query: string, results: WebSearchHit[]): WebSearchResponse {
  if (results.length === 0) {
    return {
      providerUsed,
      query,
      results: [],
      summaryText: `未检索到与“${query}”直接匹配的公开网页结果（引擎：${providerUsed}）。`
    }
  }
  const lines = results.map(
    (item, idx) =>
      `${idx + 1}. **${item.title || item.url}**\n   链接：${item.url}\n   摘要：${item.snippet || '（无摘要）'}`
  )
  return {
    providerUsed,
    query,
    results,
    summaryText: `检索引擎：${providerUsed}｜关键词：${query}\n\n${lines.join('\n\n')}`
  }
}

function parseBingRssItems(xml: string, limit: number): WebSearchHit[] {
  const hits: WebSearchHit[] = []
  const itemRe = /<item>([\s\S]*?)<\/item>/gi
  let match: RegExpExecArray | null
  while ((match = itemRe.exec(xml)) !== null && hits.length < limit) {
    const block = match[1] || ''
    const title = decodeHtmlEntities((block.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim())
      .replace(/<[^>]+>/g, ' ')
      .trim()
    const url = decodeHtmlEntities((block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? '').trim())
    const snippet = decodeHtmlEntities(
      (block.match(/<description>([\s\S]*?)<\/description>/i)?.[1] ?? '').trim()
    )
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (title || url) {
      hits.push({ title: title || url, url, snippet })
    }
  }
  return hits
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchFn: typeof fetch,
  parentSignal?: AbortSignal
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('搜索请求超时（10s）')), timeoutMs)
  const onParent = () => controller.abort(parentSignal?.reason)
  parentSignal?.addEventListener('abort', onParent, { once: true })
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`)
    }
    return await res.json()
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', onParent)
  }
}

/**
 * Executes web search using configured Tavily / Serper / Bocha API key,
 * or falls back cleanly to keyless public search summaries (Bing RSS -> DuckDuckGo).
 */
export async function searchWeb(
  query: string,
  opts?: {
    provider?: WebSearchProviderId
    keys?: { tavily?: string; serper?: string; bocha?: string }
    maxResults?: number
    timeoutMs?: number
    signal?: AbortSignal
    fetchFn?: typeof fetch
  }
): Promise<WebSearchResponse> {
  const cleanQuery = (query || '').trim()
  if (!cleanQuery) {
    throw new Error('搜索关键词不能为空')
  }
  const limit = Math.max(1, Math.min(10, opts?.maxResults ?? 5))
  const timeoutMs = opts?.timeoutMs ?? 10_000
  const fetchFn = opts?.fetchFn ?? fetch
  const keys = opts?.keys ?? {}
  const preferred = opts?.provider ?? 'auto'

  const pickedProvider: 'tavily' | 'serper' | 'bocha' | 'keyless' =
    preferred === 'tavily' && keys.tavily
      ? 'tavily'
      : preferred === 'serper' && keys.serper
        ? 'serper'
        : preferred === 'bocha' && keys.bocha
          ? 'bocha'
          : preferred === 'auto'
            ? keys.tavily
              ? 'tavily'
              : keys.bocha
                ? 'bocha'
                : keys.serper
                  ? 'serper'
                  : 'keyless'
            : 'keyless'

  if (pickedProvider === 'tavily' && keys.tavily) {
    const data = (await fetchJsonWithTimeout(
      'https://api.tavily.com/search',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: keys.tavily,
          query: cleanQuery,
          max_results: limit,
          search_depth: 'basic'
        })
      },
      timeoutMs,
      fetchFn,
      opts?.signal
    )) as { results?: Array<{ title?: string; url?: string; content?: string }> }
    const hits: WebSearchHit[] = (data.results ?? []).slice(0, limit).map((r) => ({
      title: r.title || r.url || '',
      url: r.url || '',
      snippet: (r.content || '').slice(0, 320)
    }))
    return formatSearchHits('Tavily', cleanQuery, hits)
  }

  if (pickedProvider === 'serper' && keys.serper) {
    const data = (await fetchJsonWithTimeout(
      'https://google.serper.dev/search',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-KEY': keys.serper
        },
        body: JSON.stringify({ q: cleanQuery, num: limit })
      },
      timeoutMs,
      fetchFn,
      opts?.signal
    )) as { organic?: Array<{ title?: string; link?: string; snippet?: string }> }
    const hits: WebSearchHit[] = (data.organic ?? []).slice(0, limit).map((r) => ({
      title: r.title || r.link || '',
      url: r.link || '',
      snippet: (r.snippet || '').slice(0, 320)
    }))
    return formatSearchHits('Serper', cleanQuery, hits)
  }

  if (pickedProvider === 'bocha' && keys.bocha) {
    const data = (await fetchJsonWithTimeout(
      'https://api.bochaai.com/v1/web-search',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${keys.bocha}`
        },
        body: JSON.stringify({
          query: cleanQuery,
          summary: true,
          count: limit
        })
      },
      timeoutMs,
      fetchFn,
      opts?.signal
    )) as {
      data?: { webPages?: { value?: Array<{ name?: string; url?: string; snippet?: string; summary?: string }> } }
      webPages?: { value?: Array<{ name?: string; url?: string; snippet?: string; summary?: string }> }
    }
    const list = data.data?.webPages?.value ?? data.webPages?.value ?? []
    const hits: WebSearchHit[] = list.slice(0, limit).map((r) => ({
      title: r.name || r.url || '',
      url: r.url || '',
      snippet: (r.summary || r.snippet || '').slice(0, 320)
    }))
    return formatSearchHits('Bocha', cleanQuery, hits)
  }

  // Keyless fallback: 1) Bing CN RSS, 2) DuckDuckGo Instant Answer
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('公开搜索超时（10s）')), timeoutMs)
  const onParent = () => controller.abort(opts?.signal?.reason)
  opts?.signal?.addEventListener('abort', onParent, { once: true })

  try {
    try {
      const bingUrl = `https://cn.bing.com/search?format=rss&q=${encodeURIComponent(cleanQuery)}`
      const bingRes = await fetchFn(bingUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) InkNexusStudio/2.1'
        }
      })
      if (bingRes.ok) {
        const xml = await readResponseTextBounded(bingRes, 256 * 1024)
        const hits = parseBingRssItems(xml, limit)
        if (hits.length > 0) {
          return formatSearchHits('公开检索摘要 (Bing RSS)', cleanQuery, hits)
        }
      }
    } catch {
      // Fall through to DuckDuckGo
    }

    const ddgUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(cleanQuery)}&format=json&no_html=1&skip_disambig=1`
    const ddgRes = await fetchFn(ddgUrl, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'User-Agent': 'InkNexusStudio/2.1' }
    })
    if (ddgRes.ok) {
      const ddg = (await ddgRes.json()) as {
        Heading?: string
        AbstractText?: string
        AbstractURL?: string
        RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>
      }
      const hits: WebSearchHit[] = []
      if (ddg.AbstractText && ddg.AbstractURL) {
        hits.push({
          title: ddg.Heading || cleanQuery,
          url: ddg.AbstractURL,
          snippet: ddg.AbstractText.slice(0, 320)
        })
      }
      for (const topic of ddg.RelatedTopics ?? []) {
        if (hits.length >= limit) break
        if (topic.Text && topic.FirstURL) {
          hits.push({
            title: topic.Text.split(' - ')[0]?.slice(0, 80) || cleanQuery,
            url: topic.FirstURL,
            snippet: topic.Text.slice(0, 280)
          })
        }
      }
      return formatSearchHits('公开检索摘要 (DuckDuckGo)', cleanQuery, hits)
    }

    return formatSearchHits('公开检索摘要', cleanQuery, [])
  } finally {
    clearTimeout(timer)
    opts?.signal?.removeEventListener('abort', onParent)
  }
}
