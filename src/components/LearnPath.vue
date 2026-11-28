<template>
  <div class="lw-wrap">
    <div class="lw-topbar">
      <h1 class="lw-title">📚 学习闯关<small>元素知识卡片 · 自测通关 · 成就徽章</small></h1>
      <div class="lw-row">
        <span class="lw-pill gold">⭐ {{ session.score }} 分</span>
        <a class="lw-back" href="./profile.html">👤 我的</a>
        <a class="lw-back" href="../主页.html">🏠 主页</a>
      </div>
    </div>

    <!-- 学习路线图 -->
    <div v-if="view === 'map'">
      <div v-if="loading" class="lw-loading">正在加载学习路径…</div>
      <template v-else>
        <div class="lw-card">
          <div class="lw-row" style="justify-content: space-between">
            <div>已通关 <b style="color: var(--lw-accent)">{{ passed.length }}</b> / {{ totalElements }} 个元素</div>
            <div class="lw-muted">通关条件：自测 10 题答对 ≥ 6 题</div>
          </div>
          <div class="lw-badge bar" style="filter: none; opacity: 1; height: 8px; margin-top: 10px">
            <i :style="{ width: progressPct + '%', background: 'var(--lw-accent)' }"></i>
          </div>
        </div>

        <div v-for="ch in chapters" :key="ch.period" class="lw-chapter">
          <div class="lw-chapter-head">
            <span class="t">{{ ch.title }}</span>
            <span class="lw-pill">{{ chapterDone(ch) }}/{{ ch.count }}</span>
          </div>
          <div class="lw-levels">
            <div
              v-for="(el, idx) in ch.elements"
              :key="el.symbol"
              class="lw-level"
              :class="{ done: passedSet.has(el.symbol), locked: !isUnlocked(ch, idx) }"
              @click="openElement(ch, idx)"
            >
              <span class="mark">{{ passedSet.has(el.symbol) ? '✅' : isUnlocked(ch, idx) ? '' : '🔒' }}</span>
              <div class="sym">{{ el.symbol }}</div>
              <div class="zh">{{ el.name_zh }}</div>
              <div class="no">No.{{ el.number }}</div>
            </div>
          </div>
        </div>
      </template>
    </div>

    <!-- 元素详情 + 自测 -->
    <div v-else-if="view === 'detail' && detail">
      <button class="lw-btn ghost" @click="view = 'map'">← 返回学习路径</button>
      <div class="lw-card" style="margin-top: 12px">
        <div class="lw-detail-head">
          <div class="lw-symbol-badge" :style="{ background: detail.color ? '#' + detail.color : 'var(--lw-accent)' }">
            {{ detail.symbol }}<small>{{ detail.number }}</small>
          </div>
          <div style="flex: 1">
            <h3 style="margin: 0">{{ detail.name_zh }} · {{ detail.name_en }}</h3>
            <div class="lw-muted">{{ detail.category }} · {{ detail.phase }}</div>
          </div>
          <button class="lw-btn" :class="{ gold: isFav }" @click="toggleFav">{{ isFav ? '★ 已收藏' : '☆ 收藏' }}</button>
          <span v-if="passedSet.has(detail.symbol)" class="lw-pill gold">✅ 已通关</span>
        </div>
        <div class="lw-kv">
          <div><span>原子序数</span>{{ detail.number }}</div>
          <div><span>周期</span>第 {{ detail.period }} 周期</div>
          <div><span>族</span>第 {{ detail.group }} 族</div>
          <div><span>原子质量</span>{{ detail.atomic_mass }}</div>
          <div v-if="detail.density"><span>密度</span>{{ detail.density }} g/cm³</div>
          <div v-if="detail.melt"><span>熔点</span>{{ detail.melt }} K</div>
          <div v-if="detail.boil"><span>沸点</span>{{ detail.boil }} K</div>
          <div v-if="detail.discovered_by"><span>发现者</span>{{ detail.discovered_by }}</div>
        </div>
        <div v-if="detail.electron_configuration" class="lw-muted" style="margin-top: 10px">电子排布：{{ detail.electron_configuration }}</div>
      </div>

      <div class="lw-card" v-if="detail.article">
        <h3>📖 元素物语</h3>
        <div class="lw-article">{{ detail.article }}</div>
      </div>
      <div class="lw-card" v-else-if="detail.summary_en">
        <h3>📖 元素简介</h3>
        <div class="lw-article">{{ detail.summary_en }}</div>
      </div>

      <div class="lw-card">
        <h3>✍️ 自测闯关（10 题，答对 ≥6 题通关）</h3>
        <div v-for="(q, qi) in detail.quiz" :key="qi" class="lw-quiz-q">
          <div class="qt">
            {{ qi + 1 }}. {{ q.q }}
            <span
              v-if="q.level"
              :style="{
                marginLeft: '8px', padding: '1px 7px', borderRadius: '8px',
                fontSize: '11px', fontWeight: 600, verticalAlign: 'middle',
                background: q.level === '竞赛' ? 'rgba(255,138,76,.18)' : q.level === '高中' ? 'rgba(120,180,255,.16)' : q.level === '初中' ? 'rgba(120,220,160,.16)' : 'rgba(255,214,138,.16)',
                color: q.level === '竞赛' ? '#ff9c63' : q.level === '高中' ? '#8fc4ff' : q.level === '初中' ? '#7fe0ac' : '#ffe4a8',
                border: '1px solid currentColor'
              }"
            >{{ q.level }}</span>
          </div>
          <button
            v-for="(opt, oi) in q.options"
            :key="oi"
            class="lw-opt"
            :class="optClass(qi, oi, q)"
            :disabled="submitted"
            @click="answers[qi] = oi"
          >{{ opt }}</button>
          <p v-if="submitted" class="lw-explain">💡 {{ q.explain }}</p>
        </div>
        <div class="lw-row">
          <button class="lw-btn primary" :disabled="submitted || !allAnswered" @click="submitQuiz">
            {{ submitted ? '已提交' : '提交自测' }}
          </button>
          <span v-if="submitted" class="lw-pill" :class="{ gold: quizScore >= 6 }">
            得分 {{ quizScore }}/10 · {{ quizScore >= 6 ? '🎉 通关成功！' : '未通关，再试试' }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { api } from '../lib/api'
import { initSession, session, track } from '../lib/progress'

const loading = ref(true)
const chapters = ref<any[]>([])
const view = ref<'map' | 'detail'>('map')
const detail = ref<any>(null)
const passed = ref<string[]>([])
const favorites = ref<string[]>([])
const answers = reactive<Record<number, number>>({})
const submitted = ref(false)
const quizScore = ref(0)

const passedSet = computed(() => new Set(passed.value))
const totalElements = computed(() => chapters.value.reduce((n, c) => n + c.count, 0))
const progressPct = computed(() => (totalElements.value ? Math.round((passed.value.length / totalElements.value) * 100) : 0))
const isFav = computed(() => detail.value && favorites.value.includes(detail.value.symbol))
const allAnswered = computed(() => detail.value && detail.value.quiz.every((_: any, i: number) => answers[i] !== undefined))

function chapterDone(ch: any) {
  return ch.elements.filter((e: any) => passedSet.value.has(e.symbol)).length
}
function isUnlocked(ch: any, idx: number) {
  if (idx === 0) return true
  return passedSet.value.has(ch.elements[idx - 1].symbol)
}

async function refreshProgress() {
  const s = await api.summary()
  if (s.ok) { passed.value = s.passed || []; favorites.value = s.favorites || [] }
}

async function openElement(ch: any, idx: number) {
  if (!isUnlocked(ch, idx)) return
  const el = ch.elements[idx]
  const r = await api.element(el.symbol)
  if (!r.ok) return
  detail.value = r.element
  Object.keys(answers).forEach((k) => delete answers[Number(k)])
  submitted.value = false
  quizScore.value = 0
  view.value = 'detail'
  window.scrollTo({ top: 0, behavior: 'smooth' })
  track('read', el.symbol)
}

async function toggleFav() {
  if (!detail.value) return
  await track('favorite', detail.value.symbol)
  if (!favorites.value.includes(detail.value.symbol)) favorites.value.push(detail.value.symbol)
}

function optClass(qi: number, oi: number, q: any) {
  if (!submitted.value) return { sel: answers[qi] === oi }
  return { right: oi === q.answer, wrong: answers[qi] === oi && oi !== q.answer }
}

async function submitQuiz() {
  if (!detail.value) return
  let correct = 0
  detail.value.quiz.forEach((q: any, i: number) => {
    if (answers[i] === q.answer) correct++
    else track('wrong', detail.value.symbol, 0, q.q)
  })
  quizScore.value = correct
  submitted.value = true
  await track('quiz', detail.value.symbol, quizScore.value)
  if (quizScore.value >= 6 && !passed.value.includes(detail.value.symbol)) {
    passed.value.push(detail.value.symbol)
  }
}

onMounted(async () => {
  await initSession()
  const r = await api.roadmap()
  if (r.ok) chapters.value = r.chapters
  loading.value = false
  refreshProgress()
})
</script>
