/**
 * SpeechInput — 语音转文字统一入口（在线 Web Speech + 离线 Vosk + 录音回退）
 *
 *   const ctrl = window.SpeechInput.create({
 *     lang: 'zh-CN', continuous: false,
 *     mode: 'auto',          // 'auto' | 'online' | 'offline'，决定首选引擎
 *     onStatus(text, percent),
 *     onStart(), onInterim(text), onResult(finalText),
 *     onError(message, code), onEnd(hadError),
 *     onAudioRecording(blob) // 仅在回退到“录音备忘”时触发
 *   })
 *   ctrl.start() / ctrl.stop() / ctrl.abort() / ctrl.isActive()
 *
 * 回退策略：mode 只决定“先试谁”，失败后自动降级，保证功能不中断：
 *   auto    : Web Speech → 服务器识别 → Vosk 离线 → MediaRecorder 录音
 *   online  : Web Speech → 服务器识别 → Vosk 离线 → MediaRecorder 录音
 *   offline : Vosk 离线   → Web Speech → 服务器识别 → MediaRecorder 录音
 * 其中“服务器识别”把录音上传到 /speech/recognize，由 DashScope Paraformer 识别，
 * 用于微信内置浏览器等不支持 Web Speech 的环境。
 * 仅对“可恢复”的错误降级（如在线的 network / service-not-allowed）；
 * 权限拒绝（not-allowed）等不可恢复错误直接上报，不做无效降级。
 */
(function () {
    'use strict';

    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;

    function noop() { }

    function errMsg(err) {
        return (err && err.message) ? err.message : String(err);
    }

    // ---------- 引擎 1：Web Speech API（在线） ----------
    function createWebSpeech(options) {
        var rec = new SR();
        rec.lang = options.lang || 'zh-CN';
        rec.interimResults = true;
        rec.continuous = options.continuous !== false;

        var active = false;
        var hadError = false;

        rec.onstart = function () {
            active = true;
            hadError = false;
            if (options.onStart) options.onStart();
        };
        rec.onresult = function (event) {
            var interimText = '';
            var finalText = '';
            for (var i = event.resultIndex; i < event.results.length; i += 1) {
                var result = event.results[i];
                var text = result[0] ? result[0].transcript : '';
                if (result.isFinal) finalText += text;
                else interimText += text;
            }
            if (interimText && options.onInterim) options.onInterim(interimText);
            if (finalText && options.onResult) options.onResult(finalText);
        };
        rec.onerror = function (event) {
            hadError = true;
            active = false;
            var code = event && event.error ? event.error : 'unknown';
            var messages = {
                'not-allowed': '麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试。',
                'service-not-allowed': '当前环境不允许使用在线语音服务，正在尝试离线识别…',
                'no-speech': '没有听到声音，请靠近麦克风再说一次。',
                'audio-capture': '没有检测到麦克风设备。',
                'network': '在线语音识别需要网络连接，正在尝试离线识别…',
                'aborted': ''
            };
            var message = Object.prototype.hasOwnProperty.call(messages, code)
                ? messages[code]
                : ('语音识别出错：' + code);
            if (message && options.onError) options.onError(message, code);
        };
        rec.onend = function () {
            active = false;
            if (options.onEnd) options.onEnd(hadError);
        };

        return {
            kind: 'web',
            supported: true,
            start: function () {
                if (active) return;
                hadError = false;
                try { rec.start(); } catch (error) { /* 重复 start 忽略 */ }
            },
            stop: function () { try { rec.stop(); } catch (error) { /* ignore */ } },
            abort: function () { try { rec.abort(); } catch (error) { /* ignore */ } },
            isActive: function () { return active; }
        };
    }

    // ---------- 引擎 2：服务器识别（微信等不支持 Web Speech 的环境） ----------
    // 采集麦克风 PCM → 重采样为 16kHz → 上传 /speech/recognize → 返回文字。
    // 免提（continuous）模式下带简易静音检测：说完静音约 1.2 秒自动结束并识别。
    function createServerASR(options) {
        var stream = null, ctx = null, processor = null, sourceNode = null;
        var chunks = [], active = false, busy = false, aborted = false;
        var lastVoiceAt = 0, heardVoice = false, startedAt = 0;

        function cleanup() {
            try { if (processor) processor.disconnect(); } catch (e) { /* ignore */ }
            try { if (sourceNode) sourceNode.disconnect(); } catch (e) { /* ignore */ }
            try { if (ctx) ctx.close(); } catch (e) { /* ignore */ }
            try { if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
            stream = null; ctx = null; processor = null; sourceNode = null;
        }

        // Float32 多段缓冲 → 16kHz Int16 PCM（线性抽取重采样）
        function toPCM(buffers, inputRate) {
            var total = 0, i;
            for (i = 0; i < buffers.length; i += 1) total += buffers[i].length;
            var merged = new Float32Array(total), offset = 0;
            for (i = 0; i < buffers.length; i += 1) {
                merged.set(buffers[i], offset);
                offset += buffers[i].length;
            }
            var ratio = inputRate / 16000;
            var outLen = Math.floor(total / ratio);
            var out = new Int16Array(outLen);
            for (i = 0; i < outLen; i += 1) {
                var s = Math.max(-1, Math.min(1, merged[Math.floor(i * ratio)] || 0));
                out[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
            }
            return new Uint8Array(out.buffer);
        }

        function finishError(message, code) {
            if (options.onError) options.onError(message, code);
            if (options.onEnd) options.onEnd(true);
        }

        function upload(buffers, inputRate) {
            var pcm = toPCM(buffers, inputRate);
            if (!pcm.length) { finishError('没有听到声音，请靠近麦克风再说一次。', 'no-speech'); return; }
            if (options.onStatus) options.onStatus('正在识别…', -1);
            fetch('/speech/recognize?sample_rate=16000', {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: pcm
            }).then(function (r) { return r.json(); }).then(function (res) {
                busy = false;
                if (aborted) return;
                if (res && res.ok && res.text) {
                    if (options.onResult) options.onResult(res.text);
                    if (options.onEnd) options.onEnd(false);
                } else {
                    finishError((res && res.error) ? ('语音识别失败：' + res.error) : '没有识别到内容，请再说一次。', 'server-asr');
                }
            }).catch(function (err) {
                busy = false;
                if (aborted) return;
                finishError('语音识别服务不可用：' + errMsg(err), 'server-asr');
            });
        }

        // 停止采集；send=true 时把已录音频上传识别
        function finish(send) {
            if (!active) return;
            active = false;
            var buffers = chunks; chunks = [];
            var rate = ctx ? ctx.sampleRate : 48000;
            cleanup();
            if (send) { busy = true; upload(buffers, rate); }
        }

        return {
            kind: 'server',
            supported: true,
            start: function () {
                if (active || busy) return;
                aborted = false; chunks = []; heardVoice = false;
                startedAt = Date.now(); lastVoiceAt = Date.now();
                if (options.onStatus) options.onStatus('准备录音…', -1);
                navigator.mediaDevices.getUserMedia({
                    video: false,
                    audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
                }).then(function (s) {
                    if (aborted) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
                    stream = s;
                    var AC = window.AudioContext || window.webkitAudioContext;
                    ctx = new AC();
                    if (ctx.state === 'suspended' && ctx.resume) { try { ctx.resume(); } catch (e) { /* ignore */ } }
                    sourceNode = ctx.createMediaStreamSource(s);
                    processor = ctx.createScriptProcessor(4096, 1, 1);
                    processor.onaudioprocess = function (e) {
                        if (!active) return;
                        var data = e.inputBuffer.getChannelData(0);
                        chunks.push(new Float32Array(data));
                        // 简易能量检测：免提模式下，说过话之后持续静音约 1.2 秒自动结束
                        var sum = 0, count = 0;
                        for (var i = 0; i < data.length; i += 32) { sum += data[i] * data[i]; count += 1; }
                        var rms = Math.sqrt(sum / Math.max(1, count));
                        if (rms > 0.012) { lastVoiceAt = Date.now(); heardVoice = true; }
                        if (options.continuous && heardVoice &&
                            Date.now() - lastVoiceAt > 1200 && Date.now() - startedAt > 1500) {
                            finish(true);
                        }
                    };
                    sourceNode.connect(processor);
                    processor.connect(ctx.destination);   // 输出缓冲不写数据，保持静音，不会回放麦克风
                    active = true;
                    if (options.onStatus) options.onStatus('', 0);
                    if (options.onStart) options.onStart();
                }).catch(function (err) {
                    active = false;
                    finishError('无法访问麦克风：' + errMsg(err), 'mic-denied');
                });
            },
            stop: function () { finish(true); },
            abort: function () { aborted = true; active = false; chunks = []; cleanup(); },
            isActive: function () { return active; }
        };
    }

    // ---------- 引擎 3：MediaRecorder 录音备忘（最后兜底） ----------
    function createRecorder(options) {
        var rec = null, stream = null, chunks = [], active = false;
        function cleanup() {
            try { if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
            rec = null; stream = null; chunks = [];
        }
        return {
            kind: 'recorder',
            supported: true,
            start: function () {
                if (active) return;
                chunks = [];
                if (options.onStatus) options.onStatus('离线识别不可用，改为录制语音备忘…', -1);
                navigator.mediaDevices.getUserMedia({ video: false, audio: true }).then(function (s) {
                    if (!active) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
                    stream = s;
                    rec = new MediaRecorder(stream);
                    rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
                    rec.onstop = function () {
                        var wasActive = active;
                        active = false;
                        var blob = new Blob(chunks, { type: 'audio/webm' });
                        cleanup();
                        if (wasActive && blob.size && options.onAudioRecording) options.onAudioRecording(blob);
                        if (options.onEnd) options.onEnd(!wasActive);
                    };
                    rec.start();
                    active = true;
                    if (options.onStart) options.onStart();
                }).catch(function (err) {
                    active = false;
                    if (options.onError) options.onError('无法访问麦克风：' + errMsg(err), 'mic-denied');
                    if (options.onEnd) options.onEnd(true);
                });
            },
            stop: function () { if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch (e) { /* ignore */ } } },
            abort: function () {
                active = false;
                if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch (e) { /* ignore */ } }
                else cleanup();
            },
            isActive: function () { return active; }
        };
    }

    function engineAvailable(kind) {
        if (kind === 'web') return !!SR;
        if (kind === 'server') {
            return window.location.protocol !== 'file:' &&
                !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
                    (window.AudioContext || window.webkitAudioContext));
        }
        if (kind === 'offline') return !!(window.SpeechOffline && window.SpeechOffline.supported);
        if (kind === 'recorder') return !!(navigator.mediaDevices && window.MediaRecorder);
        return false;
    }

    function create(options) {
        options = options || {};
        var mode = options.mode || 'auto';

        var current = null;   // 当前引擎控制器
        var tried = {};       // 已尝试过的引擎
        var active = false;   // 逻辑会话是否进行中
        var stoppedByUser = false;
        var fallingBack = false;

        function preferredOrder() {
            var list = [];
            if (mode === 'offline') {
                if (engineAvailable('offline')) list.push('offline');
                if (engineAvailable('web')) list.push('web');
            } else if (engineAvailable('web')) {
                list.push('web');
            }
            // 服务器识别优先于离线 Vosk：无需下载模型，微信内也能用
            if (engineAvailable('server')) list.push('server');
            if (mode !== 'offline' && engineAvailable('offline')) list.push('offline');
            if (engineAvailable('recorder')) list.push('recorder');
            return list;
        }

        function pickNext() {
            var order = preferredOrder();
            for (var i = 0; i < order.length; i += 1) {
                if (!tried[order[i]]) return order[i];
            }
            return null;
        }

        // 给引擎套一层：拦截 onError / onEnd 驱动降级，其余回调直通上层
        function wrapOptions(kind) {
            return {
                lang: options.lang,
                continuous: options.continuous,
                onStatus: options.onStatus,
                onAudioRecording: options.onAudioRecording,
                onStart: function () {
                    if (!current || current.kind !== kind) return;
                    active = true;
                    stoppedByUser = false;
                    if (options.onStart) options.onStart();
                },
                onInterim: options.onInterim,
                onResult: options.onResult,
                onError: function (message, code) { handleEngineError(kind, message, code); },
                onEnd: function (hadError) { handleEngineEnd(kind, hadError); }
            };
        }

        function makeEngine(kind) {
            if (kind === 'web') return createWebSpeech(wrapOptions(kind));
            if (kind === 'server') return createServerASR(wrapOptions(kind));
            if (kind === 'offline') {
                var eng = window.SpeechOffline.create(wrapOptions(kind));
                eng.kind = 'offline';
                return eng;
            }
            var rec = createRecorder(wrapOptions(kind));
            rec.kind = 'recorder';
            return rec;
        }

        function switchEngine(kind) {
            tried[kind] = true;
            var eng = makeEngine(kind);
            current = eng;
            eng.start();
        }

        function handleEngineError(kind, message, code) {
            // server 引擎的“停止”表示“录音结束、开始识别”，此阶段的错误仍需上报
            if (stoppedByUser && kind !== 'server') return;
            if (!current || current.kind !== kind) return;

            // 判定是否值得降级：仅可恢复错误才降级；权限类错误降级无意义
            var shouldFallback = false;
            if (stoppedByUser) {
                shouldFallback = false;   // 用户已主动停止，不再自动开启新引擎录音
            } else if (kind === 'web' && /^(network|service-not-allowed|unsupported)$/.test(code)) {
                shouldFallback = true;
            } else if (kind === 'server' && code === 'server-asr') {
                shouldFallback = true;
            } else if (kind === 'offline') {
                shouldFallback = true;
            }
            // recorder 是最后兜底，不再降级

            if (shouldFallback) {
                var next = pickNext();
                if (next) {
                    fallingBack = true;
                    try { current.abort(); } catch (e) { /* ignore */ }
                    current = null;
                    switchEngine(next);
                    return;
                }
            }
            if (options.onError) options.onError(message, code);
        }

        function handleEngineEnd(kind, hadError) {
            if (!current || current.kind !== kind) return; // 旧引擎的收尾，忽略
            if (fallingBack) {
                fallingBack = false;
                return; // 正在切换引擎，新引擎会接管会话
            }
            active = false;
            current = null;
            if (options.onEnd) options.onEnd(hadError);
        }

        return {
            supported: preferredOrder().length > 0,
            start: function () {
                if (active) return;
                stoppedByUser = false;
                fallingBack = false;
                tried = {};
                var first = pickNext();
                if (!first) {
                    if (options.onError) options.onError('当前环境没有可用的语音识别或录音方式。', 'unsupported');
                    if (options.onEnd) options.onEnd(true);
                    return;
                }
                active = true;
                switchEngine(first);
            },
            stop: function () {
                stoppedByUser = true;
                if (current) { try { current.stop(); } catch (e) { /* ignore */ } }
                else if (active) { active = false; if (options.onEnd) options.onEnd(false); }
            },
            abort: function () {
                stoppedByUser = true;
                if (current) { try { current.abort(); } catch (e) { /* ignore */ } }
                else if (active) { active = false; if (options.onEnd) options.onEnd(true); }
            },
            isActive: function () { return active; }
        };
    }

    var offlineSupported = !!(window.SpeechOffline && window.SpeechOffline.supported);
    var recorderSupported = !!(navigator.mediaDevices && window.MediaRecorder);
    var serverSupported = window.location.protocol !== 'file:' &&
        !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
            (window.AudioContext || window.webkitAudioContext));

    window.SpeechInput = {
        supported: !!(SR || serverSupported || offlineSupported || recorderSupported),
        webSupported: !!SR,
        serverSupported: serverSupported,
        offlineSupported: offlineSupported,
        recorderSupported: recorderSupported,
        create: create
    };
})();
