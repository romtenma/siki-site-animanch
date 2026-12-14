// The registry index (index.json) that lists reviewed site plugins.
// See docs/Site_Plugin_V1_Plan.md §8.1.

import { DOMAIN_RE, ID_RE, SEMVER_RE, checkApiVersion } from './manifest'

/** What a registry entry may say a plugin writes (siki.post, summarized by postSummary). */
export const POST_SUMMARY_KEYS = ['reply', 'thread', 'files', 'votes', 'actions']

export const REGISTRY_VERSION = 1
/** Name every release asset of a site plugin ends with. */
export const PLUGIN_ASSET_SUFFIX = '.siki-site.zip'

export type RegistryVersion = {
  version: string
  apiVersion: number
  url: string
  sha256: string
  published?: string
}

export type RegistryPlugin = {
  id: string
  title: string
  description?: string
  domains: string[]
  repository: string
  author: string
  /**
   * What the plugin writes: "reply", "thread", "votes". Absent for read-only plugins.
   * Every listed version may write only what is named here.
   */
  post?: string[]
  versions: RegistryVersion[]
}

export type Registry = { registryVersion: number, plugins: RegistryPlugin[] }

export type RegistryResult = {
  /** Valid entries; an invalid entry is left out and named in `errors`. */
  registry?: Registry
  errors: string[]
}

const isText = (v: unknown, max = 200): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max
const isHttps = (v: unknown): v is string => {
  if (!isText(v, 2048)) return false
  try {
    return new URL(v).protocol === 'https:'
  } catch {
    return false
  }
}

/** Splits a GitHub repository URL into owner and name. */
export function parseGitHubRepository(url: string): { owner: string, repo: string } | undefined {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/[^?#]*)?(?:[?#].*)?$/.exec(String(url).trim())
  if (!m || m[2] === '.' || m[2] === '..') return
  return { owner: m[1], repo: m[2] }
}

function checkVersion(v: any, where: string, errors: string[]): RegistryVersion | undefined {
  const before = errors.length
  if (!v || typeof v !== 'object') {
    errors.push(`${where}: not an object`)
    return
  }
  if (!isText(v.version, 64) || !SEMVER_RE.test(v.version)) errors.push(`${where}: version must be semver`)
  if (!Number.isInteger(v.apiVersion) || v.apiVersion < 1) errors.push(`${where}: apiVersion must be a positive integer`)
  if (!isHttps(v.url)) errors.push(`${where}: url must be an https URL`)
  if (typeof v.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(v.sha256)) errors.push(`${where}: sha256 must be 64 lowercase hex digits`)
  if (v.published !== undefined && !isText(v.published, 64)) errors.push(`${where}: published must be a string`)
  if (errors.length > before) return
  return { version: v.version, apiVersion: v.apiVersion, url: v.url, sha256: v.sha256, published: v.published }
}

function checkPlugin(p: any, where: string, errors: string[]): RegistryPlugin | undefined {
  const before = errors.length
  if (!p || typeof p !== 'object') {
    errors.push(`${where}: not an object`)
    return
  }
  const name = isText(p.id, 64) ? `${where} (${p.id})` : where
  if (!isText(p.id, 64) || !ID_RE.test(p.id) || p.id.startsWith('siki')) errors.push(`${name}: invalid id`)
  if (!isText(p.title)) errors.push(`${name}: title is required`)
  if (p.description !== undefined && (typeof p.description !== 'string' || p.description.length > 1000)) errors.push(`${name}: description must be a string`)
  if (!Array.isArray(p.domains) || !p.domains.length || p.domains.some((d: unknown) => typeof d !== 'string' || !DOMAIN_RE.test(d))) {
    errors.push(`${name}: domains must list valid domains`)
  }
  if (!isHttps(p.repository) || !parseGitHubRepository(p.repository)) errors.push(`${name}: repository must be a GitHub repository URL`)
  if (!isText(p.author, 100)) errors.push(`${name}: author is required`)
  if (p.post !== undefined && (!Array.isArray(p.post) || !p.post.length || p.post.some((k: unknown) => !POST_SUMMARY_KEYS.includes(k as string)) || new Set(p.post).size !== p.post.length)) {
    errors.push(`${name}: post must list some of ${POST_SUMMARY_KEYS.join(', ')}`)
  }
  const versions: RegistryVersion[] = []
  if (!Array.isArray(p.versions) || !p.versions.length) errors.push(`${name}: versions must not be empty`)
  else p.versions.forEach((v: unknown, i: number) => {
    const checked = checkVersion(v, `${name} versions[${i}]`, errors)
    if (checked) versions.push(checked)
  })
  if (new Set(versions.map(v => v.version)).size !== versions.length) errors.push(`${name}: duplicate version`)
  if (errors.length > before) return
  return {
    id: p.id, title: p.title.trim(), description: p.description, domains: [...p.domains],
    repository: p.repository, author: p.author.trim(), versions,
    ...(p.post ? { post: [...p.post] } : {}),
  }
}

/**
 * Validates index.json. The host lists the valid entries; the registry's CI treats any
 * error as a failure.
 */
export function parseRegistry(input: unknown): RegistryResult {
  const r = input as Record<string, any>
  if (!r || typeof r !== 'object') return { errors: ['index.json is not an object'] }
  if (r.registryVersion !== REGISTRY_VERSION) return { errors: [`unsupported registryVersion: ${JSON.stringify(r.registryVersion)}`] }
  if (!Array.isArray(r.plugins)) return { errors: ['plugins must be an array'] }
  const errors: string[] = []
  const plugins: RegistryPlugin[] = []
  const ids = new Set<string>()
  r.plugins.forEach((p, i) => {
    const checked = checkPlugin(p, `plugins[${i}]`, errors)
    if (!checked) return
    if (ids.has(checked.id)) {
      errors.push(`plugins[${i}] (${checked.id}): duplicate id`)
      return
    }
    ids.add(checked.id)
    plugins.push(checked)
  })
  return { registry: { registryVersion: REGISTRY_VERSION, plugins }, errors }
}

const prerelease = (v: string) => v.replace(/\+.*$/, '').split('-').slice(1).join('-')

/** Orders semver strings; build metadata is ignored. */
export function compareSemver(a: string, b: string): number {
  const core = (v: string) => v.replace(/[-+].*$/, '').split('.').map(Number)
  const [x, y] = [core(a), core(b)]
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  const [pa, pb] = [prerelease(a), prerelease(b)]
  if (pa === pb) return 0
  if (!pa) return 1
  if (!pb) return -1
  const sa = pa.split('.'), sb = pb.split('.')
  for (let i = 0; i < Math.max(sa.length, sb.length); i++) {
    if (sa[i] === undefined) return -1
    if (sb[i] === undefined) return 1
    if (sa[i] === sb[i]) continue
    const na = /^\d+$/.test(sa[i]), nb = /^\d+$/.test(sb[i])
    if (na && nb) return Number(sa[i]) < Number(sb[i]) ? -1 : 1
    if (na !== nb) return na ? -1 : 1
    return sa[i] < sb[i] ? -1 : 1
  }
  return 0
}

/** The newest version the host can run, or undefined. */
export function pickVersion(plugin: RegistryPlugin, apiMin: number, apiMax: number): RegistryVersion | undefined {
  return plugin.versions
    .filter(v => checkApiVersion(v.apiVersion, apiMin, apiMax) === 'ok')
    .sort((a, b) => compareSemver(b.version, a.version))[0]
}
