import { createApp } from 'vue'

// 统一按 DOM 挂载点「按需懒加载」各功能组件：
// 每个页面只下载自己需要的 chunk，显著减小首屏体积（性能优化）。
function mount(selector: string, loader: () => Promise<any>, after?: () => void): void {
  const el = document.querySelector(selector)
  if (!el) return
  loader()
    .then((m) => {
      createApp(m.default).mount(el)
      if (after) after()
    })
    .catch((err) => console.error('[mount]', selector, err))
}

mount('#nav-app', () => import('./components/SiteNav.vue'))
mount('#assistant-app', () => import('./components/AssistantPanel.vue'), () => {
  import('./pet').then((m) => m.initPet()).catch((e) => console.error('[pet]', e))
})
mount('#learn-app', () => import('./components/LearnPath.vue'))
mount('#profile-app', () => import('./components/ProfileCenter.vue'))
