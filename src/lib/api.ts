// 统一 API 封装：同源相对路径 + 令牌注入 + 网络异常兜底。
const TOKEN_KEY = 'hy_auth_token'

export function getToken(): string {
  try { return localStorage.getItem(TOKEN_KEY) || '' } catch { return '' }
}
export function setToken(t: string): void {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY) } catch { /* ignore */ }
}

interface ReqOpts {
  method?: string
  body?: Record<string, unknown>
  auth?: boolean
}

async function req(path: string, opts: ReqOpts = {}): Promise<any> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const token = getToken()
  if (opts.auth !== false && token) headers['X-Auth-Token'] = token
  try {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    })
    return await res.json().catch(() => ({ ok: false, error: '响应解析失败' }))
  } catch {
    return { ok: false, error: '网络或服务不可用' }
  }
}

export const api = {
  register: (username: string, password: string) =>
    req('/api/auth/register', { method: 'POST', body: { username, password }, auth: false }),
  login: (username: string, password: string) =>
    req('/api/auth/login', { method: 'POST', body: { username, password }, auth: false }),
  guest: () => req('/api/auth/guest', { method: 'POST', auth: false }),
  logout: () => req('/api/auth/logout', { method: 'POST' }),
  me: () => req('/api/auth/me'),
  updateAvatar: (avatar: string) => req('/api/auth/avatar', { method: 'POST', body: { avatar } }),
  summary: () => req('/api/progress/summary'),
  record: (kind: string, ref = '', score: number | null = null, meta = '') =>
    req('/api/progress/record', { method: 'POST', body: { kind, ref, score, meta } }),
  leaderboard: () => req('/api/progress/leaderboard', { auth: false }),
  roadmap: () => req('/api/content/roadmap', { auth: false }),
  element: (symbol: string) => req('/api/content/element/' + encodeURIComponent(symbol), { auth: false }),
}
