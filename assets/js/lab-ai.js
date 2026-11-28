/* 实验室 AI：流式问答、器材聚焦与安全装载，不执行混合或加热。 */
(function () {
    'use strict';

    const API_BASE = window.location.origin;
    const IS_FILE = window.location.protocol === 'file:';
    const SAFE_REACTIONS = new Set([
        'AgNO3+NaCl', 'BaCl2+Na2CO3', 'CuSO4+NaOH', 'FeCl3+NaOH',
        'NaOH+Phenolphthalein', 'FeCl3+KSCN', 'CuSO4+Fe'
    ]);
    const CONTAINERS = new Set(['beaker', 'test-tube', 'flask']);
    const SCENE_CHIPS = [
        ['找烧杯', '请帮我聚焦烧杯'],
        ['准备沉淀反应物品', '请装载硝酸银与氯化钠反应所需的物品，只摆放，不要混合或加热']
    ];
    const EXPERIMENT_CHIPS = [
        ['实验步骤', '这个实验的关键步骤和先后顺序是什么？'],
        ['安全要点', '这个实验必须注意的安全事项、浓度和温度要求有哪些？'],
        ['异常处理', '这个实验可能出现哪些异常现象？出现时我该怎么处理？']
    ];

    let panel;
    let bodyEl;
    let inputEl;
    let sendBtn;
    let micBtn;
    let sceneStatusEl;
    let experimentSelect;
    let observedInput;
    let quickEl;
    let busy = false;
    let session = [];
    let currentTool = null;
    let pendingActions = [];

    // 语音识别状态
    let voiceCtrl = null;
    let voiceCtrlContinuous = false;
    let voiceCtrlMode = '';
    let voiceBase = '';
    let voiceListen = false;
    let handsFree = false;
    let voiceRestartTimer = null;
    let micPressTimer = null;
    let micPressHandled = false;
    let voiceMode = 'auto'; // 'auto' | 'online' | 'offline'
    let voiceBar = null;
    let voiceModeBtn = null;
    let voiceStatusEl = null;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function stripMarkup(text) {
        return String(text || '')
            .replace(/\*\*(.+?)\*\*/g, '$1')
            .replace(/`{1,3}/g, '')
            .replace(/^#{1,6}\s+/gm, '');
    }

    function scrollBottom() {
        bodyEl.scrollTop = bodyEl.scrollHeight;
    }

    function pushMessage(role, text) {
        const node = el('div', 'lab-ai-msg ' + role, text);
        bodyEl.appendChild(node);
        scrollBottom();
        return node;
    }

    function pushNotice(text, isError) {
        const node = el('div', isError ? 'lab-ai-error' : 'lab-ai-notice', text);
        bodyEl.appendChild(node);
        scrollBottom();
        return node;
    }

    function openPanel(open) {
        if (open === undefined) open = !panel.classList.contains('open');
        panel.classList.toggle('open', open);
        panel.setAttribute('aria-hidden', open ? 'false' : 'true');
        if (open) window.setTimeout(() => inputEl.focus({ preventScroll: true }), 180);
        else stopVoiceAll();
    }

    // ---------- 语音识别：语音转文字 + 免提对话（在线→离线→录音 三级回退） ----------
    function voiceUnsupported() {
        pushNotice('当前浏览器不支持语音识别，建议使用 Chrome 或 Edge 并允许麦克风权限。', true);
    }

    function voiceModeLabel() {
        return voiceMode === 'online' ? '在线' : voiceMode === 'offline' ? '离线' : '自动';
    }

    function updateVoiceModeLabel() {
        if (voiceModeBtn) voiceModeBtn.textContent = '🎙 语音：' + voiceModeLabel();
    }

    function setVoiceStatus(text) {
        if (!voiceStatusEl) return;
        voiceStatusEl.textContent = text || '';
        voiceStatusEl.style.display = text ? '' : 'none';
    }

    // 在线/离线识别均不可用时，退化为“录制语音备忘”，在对话流里展示可播放音频
    function pushAudio(blob) {
        if (!blob || !blob.size) return;
        const url = URL.createObjectURL(blob);
        const wrap = el('div', 'lab-ai-msg user');
        const audio = document.createElement('audio');
        audio.className = 'lab-ai-audio';
        audio.src = url;
        audio.controls = true;
        audio.preload = 'metadata';
        wrap.appendChild(audio);
        bodyEl.appendChild(wrap);
        scrollBottom();
        pushNotice('已保存语音备忘：当前环境无法在线或离线识别，可点击上方播放。');
    }

    function ensureVoiceCtrl(continuous) {
        if (voiceCtrl && voiceCtrlContinuous === continuous && voiceCtrlMode === voiceMode) return voiceCtrl;
        if (voiceCtrl) {
            voiceCtrl.abort();
            voiceCtrl = null;
        }
        if (!window.SpeechInput || !window.SpeechInput.supported) return null;
        voiceCtrlContinuous = continuous;
        voiceCtrlMode = voiceMode;
        voiceCtrl = window.SpeechInput.create({
            lang: 'zh-CN',
            continuous,
            mode: voiceMode,
            onStart() {
                setVoiceStatus('');
                voiceListen = true;
                if (micBtn) micBtn.classList.add('listening');
            },
            onStatus(text) {
                setVoiceStatus(text || '');
            },
            onInterim(text) {
                inputEl.value = voiceBase + text;
            },
            onResult(text) {
                voiceBase += text;
                inputEl.value = voiceBase;
            },
            onError(message, code) {
                setVoiceStatus('');
                voiceListen = false;
                if (micBtn) micBtn.classList.remove('listening');
                if (code === 'no-speech' || code === 'aborted') {
                    if (handsFree) scheduleVoiceRestart();
                    return;
                }
                handsFree = false;
                if (message) pushNotice(message, true);
            },
            onEnd(hadError) {
                setVoiceStatus('');
                voiceListen = false;
                if (micBtn) micBtn.classList.remove('listening');
                if (hadError) return;
                const text = inputEl.value.trim();
                if (!text) {
                    if (handsFree) scheduleVoiceRestart();
                    return;
                }
                // 免提模式：识别结束即自动发送，回答完继续听
                if (handsFree && !busy) {
                    inputEl.value = '';
                    ask(text);
                } else {
                    inputEl.focus({ preventScroll: true });
                }
            },
            onAudioRecording(blob) {
                pushAudio(blob);
            }
        });
        return voiceCtrl;
    }

    // 切换语音引擎偏好：自动 → 在线 → 离线 → 自动
    function cycleVoiceMode() {
        const order = ['auto', 'online', 'offline'];
        voiceMode = order[(order.indexOf(voiceMode) + 1) % order.length];
        updateVoiceModeLabel();
        const wasHandsFree = handsFree;
        const wasListening = voiceListen;
        stopVoiceAll();
        setVoiceStatus('语音模式：' + voiceModeLabel());
        if (wasHandsFree) {
            handsFree = true;
            startVoiceListening();
        } else if (wasListening) {
            startVoiceListening();
        }
    }

    function scheduleVoiceRestart() {
        if (voiceRestartTimer) window.clearTimeout(voiceRestartTimer);
        voiceRestartTimer = window.setTimeout(() => {
            voiceRestartTimer = null;
            if (handsFree && !busy) startVoiceListening();
        }, 450);
    }

    function startVoiceListening() {
        if (busy) return;
        const ctrl = ensureVoiceCtrl(handsFree);
        if (!ctrl) {
            voiceUnsupported();
            handsFree = false;
            return;
        }
        voiceBase = inputEl.value || '';
        voiceListen = true;
        if (micBtn) micBtn.classList.add('listening');
        ctrl.start();
    }

    function stopVoiceListening() {
        if (voiceRestartTimer) {
            window.clearTimeout(voiceRestartTimer);
            voiceRestartTimer = null;
        }
        if (voiceCtrl) voiceCtrl.stop();
        voiceListen = false;
        if (micBtn) micBtn.classList.remove('listening');
    }

    function stopVoiceAll() {
        if (voiceRestartTimer) {
            window.clearTimeout(voiceRestartTimer);
            voiceRestartTimer = null;
        }
        handsFree = false;
        voiceListen = false;
        if (micBtn) micBtn.classList.remove('listening');
        if (voiceCtrl) voiceCtrl.abort();
    }

    function toggleVoice() {
        if (busy) return;
        if (!window.SpeechInput || !window.SpeechInput.supported) {
            voiceUnsupported();
            return;
        }
        if (voiceListen) {
            handsFree = false;
            stopVoiceListening();
            return;
        }
        if (handsFree) {
            stopVoiceAll();
            return;
        }
        startVoiceListening();
    }

    function startHandsFree() {
        if (busy) return;
        if (!window.SpeechInput || !window.SpeechInput.supported) {
            voiceUnsupported();
            return;
        }
        if (handsFree) return;
        handsFree = true;
        pushNotice('🎧 免提对话已开启：说完自动发送，回答后继续聆听；点击麦克风退出。');
        startVoiceListening();
    }

    // 长按麦克风进入免提对话，单击做一次性语音转文字
    function onMicDown() {
        if (voiceListen || busy) return;
        micPressHandled = false;
        if (micPressTimer) window.clearTimeout(micPressTimer);
        micPressTimer = window.setTimeout(() => {
            micPressTimer = null;
            micPressHandled = true;
            startHandsFree();
        }, 550);
    }

    function onMicUp() {
        if (micPressTimer) {
            window.clearTimeout(micPressTimer);
            micPressTimer = null;
        }
    }

    function onMicClick() {
        if (micPressHandled) {
            micPressHandled = false;
            return;
        }
        toggleVoice();
    }

    function renderChips() {
        if (!quickEl) return;
        quickEl.innerHTML = '';
        const chips = experimentSelect && experimentSelect.value ? EXPERIMENT_CHIPS : SCENE_CHIPS;
        chips.forEach(([label, prompt]) => {
            const chip = el('button', 'lab-ai-chip', label);
            chip.type = 'button';
            chip.addEventListener('click', () => ask(prompt));
            quickEl.appendChild(chip);
        });
    }

    async function loadExperiments() {
        if (IS_FILE || !experimentSelect) return;
        try {
            const response = await fetch(API_BASE + '/api/lab/experiments');
            if (!response.ok) return;
            const data = await response.json();
            (data.items || []).forEach(item => {
                if (!item || !item.experiment_id) return;
                experimentSelect.appendChild(new Option(item.experiment_name, item.experiment_id));
            });
        } catch (error) {
            // 拉取失败时保留“通用问答”，不影响原有场景助手
        }
    }

    function pushSafety(flag) {
        if (!flag || !flag.message) return;
        const tone = flag.severity === 'block' ? ' lab-ai-safety-block' : '';
        const node = el('div', 'lab-ai-safety' + tone,
            (flag.severity === 'block' ? '安全拦截：' : '安全提醒：') + flag.message);
        bodyEl.appendChild(node);
        scrollBottom();
    }

    function injectUI() {
        const root = el('div');
        root.id = 'lab-ai-root';
        const launcher = el('button', 'lab-ai-launcher');
        launcher.type = 'button';
        launcher.setAttribute('aria-label', '打开实验助手');
        launcher.innerHTML =
            '<svg class="lab-ai-launcher-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
            '<path d="M9.5 3h5M10.5 3v5.2L6.2 16.3A2.2 2.2 0 0 0 8.2 19.6h7.6a2.2 2.2 0 0 0 2-3.3L13.5 8.2V3" ' +
            'stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>' +
            '<circle cx="10.4" cy="15.6" r="1" fill="currentColor"/>' +
            '<circle cx="13.8" cy="13.9" r="0.8" fill="currentColor"/>' +
            '</svg><span>实验助手</span><span class="lab-ai-launcher-dot"></span>';
        launcher.addEventListener('click', () => openPanel());

        panel = el('section', 'lab-ai-panel');
        panel.setAttribute('aria-hidden', 'true');
        const head = el('div', 'lab-ai-head');
        const heading = el('div');
        heading.appendChild(el('div', 'lab-ai-title', '实验助手'));
        heading.appendChild(el('div', 'lab-ai-sub', '小幻语 · 看步骤 / 判现象 / 提醒安全'));
        const close = el('button', 'lab-ai-close', '×');
        close.type = 'button';
        close.setAttribute('aria-label', '关闭 AI 面板');
        close.addEventListener('click', () => openPanel(false));
        head.appendChild(heading);
        head.appendChild(close);

        bodyEl = el('div', 'lab-ai-body');
        pushMessage('system', '可以让我找器材，或摆放安全反应所需物品。所有反应操作仍由你手动完成。');
        sceneStatusEl = el('div', 'lab-ai-scene-status');
        sceneStatusEl.setAttribute('role', 'status');
        sceneStatusEl.setAttribute('aria-live', 'polite');

        quickEl = el('div', 'lab-ai-quick');
        const config = el('div', 'lab-ai-config');
        experimentSelect = el('select', 'lab-ai-select');
        experimentSelect.setAttribute('aria-label', '选择实验');
        experimentSelect.appendChild(new Option('未选择实验（通用问答）', ''));
        experimentSelect.addEventListener('change', renderChips);
        const observeRow = el('div', 'lab-ai-observe-row');
        observedInput = el('input', 'lab-ai-observe');
        observedInput.type = 'text';
        observedInput.autocomplete = 'off';
        observedInput.placeholder = '选填：观察到的异常现象，如溶液变黑';
        observedInput.setAttribute('aria-label', '观察到的异常现象');
        observeRow.appendChild(observedInput);
        config.appendChild(experimentSelect);
        config.appendChild(observeRow);
        renderChips();

        // 语音模式切换 + 状态提示条（离线模型下载进度等）
        voiceBar = el('div', 'lab-ai-voice-bar');
        voiceModeBtn = el('button', 'lab-ai-mode-btn', '🎙 语音：自动');
        voiceModeBtn.type = 'button';
        voiceModeBtn.title = '切换语音识别模式：自动（在线→离线→录音）/ 在线 / 离线';
        voiceModeBtn.addEventListener('click', cycleVoiceMode);
        voiceStatusEl = el('div', 'lab-ai-voice-status');
        voiceStatusEl.setAttribute('role', 'status');
        voiceStatusEl.setAttribute('aria-live', 'polite');
        voiceStatusEl.style.display = 'none';
        voiceBar.appendChild(voiceModeBtn);
        voiceBar.appendChild(voiceStatusEl);

        const form = el('form', 'lab-ai-form');
        micBtn = el('button', 'lab-ai-mic', '🎤');
        micBtn.type = 'button';
        micBtn.title = '点击语音转文字 · 长按开启免提对话';
        micBtn.setAttribute('aria-label', '语音输入');
        micBtn.addEventListener('pointerdown', onMicDown);
        micBtn.addEventListener('pointerup', onMicUp);
        micBtn.addEventListener('pointerleave', onMicUp);
        micBtn.addEventListener('pointercancel', onMicUp);
        micBtn.addEventListener('contextmenu', event => event.preventDefault());
        micBtn.addEventListener('click', onMicClick);
        inputEl = el('input', 'lab-ai-input');
        inputEl.type = 'text';
        inputEl.placeholder = '例如：准备铜盐与铁反应的物品';
        inputEl.autocomplete = 'off';
        sendBtn = el('button', 'lab-ai-send', '发送');
        sendBtn.type = 'submit';
        form.appendChild(micBtn);
        form.appendChild(inputEl);
        form.appendChild(sendBtn);
        form.addEventListener('submit', event => {
            event.preventDefault();
            const question = inputEl.value.trim();
            if (!question || busy) return;
            inputEl.value = '';
            ask(question);
        });

        panel.appendChild(head);
        panel.appendChild(config);
        panel.appendChild(bodyEl);
        panel.appendChild(sceneStatusEl);
        panel.appendChild(quickEl);
        panel.appendChild(voiceBar);
        panel.appendChild(form);
        panel.appendChild(el('div', 'lab-ai-foot', '安全边界：不会自动混合、倾倒、加热、点燃，也不会伪造反应条件或现象。'));
        root.appendChild(launcher);
        root.appendChild(panel);
        document.body.appendChild(root);
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape') openPanel(false);
        });
    }

    function parseFrame(raw) {
        let event = 'message';
        const dataLines = [];
        raw.split('\n').forEach(line => {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
        });
        if (!dataLines.length) return null;
        try {
            return { event, data: JSON.parse(dataLines.join('\n')) };
        } catch (error) {
            return null;
        }
    }

    function setSceneStatus(text, tone) {
        sceneStatusEl.textContent = text || '';
        sceneStatusEl.dataset.tone = tone || 'ok';
    }

    function onlyKeys(value, allowed) {
        return Object.keys(value).every(key => allowed.includes(key));
    }

    function validReagent(value) {
        return typeof value === 'string' && /^[A-Za-z0-9-]{1,30}$/.test(value);
    }

    function isValidAction(action) {
        if (!action || action.target !== 'lab' || typeof action.id !== 'string' ||
            !/^scene-[A-Za-z0-9-]{8,80}$/.test(action.id)) return false;
        const params = action.params;
        if (!params || typeof params !== 'object' || Array.isArray(params)) return false;
        if (action.action === 'focus_equipment') {
            return onlyKeys(params, ['equipment', 'reagent']) &&
                typeof params.equipment === 'string' && /^[a-z][a-z0-9-]{1,40}$/.test(params.equipment) &&
                (params.reagent === undefined || validReagent(params.reagent));
        }
        if (action.action !== 'load_reaction') return false;
        if (!onlyKeys(params, ['reaction', 'container', 'items', 'note', 'loaded_only']) ||
            !SAFE_REACTIONS.has(params.reaction) || !CONTAINERS.has(params.container) ||
            params.loaded_only !== true || typeof params.note !== 'string' || params.note.length > 240 ||
            !Array.isArray(params.items) || params.items.length !== 3) return false;
        return params.items.every((item, index) => {
            if (!item || typeof item !== 'object' || Array.isArray(item) || !onlyKeys(item, ['type', 'reagent'])) return false;
            if (index === 0) return item.type === params.container && item.reagent === undefined;
            return ['reagent-liquid', 'solid-bottle'].includes(item.type) && validReagent(item.reagent);
        });
    }

    function performAction(action) {
        if (!window.ChemistryLab3D) {
            setSceneStatus('实验台尚未就绪，请稍后重试', 'warn');
            return;
        }
        try {
            if (action.action === 'focus_equipment') {
                const params = action.params;
                const result = window.ChemistryLab3D.focusEquipment(params.equipment, params.reagent || '');
                if (!result.ok) throw new Error(result.error || '定位失败');
                setSceneStatus('已定位：' + result.name + '；聚焦不会启动器材');
                return;
            }
            const result = window.ChemistryLab3D.loadReaction(action.params.items);
            if (!result.ok || result.loadedOnly !== true) throw new Error(result.error || '安全装载失败');
            setSceneStatus('已摆放 1 个容器和 2 个独立试剂瓶，未混合或加热。注意事项：' + action.params.note);
        } catch (error) {
            setSceneStatus('场景动作未完成：' + (error.message || '未知错误'), 'warn');
        }
    }

    function flushActions() {
        const queued = pendingActions.splice(0);
        queued.forEach(entry => {
            window.clearTimeout(entry.timer);
            performAction(entry.action);
        });
    }

    function executeAction(action, executedIds) {
        if (!isValidAction(action)) {
            setSceneStatus('已忽略未通过安全校验的实验室动作', 'warn');
            return;
        }
        if (executedIds.has(action.id)) return;
        executedIds.add(action.id);
        if (!window.ChemistryLab3D) {
            setSceneStatus('实验台正在初始化，动作已排队', 'warn');
            const entry = { action, timer: null };
            entry.timer = window.setTimeout(() => {
                const index = pendingActions.indexOf(entry);
                if (index >= 0) pendingActions.splice(index, 1);
                setSceneStatus('实验台初始化超时，未执行该动作', 'warn');
            }, 8000);
            pendingActions.push(entry);
            return;
        }
        performAction(action);
    }

    function pushTool(name, label) {
        const node = el('div', 'lab-ai-tool');
        node.appendChild(el('div', 'lab-ai-tool-title', label || name || '调用工具'));
        const detail = el('div', '', '正在执行…');
        node.appendChild(detail);
        bodyEl.appendChild(node);
        scrollBottom();
        return { node, detail };
    }

    function pushSources(items) {
        if (!Array.isArray(items) || !items.length) return;
        const box = el('div', 'lab-ai-sources');
        box.appendChild(el('div', 'lab-ai-source-title', '知识来源'));
        items.forEach(item => {
            box.appendChild(el('div', 'lab-ai-source-item',
                (item.ref || item.source_id || '本地知识库') + '：' + stripMarkup(item.snippet || '')));
        });
        bodyEl.appendChild(box);
        scrollBottom();
    }

    function ask(text) {
        if (busy) return;
        if ((experimentSelect && experimentSelect.value) || (observedInput && observedInput.value.trim())) {
            askLab(text);
        } else {
            askScene(text);
        }
    }

    async function askScene(text) {
        if (busy) return;
        openPanel(true);
        if (IS_FILE) {
            pushNotice('当前为静态预览，启动本地服务后才能使用 AI。', true);
            return;
        }
        busy = true;
        sendBtn.disabled = true;
        pushMessage('user', text);
        const pending = el('div', 'lab-ai-pending', '正在理解你的请求…');
        bodyEl.appendChild(pending);
        scrollBottom();
        const history = session.concat([{ role: 'user', content: text }]).slice(-10);
        const executedIds = new Set();
        let answerNode = null;
        let answerText = '';
        currentTool = null;

        try {
            const response = await fetch(API_BASE + '/api/aigent/chat/stream', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ history, surface: 'lab' })
            });
            if (!response.ok) throw new Error('http ' + response.status);
            if (!response.body) throw new Error('stream unsupported');
            const reader = response.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';

            while (true) {
                const step = await reader.read();
                if (step.done) break;
                buffer += decoder.decode(step.value, { stream: true });
                const frames = buffer.split('\n\n');
                buffer = frames.pop() || '';
                for (const frame of frames) {
                    const parsed = parseFrame(frame);
                    if (!parsed) continue;
                    const event = parsed.event;
                    const data = parsed.data || {};
                    if (event === 'status') {
                        if (data.text) pending.textContent = data.text;
                    } else if (event === 'tool') {
                        if (answerNode) answerNode = null;
                        currentTool = pushTool(data.name, data.label);
                        pending.textContent = data.name === 'control_scene' ? '正在校验实验室安全动作…' : '正在查询…';
                    } else if (event === 'tool_result') {
                        const result = data.result || {};
                        if (currentTool) {
                            currentTool.node.classList.add('done');
                            currentTool.detail.textContent = result.ok === false
                                ? '已拦截：' + (result.error || '请求不符合安全规则')
                                : (result.message || '已完成');
                            currentTool = null;
                        }
                        if (result.ok === false) pushNotice('安全护栏：' + (result.error || '动作已拒绝'));
                    } else if (event === 'scene_action') {
                        executeAction(data, executedIds);
                    } else if (event === 'sources') {
                        pushSources(data.items);
                    } else if (event === 'delta') {
                        if (!answerNode) {
                            pending.remove();
                            answerNode = pushMessage('assistant', '');
                        }
                        answerText += data.text || '';
                        answerNode.textContent = stripMarkup(answerText);
                        scrollBottom();
                    } else if (event === 'done') {
                        if (data.degraded && data.chain) pushNotice(data.chain);
                    } else if (event === 'error') {
                        throw new Error(data.error || 'stream error');
                    }
                }
            }
            pending.remove();
            if (!answerText) pushNotice('本轮没有生成文字回答，可换一种问法重试。');
            session = history.concat(answerText ? [{ role: 'assistant', content: answerText }] : []);
        } catch (error) {
            pending.remove();
            pushNotice('通信失败：' + (error.message || '未知错误'), true);
        } finally {
            busy = false;
            sendBtn.disabled = false;
            if (handsFree) scheduleVoiceRestart();
        }
    }

    async function askLab(text) {
        if (busy) return;
        openPanel(true);
        if (IS_FILE) {
            pushNotice('当前为静态预览，启动本地服务后才能使用实验助手。', true);
            return;
        }
        busy = true;
        sendBtn.disabled = true;
        pushMessage('user', text);
        const pending = el('div', 'lab-ai-pending', '正在核对实验安全配置…');
        bodyEl.appendChild(pending);
        scrollBottom();
        const history = session.slice(-8);
        let answerNode = null;
        let answerText = '';
        let blocked = false;

        try {
            const response = await fetch(API_BASE + '/api/lab/agent/stream', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    message: text,
                    experiment_id: experimentSelect.value || '',
                    observed_phenomenon: observedInput.value.trim(),
                    history
                })
            });
            if (!response.ok) throw new Error('http ' + response.status);
            if (!response.body) throw new Error('stream unsupported');
            const reader = response.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';

            while (true) {
                const step = await reader.read();
                if (step.done) break;
                buffer += decoder.decode(step.value, { stream: true });
                const frames = buffer.split('\n\n');
                buffer = frames.pop() || '';
                for (const frame of frames) {
                    const parsed = parseFrame(frame);
                    if (!parsed) continue;
                    const event = parsed.event;
                    const data = parsed.data || {};
                    if (event === 'safety') {
                        (data.safety_flags || []).forEach(pushSafety);
                        if (data.mode === 'blocked') {
                            blocked = true;
                            pending.textContent = '请求已被安全规则拦截';
                        } else {
                            pending.textContent = '正在检索实验知识库…';
                        }
                    } else if (event === 'sources') {
                        pushSources(data.items);
                    } else if (event === 'delta') {
                        if (!answerNode) {
                            pending.remove();
                            answerNode = pushMessage('assistant', '');
                        }
                        answerText += data.text || '';
                        answerNode.textContent = stripMarkup(answerText);
                        scrollBottom();
                    } else if (event === 'done') {
                        if (data.mode === 'blocked') {
                            blocked = true;
                            if (data.refusal) pushNotice(data.refusal, true);
                        } else if (!data.ok) {
                            pushNotice(data.error || '本轮回答未完成，请重试。', true);
                        }
                    } else if (event === 'error') {
                        throw new Error(data.message || 'stream error');
                    }
                }
            }
            pending.remove();
            if (!blocked && !answerText) pushNotice('本轮没有生成文字回答，可换一种问法重试。');
            if (answerText) {
                session = session.concat([{ role: 'assistant', content: answerText }]).slice(-8);
                if (!blocked && window.ProgressTrack) {
                    const expName = (experimentSelect && experimentSelect.selectedOptions && experimentSelect.selectedOptions[0])
                        ? experimentSelect.selectedOptions[0].textContent : '虚拟实验';
                    ProgressTrack.record('experiment', expName, 8);
                }
            }
        } catch (error) {
            pending.remove();
            pushNotice('通信失败：' + (error.message || '未知错误'), true);
        } finally {
            busy = false;
            sendBtn.disabled = false;
            if (handsFree) scheduleVoiceRestart();
        }
    }

    function start() {
        injectUI();
        loadExperiments();
        document.addEventListener('chemistry-lab-ready', flushActions);
        if (window.ChemistryLab3D) flushActions();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
