(function () {
  "use strict";

  var STATUS_EVERY = 15000;
  var LOG_EVERY = 5000;

  var state = {
    status: null,
    logs: [],
    logKey: "",
    lastOk: 0,
    levels: { INFO: true, WARNING: true, ERROR: true }
  };

  function $(id) { return document.getElementById(id); }

  // el("td", {class: "run"}, "text", childNode, ...): text goes in as text, never as HTML
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (attrs[k] != null && attrs[k] !== false) node.setAttribute(k, attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }

  function append(node, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) return c.forEach(function (x) { append(node, x); });
    node.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
  }

  function replace(container, nodes) {
    container.replaceChildren();
    append(container, nodes);
  }

  function statusClass(s) { return s === "free" || s === "busy" ? s : "other"; }

  function pill(status) {
    return el("span", { class: "pill " + statusClass(status) }, status == null ? "missing" : status);
  }

  function duration(mins) {
    mins = Math.max(0, Math.round(mins));
    if (mins < 60) return mins + "m";
    var h = Math.floor(mins / 60);
    if (h < 24) return h + "h" + (mins % 60 ? " " + (mins % 60) + "m" : "");
    return Math.floor(h / 24) + "d " + (h % 24) + "h";
  }

  function ago(iso) {
    if (!iso) return null;
    var secs = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    return secs < 60 ? Math.floor(secs) + "s" : duration(secs / 60);
  }

  function localTime(iso) {
    return iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  }

  // ------------------------------------------------------------ status

  function renderStatus() {
    var s = state.status;
    if (!s) return;

    var errs = $("errors");
    errs.hidden = !s.errors.length;
    replace(errs, s.errors.map(function (e) { return el("p", null, e); }));

    var counts = { free: 0, busy: 0, other: 0 };
    s.machines.forEach(function (m) { counts[statusClass(m.status)]++; });
    $("n-free").textContent = counts.free;
    $("n-busy").textContent = counts.busy;
    $("n-other").textContent = counts.other;
    $("n-pending").textContent = s.pending.length;

    renderMachines();
    renderRuns();
    renderPending();
  }

  function renderMachines() {
    var s = state.status;
    if (!s) return;
    var q = $("machine-filter").value.trim().toLowerCase();
    var list = s.machines.filter(function (m) { return !q || m.name.toLowerCase().indexOf(q) !== -1; });
    var box = $("machines");
    if (!s.machines.length) return replace(box, [el("p", { class: "empty" }, "No machines found in the machine configmap.")]);
    if (!list.length) return replace(box, [el("p", { class: "empty" }, "No machines match “" + q + "”.")]);

    replace(box, list.map(function (m) {
      var meta = null;
      if (m.held_by) {
        var h = m.held_by;
        meta = el("div", { class: "machine-meta" },
          "Held by ", el("span", { class: "run" }, h.run),
          el("br"),
          h.until === "task"
            ? "until task " + (s.task_label || "") + " finishes"
            : "until the run finishes",
          h.start ? " · " + ago(h.start) : null);
      } else if (m.status === "busy") {
        meta = el("div", { class: "machine-meta" }, "Busy, but no tracked run holds it");
      } else if (statusClass(m.status) === "other") {
        meta = el("div", { class: "machine-meta" }, "The controller only schedules on free machines");
      }

      return el("div", { class: "machine " + statusClass(m.status) },
        el("div", { class: "machine-top" }, el("span", { class: "machine-name" }, m.name), pill(m.status)),
        meta);
    }));
  }

  function table(head, rows) {
    return el("div", { class: "table-scroll" },
      el("table", null,
        el("thead", null, el("tr", null, head.map(function (h) { return el("th", null, h); }))),
        el("tbody", null, rows)));
  }

  function renderRuns() {
    var s = state.status;
    $("c-runs").textContent = s.runs.length ? s.runs.length + " run" + (s.runs.length === 1 ? "" : "s") : "";
    if (!s.runs.length) return replace($("runs"), [el("p", { class: "empty" }, "No PipelineRuns are holding machines.")]);
    replace($("runs"), [table(["PipelineRun", "Machines", "Running for"], s.runs.map(function (r) {
      return el("tr", null,
        el("td", { class: "run" }, r.name),
        el("td", null, r.machines.map(function (m) {
          return el("span", { class: "tag" }, m.name,
            m.until === "task" ? el("span", { class: "hint" }, "(task)") : null);
        })),
        el("td", { class: "num", "data-label": "Running for", title: r.start ? "Started " + localTime(r.start) : null }, ago(r.start) || "–"));
    }))]);
  }

  function renderPending() {
    var s = state.status;
    if (!s) return;
    $("c-pending").textContent = s.pending.length ? s.pending.length + " waiting" : "";
    if (!s.pending.length) return replace($("pending"), [el("p", { class: "empty" }, "No PipelineRuns are waiting for a machine.")]);
    replace($("pending"), [table(["PipelineRun", "Needs", "Waiting"], s.pending.map(function (p) {
      var needs = p.machines.length
        ? p.machines.map(function (m) { return el("span", { class: "tag" }, m.name, pill(m.status)); })
        : el("span", { class: "hint" }, "No machine label, so the controller skips it");
      return el("tr", null,
        el("td", { class: "run" }, p.name),
        el("td", null, needs),
        el("td", { class: "num", "data-label": "Waiting", title: p.created ? "Created " + localTime(p.created) : null }, ago(p.created) || "–"));
    }))]);
  }

  function setLive(cls, text) {
    var live = $("live");
    live.classList.remove("stale", "loading");
    if (cls) live.classList.add(cls);
    if (text) $("updated").textContent = text;
  }

  function getJSON(url) {
    return fetch(url, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(r.status);
      return r.json();
    });
  }

  function loadStatus() {
    setLive("loading");
    return getJSON("api/status")
      .then(function (data) {
        state.status = data;
        state.lastOk = Date.now();
        renderStatus();
        setLive(null, "Updated " + new Date().toLocaleTimeString());
      })
      .catch(function () {
        setLive("stale", state.lastOk
          ? "Can't reach the dashboard · last update " + new Date(state.lastOk).toLocaleTimeString()
          : "Can't reach the dashboard");
      });
  }

  // --------------------------------------------------------------- log

  function levelKey(e) { return e.level === "CRITICAL" ? "ERROR" : e.level; }

  function renderLog() {
    var box = $("log");
    var q = $("log-filter").value.trim().toLowerCase();
    var counts = { INFO: 0, WARNING: 0, ERROR: 0 };
    state.logs.forEach(function (e) { counts[levelKey(e)] = (counts[levelKey(e)] || 0) + 1; });
    document.querySelectorAll(".chip").forEach(function (c) { c.querySelector("span").textContent = counts[c.dataset.level] || 0; });

    var shown = state.logs.filter(function (e) {
      return state.levels[levelKey(e)] !== false && (!q || e.message.toLowerCase().indexOf(q) !== -1);
    });
    if (!shown.length) {
      replace(box, [el("p", { class: "empty" }, state.logs.length ? "No log entries match the filter." : "The log is empty.")]);
      return;
    }
    replace(box, shown.map(function (e) {
      // the controller marks each phase with "****** Monitor ... ******"
      var section = /^\*{3,}/.test(e.message) ? " section" : "";
      return el("div", { class: "entry " + e.level + section },
        el("span", { class: "t" }, e.time.replace(",", ".")),
        el("span", { class: "l" }, e.level),
        el("span", { class: "m" }, e.message));
    }));
    if ($("follow").checked) box.scrollTop = box.scrollHeight;
  }

  function loadLogs() {
    return getJSON("api/logs")
      .then(function (data) {
        $("log-note").textContent = data.missing.length
          ? "Not written yet: " + data.missing.map(function (l) { return l.toLowerCase() + ".log"; }).join(", ")
          : "Last " + data.entries.length + " entries across info, warning and error logs";
        var last = data.entries[data.entries.length - 1];
        var key = data.entries.length + "|" + (last ? last.time + last.message : "");
        if (key === state.logKey) return;
        state.logKey = key;
        state.logs = data.entries;
        renderLog();
      })
      .catch(function () { /* the status poll reports connection problems */ });
  }

  // ------------------------------------------------------------ wiring

  $("refresh").addEventListener("click", function () { loadStatus(); loadLogs(); });
  $("machine-filter").addEventListener("input", renderMachines);
  $("log-filter").addEventListener("input", renderLog);
  $("follow").addEventListener("change", function () { if (this.checked) renderLog(); });

  // scrolling up pauses follow; scrolling back to the bottom resumes it
  $("log").addEventListener("scroll", function () {
    var b = this;
    $("follow").checked = b.scrollHeight - b.scrollTop - b.clientHeight < 24;
  });

  document.querySelectorAll(".chip").forEach(function (chip) {
    chip.addEventListener("click", function () {
      var on = !chip.classList.contains("on");
      chip.classList.toggle("on", on);
      chip.setAttribute("aria-pressed", on);
      state.levels[chip.dataset.level] = on;
      renderLog();
    });
  });

  // durations tick between polls
  setInterval(function () { if (state.status) { renderMachines(); renderRuns(); renderPending(); } }, 30000);

  loadStatus();
  loadLogs();
  setInterval(loadStatus, STATUS_EVERY);
  setInterval(loadLogs, LOG_EVERY);
})();
