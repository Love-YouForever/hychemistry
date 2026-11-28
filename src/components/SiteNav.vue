<template>
  <div class="nav-grid">
    <a
      href="./pages/learn.html"
      class="btn btn-outline"
      id="learnBtn"
      @click.prevent="go('./pages/learn.html')"
      >📚 学习闯关</a
    >
    <a
      href="./pages/Periodic_Table/交互式元素周期表/交互式元素周期表3D.html"
      class="btn btn-primary"
      id="exploreBtn"
      @click.prevent="go('./pages/Periodic_Table/交互式元素周期表/交互式元素周期表3D.html')"
      >🔬 周期表</a
    >
    <a
      href="./pages/Chemical_equation/equation_cloud.html"
      class="btn btn-outline"
      id="detailBtn"
      @click.prevent="go('./pages/Chemical_equation/equation_cloud.html')"
      >⚗️ 方程式</a
    >
    <a
      href="./pages/chemistry_lab/lab.html"
      class="btn btn-primary"
      id="labBtn"
      @click.prevent="go('./pages/chemistry_lab/lab.html')"
      >🧪 实验室</a
    >
    <a
      href="./pages/Chemical_Epics/化学史诗.html"
      class="btn btn-primary"
      id="interactiveBtn"
      @click.prevent="go('./pages/Chemical_Epics/化学史诗.html')"
      >📜 化学史诗</a
    >
    <a
      href="./pages/games/games.html"
      class="btn btn-primary"
      id="miniGameBtn"
      @click.prevent="go('./pages/games/games.html')"
      >🎮 小游戏</a
    >
  </div>
  <!-- 登录 / 头像固定在页面右上角；Teleport 到 body 以避开导航组的 transform 包含块 -->
  <Teleport to="body">
    <div class="nav-auth-corner">
      <a
        v-if="!isRealUser"
        href="./pages/profile.html"
        class="auth-login"
        id="loginBtn"
        @click.prevent="go('./pages/profile.html')"
        >登录 / 注册</a
      >
      <button
        v-else
        type="button"
        class="user-chip"
        id="userChip"
        :title="session.user?.username + ' · 个人中心'"
        @click="go('./pages/profile.html')"
      >
        <img v-if="session.user?.avatar" :src="session.user.avatar" class="user-avatar" alt="用户头像" />
        <span v-else class="user-avatar user-avatar-default" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M5 3.2h14" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
            <path
              d="M7 3.2v12.1A4.7 4.7 0 0 0 11.7 20h.6a4.7 4.7 0 0 0 4.7-4.7V3.2"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linejoin="round"
            />
            <path d="M7 12.6c1.7 1 3.3 1 5 0s3.3-1 5 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          </svg>
        </span>
        <span class="user-name">{{ session.user?.username }}</span>
      </button>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { session, initSession } from '../lib/progress'

const isRealUser = computed(() => !!session.user && !session.user.is_guest)

onMounted(() => {
  initSession()
})

function go(url: string): void {
  window.location.href = url
}
</script>

<style scoped>
/* 六个入口统一等宽等高，电脑端 2 列 3 行整齐网格 */
.nav-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  justify-items: center;
  gap: 1.6rem 6rem;
  width: 100%;
  max-width: 480px;
  margin: 0 auto;
  box-sizing: border-box;
}
.nav-grid .btn {
  width: 100%;
  max-width: 320px;
  justify-self: center;
  min-width: 0;
  padding: 1.05rem 1.2rem;
  justify-content: center;
  text-align: center;
  white-space: nowrap;
  box-sizing: border-box;
  letter-spacing: 0.06em;
}
@media (max-width: 480px) {
  .nav-grid {
    grid-template-columns: 1fr;
  }
  .nav-grid .btn {
    padding: 0.85rem 1rem;
    font-size: 1.1rem;
  }
}

/* 页面右上角固定区：与左上角唱片对称 */
.nav-auth-corner {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 320;
  display: flex;
  align-items: center;
  gap: 8px;
}

.auth-login {
  display: inline-flex;
  align-items: center;
  padding: 8px 16px;
  border-radius: 12px;
  color: #ffe4a8;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  line-height: 1;
  text-decoration: none;
  white-space: nowrap;
  background: rgba(10, 24, 32, 0.38);
  border: 1px solid rgba(255, 214, 138, 0.5);
  backdrop-filter: blur(8px);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
  transition: all 0.25s ease;
}
.auth-login:hover {
  color: #fff3cf;
  border-color: rgba(255, 214, 138, 0.9);
  background: rgba(255, 214, 138, 0.14);
  transform: translateY(-1px);
}

.user-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 3px 14px 3px 3px;
  border-radius: 999px;
  background: rgba(20, 30, 35, 0.62);
  border: 1px solid rgba(255, 255, 255, 0.22);
  color: #eaf6ff;
  cursor: pointer;
  font: inherit;
  line-height: 1;
  backdrop-filter: blur(10px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
  transition: all 0.25s ease;
}
.user-chip:hover {
  border-color: rgba(255, 220, 150, 0.55);
  background: rgba(30, 45, 52, 0.78);
}
.user-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  object-fit: cover;
  display: block;
  flex: none;
}
.user-avatar-default {
  display: grid;
  place-items: center;
  color: #ffd68a;
  background: radial-gradient(circle at 35% 30%, rgba(90, 170, 200, 0.55), rgba(20, 40, 55, 0.9));
  border: 1px solid rgba(255, 220, 150, 0.35);
}
.user-avatar-default svg {
  width: 20px;
  height: 20px;
}
.user-name {
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
}

@media (max-width: 720px) {
  .nav-auth-corner {
    top: 10px;
    right: 10px;
  }
  .auth-login {
    padding: 7px 13px;
    font-size: 12px;
  }
  .user-name {
    display: none;
  }
  .user-chip {
    padding: 3px;
  }
}
</style>
