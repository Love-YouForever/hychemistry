// 共享登录态与学习事件上报（跨页面复用同一 localStorage 令牌）。
import { reactive } from 'vue'
import { api, getToken, setToken } from './api'

export interface SessionUser { id: number; username: string; is_guest: boolean; avatar?: string }

export const session = reactive({
  user: null as SessionUser | null,
  ready: false,
  score: 0,
  unlocked: [] as string[],
})

export async function initSession(): Promise<void> {
  if (getToken()) {
    const r = await api.me()
    if (r.ok) session.user = r.user
    else setToken('')
  }
  session.ready = true
}

// 无感登录：没有令牌时自动以游客身份建立会话，保证学习行为可被记录。
export async function ensureLogin(): Promise<boolean> {
  if (getToken()) return true
  const r = await api.guest()
  if (r.ok) { setToken(r.token); session.user = r.user; return true }
  return false
}

export async function track(kind: string, ref = '', score: number | null = null, meta = ''): Promise<any> {
  await ensureLogin()
  const r = await api.record(kind, ref, score, meta)
  if (r.ok) { session.score = r.total_score; session.unlocked = r.unlocked || [] }
  return r
}

export function logoutLocal(): void {
  api.logout()
  setToken('')
  session.user = null
  session.score = 0
}

// 更新头像：avatar 为空字符串表示恢复默认（烧杯）头像。
export async function setAvatar(avatar: string): Promise<{ ok: boolean; error?: string }> {
  await ensureLogin()
  const r = await api.updateAvatar(avatar)
  if (r.ok && session.user) session.user.avatar = r.user?.avatar ?? avatar
  return r
}
