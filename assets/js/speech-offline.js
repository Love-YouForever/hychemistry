/**
 * SpeechOffline — 基于 vosk-browser 的浏览器端离线语音识别（WASM）
 *
 * 设计目标：在没有网络的环境下也能完成“语音转文字”。
 *   1. 通过 Service Worker（/sw.js）把 vosk 运行库与中文模型缓存到本地；
 *      首次联网加载后，断网时由 SW 从 Cache Storage 返回，实现真正离线。
 *   2. 调用接口与 speech-input.js 保持一致，方便上层做“在线→离线→录音”回退：
 *
 *   const ctrl = window.SpeechOffline.create({
 *     lang: 'zh-CN',
 *     onStatus(text, percent),   // 加载/下载进度提示
 *     onStart(), onInterim(text), onResult(finalText),
 *     onError(message, code), onEnd(hadError)
 *   })
 *   ctrl.start() / ctrl.stop() / ctrl.abort() / ctrl.isActive()
 *
 * 依赖：vosk-browser@0.0.5（CDN 加载，由 SW 缓存）。只使用官方 README 中
 * 确认过的 API：Vosk.createModel(url) / new model.KaldiRecognizer() /
 * rec.on('result'|'partialresult') / rec.acceptWaveform(audioBuffer) / rec.remove()。
 */
(function () {
    'use strict';

    var LIB_URL = 'https://cdn.jsdelivr.net/npm/vosk-browser@0.0.5/dist/vosk.js';
    var MODEL_URL = 'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-cn-0.3.tar.gz';
    var SW_URL = '/sw.js';

    var modelPromise = null;
    var swReady = null;

    function report(options, text, percent) {
        if (options && options.onStatus) options.onStatus(text, percent);
    }

    function registerSW() {
        if (!('serviceWorker' in navigator)) return Promise.resolve(false);
        if (swReady) return swReady;
        swReady = navigator.serviceWorker.register(SW_URL)
            .then(function () { return navigator.serviceWorker.ready; })
            .then(function () {
                // 必须等当前页面被 SW 控制，否则随后的模型请求不会经过 SW，无法写入缓存
                if (navigator.serviceWorker.controller) return true;
                return new Promise(function (resolve) {
                    var done = false;
                    function finish(v) { if (!done) { done = true; resolve(v); } }
                    var timer = setTimeout(function () { finish(!!navigator.serviceWorker.controller); }, 3000);
                    navigator.serviceWorker.addEventListener('controllerchange', function () {
                        clearTimeout(timer);
                        finish(true);
                    });
                });
            })
            .catch(function () { return false; });
        return swReady;
    }

    function loadLib(options) {
        if (window.Vosk) return Promise.resolve();
        return new Promise(function (resolve, reject) {
            report(options, '加载离线识别引擎…', -1);
            var s = document.createElement('script');
            s.src = LIB_URL;
            s.async = true;
            s.onload = function () {
                if (window.Vosk) resolve();
                else reject(new Error('vosk 引擎加载失败'));
            };
            s.onerror = function () {
                reject(new Error('vosk 引擎加载失败（可能没有网络，且本地尚无缓存）'));
            };
            document.head.appendChild(s);
        });
    }

    // 预热下载模型：带进度，同时请求会经过 SW 被写入缓存；离线时由 SW 直接返回缓存
    function warmModel(options) {
        return new Promise(function (resolve, reject) {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', MODEL_URL, true);
            xhr.responseType = 'arraybuffer';
            var lastMb = -1;
            xhr.onprogress = function (e) {
                var mb = Math.round(e.loaded / 1048576);
                if (e.lengthComputable) {
                    var pct = Math.round((e.loaded / e.total) * 100);
                    report(options, '正在下载离线语音模型（约 33MB，仅首次需要，之后可完全离线）… ' + pct + '% (' + mb + 'MB)', pct);
                } else if (mb !== lastMb) {
                    lastMb = mb;
                    report(options, '正在下载离线语音模型（约 33MB，仅首次需要，之后可完全离线）… ' + mb + 'MB', -1);
                }
            };
            xhr.onload = function () {
                if (xhr.status >= 200 && xhr.status < 300) resolve();
                else reject(new Error('模型下载失败：HTTP ' + xhr.status));
            };
            xhr.onerror = function () { reject(new Error('模型下载失败：网络错误')); };
            xhr.send();
        });
    }

    function ensureModel(options) {
        if (modelPromise) return modelPromise;
        modelPromise = registerSW().then(function () {
            return loadLib(options).then(function () { return warmModel(options); }).then(function () {
                report(options, '正在初始化离线识别模型，请稍候…', -1);
                return window.Vosk.createModel(MODEL_URL);
            }).then(function (model) {
                try { if (model && model.setLogLevel) model.setLogLevel(-1); } catch (e) { /* ignore */ }
                return model;
            });
        });
        modelPromise.catch(function () { modelPromise = null; }); // 失败后允许下次重试
        return modelPromise;
    }

    function create(options) {
        options = options || {};
        var stream = null, ctx = null, source = null, node = null, sink = null, rec = null;
        var active = false;

        function teardown() {
            active = false;
            try { if (node) node.disconnect(); } catch (e) { /* ignore */ }
            try { if (source) source.disconnect(); } catch (e) { /* ignore */ }
            try { if (sink) sink.disconnect(); } catch (e) { /* ignore */ }
            try { if (ctx && ctx.state !== 'closed') ctx.close(); } catch (e) { /* ignore */ }
            try { if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
            try { if (rec) rec.remove(); } catch (e) { /* ignore */ }
            stream = ctx = source = node = sink = rec = null;
        }

        return {
            kind: 'offline',
            supported: true,
            start: function () {
                if (active) return;
                active = true;
                ensureModel(options).then(function (model) {
                    if (!active) return;
                    rec = new model.KaldiRecognizer();
                    rec.on('result', function (m) {
                        var t = m && m.result && m.result.text;
                        if (t && options.onResult) options.onResult(t);
                    });
                    rec.on('partialresult', function (m) {
                        var t = m && m.result && m.result.partial;
                        if (t && options.onInterim) options.onInterim(t);
                    });
                    rec.on('error', function (err) {
                        if (!active) return;
                        var msg = (err && err.message) ? err.message : String(err);
                        if (options.onError) options.onError('离线识别出错：' + msg, 'offline-error');
                    });
                    return navigator.mediaDevices.getUserMedia({
                        video: false,
                        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 }
                    });
                }).then(function (s) {
                    if (!active) {
                        if (s) s.getTracks().forEach(function (t) { t.stop(); });
                        return;
                    }
                    stream = s;
                    var AC = window.AudioContext || window.webkitAudioContext;
                    ctx = new AC({ sampleRate: 16000 });
                    source = ctx.createMediaStreamSource(stream);
                    node = ctx.createScriptProcessor(4096, 1, 1);
                    sink = ctx.createGain();
                    sink.gain.value = 0; // 静音输出到 destination，避免麦克风回授啸叫
                    // ScriptProcessor 只有连接到 destination 才会触发 onaudioprocess
                    node.onaudioprocess = function (e) {
                        try { if (rec) rec.acceptWaveform(e.inputBuffer); } catch (err) { /* ignore */ }
                    };
                    source.connect(node);
                    node.connect(sink);
                    sink.connect(ctx.destination);
                    if (options.onStart) options.onStart();
                }).catch(function (err) {
                    if (!active) return;
                    active = false;
                    var msg = (err && err.message) ? err.message : String(err);
                    if (/denied|permission|NotAllowed/i.test(msg)) {
                        msg = '麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试。';
                    }
                    if (options.onError) options.onError(msg, 'offline-error');
                    if (options.onEnd) options.onEnd(true);
                });
            },
            stop: function () {
                var wasActive = active;
                teardown();
                if (options.onEnd) options.onEnd(!wasActive);
            },
            abort: function () {
                teardown();
                if (options.onEnd) options.onEnd(true);
            },
            isActive: function () { return active; }
        };
    }

    var supported = !!(
        navigator.mediaDevices && navigator.mediaDevices.getUserMedia &&
        (window.AudioContext || window.webkitAudioContext) &&
        (window.MediaRecorder || true)
    );

    window.SpeechOffline = {
        supported: supported,
        create: create,
        ensureModel: ensureModel,
        LIB_URL: LIB_URL,
        MODEL_URL: MODEL_URL
    };

    // 提前注册 Service Worker：让页面尽早被控制，
    // 这样用户首次进入离线识别时模型下载就能被缓存，之后断网也可用。
    try { registerSW(); } catch (e) { /* ignore */ }
})();
