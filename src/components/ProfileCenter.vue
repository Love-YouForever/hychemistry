<template>
  <div class="lw-wrap">
    <div class="lw-topbar">
      <h1 class="lw-title">👤 个人中心<small>学习数据 · 成就徽章 · 错题收藏 · 排行榜</small></h1>
      <div class="lw-row">
        <a class="lw-back" href="./learn.html">📚 学习闯关</a>
        <a class="lw-back" href="../主页.html">🏠 主页</a>
      </div>
    </div>

    <div v-if="!session.ready" class="lw-loading">加载中…</div>

    <!-- 登录 / 注册 -->
    <div v-else-if="!session.user" class="lw-card" style="max-width: 420px; margin: 40px auto">
      <div class="lw-tabs" style="justify-content: center">
        <button class="lw-tab" :class="{ on: mode === 'login' }" @click="mode = 'login'">登录</button>
        <button class="lw-tab" :class="{ on: mode === 'register' }" @click="mode = 'register'">注册</button>
      </div>
      <div class="lw-field">
        <label>用户名</label>
        <input class="lw-input" v-model="username" placeholder="2-24 个字符" @keyup.enter="submitAuth" />
      </div>
      <div class="lw-field">
        <label>密码</label>
        <input class="lw-input" v-model="password" type="password" placeholder="4-64 个字符" @keyup.enter="submitAuth" />
      </div>
      <div class="lw-error">{{ error }}</div>
      <button class="lw-btn primary" style="width: 100%" :disabled="busy" @click="submitAuth">
        {{ busy ? '请稍候…' : mode === 'login' ? '登 录' : '注 册' }}
      </button>
      <div class="lw-center" style="margin-top: 14px">
        <button class="lw-btn ghost" :disabled="busy" @click="asGuest">先以游客身份体验 →</button>
      </div>
      <p class="lw-muted lw-center" style="margin-top: 10px">学习行为会自动记录，登录后可跨设备同步进度</p>
    </div>

    <!-- 个人数据 -->
    <template v-else>
      <div class="lw-card">
        <div class="lw-row" style="justify-content: space-between">
          <div style="display: flex; align-items: center; gap: 14px">
            <div
              class="avatar-drop"
              :class="{ 'is-dragging': dragging }"
              title="可点击更换，也可把图片拖到这里"
              @dragover.prevent="onDragOver"
              @dragleave.prevent="dragging = false"
              @drop.prevent="onDrop"
            >
              <img v-if="session.user.avatar" :src="session.user.avatar" alt="用户头像" />
              <svg v-else viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" class="avatar-default-icon">
                <path d="M5 3.2h14" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
                <path
                  d="M7 3.2v12.1A4.7 4.7 0 0 0 11.7 20h.6a4.7 4.7 0 0 0 4.7-4.7V3.2"
                  stroke="currentColor"
                  stroke-width="1.7"
                  stroke-linejoin="round"
                />
                <path d="M7 12.6c1.7 1 3.3 1 5 0s3.3-1 5 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
              </svg>
              <div v-if="dragging" class="avatar-drop-mask">松手更换</div>
            </div>
            <div>
              <b style="font-size: 18px">{{ session.user.username }}</b>
              <span v-if="session.user.is_guest" class="lw-pill" style="margin-left: 8px">游客</span>
              <div class="lw-muted" style="margin-top: 4px">累计积分 ⭐ {{ summary?.total_score ?? session.score }}</div>
              <div class="lw-row" style="gap: 8px; margin-top: 8px">
                <label class="lw-btn ghost" style="cursor: pointer">
                  {{ avatarBusy ? '处理中…' : '更换头像' }}
                  <input type="file" accept="image/*" style="display: none" @change="onAvatarPick" />
                </label>
                <button v-if="session.user.avatar" class="lw-btn ghost" :disabled="avatarBusy" @click="resetAvatar">
                  恢复默认
                </button>
              </div>
              <div v-if="error" class="lw-error" style="margin-top: 6px">{{ error }}</div>
            </div>
          </div>
          <button class="lw-btn ghost" @click="doLogout">退出登录</button>
        </div>
      </div>

      <div class="lw-grid cols-6">
        <div class="lw-card lw-stat"><div class="num">{{ stats.chat }}</div><div class="lbl">AI 提问</div></div>
        <div class="lw-card lw-stat"><div class="num">{{ stats.quiz }}</div><div class="lbl">自测次数</div></div>
        <div class="lw-card lw-stat"><div class="num">{{ stats.experiment }}</div><div class="lbl">虚拟实验</div></div>
        <div class="lw-card lw-stat"><div class="num">{{ stats.elements }}</div><div class="lbl">学习元素</div></div>
        <div class="lw-card lw-stat"><div class="num">{{ stats.passed }}</div><div class="lbl">通关元素</div></div>
        <div class="lw-card lw-stat"><div class="num">{{ stats.days }}</div><div class="lbl">活跃天数</div></div>
      </div>

      <div class="lw-card">
        <h3>🏅 成就徽章</h3>
        <div class="lw-grid cols-5">
          <div v-for="a in achievements" :key="a.id" class="lw-badge" :class="{ on: a.unlocked }">
            <div class="ico">{{ a.unlocked ? '🏅' : '🔒' }}</div>
            <div class="nm">{{ a.name }}</div>
            <div class="ds">{{ a.desc }}</div>
            <div class="bar"><i :style="{ width: Math.min(100, (a.current / a.target) * 100) + '%' }"></i></div>
            <div class="ds">{{ a.current }}/{{ a.target }}</div>
          </div>
        </div>
      </div>

      <div class="lw-grid cols-2">
        <div class="lw-card">
          <h3>📕 错题本</h3>
          <ul v-if="wrongs.length" class="lw-list">
            <li v-for="(w, i) in wrongs" :key="i">
              <span class="lw-pill">{{ w.ref }}</span>
              <span style="flex: 1">{{ w.meta }}</span>
            </li>
          </ul>
          <div v-else class="lw-empty">暂无错题，继续保持！</div>
        </div>
        <div class="lw-card">
          <h3>⭐ 我的收藏</h3>
          <div v-if="favorites.length" class="lw-row">
            <a v-for="f in favorites" :key="f" class="lw-pill gold" :href="'./learn.html'">{{ f }}</a>
          </div>
          <div v-else class="lw-empty">还没有收藏，去学习闯关里点「☆ 收藏」吧</div>

          <h3 style="margin-top: 18px">🕒 最近活动</h3>
          <ul v-if="recent.length" class="lw-list">
            <li v-for="(r, i) in recent" :key="i">
              <span class="lw-pill">{{ kindText(r.kind) }}</span>
              <span style="flex: 1">{{ r.ref || r.meta || '—' }}</span>
              <span class="lw-muted">+{{ r.score }}</span>
              <span class="lw-muted">{{ fmtTime(r.created_at) }}</span>
            </li>
          </ul>
          <div v-else class="lw-empty">暂无学习记录</div>
        </div>
      </div>

      <div class="lw-card">
        <h3>🏆 学习排行榜</h3>
        <ul v-if="board.length" class="lw-list">
          <li v-for="b in board" :key="b.rank">
            <span class="lw-rank" :class="{ top: b.rank <= 3 }">{{ b.rank }}</span>
            <span style="flex: 1">{{ b.username }}<span v-if="b.is_guest" class="lw-muted">（游客）</span></span>
            <span class="lw-muted">{{ b.events }} 次学习</span>
            <b style="color: var(--lw-gold)">⭐ {{ b.score }}</b>
          </li>
        </ul>
        <div v-else class="lw-empty">暂无排行数据</div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api, setToken } from '../lib/api'
import { initSession, logoutLocal, session, setAvatar } from '../lib/progress'

const mode = ref<'login' | 'register'>('login')
const username = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)

const summary = ref<any>(null)
const stats = ref<any>({ chat: 0, quiz: 0, experiment: 0, elements: 0, passed: 0, days: 0 })
const achievements = ref<any[]>([])
const wrongs = ref<any[]>([])
const favorites = ref<string[]>([])
const recent = ref<any[]>([])
const board = ref<any[]>([])

function kindText(k: string) {
  return ({ chat: '提问', quiz: '测验', experiment: '实验', game: '游戏', read: '学习', favorite: '收藏', wrong: '错题', voice: '语音' } as any)[k] || k
}
function fmtTime(t: number) {
  const d = new Date(t * 1000)
  return `${d.getMonth() + 1}-${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

async function loadAll() {
  const s = await api.summary()
  if (s.ok) {
    summary.value = s
    stats.value = s.stats
    achievements.value = s.achievements
    wrongs.value = s.wrongs
    favorites.value = s.favorites
    recent.value = s.recent
  }
  const lb = await api.leaderboard()
  if (lb.ok) board.value = lb.board
}

async function submitAuth() {
  error.value = ''
  busy.value = true
  const fn = mode.value === 'login' ? api.login : api.register
  const r = await fn(username.value.trim(), password.value)
  busy.value = false
  if (r.ok) {
    setToken(r.token)
    session.user = r.user
    await loadAll()
  } else {
    error.value = r.error || '操作失败'
  }
}

async function asGuest() {
  busy.value = true
  const r = await api.guest()
  busy.value = false
  if (r.ok) { setToken(r.token); session.user = r.user; await loadAll() }
}

function doLogout() {
  logoutLocal()
  summary.value = null
  board.value = []
  mode.value = 'login'
  password.value = ''
  error.value = ''
}

// ---------- 头像自定义 ----------
const avatarBusy = ref(false)

// 把图片按短边等比缩放后居中裁到正方形，压缩成 JPEG data URL
function compressAvatar(file: File, size: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('画布不可用')
        const scale = Math.min(size / img.width, size / img.height)
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        ctx.fillStyle = '#0f1a20'
        ctx.fillRect(0, 0, size, size)
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h)
        resolve(canvas.toDataURL('image/jpeg', quality))
      } catch (err) {
        reject(err)
      } finally {
        URL.revokeObjectURL(url)
      }
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('图片读取失败'))
    }
    img.src = url
  })
}

// 拖拽图片到头像区即可更换
const dragging = ref(false)

function onDragOver() {
  if (!avatarBusy.value) dragging.value = true
}

async function onDrop(e: DragEvent) {
  dragging.value = false
  const file = e.dataTransfer?.files?.[0]
  if (!file) return
  await applyAvatarFile(file)
}

async function applyAvatarFile(file: File) {
  if (!file.type.startsWith('image/')) {
    error.value = '请选择图片文件'
    return
  }
  avatarBusy.value = true
  try {
    const dataUrl = await compressAvatar(file, 160, 0.85)
    const r = await setAvatar(dataUrl)
    error.value = r.ok ? '' : r.error || '头像保存失败'
  } catch (err) {
    error.value = (err as Error).message || '头像处理失败'
  } finally {
    avatarBusy.value = false
  }
}

async function onAvatarPick(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await applyAvatarFile(file)
}

async function resetAvatar() {
  avatarBusy.value = true
  try {
    const r = await setAvatar('')
    error.value = r.ok ? '' : r.error || '操作失败'
  } finally {
    avatarBusy.value = false
  }
}

onMounted(async () => {
  await initSession()
  if (session.user) await loadAll()
  else session.ready = true
})
</script>

<style scoped>
.avatar-drop {
  position: relative;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  overflow: hidden;
  flex: none;
  display: grid;
  place-items: center;
  background: radial-gradient(circle at 35% 30%, rgba(90, 170, 200, 0.55), rgba(20, 40, 55, 0.9));
  border: 1px solid rgba(255, 220, 150, 0.35);
  color: #ffd68a;
  cursor: pointer;
  transition: border-color 0.2s ease, box-shadow 0.2s ease, transform 0.2s ease;
}
.avatar-drop.is-dragging {
  border-color: #7fd8ff;
  box-shadow: 0 0 0 3px rgba(127, 216, 255, 0.28);
  transform: scale(1.05);
}
.avatar-drop img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.avatar-default-icon {
  width: 36px;
  height: 36px;
}
.avatar-drop-mask {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(10, 30, 40, 0.72);
  color: #bdeaff;
  font-size: 11px;
  letter-spacing: 0.5px;
  pointer-events: none;
}
</style>
