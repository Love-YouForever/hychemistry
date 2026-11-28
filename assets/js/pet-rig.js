/**
 * PetRig — 用 RuiC-2D 导出的 rig（mesh-avatar）替换原先的静态图片桌宠
 *
 * 与旧渲染器 PetLive2D 接口兼容：
 *   new PetRig({ canvas, images, initial, onReady })
 *   setExpression(name, ms) / setPointer(x, y) / setIdlePaused(bool) / dispose()
 *
 * 资源约定：images 里的路径形如 './images/normal1.png'，
 * 对应 rig 目录 './assets/live2d/<normal1>/{rig.json, built/}'。
 * 任何一步失败都会回落到原 png 静态图，站点不会因为模型出错而没有形象。
 *
 * 渲染结构：站点持有的 #pet-canvas 只作为"类名宿主"（保持隐藏），
 * 每次换模型都新建一张自己的 canvas 铺在容器同一位置，
 * 避免在同一个 WebGL2 上下文里反复创建/销毁模型导致上下文属性冲突。
 */
(function () {
  'use strict';

  // 分层重建版模型目录（See-through 语义层生成）；旧目录 ./assets/live2d2/ 完整保留可随时回退
  // window.__RIG_ROOT 可在运行时覆盖（测试页用）
  var RIG_ROOT_DEFAULT = './assets/live2d3/';
  function rigRoot() { return window.__RIG_ROOT || RIG_ROOT_DEFAULT; }
  // rig.json 的缓存版本号：改模型结构时递增，避免老访客吃到 force-cache 里的旧 rig
  var RIG_REV = '20261127t';
  var VENDOR_SRC = './assets/vendor/mesh-avatar.js?v=20261127t';
  // 立绘本身就是闭着眼的表情不做眨眼（pull 是闭眼，cry 是含泪睁眼、tierd 是半睁，都可以眨）
  var CLOSED_EYES = { pull: 1 };

  // 眨眼曲线：快闭（0.07s）→ 停（0.06s）→ 慢睁（0.11s），一次约 240ms，接近真人节奏
  var BLINK_CLOSE = 0.07, BLINK_HOLD = 0.06, BLINK_OPEN = 0.11;
  function blinkAmount(t) {
    if (t < 0) return 0;
    if (t < BLINK_CLOSE) { var u = t / BLINK_CLOSE; return u * (2 - u); }
    if (t < BLINK_CLOSE + BLINK_HOLD) return 1;
    if (t < BLINK_CLOSE + BLINK_HOLD + BLINK_OPEN) {
      var v = (t - BLINK_CLOSE - BLINK_HOLD) / BLINK_OPEN;
      return 1 - v * v * (3 - 2 * v);
    }
    return 0;
    }

  var vendorPromise = null;
  function loadVendor() {
    if (window.MeshAvatar) return Promise.resolve(window.MeshAvatar);
    if (vendorPromise) return vendorPromise;
    vendorPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = VENDOR_SRC;
      s.async = true;
      s.onload = function () {
        if (window.MeshAvatar) resolve(window.MeshAvatar);
        else reject(new Error('MeshAvatar 未挂载'));
      };
      s.onerror = function () { reject(new Error('mesh-avatar.js 加载失败')); };
      document.head.appendChild(s);
    });
    return vendorPromise;
  }

  function dirFromImageUrl(url) {
    var m = /(?:^|\/)([\w-]+)\.(?:png|webp|jpg)(?:[?#]|$)/i.exec(String(url || ''));
    return m ? m[1].toLowerCase() : null;
  }

  var rigCache = Object.create(null);
  function fetchRig(dir) {
    if (rigCache[dir]) return rigCache[dir];
    var p = fetch(rigRoot() + dir + '/rig.json?r=' + RIG_REV, { cache: 'force-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('rig.json ' + r.status + ' (' + dir + ')');
        return r.json();
      })
      .then(function (rig) { return { rig: rig, base: rigRoot() + dir + '/built/' }; })
      .catch(function (e) { delete rigCache[dir]; throw e; });
    rigCache[dir] = p;
    return p;
  }

  function PetRig(opts) {
    opts = opts || {};
    this.host = opts.canvas;              // 站点持有的画布：只当类名宿主
    this.onReady = opts.onReady;
    this.map = Object.create(null);
    this._rawImages = opts.images || {};
    var images = this._rawImages;
    for (var k in images) {
      if (Object.prototype.hasOwnProperty.call(images, k)) {
        var d = dirFromImageUrl(images[k]);
        if (d) this.map[k] = d;
      }
    }

    this.host.style.visibility = 'hidden';
    this.canvas = null;
    this.avatar = null;
    this.dir = '';
    this.hasAppendages = false;
    this.noBlink = false;
    this.pointer = { x: 0, y: 0 };
    this.paused = false;
    this.time = 0;
    // 头发摆动增益：指针/拖动横扫时临时放大，停手后再缓回 1
    this.sway = 1;
    this.pxPrev = 0;
    this.last = 0;
    this.token = 0;
    this.disposed = false;

    // 眨眼/口型状态
    this._blinkStart = -1;                 // 本次眨眼开始时刻（-1 表示没在眨）
    this._nextBlink = 1.6 + Math.random() * 2.4;
    this._doubleBlink = false;
    this._lidsHidden = false;              // 闭眼时是否已经收起下眼睑层
    this._ballHidden = false;              // 闭眼到底时是否已经收起眼球层
    this._bubbleText = '';
    this._talkStart = 0;
    this._talkUntil = 0;

    var firstDir = this.map[opts.initial || 'happy'] || this.map.happy || 'normal1';
    this._switch(firstDir, true);
    this._loop();
    window.__petRig = this;
  }

  PetRig.prototype._newCanvas = function () {
    var parent = this.host.parentElement || document.body;
    var c = document.createElement('canvas');
    c.className = 'pet-img';
    c.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;' +
      'opacity:0;';
    parent.appendChild(c);
    // 预先按父容器 CSS 尺寸 × devicePixelRatio 设置 canvas 内部像素。
    // 新 canvas 默认是 300×150，WebGL context 创建时 viewport 也是 300×150，
    // 要等下一帧 draw→resize 才纠正——这个瞬态被 CSS 容器拉伸后五官会糊成一片。
    var rect = parent.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.max(1, Math.round(rect.width * dpr));
    var h = Math.max(1, Math.round(rect.height * dpr));
    c.width = w;
    c.height = h;
    return c;
  };

  PetRig.prototype._switch = function (dir, initial) {
    var self = this;
    if (!dir || (dir === this.dir && this.avatar)) return;
    var token = ++this.token;
    loadVendor()
      .then(function () { return fetchRig(dir); })
      .then(function (bundle) {
        if (self.disposed || token !== self.token) return null;
        var c = self._newCanvas();
        // 记录该模型是否有 appendage 骨骼：有骨骼时甩动走骨骼，没有时靠 strands 发束承载
        var hasApp = !!(bundle.rig.appendages && bundle.rig.appendages.length);
        // createMeshAvatar 返回 Promise（内部要解码纹理、建网格）
        return Promise.resolve(window.MeshAvatar.createMeshAvatar(c, {
          rig: bundle.rig,
          assetsBase: bundle.base,
          revision: RIG_REV,
          manual: true,
          padTop: bundle.rig.view.padTop,
          padSide: bundle.rig.view.padSide
        })).then(function (av) {
          if (self.disposed || token !== self.token) {
            try { av.destroy(); } catch (e) { /* ignore */ }
            if (c.parentElement) c.parentElement.removeChild(c);
            return null;
          }
          if (typeof av.setAutoIdle === 'function') av.setAutoIdle(false);
          if (typeof av.setAutoMotion === 'function') av.setAutoMotion(false);
          return { av: av, canvas: c, hasAppendages: hasApp };
        });
      })
      .then(function (res) {
        if (!res) return;
        self._release();
        self.avatar = res.av;
        self.canvas = res.canvas;
        self.dir = dir;
        self.hasAppendages = !!res.hasAppendages;
        self.noBlink = !!CLOSED_EYES[dir];
        self._lidsHidden = false;        // 新模型的下眼睑层默认是显示的
        self._ballHidden = false;        // 眼球层默认显示
        self._blinkStart = -1;
        self._bubbleText = '';
        self._talkUntil = 0;
        // 等一帧 reflow 再显示：新 canvas 刚插入 DOM 时 layout 可能还没完成，
        // clientWidth 为 0 会让 MeshAvatar 下一帧把 canvas.width 设成 0 又纠正回来，
        // 这个 0→正确尺寸的双跳也会造成一帧糊影。
        requestAnimationFrame(function () {
          if (self.disposed) return;
          if (self.canvas) self.canvas.style.opacity = '1';
          if (initial && self.onReady) self.onReady();
        });
      })
      .catch(function (e) {
        console.warn('[PetRig] 模型加载失败，改用静态图兜底：', e && e.message);
        if (!self.avatar) self._drawStatic(dir, initial);
      });
  };

  PetRig.prototype._release = function () {
    if (this.avatar) { try { this.avatar.destroy(); } catch (e) { /* ignore */ } this.avatar = null; }
    if (this.canvas) {
      var c = this.canvas;
      this.canvas = null;
      // 先瞬间淡出消除叠层残影，再立即移除，不再延迟 220ms
      c.style.opacity = '0';
      if (c.parentElement) c.parentElement.removeChild(c);
    }
  };

  // 最后兜底：把原 png 直接画到自己的 canvas 上
  PetRig.prototype._drawStatic = function (dir, initial) {
    var self = this;
    var c = self.canvas || self._newCanvas();
    self.canvas = c;
    var img = new Image();
    img.onload = function () {
      var size = 320;
      c.width = size; c.height = size;
      var ctx = c.getContext('2d');
      ctx.clearRect(0, 0, size, size);
      var k = Math.min(size / img.width, size / img.height);
      var w = img.width * k, h = img.height * k;
      ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
      c.style.opacity = '1';
      self.staticDir = dir;
      if (initial && self.onReady) self.onReady();
    };
    img.src = './images/' + dir + '.png';
  };

  PetRig.prototype.setExpression = function (name) {
    var dir = this.map[name];
    if (!dir || dir === this.dir) return;
    this._switch(dir, false);
  };

  PetRig.prototype.setPointer = function (x, y) {
    this.pointer.x = Math.max(-1, Math.min(1, Number(x) || 0));
    this.pointer.y = Math.max(-1, Math.min(1, Number(y) || 0));
  };

  // 外部摆动信号（站点按指针的"绝对横向速度"写入，-1..1）：
  // 直接驱动马尾骨骼绕根部摆动，不再经过"指针相对位移 → 增益"的二次平滑，
  // 拖拽时的跟手感就是这个接口保证的。
  PetRig.prototype.setSwing = function (v) {
    this._extSwing = true;
    this.swayStamp = Date.now();
    // 放大甩动响应：站点传入的是归一化横向速度（日常拖拽往往只有 0.3～0.6），
    // 乘 2.2 后普通拖拽也能接近满幅，马尾甩得更明显。上限仍 clamp 到 1。
    this._swingVal = Math.max(-1, Math.min(1, (Number(v) || 0) * 2.2));
    if (this.avatar && this.avatar.setSwing) {
      try { this.avatar.setSwing(this._swingVal); } catch (e) { /* ignore */ }
    }
  };

  PetRig.prototype.setIdlePaused = function (p) { this.paused = !!p; };

  PetRig.prototype.dispose = function () {
    this.disposed = true;
    this.token++;
    this._release();
    if (this.host) this.host.style.visibility = '';
  };

  // 闭眼时把下眼睑（low）与眼褶（crease）这两层收起来：
  // 这两层是照"睁眼"原画裁出来的，闭眼后它们还会留在原位露出一条眼球残影。
  PetRig.prototype._setLids = function (hide) {
    if (this._lidsHidden === hide || !this.avatar || typeof this.avatar.setLayerVisible !== 'function') return;
    this._lidsHidden = hide;
    var names = ['eye0_low', 'eye1_low', 'eye0_crease', 'eye1_crease'];
    for (var i = 0; i < names.length; i++) {
      try { this.avatar.setLayerVisible(names[i], !hide); } catch (e) { /* ignore */ }
    }
  };

  // 闭眼到底时再把眼球层收起来：
  // 各表情的眼球贴图高度不一，眼睑曲线的最低点偶尔盖不住贴图下缘，
  // 会在闭眼的一瞬间露出一块眼白。收到 0.06 以下时直接隐藏球层最干净。
  PetRig.prototype._setBall = function (hide) {
    if (this._ballHidden === hide || !this.avatar || typeof this.avatar.setLayerVisible !== 'function') return;
    this._ballHidden = hide;
    var names = ['eye0_ball', 'eye1_ball'];
    for (var i = 0; i < names.length; i++) {
      try { this.avatar.setLayerVisible(names[i], !hide); } catch (e) { /* ignore */ }
    }
  };

  // 眨眼推进：返回 0..1 的"闭上程度"，并顺手安排下一次
  PetRig.prototype._blink = function (now) {
    if (this.noBlink) { this._setLids(false); this._setBall(false); return 0; }
    if (this._blinkStart < 0) {
      if (now < this._nextBlink) return 0;      // 还没到时间
      this._blinkStart = now;                   // 开始一次
    }
    var total = BLINK_CLOSE + BLINK_HOLD + BLINK_OPEN;
    var dt = now - this._blinkStart;
    if (dt < 0) return 0;                       // 时钟还没走到开始点
    if (dt >= total) {                          // 一次眨眼结束，排下一次
      this._blinkStart = -1;
      this._setLids(false);
      // 偶尔连眨两下更像真的；否则 2.6～6 秒后随机再来一次
      var quick = this._doubleBlink;
      this._doubleBlink = !quick && Math.random() < 0.35;
      this._nextBlink = now + (quick ? 0.18 : 2.6 + Math.random() * 3.4);
      return 0;
    }
    var a = blinkAmount(dt);
    this._setLids(a > 0.55);                    // 快闭到底时收起下眼睑层
    return a;
  };

  // "在说话"的信号：站点把台词写进 #pet-bubble 并加 .show；文本一变就按字数估算说多久
  PetRig.prototype._mouth = function (now) {
    var bubble = document.getElementById('pet-bubble');
    if (!bubble) return 0;
    var text = (bubble.textContent || '').trim();
    var visible = !!(text && bubble.classList.contains('show'));
    if (!visible) { this._bubbleText = ''; this._talkUntil = 0; return 0; }
    if (text !== this._bubbleText) {
      this._bubbleText = text;
      this._talkStart = now;
      // 中文约每字 0.10s，最短 1.4s、最长 6.5s，避免长句一直动个不停
      this._talkUntil = now + Math.max(1.4, Math.min(6.5, 0.10 * text.length + 0.9));
    }
    if (now > this._talkUntil) return 0;
    var t = now - this._talkStart;
    var ramp = Math.min(1, t / 0.12) * Math.min(1, (this._talkUntil - now) / 0.25);
    // 两个不等频正弦叠一起 → 音节感的开合，不是匀速呼吸
    var syl = Math.abs(Math.sin(now * 9.2)) * 0.62 + Math.abs(Math.sin(now * 13.9 + 1.1)) * 0.38;
    return ramp * (0.14 + 0.82 * syl);
  };

  PetRig.prototype._loop = function () {
    var self = this;
    function frame(now) {
      if (self.disposed) return;
      requestAnimationFrame(frame);

      // 把站点打在宿主画布上的动作类名（act-spin 等）镜像到当前渲染画布
      if (self.canvas) {
        var extra = (self.host.className || '').replace(/\bpet-canvas\b/g, '').replace(/\s+/g, ' ').trim();
        var want = 'pet-img' + (extra ? ' ' + extra : '');
        if (self.canvas.className !== want) self.canvas.className = want;
      }

      if (!self.avatar || document.hidden) { self.last = 0; return; }
      var dt = self.last ? Math.min(0.05, (now - self.last) / 1000) : 1 / 60;
      self.last = now;
      self.time += dt;

      var px = self.pointer.x, py = self.pointer.y;
      var idle = self.paused ? 0 : 1;

      // 头发惯性：鼠标/拖动横向扫过的速度越大，发束摆得越开
      // （setSwayGain 同时会降低发束刚度、放宽位移上限，物理上更像被带起来）
      var vx = (px - self.pxPrev) / Math.max(dt, 1 / 120);
      self.pxPrev = px;
      var dragRoll;
      if (self._extSwing) {
        // 站点在驱动甩动信号
        if (self.hasAppendages) {
          // 有骨骼的模型：甩动由 appendage 骨骼承载，内部不再叠加"增益式"摆动
          self.sway = 1;
        } else {
          // 没有骨骼的模型：甩动靠 strands 发束承载。按甩动幅度临时放软刚度，
          // 发束摆得更开、回弹更明显，观感才像"被甩起来"。
          self.sway = 1 + Math.abs(self._swingVal || 0) * 2.4;
        }
        if (self._swingVal == null) self._swingVal = 0;
        // 松手后 110ms 没有新信号就回正（尾巴自然摆回来）
        if (Date.now() - (self.swayStamp || 0) > 110) self._swingVal *= Math.max(0, 1 - dt * 8);
        // 每帧把当前值回写给骨骼：外部驱动时 target 必须跟着衰减，否则松手后马尾会定格在偏侧
        if (self.avatar.setSwing) {
          try { self.avatar.setSwing(self._swingVal); } catch (e) { /* ignore */ }
        }
        dragRoll = Math.max(-10, Math.min(10, -self._swingVal * 4.5)) * idle;
      } else {
        var swayTgt = 1 + Math.min(2.2, Math.abs(vx) * 6.5);
        self.sway += (swayTgt - self.sway) * Math.min(1, dt * (swayTgt > self.sway ? 16 : 3.2));
        if (self.sway < 1) self.sway = 1;
        dragRoll = Math.max(-5, Math.min(5, -vx * 2.2)) * idle;
      }

      // 眨眼：随机间隔 2.6～6 秒，快闭慢睁，偶发连眨；闭眼表情不眨
      var blink = self._blink(self.time);
      var eyeOpen = 1 - 0.9 * blink;      // 留 0.1 让睫毛线还在，避免闭成一块空白

      // 口型：气泡里出现台词时张嘴说话
      var mouth = self._mouth(self.time);
      var form = mouth > 0.02 ? Math.sin(self.time * 5.3) * 0.35 : 0;

      // 调试钩子：测试页可强制某个状态（不影响正常逻辑）
      var aX = Math.sin(self.time * 0.65) * 4 * idle - py * 6 * idle;
      var aZ = Math.sin(self.time * 0.9) * 2.5 * idle + dragRoll;
      var force = window.__PET_FORCE;
      if (force) {
        if (force.eye != null) eyeOpen = force.eye;
        if (force.mouth != null) mouth = force.mouth;
        if (force.form != null) form = force.form;
        if (force.angleX != null) aX = force.angleX;
        if (force.angleZ != null) aZ = force.angleZ;
        if (force.sway != null) self.sway = force.sway;
      }
      self._setBall(eyeOpen < 0.06);
      if (self.avatar.setSwayGain) self.avatar.setSwayGain(self.sway);

      self.avatar.setParameters({
        angleX: aX,
        angleY: px * 9,
        angleZ: aZ,
        bodyAngleZ: Math.sin(self.time * 0.7) * 1.5 * idle,
        breath: (Math.sin(self.time * 1.5) + 1) * 0.42,
        eyeLOpen: eyeOpen,
        eyeROpen: eyeOpen,
        mouthOpen: mouth,
        mouthForm: form,
        gazeX: px * idle,
        gazeY: -py * idle
      });
      self.avatar.advance(dt, 60);
    }
    requestAnimationFrame(frame);
  };

  window.PetRig = PetRig;
})();
