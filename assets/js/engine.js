/* =========================================================================
 * 衣选优品 · 本地检索问答引擎
 * 纯逻辑实现：不依赖 DOM、不发起任何网络请求。
 * 采用“关键词命中 + 中文二元组相似度 + 上下文加权”的轻量检索方案。
 * ========================================================================= */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.ChatEngine = factory();
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  var KB = null;
  var entries = [];
  var byId = {};
  var THRESHOLD = 3.4;

  /* ------------------------------- 文本处理 ------------------------------- */

  var PUNCT = /[\s\u3000，。！？、；：,.!?;:"'“”‘’（）()【】\[\]{}<>《》~`\-—_/\\|+*=#@&^%$·…]/g;

  function normalize(text) {
    return String(text == null ? "" : text)
      .toLowerCase()
      .replace(PUNCT, "");
  }

  function bigrams(str) {
    var out = [];
    if (!str) return out;
    if (str.length === 1) return [str];
    for (var i = 0; i < str.length - 1; i++) out.push(str.slice(i, i + 2));
    return out;
  }

  function dice(aSet, bSet) {
    if (!aSet.length || !bSet.length) return 0;
    var b = bSet.slice();
    var hit = 0;
    for (var i = 0; i < aSet.length; i++) {
      var idx = b.indexOf(aSet[i]);
      if (idx > -1) {
        hit++;
        b.splice(idx, 1);
      }
    }
    return (2 * hit) / (aSet.length + bSet.length);
  }

  function uniq(arr) {
    var seen = {};
    return arr.filter(function (x) {
      if (seen[x]) return false;
      seen[x] = true;
      return true;
    });
  }

  /* -------------------------------- 初始化 -------------------------------- */

  function init(kb) {
    KB = kb;
    entries = kb.entries.map(function (e) {
      var kw = uniq(e.kw.map(normalize).filter(Boolean));
      var qs = (e.q || []).map(normalize);
      return {
        raw: e,
        id: e.id,
        cat: e.cat,
        kw: kw,
        qs: qs,
        qbs: qs.map(bigrams),
        tb: bigrams(normalize(e.title)),
        hay: normalize([e.title, (e.kw || []).join(" "), (e.q || []).join(" ")].join(" "))
      };
    });
    byId = {};
    entries.forEach(function (e) {
      byId[e.id] = e;
    });
    return api;
  }

  function catName(id) {
    if (!KB) return "";
    var found = null;
    KB.categories.forEach(function (c) {
      if (c.id === id) found = c;
    });
    return found ? found.name : "";
  }

  function getEntry(id) {
    return byId[id] ? byId[id].raw : null;
  }

  /* ---------------------------------- 打分 --------------------------------- */

  function scoreEntry(e, q, qb, raw) {
    var s = 0;
    var hits = 0;
    var matched = [];

    /* 长关键词优先，避免“人工”和“人工客服”同时计分造成过度加权 */
    var kws = e.kw.slice().sort(function (a, b) {
      return b.length - a.length;
    });
    for (var i = 0; i < kws.length; i++) {
      var kw = kws[i];
      if (kw.length < 2) continue;
      if (q.indexOf(kw) > -1) {
        var covered = false;
        for (var c = 0; c < matched.length; c++) {
          if (matched[c].indexOf(kw) > -1) {
            covered = true;
            break;
          }
        }
        if (covered) continue;
        matched.push(kw);
        s += 2 + kw.length * 1.2;
        hits++;
      } else if (q.length >= 2 && kw.indexOf(q) > -1) {
        s += 1 + q.length * 0.8;
        hits++;
      }
    }

    var bestAlias = 0;
    if (e.qs.length) {
      for (var j = 0; j < e.qs.length; j++) {
        var alias = e.qs[j];
        if (alias === q) bestAlias = Math.max(bestAlias, 1);
        else if (q.length >= 2 && alias.indexOf(q) > -1) bestAlias = Math.max(bestAlias, 0.7);
        else bestAlias = Math.max(bestAlias, dice(qb, e.qbs[j]));
      }
    }
    s += bestAlias * 7;

    s += dice(qb, e.tb) * 4;

    if (hits >= 2) s += 1.2;

    return s;
  }

  var bumps = {};

  function rank(raw, ctx) {
    var q = normalize(raw);
    if (!q) return [];
    var qb = bigrams(q);
    bumps = { "size-basic": 0, "shoe-size": 0, "product-hat": 0 };

    if (/电话|联系方式|工作时间|上班|几点|营业时间/.test(raw)) bumps["store-hours"] += 6;
    if (/身高|体重|公斤|kg|多高|多重/.test(raw)) bumps["size-basic"] += 7;
    if (/(1[3-9]\d)[^\d]{0,8}(\d{2})(?!\d)/.test(raw)) bumps["size-basic"] += 5;
    if (/脚长|脚宽|脚背/.test(raw)) bumps["shoe-size"] += 6.5;
    if (/尺码|码数|穿多大|什么码|选码/.test(raw)) bumps["size-basic"] += 2.2;
    if (/头围/.test(raw)) bumps["product-hat"] += 4;

    var out = entries.map(function (e) {
      var s = scoreEntry(e, q, qb, raw);
      if (bumps[e.id]) s += bumps[e.id];
      if (ctx && ctx.lastEntryId === e.id && s > 0) s += 1.5;
      return { entry: e.raw, id: e.id, score: s };
    });

    out.sort(function (a, b) {
      return b.score - a.score;
    });
    return out;
  }

  /* --------------------------------- 话术构造 ------------------------------- */

  function buildChips(entry) {
    var chips = (entry.follow || []).slice(0, 4);
    if (entry.handoff && chips.indexOf("转人工") === -1 && chips.length < 4) chips.push("转人工");
    return chips.slice(0, 4);
  }

  function entryResponse(entry) {
    var isHuman = entry.action === "human" || entry.id === "human";
    return {
      kind: isHuman ? "handoff" : "entry",
      entryId: entry.id,
      cat: entry.cat,
      tag: entry.tag || catName(entry.cat),
      blocks: {
        lead: entry.lead || "",
        points: entry.points || [],
        quote: entry.quote || "",
        note: entry.note || "",
        handoff: !!entry.handoff
      },
      chips: buildChips(entry)
    };
  }

  function greeting() {
    return {
      kind: "greeting",
      entryId: "store-intro",
      cat: "store",
      tag: "欢迎语",
      blocks: {
        lead:
          "您好，我是小衣，衣选优品的智能客服。选款、尺码、发货与售后，都可以直接在这里问我。",
        points: [
          "尺码问题请告诉我身高体重、平时穿的码和偏好的松紧，我会结合具体款式给参考；",
          "订单、物流、库存、退款等实时信息我查不到，会明确提示您转人工核实，不编造答案。"
        ],
        quote: "",
        note: "本页为教学示范，回答基于店铺知识库。",
        handoff: false
      },
      chips: KB.quickAsks.slice(0, 4)
    };
  }

  function thanks() {
    return {
      kind: "thanks",
      tag: "客套",
      blocks: {
        lead: "不客气～如果还有选款、尺码或售后方面的问题，随时问我。"
      },
      chips: ["尺码怎么选？", "怎么申请退换货？", "转人工"]
    };
  }

  function bye() {
    return {
      kind: "bye",
      tag: "送别",
      blocks: {
        lead: "好的，祝您购物愉快。有需要随时回来找我。"
      },
      chips: ["再说说发货", "尺码怎么选？", "怎么转人工？"]
    };
  }

  function fallback(ranked) {
    var chips = [];
    if (ranked && ranked[0] && ranked[0].score >= 2.6 && ranked[0].entry.q && ranked[0].entry.q[0]) {
      chips.push(ranked[0].entry.q[0]);
    }
    KB.quickAsks.slice(0, 3).forEach(function (q) {
      if (chips.indexOf(q) === -1) chips.push(q);
    });
    if (chips.indexOf("转人工") === -1) chips.push("转人工");

    return {
      kind: "fallback",
      tag: "知识库未覆盖",
      blocks: {
        lead: "这个问题我暂时没有在知识库里找到准确答案，我不想给您不准确的答复。",
        points: [
          "您可以换个说法再问一次，或者从下面这些常见问题里选一个。",
          "如果是订单、物流、库存、退款这类实时信息，建议直接联系人工客服核实。"
        ],
        note: KB.handoff.note,
        handoff: true
      },
      chips: chips.slice(0, 4)
    };
  }

  function orderNumberResponse(raw) {
    return {
      kind: "entry",
      entryId: "order-lookup",
      cat: "order",
      tag: "订单查询",
      blocks: {
        lead: "看起来您提供了一串数字，可能是订单编号。查询订单状态、物流和退款进度需要账号权限，我这边无法直接读取。",
        points: KB.handoff.prep.slice(),
        note: "如需人工协助，请通过平台客服入口提交订单编号，不要在公开场合提供密码、验证码或银行卡信息。",
        handoff: true
      },
      chips: ["我的订单怎么查？", "物流到哪里了？", "怎么申请退换货？", "转人工"]
    };
  }

  /* --------------------------------- 主入口 -------------------------------- */

  function respond(text, ctx) {
    var raw = String(text == null ? "" : text).trim();
    if (!raw) return null;
    var q = normalize(raw);
    if (!q) return null;

    if (ctx && ctx.forceId && byId[ctx.forceId]) {
      var forced = entryResponse(byId[ctx.forceId].raw);
      forced.contextId = ctx.forceId;
      return forced;
    }

    if (q.length <= 14 && /^(你好|您好|hi|hello|嗨|哈喽|在吗|在不在|有人吗|早上好|下午好|晚上好|店主)/.test(q)) {
      return greeting();
    }
    if (q.length <= 10 && /^(谢谢|感谢|多谢|thank|3q|好的谢谢)/.test(q)) return thanks();
    if (q.length <= 10 && /^(再见|拜拜|bye|晚安|下次聊)/.test(q)) return bye();
    if (
      q === "转人工" ||
      q === "人工" ||
      q === "人工客服" ||
      q === "真人" ||
      q === "找人工" ||
      q === "要人工" ||
      q.indexOf("转人工") > -1
    ) {
      var h = entryResponse(getEntry("human"));
      h.contextId = "human";
      return h;
    }
    if (/^[\d\s\-]{8,}$/.test(raw)) return orderNumberResponse(raw);

    var ranked = rank(raw, ctx);
    if (!ranked.length || ranked[0].score < THRESHOLD) {
      var fb = fallback(ranked);
      fb.contextId = null;
      return fb;
    }

    var resp = entryResponse(ranked[0].entry);
    resp.contextId = ranked[0].id;
    resp.score = Math.round(ranked[0].score * 10) / 10;
    return resp;
  }

  var api = {
    init: init,
    respond: respond,
    rank: rank,
    normalize: normalize,
    getEntry: getEntry,
    catName: catName,
    greeting: greeting,
    entryResponse: function (id) {
      return byId[id] ? entryResponse(byId[id].raw) : null;
    },
    entries: function () {
      return entries.map(function (e) {
        return e.raw;
      });
    }
  };

  return api;
});
