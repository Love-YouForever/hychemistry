/**
 * ProgressTrack — 供纯静态页面（小游戏 / 虚拟实验室等）上报学习事件。
 * 与 Vue 侧 src/lib/progress.ts 共用同一 localStorage 令牌，保证积分互通。
 *
 *   window.ProgressTrack.record('game', 'element2048', 5, '得分 1024')
 *   window.ProgressTrack.record('experiment', '氯离子检验', 8)
 */
(function () {
    'use strict';
    var KEY = 'hy_auth_token';
    function token() { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } }
    function setToken(t) { try { t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY); } catch (e) { } }

    function req(path, opts) {
        opts = opts || {};
        var headers = { 'Content-Type': 'application/json' };
        if (opts.auth !== false && token()) headers['X-Auth-Token'] = token();
        return fetch(path, {
            method: opts.method || 'GET',
            headers: headers,
            body: opts.body ? JSON.stringify(opts.body) : undefined
        }).then(function (r) { return r.json(); }).catch(function () { return { ok: false }; });
    }

    function ensure() {
        if (token()) return Promise.resolve(true);
        return req('/api/auth/guest', { method: 'POST', auth: false }).then(function (r) {
            if (r && r.ok) { setToken(r.token); return true; }
            return false;
        }).catch(function () { return false; });
    }

    window.ProgressTrack = {
        record: function (kind, ref, score, meta) {
            return ensure().then(function () {
                return req('/api/progress/record', {
                    method: 'POST',
                    body: { kind: kind, ref: ref || '', score: (score == null ? null : score), meta: meta || '' }
                });
            }).catch(function () { return { ok: false }; });
        }
    };
})();
