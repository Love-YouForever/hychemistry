/** PetRig 渲染器（assets/js/pet-rig.js 在 window 上暴露的构造器）对外接口 */
interface PetRigInstance {
    setExpression(name: string, ms?: number): void;
    setPointer?(x: number, y: number): void;
    setIdlePaused?(paused: boolean): void;
    setSwing?(v: number): void;
    setSwayGain?(gain: number): void;
    dispose?(): void;
}

type PetRigCtor = new (opts: {
    canvas: HTMLCanvasElement;
    images: Record<string, string>;
    initial?: string;
    onReady?: () => void;
}) => PetRigInstance;

export function initPet(): void {
    const pet = document.getElementById('pet-container') as HTMLElement | null;
    const canvas = document.getElementById('pet-canvas') as HTMLCanvasElement | null;
    const bubble = document.getElementById('pet-bubble') as HTMLElement | null;
    if (!pet || !canvas) return;

    // 渲染器由 assets/js/pet-rig.js 以普通脚本挂到 window，运行时取值避免时序问题
    const PetRigCtorRef = (window as unknown as { PetRig?: PetRigCtor }).PetRig;

    // 形象图已压缩到 280×280，加版本参数避免浏览器复用旧的大图缓存
    const IMG_VER = '?v=20261116s';
    const IMG: Record<string, string> = {
        happy: './images/normal1.png' + IMG_VER,   // 开心
        idle: './images/normal2.png' + IMG_VER,    // 中性/发呆
        shy: './images/shy.png' + IMG_VER,         // 害羞
        surprised: './images/amazing.png' + IMG_VER, // 惊讶
        angry: './images/angry.png' + IMG_VER,     // 生气
        cry: './images/cry.png' + IMG_VER,         // 哭泣
        afraid: './images/afraid.png' + IMG_VER,   // 害怕
        amazed: './images/amazing2.png' + IMG_VER, // 惊叹
        care: './images/care.png' + IMG_VER,       // 关心
        hi: './images/hi.png' + IMG_VER,           // 打招呼
        salute: './images/salute.png' + IMG_VER,   // 敬礼
        tired: './images/tierd.png' + IMG_VER,     // 疲惫
        pull: './images/pull.png' + IMG_VER         // 被拖拽
    };
    const ACTIONS = ['jump', 'spin', 'wave', 'shake', 'heart', 'bounce', 'flip', 'wiggle', 'fall', 'dance', 'nod', 'cheer', 'roll', 'salute'];
    // 表情 → 形象映射：有专属形象的用专属形象，其余回退到 normal1/normal2
    const EXPR_IMG: Record<string, string> = {
        happy: 'happy', idle: 'idle', shy: 'shy', surprised: 'surprised',
        sleepy: 'idle', angry: 'angry', cool: 'happy', love: 'happy',
        dizzy: 'idle', excited: 'happy', thinking: 'idle', cry: 'cry',
        afraid: 'afraid', amazed: 'amazed', care: 'care', hi: 'hi',
        salute: 'salute', tired: 'tired'
    };

    // 状态
    let state = 'idle';           // idle | dragging
    let posX = 24;                // 水平位置（left）
    let velX = 0.35;              // 水平速度
    let wandering = true;
    let lastAction = 0;
    let lastExprSwitch = 0;
    // 心情状态机
    let moodLocked = false;       // 触发心情锁定（害羞/生气/疲倦期间不随机切表情）
    let moodTimer: number | null = null;
    let pokeCount = 0;            // 连续戳的次数
    let lastPokeTime = 0;         // 上次戳的时间
    const onlineStart = Date.now();
    const POKE_WINDOW = 8000;     // 戳的时间窗口（8秒）
    const POKE_ANGRY = 5;         // 连续戳多少次会生气
    const MOOD_DURATION = 5000;   // 触发心情持续时长
    const TIRE_TIME = 8 * 60 * 1000; // 在线多久会疲倦（8分钟）
    // 闲置漫游时可用的表情池（排除需触发的害羞/生气/疲倦）
    const IDLE_EXPRS = ['happy', 'idle', 'surprised', 'sleepy', 'cool', 'love',
        'dizzy', 'excited', 'thinking', 'afraid', 'cry', 'amazed', 'care', 'hi', 'salute'];
    const bubbleTexts = [
        '你好呀～', '要聊聊化学吗？', '点我开始对话！', '今天学点什么？',
        '元素的世界很奇妙～', '有什么想问的吗？', '我是小幻语！', '在发呆呢…',
        '戳戳我！', '一起来探索吧～', '化学好有趣！'
    ];

    const PET_SIZE = 110;
    const BOTTOM = 24;           // 固定距底部距离

    // 无 PetRig 时的兜底：直接在 canvas 上画静态形象
    let fallback: { draw: (name: string) => void; ready: boolean } | null = null;
    const cache: Record<string, HTMLImageElement> = {};

    let avatar: PetRigInstance;
    if (PetRigCtorRef) {
        avatar = new PetRigCtorRef({
            canvas,
            images: IMG,
            initial: 'happy',
            // 模型就绪后再淡入，避免白底/空画布闪现
            onReady: () => pet.classList.add('pet-ready')
        });
        // 调试入口：控制台里 __petAvatar.setSwing(1) 可以直接甩马尾，方便调参/验收
        (window as unknown as { __petAvatar?: PetRigInstance }).__petAvatar = avatar;
    } else {
        const ctx = canvas.getContext('2d');
        const draw = (name: string) => {
            const key = name in IMG ? name : 'happy';
            const paint = () => {
                if (!ctx) return;
                let img = cache[key];
                if (!img) {
                    img = new Image();
                    img.decoding = 'async';
                    img.src = IMG[key];
                    cache[key] = img;
                }
                if (!img.complete) {
                    img.onload = paint;
                    return;
                }
                canvas.width = PET_SIZE;
                canvas.height = PET_SIZE;
                ctx.clearRect(0, 0, PET_SIZE, PET_SIZE);
                const s = Math.min(PET_SIZE / img.width, PET_SIZE / img.height);
                const w = img.width * s;
                const h = img.height * s;
                ctx.drawImage(img, (PET_SIZE - w) / 2, (PET_SIZE - h) / 2, w, h);
            };
            paint();
        };
        fallback = { draw, ready: true };
        avatar = {
            setExpression: (name: string) => draw(name),
            setPointer: () => { },
            setIdlePaused: () => { }
        };
        draw('happy');
        pet.classList.add('pet-ready');
    }

    // 当前形象名称（避免重复切换同一形象）
    let currentImg = 'happy';
    // 换形象（Live2D 下即切表情组）
    function setImage(name: string) {
        const key = name in IMG ? name : 'happy';
        if (currentImg === key) return;
        currentImg = key;
        avatar.setExpression(key);
    }

    // 设置心情：切换形象，持续一段时间后解除锁定恢复漫游
    function setMood(expr: string, duration: number = MOOD_DURATION) {
        moodLocked = true;
        setImage(EXPR_IMG[expr] || 'happy');
        lastExprSwitch = Date.now();
        if (moodTimer !== null) clearTimeout(moodTimer);
        moodTimer = window.setTimeout(() => {
            moodLocked = false;
        }, duration || MOOD_DURATION);
    }

    // 播放动作（临时 CSS 动画，播完即止）
    let actionTimer: number | null = null;
    function playAction(action: string) {
        ACTIONS.forEach(a => canvas.classList.remove('act-' + a));
        // 强制重绘后再添加，确保动画重新触发
        void canvas.offsetWidth;
        canvas.classList.add('act-' + action);
        if (actionTimer !== null) clearTimeout(actionTimer);
        actionTimer = window.setTimeout(() => {
            canvas.classList.remove('act-' + action);
        }, 950);
    }

    // 显示气泡
    let bubbleTimer: number | null = null;
    function showBubble(text: string) {
        if (!bubble) return;
        bubble.textContent = text;
        bubble.classList.add('show');
        if (bubbleTimer !== null) clearTimeout(bubbleTimer);
        bubbleTimer = window.setTimeout(() => bubble.classList.remove('show'), 2200);
    }

    // 应用水平位置（bottom 固定）
    function applyPos() {
        pet.style.left = posX + 'px';
        pet.style.bottom = BOTTOM + 'px';
    }
    applyPos();

    // 自主左右漫游
    function wander() {
        if (!wandering || state === 'dragging') return;
        const w = window.innerWidth;
        const margin = 12;

        posX += velX;

        // 左右边界反弹
        if (posX < margin) { posX = margin; velX = Math.abs(velX); }
        if (posX > w - PET_SIZE - margin) { posX = w - PET_SIZE - margin; velX = -Math.abs(velX); }

        // 偶尔随机改变方向/速度
        if (Math.random() < 0.006) {
            velX = (Math.random() > 0.5 ? 1 : -1) * (0.2 + Math.random() * 0.6);
        }

        applyPos();
    }
    window.setInterval(wander, 33); // ~30fps

    // 闲置时随机切换表情 + 偶尔做动作 + 在线疲倦检测
    window.setInterval(() => {
        if (state === 'dragging') return;
        const now = Date.now();
        // 在线时间过长 → 疲倦（每次检测触发，不打断已锁定的心情）
        if (!moodLocked && now - onlineStart > TIRE_TIME) {
            setMood('tired');
        }
        // 心情锁定期间不随机切换表情
        if (!moodLocked) {
            // 每 5-9 秒切换表情（从闲置表情池随机，且保证画面和当前不同）
            if (now - lastExprSwitch > 5000 + Math.random() * 4000) {
                let next = IDLE_EXPRS[Math.floor(Math.random() * IDLE_EXPRS.length)];
                for (let i = 0; i < 5 && EXPR_IMG[next] === currentImg; i++) {
                    next = IDLE_EXPRS[Math.floor(Math.random() * IDLE_EXPRS.length)];
                }
                setImage(EXPR_IMG[next] || 'happy');
                lastExprSwitch = now;
            }
            // 每 8-15 秒做一个随机动作
            if (now - lastAction > 8000 + Math.random() * 7000) {
                playAction(ACTIONS[Math.floor(Math.random() * ACTIONS.length)]);
                lastAction = now;
            }
        }
    }, 1000);

    // 视线/头部跟随鼠标；同时把"指针的绝对横向速度"喂给马尾骨骼（拖拽甩动用的是绝对速度，
    // 不能用相对容器中心的位移——拖拽时容器跟着手走，相对位移几乎为零，那就是延时的来源）
    let lastPointerX = 0;
    let lastPointerT = 0;
    window.addEventListener('pointermove', (e: PointerEvent) => {
        const r = pet.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height * 0.45;
        const nx = (e.clientX - cx) / Math.max(220, window.innerWidth * 0.35);
        const ny = (e.clientY - cy) / Math.max(180, window.innerHeight * 0.4);
        avatar.setPointer?.(nx, ny);

        const now = performance.now();
        if (lastPointerT) {
            const dms = now - lastPointerT;
            // 只在 >=4ms 的采样上算速度：太密的两次事件算出的 px/ms 噪声极大
            if (dms >= 4 && dms < 200) {
                // 600px/s 视为满幅（日常拖拽大多在 300-600px/s，太高的阈值会显得尾巴"不动"）
                const v = (e.clientX - lastPointerX) / dms / 0.6;
                avatar.setSwing?.(Math.max(-1, Math.min(1, v)));
            }
        }
        lastPointerX = e.clientX;
        lastPointerT = now;
    }, { passive: true });

    // 拖拽（仅水平）
    let dragging = false;
    let dragMoved = false;
    let dragStartX = 0;
    let startLeft = 0;

    pet.addEventListener('pointerdown', (e: PointerEvent) => {
        dragging = true;
        dragMoved = false;
        wandering = false;
        state = 'dragging';
        setImage('pull');
        // 拖拽时暂停空闲呼吸/眨眼调度，手感更跟手
        avatar.setIdlePaused?.(true);
        pet.classList.add('dragging');
        try { pet.setPointerCapture(e.pointerId); } catch (_) { /* 指针捕获失败时忽略，拖拽仍可用 */ }
        dragStartX = e.clientX;
        startLeft = posX;
    });

    pet.addEventListener('pointermove', (e: PointerEvent) => {
        if (!dragging) return;
        const dx = e.clientX - dragStartX;
        if (Math.abs(dx) > 4) dragMoved = true;
        const w = window.innerWidth;
        const margin = 8;
        posX = Math.max(margin, Math.min(w - PET_SIZE - margin, startLeft + dx));
        applyPos();
    });

    function endDrag(e: PointerEvent) {
        if (!dragging) return;
        dragging = false;
        wandering = true;
        state = 'idle';
        pet.classList.remove('dragging');
        avatar.setIdlePaused?.(false);
        try { pet.releasePointerCapture(e.pointerId); } catch (_) { /* 已释放或未捕获时忽略 */ }
        // 只有拖拽才触发害羞
        if (dragMoved) {
            setMood('shy');
            playAction('heart');
            lastAction = Date.now();
        }
    }
    pet.addEventListener('pointerup', endDrag);
    pet.addEventListener('pointercancel', endDrag);

    // 点击（戳）：连续戳生气，单次戳随机表情
    pet.addEventListener('click', () => {
        if (dragMoved || state === 'dragging') return;
        const now = Date.now();
        // 超出时间窗口则重置计数
        if (now - lastPokeTime > POKE_WINDOW) pokeCount = 0;
        pokeCount++;
        lastPokeTime = now;
        if (pokeCount >= POKE_ANGRY) {
            // 一直戳 → 生气
            setMood('angry', 6000);
            showBubble('别戳啦！生气了！');
            pokeCount = 0;
        } else {
            // 戳一下 → 随机表情 + 随机动作（害羞只在拖拽后出现）
            const expr = IDLE_EXPRS[Math.floor(Math.random() * IDLE_EXPRS.length)];
            setMood(expr, 3000);
            playAction(ACTIONS[Math.floor(Math.random() * ACTIONS.length)]);
            showBubble(bubbleTexts[Math.floor(Math.random() * bubbleTexts.length)]);
        }
        lastAction = Date.now();
        // 打开对话面板
        window.dispatchEvent(new CustomEvent('toggle-chat-panel'));
    });

    // 对话面板打开时桌宠发光（由 useAssistant 维护 body.assistant-open）
    function syncActiveState() {
        pet.classList.toggle('active', document.body.classList.contains('assistant-open'));
    }
    window.setInterval(syncActiveState, 300);

    // 初始化：PetRig 已按 initial=happy 渲染；兜底模式再画一次
    if (fallback) fallback.draw('happy');
}
