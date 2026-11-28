/*
 * 元素幻语 PWA Service Worker
 *
 * 职责：
 *  1) 应用离线支持：页面与静态资源采用 network-first（在线始终拿最新，
 *     不干扰 Vite 开发 / HMR），离线时回退到 Cache Storage。
 *  2) 语音离线支持：vosk 引擎与中文模型这两个跨域大文件采用 cache-first，
 *     首次联网下载后即可完全离线做浏览器端语音识别。
 *
 * 动态接口（/api/、/speech/）与非 GET 请求一律直通网络，不缓存。
 */
var APP_CACHE = 'hy-app-v1';
var VOSK_CACHE = 'speech-offline-v1';
var VOSK_URLS = [
    'https://cdn.jsdelivr.net/npm/vosk-browser@0.0.5/dist/vosk.js',
    'https://ccoreilly.github.io/vosk-browser/models/vosk-model-small-cn-0.3.tar.gz'
];
var APP_SHELL = [
    './',
    './主页.html',
    './manifest.json',
    './assets/css/learning.css',
    './assets/icons/icon-192.png',
    './assets/icons/icon-512.png'
];

self.addEventListener('install', function (event) {
    event.waitUntil(
        caches.open(APP_CACHE).then(function (cache) {
            // 容错预缓存：个别资源缺失不影响整体安装
            return Promise.allSettled(APP_SHELL.map(function (url) { return cache.add(url); }));
        }).then(function () { return self.skipWaiting(); })
    );
});

self.addEventListener('activate', function (event) {
    event.waitUntil(
        caches.keys().then(function (keys) {
            return Promise.all(keys.map(function (key) {
                if (key !== APP_CACHE && key !== VOSK_CACHE) return caches.delete(key);
            }));
        }).then(function () { return self.clients.claim(); })
    );
});

function cacheFirst(request) {
    return caches.open(VOSK_CACHE).then(function (cache) {
        return cache.match(request).then(function (cached) {
            if (cached) return cached;
            return fetch(request).then(function (response) {
                if (response && response.status === 200) cache.put(request, response.clone());
                return response;
            });
        });
    });
}

function networkFirst(request, isNavigate) {
    return fetch(request).then(function (response) {
        if (response && response.status === 200) {
            var clone = response.clone();
            caches.open(APP_CACHE).then(function (cache) { cache.put(request, clone); });
        }
        return response;
    }).catch(function () {
        return caches.open(APP_CACHE).then(function (cache) {
            return cache.match(request).then(function (cached) {
                if (cached) return cached;
                if (isNavigate) return cache.match('./主页.html');
                return Response.error();
            });
        });
    });
}

self.addEventListener('fetch', function (event) {
    var request = event.request;
    if (VOSK_URLS.indexOf(request.url) !== -1) {
        event.respondWith(cacheFirst(request));
        return;
    }
    if (request.method !== 'GET') return;

    var url = new URL(request.url);
    if (url.pathname.indexOf('/api/') === 0 || url.pathname.indexOf('/speech/') === 0) return;
    if (url.origin !== self.location.origin) return;

    var isNavigate = request.mode === 'navigate' || url.pathname === '/' || url.pathname.slice(-5) === '.html';
    event.respondWith(networkFirst(request, isNavigate));
});
