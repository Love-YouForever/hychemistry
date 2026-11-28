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
 *   auto    : Web Speech → Vosk 离线 → MediaRecorder 录音
 *   online  : Web Speech → Vosk 离线 → MediaRecorder 录音
 *   offline : Vosk 离线   → Web Speech → MediaRecorder 录音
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
            } else {
                if (engineAvailable('web')) list.push('web');
                if (engineAvailable('offline')) list.push('offline');
            }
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
            if (stoppedByUser) return;
            if (!current || current.kind !== kind) return;

            // 判定是否值得降级：仅可恢复错误才降级；权限类错误降级无意义
            var shouldFallback = false;
            if (kind === 'web' && /^(network|service-not-allowed|unsupported)$/.test(code)) {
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

    window.SpeechInput = {
        supported: !!(SR || offlineSupported || recorderSupported),
        webSupported: !!SR,
        offlineSupported: offlineSupported,
        recorderSupported: recorderSupported,
        create: create
    };
})();
