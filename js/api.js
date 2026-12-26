/* ============================================================
 * 星愿物语 · 前端接口层
 * ------------------------------------------------------------
 * 有服务器时（remote 模式）：玩家注册 / 存档同步 / 运维端接口
 * 没有服务器时（local 模式）：退回纯本地 localStorage 玩法
 * ============================================================ */
(function (global) {
  'use strict';

  var CREDS_KEY = 'xingyuan_player_v1';
  var ADMIN_TOKEN_KEY = 'xingyuan_admin_token';

  function readCreds() {
    try {
      var raw = global.localStorage.getItem(CREDS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }
  function writeCreds(creds) {
    try {
      if (creds) global.localStorage.setItem(CREDS_KEY, JSON.stringify(creds));
      else global.localStorage.removeItem(CREDS_KEY);
    } catch (e) { /* ignore */ }
  }

  function fetchWithTimeout(url, opts, ms) {
    opts = opts || {};
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, ms || 8000);
    opts.signal = ctl.signal;
    return fetch(url, opts).finally(function () { clearTimeout(timer); });
  }

  function jsonFetch(url, opts) {
    opts = opts || {};
    return fetchWithTimeout(url, opts).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { /* ignore */ }
        if (!res.ok) {
          var err = new Error((data && data.error) || ('请求失败（' + res.status + '）'));
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  function postJson(url, body, extraHeaders) {
    var headers = { 'Content-Type': 'application/json' };
    if (extraHeaders) Object.keys(extraHeaders).forEach(function (k) { headers[k] = extraHeaders[k]; });
    return jsonFetch(url, { method: 'POST', headers: headers, body: JSON.stringify(body) });
  }

  var Api = {
    mode: 'local',
    config: null,
    configRev: 0,
    creds: null,
  };

  /**
   * 初始化：探测服务器是否可用；可用则取配置 + 尝试恢复本机玩家
   */
  Api.init = function () {
    Api.creds = readCreds();
    return fetchWithTimeout('/api/health', {}, 2500)
      .then(function (res) {
        if (!res.ok) throw new Error('no api');
        return res.json();
      })
      .then(function (health) {
        if (!health || !health.ok) throw new Error('no api');
        Api.mode = 'remote';
        return jsonFetch('/api/config');
      })
      .then(function (cfg) {
        Api.config = cfg.config;
        Api.configRev = cfg.rev;
        if (Api.creds && Api.creds.id && Api.creds.token) {
          return fetchWithTimeout('/api/player/me?id=' + encodeURIComponent(Api.creds.id) + '&token=' + encodeURIComponent(Api.creds.token), {}, 6000)
            .then(function (res) {
              if (res.status === 404 || res.status === 401) {
                Api.creds = null;
                writeCreds(null);
                return { mode: 'remote', config: Api.config, configRev: Api.configRev, creds: null, state: null };
              }
              if (!res.ok) throw new Error('me failed');
              return res.json().then(function (me) {
                Api.configRev = Math.max(Api.configRev, me.configRev || 0);
                return { mode: 'remote', config: Api.config, configRev: Api.configRev, creds: Api.creds, state: me.state, name: me.name };
              });
            })
            .catch(function () {
              return { mode: 'remote', config: Api.config, configRev: Api.configRev, creds: Api.creds, state: null, stateUnavailable: true };
            });
        }
        return { mode: 'remote', config: Api.config, configRev: Api.configRev, creds: null, state: null };
      })
      .catch(function () {
        Api.mode = 'local';
        Api.config = global.GAME_DATA;
        Api.configRev = 0;
        return { mode: 'local', config: global.GAME_DATA, configRev: 0, creds: null, state: null };
      });
  };

  Api.register = function (name, state) {
    return postJson('/api/player/register', { name: name, state: state }).then(function (data) {
      var creds = { id: data.id, token: data.token };
      Api.creds = creds;
      writeCreds(creds);
      return data;
    });
  };

  Api.sync = function (state) {
    if (Api.mode !== 'remote' || !Api.creds) return Promise.resolve(null);
    return postJson('/api/player/sync', {
      id: Api.creds.id,
      token: Api.creds.token,
      state: state,
      ackGifts: Array.isArray(state.seenGifts) ? state.seenGifts : [],
    });
  };

  Api.fetchConfig = function () {
    return jsonFetch('/api/config').then(function (cfg) {
      Api.config = cfg.config;
      Api.configRev = cfg.rev;
      return cfg;
    });
  };

  Api.clearPlayer = function () {
    Api.creds = null;
    writeCreds(null);
  };

  /* ---------------- 运维端接口 ---------------- */
  Api.adminToken = function () {
    try { return sessionStorage.getItem(ADMIN_TOKEN_KEY) || ''; } catch (e) { return ''; }
  };
  Api.adminSetToken = function (token) {
    try {
      if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
      else sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    } catch (e) { /* ignore */ }
  };
  Api.adminLogin = function (password) {
    return postJson('/api/admin/login', { password: password }).then(function (data) {
      Api.adminSetToken(data.token);
      return data;
    });
  };
  Api.adminFetch = function (path, opts) {
    opts = opts || {};
    var token = Api.adminToken();
    var headers = { 'Authorization': 'Bearer ' + token };
    var fetchOpts = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      fetchOpts.body = JSON.stringify(opts.body);
    }
    return jsonFetch('/api/admin' + path, fetchOpts).catch(function (err) {
      if (err && err.status === 401) {
        Api.adminSetToken('');
        try { global.dispatchEvent(new CustomEvent('admin-unauthorized')); } catch (e) { /* ignore */ }
      }
      throw err;
    });
  };

  global.Api = Api;
})(window);
