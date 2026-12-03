/* =========================================================================
 * 大模型代理客户端
 * - 只与同源 /api 通信，API Key 始终保存在服务端环境变量
 * - 探测失败 / 请求失败时，由 app.js 回退到本地知识库回答
 * ========================================================================= */
window.ChatApi = (function () {
  "use strict";

  var cfg = (window.CHAT_CONFIG && window.CHAT_CONFIG.api) || {};
  var ENDPOINT = cfg.endpoint || "/api/chat";
  var HEALTH = cfg.health || "/api/health";
  var TIMEOUT = Number(cfg.timeout) || 26000;
  var configured = cfg.enabled;

  var mode = configured === true ? "on" : configured === false ? "off" : "unknown";
  var probing = null;

  function isOn() {
    return mode === "on";
  }

  function canProbe() {
    return typeof fetch === "function" && /^https?:$/.test(window.location.protocol);
  }

  function probe() {
    if (mode !== "unknown") return Promise.resolve(mode === "on");
    if (!canProbe()) {
      mode = "off";
      return Promise.resolve(false);
    }
    if (probing) return probing;

    var controller = new AbortController();
    var timer = window.setTimeout(function () {
      controller.abort();
    }, 2500);

    probing = fetch(HEALTH, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store"
    })
      .then(function (res) {
        if (!res.ok) return null;
        return res.json();
      })
      .then(function (data) {
        mode = data && data.ok && data.configured ? "on" : "off";
        return mode === "on";
      })
      .catch(function () {
        mode = "off";
        return false;
      })
      .then(function (on) {
        window.clearTimeout(timer);
        return on;
      });

    return probing;
  }

  function ask(question, history) {
    if (typeof fetch !== "function") {
      return Promise.reject(new Error("当前环境不支持 fetch"));
    }

    var controller = new AbortController();
    var timer = window.setTimeout(function () {
      controller.abort();
    }, TIMEOUT);

    return fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ question: question, history: history || [] }),
      signal: controller.signal,
      cache: "no-store"
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (!res.ok) {
              var err = new Error((data && data.error) || "HTTP " + res.status);
              err.status = res.status;
              throw err;
            }
            return data;
          });
      })
      .then(function (data) {
        window.clearTimeout(timer);
        return data;
      })
      .catch(function (err) {
        window.clearTimeout(timer);
        throw err;
      });
  }

  return {
    probe: probe,
    ask: ask,
    isOn: isOn,
    mode: function () {
      return mode;
    }
  };
})();
