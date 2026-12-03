/* =========================================================================
 * 衣选优品 · 智能客服对话
 * 优先调用服务端大模型代理；不可用时自动回退本地知识库。
 * ========================================================================= */
(function () {
  "use strict";

  var KB = window.KB;
  var E = window.ChatEngine;
  var ChatApi = window.ChatApi || null;
  if (!KB || !E) return;
  E.init(KB);

  var $ = function (sel, root) {
    return (root || document).querySelector(sel);
  };
  var $$ = function (sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  };

  var STORE_KEY = "yixuan.chat.v3";

  var dom = {
    log: $("#chatLog"),
    chips: $("#chatChips"),
    form: $("#composer"),
    input: $("#chatInput"),
    reset: $("#btnReset"),
    toast: $("#toast"),
    mode: $("#agentMode")
  };

  var state = {
    messages: [],
    chips: [],
    lastEntryId: null,
    busy: false,
    apiWarned: false
  };

  var toastTimer = null;

  /* ------------------------------- 工具函数 ------------------------------- */

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function icon(id, cls) {
    return '<svg class="icon ' + (cls || "") + '" aria-hidden="true"><use href="#' + id + '"></use></svg>';
  }

  function timeNow() {
    var d = new Date();
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  function scrollBottom(smooth) {
    window.requestAnimationFrame(function () {
      dom.log.scrollTo({ top: dom.log.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    });
  }

  function syncScrollState() {
    dom.log.classList.toggle("is-scrolled", dom.log.scrollTop > 8);
  }

  function showToast(msg) {
    dom.toast.textContent = msg;
    dom.toast.classList.add("show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      dom.toast.classList.remove("show");
    }, 2200);
  }

  function copyText(text) {
    var done = function () {
      showToast("已复制");
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done).catch(function () {
        legacyCopy(text, done);
      });
    } else {
      legacyCopy(text, done);
    }
  }

  function legacyCopy(text, done) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    document.body.removeChild(ta);
    if (ok) done();
    else showToast("复制失败，请手动选择");
  }

  /* ------------------------------- 消息渲染 ------------------------------- */

  function plainText(resp) {
    var b = resp.blocks || {};
    var parts = [];
    if (b.lead) parts.push(b.lead);
    (b.points || []).forEach(function (p) {
      parts.push("· " + p);
    });
    if (b.quote) parts.push("【标准话术】" + b.quote);
    if (b.note) parts.push("提示：" + b.note);
    return parts.join("\n");
  }

  function buildBlocks(b) {
    var frag = document.createDocumentFragment();
    if (!b) return frag;

    if (b.lead) frag.appendChild(el("p", "blk-lead", b.lead));

    if (b.points && b.points.length) {
      var ul = el("ul", "points");
      b.points.forEach(function (t) {
        ul.appendChild(el("li", null, t));
      });
      frag.appendChild(ul);
    }

    if (b.quote) {
      var q = el("div", "quote");
      q.appendChild(el("span", "quote-label", "标准话术"));
      q.appendChild(el("p", "quote-text", b.quote));
      frag.appendChild(q);
    }

    if (b.note) {
      var n = el("p", "note");
      n.innerHTML = icon("i-info");
      n.appendChild(el("span", null, b.note));
      frag.appendChild(n);
    }

    return frag;
  }

  /* 把模型返回的纯文本转成段落 + 要点列表 */
  function buildRichText(text) {
    var frag = document.createDocumentFragment();
    var clean = String(text || "")
      .replace(/\*\*/g, "")
      .replace(/^#{1,6}\s*/gm, "");
    var list = null;

    clean.split(/\n/).forEach(function (line) {
      var raw = line.replace(/\s+$/, "").trim();
      if (!raw) {
        list = null;
        return;
      }
      if (/^[·•\-]\s*/.test(raw)) {
        if (!list) {
          list = el("ul", "points");
          frag.appendChild(list);
        }
        list.appendChild(el("li", null, raw.replace(/^[·•\-]\s*/, "")));
      } else {
        list = null;
        frag.appendChild(el("p", null, raw.replace(/^\d+[.、]\s*/, "")));
      }
    });

    return frag;
  }

  function renderUser(text) {
    var wrap = el("div", "msg msg-user");
    var body = el("div", "msg-body");
    var bubble = el("div", "bubble");
    bubble.textContent = text;
    body.appendChild(bubble);
    wrap.appendChild(body);
    dom.log.appendChild(wrap);
  }

  function renderBot(resp, time) {
    var wrap = el("div", "msg msg-bot" + (resp.kind === "handoff" ? " is-handoff" : ""));

    var avatar = el("div", "msg-avatar", "衣");
    avatar.setAttribute("aria-hidden", "true");
    wrap.appendChild(avatar);

    var body = el("div", "msg-body");

    var head = el("div", "msg-head");
    head.appendChild(el("span", "msg-tag", resp.tag || "小衣"));
    if (time) head.appendChild(el("span", "msg-time", time));
    body.appendChild(head);

    var bubble = el("div", "bubble");
    if (resp.kind === "ai") {
      bubble.appendChild(buildRichText(resp.blocks && resp.blocks.lead));
    } else {
      bubble.appendChild(buildBlocks(resp.blocks || {}));
    }

    var needsHandoff = (resp.blocks && resp.blocks.handoff) || resp.handoff;
    if (needsHandoff) {
      var box = el("div", "handoff-box");
      box.appendChild(
        el(
          "p",
          "handoff-text",
          resp.kind === "ai" ? "需要进一步核实？可转接人工客服。" : "这条涉及实时信息，建议转由人工客服确认。"
        )
      );
      var btn = el("button", "link-btn", "转人工核实");
      btn.type = "button";
      btn.setAttribute("data-action", "handoff");
      box.appendChild(btn);
      bubble.appendChild(box);
    }

    body.appendChild(bubble);

    var tools = el("div", "msg-tools");
    var copy = el("button", "copy-btn");
    copy.type = "button";
    copy.innerHTML = icon("i-copy") + "<span>复制</span>";
    copy.addEventListener("click", function () {
      copyText(plainText(resp));
    });
    tools.appendChild(copy);
    body.appendChild(tools);

    wrap.appendChild(body);
    dom.log.appendChild(wrap);
    return wrap;
  }

  function pushMessage(msg) {
    state.messages.push(msg);
  }

  function save() {
    try {
      sessionStorage.setItem(
        STORE_KEY,
        JSON.stringify({
          messages: state.messages,
          chips: state.chips,
          lastEntryId: state.lastEntryId
        })
      );
    } catch (e) {
      /* 隐私模式下忽略存储失败 */
    }
  }

  /* ------------------------------- 快捷提问 ------------------------------- */

  function setChips(list) {
    state.chips = (list || []).slice(0, 4);
    dom.chips.innerHTML = "";
    state.chips.forEach(function (q) {
      var b = el("button", "chip", q);
      b.type = "button";
      b.addEventListener("click", function () {
        send(q);
      });
      dom.chips.appendChild(b);
    });
    save();
  }

  /* -------------------------------- 对话流程 ------------------------------- */

  function showTyping() {
    removeTyping();
    var wrap = el("div", "msg msg-bot msg-typing");
    wrap.id = "typingIndicator";

    var avatar = el("div", "msg-avatar", "衣");
    avatar.setAttribute("aria-hidden", "true");
    wrap.appendChild(avatar);

    var body = el("div", "msg-body");
    var bubble = el("div", "bubble typing");
    bubble.innerHTML = "<span></span><span></span><span></span>";
    body.appendChild(bubble);
    wrap.appendChild(body);

    dom.log.appendChild(wrap);
    scrollBottom();
  }

  function removeTyping() {
    var t = $("#typingIndicator");
    if (t) t.parentNode.removeChild(t);
  }

  function commitBot(resp) {
    var time = timeNow();
    pushMessage({ role: "bot", resp: resp, time: time });
    renderBot(resp, time);
    setChips(resp.chips || []);
    state.busy = false;
    save();
    scrollBottom(true);
  }

  function buildHistory() {
    return state.messages
      .slice(-6)
      .map(function (m) {
        if (m.role === "user") return { role: "user", content: m.text };
        var text = m.resp ? plainText(m.resp) : "";
        return text ? { role: "assistant", content: text } : null;
      })
      .filter(Boolean);
  }

  function useApiFor(local) {
    if (!ChatApi || !ChatApi.isOn()) return false;
    if (!local) return false;
    if (local.kind === "greeting" || local.kind === "thanks" || local.kind === "bye") return false;
    if (local.kind === "handoff") return false; // 转人工话术保持固定
    return true;
  }

  function finish(value, history) {
    removeTyping();

    var local = E.respond(value, { lastEntryId: state.lastEntryId });
    if (!local) local = E.respond("你好", {});
    if (local.contextId) state.lastEntryId = local.contextId;
    local.chips = local.chips || [];

    if (!useApiFor(local)) {
      commitBot(local);
      return;
    }

    var startedAt = Date.now();
    ChatApi.ask(value, history)
      .then(function (res) {
        var reply = res && typeof res.reply === "string" ? res.reply.trim() : "";
        if (!reply) throw new Error("empty reply");
        var wait = Math.max(0, 420 - (Date.now() - startedAt));
        window.setTimeout(function () {
          commitBot({
            kind: "ai",
            tag: "AI 客服",
            handoff: !!res.handoff,
            chips: local.chips,
            blocks: { lead: reply }
          });
        }, wait);
      })
      .catch(function (err) {
        if (!state.apiWarned) {
          state.apiWarned = true;
          showToast(
            err && err.status === 503 ? "未配置 API Key，已使用知识库回答" : "AI 暂不可用，已切换知识库回答"
          );
        }
        commitBot(local);
      });
  }

  function send(text) {
    var value = String(text == null ? "" : text).trim();
    if (!value || state.busy) return;

    state.busy = true;
    setChips([]);

    var history = buildHistory();

    pushMessage({ role: "user", text: value, time: timeNow() });
    renderUser(value);
    dom.input.value = "";
    scrollBottom();

    showTyping();
    var delay = 420 + Math.min(560, value.length * 16);
    window.setTimeout(function () {
      finish(value, history);
    }, delay);
  }

  function greet() {
    dom.log.innerHTML = "";
    var resp = E.greeting();
    var time = timeNow();
    pushMessage({ role: "bot", resp: resp, time: time });
    renderBot(resp, time);
    setChips(resp.chips || []);
    state.lastEntryId = "store-intro";
    save();
  }

  function resetChat() {
    try {
      sessionStorage.removeItem(STORE_KEY);
    } catch (e) {
      /* ignore */
    }
    state.messages = [];
    state.chips = [];
    state.lastEntryId = null;
    state.busy = false;
    removeTyping();
    greet();
    showToast("已开始新的对话");
    window.setTimeout(function () {
      dom.input.focus();
    }, 120);
  }

  function restore() {
    try {
      var raw = sessionStorage.getItem(STORE_KEY);
      if (!raw) return false;
      var data = JSON.parse(raw);
      if (!data || !data.messages || !data.messages.length) return false;

      state.messages = data.messages;
      state.lastEntryId = data.lastEntryId || null;
      dom.log.innerHTML = "";
      data.messages.forEach(function (m) {
        if (m.role === "user") renderUser(m.text);
        else if (m.resp) renderBot(m.resp, m.time);
      });
      setChips(data.chips || []);
      scrollBottom();
      return true;
    } catch (e) {
      return false;
    }
  }

  /* -------------------------------- 交互绑定 ------------------------------- */

  function handleAction(action) {
    if (action === "handoff") {
      send("转人工");
      window.setTimeout(function () {
        dom.input.focus();
      }, 120);
    } else if (action === "reset") {
      resetChat();
    }
  }

  function bind() {
    document.addEventListener("click", function (ev) {
      var target = ev.target.closest ? ev.target.closest("[data-action]") : null;
      if (!target) return;
      ev.preventDefault();
      handleAction(target.getAttribute("data-action"));
    });

    dom.form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      send(dom.input.value);
    });

    dom.reset.addEventListener("click", resetChat);
    dom.log.addEventListener("scroll", syncScrollState, { passive: true });
  }

  function probeApi() {
    if (!ChatApi) return;
    ChatApi.probe().then(function (on) {
      document.documentElement.setAttribute("data-api", on ? "on" : "off");
      if (dom.mode) dom.mode.textContent = on ? "AI 客服在线" : "智能客服在线";
    });
  }

  function init() {
    bind();
    if (!restore()) greet();
    probeApi();
  }

  init();
})();
