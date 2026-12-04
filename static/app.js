(function () {
  "use strict";

  var STATUS_EVERY = 15000;
  var LOG_EVERY = 5000;
  var PX_PER_MINUTE = 3; // timeline width; a 30-minute slot is 90px
  var CHAR_PX = 6.7;      // 11px monospace, to tell whether a job name fits in its bar

  var state = {
    status: null,
    schedule: null,
    logs: [],
    logKey: "",
    lastOk: 0,
    levels: { INFO: true, WARNING: true, ERROR: true },
    view: null,
    scheduleKey: "",
    scrolledToNow: false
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

  // schedule minutes count from midnight of the evening the night starts (25:00 is 01:00)
  function gmt(minute) {
    var m = ((minute % 1440) + 1440) % 1440;
    return Math.floor(m / 60) + ":" + String(m % 60).padStart(2, "0");
  }

  function yourTime(minute) {
    var d = new Date();
    d.setUTCHours(0, minute % 1440, 0, 0);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function code(text) { return el("code", null, text); }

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

  function conflictsFor(test) {
    return state.schedule ? state.schedule.conflicts.filter(test) : [];
  }

  function renderMachines() {
    var s = state.status;
    if (!s) return;
    var q = $("machine-filter").value.trim().toLowerCase();
    var list = s.machines.filter(function (m) { return !q || m.name.toLowerCase().indexOf(q) !== -1; });
    var box = $("machines");
    if (!s.machines.length) return replace(box, [el("p", { class: "empty" }, "No machines found in the machine configmap.")]);
    if (!list.length) return replace(box, [el("p", { class: "empty" }, "No machines match “" + q + "”.")]);

    var upcoming = (state.schedule && state.schedule.upcoming) || {};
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

      var up = upcoming[m.name];
      var next = null;
      if (up) {
        next = up.current
          ? el("div", { class: "next" }, "Scheduled now: ", el("span", { class: "run" }, up.current.job),
              " until " + gmt(up.current.end_minute) + " GMT")
          : el("div", { class: "next" }, "Next: ", el("span", { class: "run" }, up.next.job),
              " at " + gmt(up.next.start_minute) + " GMT (in " + duration(up.minutes_until) + ")");
      }
      var warn = conflictsFor(function (c) { return c.machine === m.name; }).length
        ? el("div", { class: "machine-meta warn" }, "Conflicts with the schedule, see above")
        : null;

      return el("div", { class: "machine " + statusClass(m.status) },
        el("div", { class: "machine-top" }, el("span", { class: "machine-name" }, m.name), pill(m.status)),
        meta, next, warn);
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
      var clash = conflictsFor(function (c) { return c.kind === "queued" && c.run === p.name; })[0];
      return el("tr", null,
        el("td", { class: "run" }, p.name,
          clash ? el("div", { class: "hint warn" }, "Could take the " + gmt(clash.start_minute) + " GMT slot") : null),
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
      })
      .then(loadSchedule);
  }

  // ---------------------------------------------------------- schedule

  // returns nodes, so run and job names stay text
  function conflictNodes(c) {
    var when = c.minutes_until > 0
      ? " at " + gmt(c.start_minute) + " GMT (in " + duration(c.minutes_until) + ")"
      : " now (from " + gmt(c.start_minute) + " GMT)";
    if (c.kind === "held") {
      return [el("b", null, c.machine), " is held by ", code(c.run), ", but ", code(c.job), " is scheduled on it" + when + "."];
    }
    if (c.kind === "queued") {
      return ["Queued run ", code(c.run), " waits for ", el("b", null, c.machine),
        " and could take the slot of ", code(c.job), when + "."];
    }
    if (c.kind === "status") {
      return [el("b", null, c.machine), " is “" + c.status + "”, so the controller won’t start ", code(c.job), when + "."];
    }
    return [el("b", null, c.machine), ": ", code(c.job), when + "."];
  }

  function renderConflicts() {
    var list = state.schedule ? state.schedule.conflicts : [];
    $("conflicts").hidden = !list.length;
    replace($("conflict-list"), list.map(function (c) { return el("li", null, conflictNodes(c)); }));
  }

  function jobState(job) {
    var s = state.schedule;
    var key = job.machine + "|" + job.start_minute;
    if (s.conflicts.some(function (c) { return c.machine + "|" + c.start_minute === key; })) return "conflict";
    if (!s.in_night) return "";
    if (job.start_minute <= s.now_minute && s.now_minute < job.end_minute) return "now";
    if (job.end_minute <= s.now_minute) return "past";
    return "";
  }

  var STATE_LABEL = { conflict: "conflict", now: "now", past: "done", "": "" };

  function renderSchedule() {
    var s = state.schedule;
    var box = $("schedule");
    var meta = $("sched-meta");
    if (!s) return;

    if (!s.url_set) {
      meta.textContent = "";
      return replace(box, [el("p", { class: "empty" },
        "No schedule: there’s no timesheet.csv next to the dashboard and SCHEDULE_URL isn’t set (or is empty).")]);
    }
    var parts = ["Times in GMT, the night repeats daily"];
    if (s.fetched_at) {
      parts.push("from " + (s.source || "the sheet") + ", read at " +
        new Date(s.fetched_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
    }
    if (!s.in_night && s.slots.length) {
      parts.push("tonight starts at " + gmt(s.slots[0]) + " GMT (in " + duration(s.slots[0] - s.now_minute) + ")");
    }
    replace(meta, [parts.join(" · "), s.error ? el("span", { class: "warn" }, " · " + s.error + (s.fetched_at ? ", showing the last good copy" : "")) : null]);
    if (!s.jobs.length && !s.machines.length) {
      return replace(box, [el("p", { class: "empty" }, s.error ? "The schedule couldn’t be read yet." : "The sheet has no machines.")]);
    }

    var view = state.view || (matchMedia("(max-width: 700px)").matches ? "list" : "timeline");
    document.querySelectorAll(".seg-btn").forEach(function (b) { b.setAttribute("aria-pressed", b.dataset.view === view); });
    replace(box, view === "list" ? renderList(s) : renderTimeline(s));
  }

  function jobsByMachine(s) {
    var by = {};
    s.jobs.forEach(function (j, i) { (by[j.machine] = by[j.machine] || []).push(i); });
    return by;
  }

  function machineLabel(m) {
    return [
      el("span", { class: "name", title: m.machine }, m.machine),
      m.hardware || m.managed === false
        ? el("span", { class: "hw" }, m.hardware, m.hardware && m.managed === false ? " · " : null,
            m.managed === false ? el("span", { class: "unmanaged" }, "not managed") : null)
        : null
    ];
  }

  function renderTimeline(s) {
    var first = s.slots[0], end = s.night_end, span = end - first;
    var pct = function (m) { return ((m - first) / span * 100) + "%"; };
    var by = jobsByMachine(s);

    var ticks = [];
    for (var t = Math.ceil(first / 60) * 60; t < end; t += 60) {
      ticks.push(el("div", { class: "tl-tick", style: "left:" + pct(t) }, el("span", null, gmt(t))));
    }
    var gridLines = function () {
      return ticks.map(function (tk) { return el("div", { class: "tl-tick", style: tk.getAttribute("style") }); });
    };

    var rows = [el("div", { class: "tl-row tl-head" },
      el("div", { class: "tl-label" }, "Machine · GMT"),
      el("div", { class: "tl-track" }, ticks))];

    var width = function (from, to) { return ((to - from) / span * 100) + "%"; };
    s.machines.forEach(function (m) {
      var idx = by[m.machine] || [];
      var bars = [];
      idx.forEach(function (i, k) {
        var j = s.jobs[i];
        var st = jobState(j);
        // a name that doesn't fit its slot goes right of the bar, into the free
        // time before the machine's next job (the usual Gantt layout)
        var nextStart = k + 1 < idx.length ? s.jobs[idx[k + 1]].start_minute : end;
        var need = j.job.length * CHAR_PX + (st === "conflict" ? 30 : 16);
        var room = (nextStart - j.end_minute) * PX_PER_MINUTE - 10;
        var outside = need > (j.end_minute - j.start_minute) * PX_PER_MINUTE && room >= 48;
        bars.push(el("div", {
          class: "bar " + st,
          style: "left:" + pct(j.start_minute) + ";width:calc(" + width(j.start_minute, j.end_minute) + " - 2px)",
          tabindex: "0",
          "data-i": i,
          "aria-label": j.job + ", " + gmt(j.start_minute) + " to " + gmt(j.end_minute) + " GMT" + (st ? ", " + STATE_LABEL[st] : "")
        }, outside ? null : j.job));
        if (outside) {
          bars.push(el("div", {
            class: "bar-label " + st,
            style: "left:calc(" + pct(j.end_minute) + " + 4px);width:calc(" + width(j.end_minute, nextStart) + " - 10px)",
            "aria-hidden": "true"
          }, j.job));
        }
      });
      rows.push(el("div", { class: "tl-row" },
        el("div", { class: "tl-label" }, machineLabel(m)),
        el("div", { class: "tl-track" }, gridLines(), bars)));
    });

    var inner = el("div", { class: "tl-inner", style: "--track-min:" + Math.round(span * PX_PER_MINUTE) + "px" }, rows);
    if (s.in_night) {
      inner.appendChild(el("div", { class: "tl-now", style: "--p:" + ((s.now_minute - first) / span) },
        el("span", null, "now " + gmt(s.now_minute))));
    }
    var legend = el("div", { class: "legend", "aria-hidden": "true" },
      el("span", null, el("i"), "Scheduled"),
      el("span", null, el("i", { class: "now" }, null), "In its slot now"),
      el("span", null, el("i", { class: "conflict" }), "⚠︎ Conflict"),
      el("span", null, el("i", { class: "past" }), "Done tonight"));
    var wrap = el("div", { class: "tl" }, inner);
    // start scrolled to "now" so the relevant part is visible
    requestAnimationFrame(function () {
      if (state.scrolledToNow) return;
      state.scrolledToNow = true;
      if (s.in_night && wrap.scrollWidth > wrap.clientWidth) {
        var label = parseFloat(getComputedStyle(wrap).getPropertyValue("--label")) || 0;
        var x = label + (inner.scrollWidth - label) * (s.now_minute - first) / span;
        wrap.scrollLeft = Math.max(0, x - label - 120);
      }
    });
    return [wrap, legend];
  }

  function renderList(s) {
    var by = jobsByMachine(s);
    return [el("div", { class: "sl" }, s.machines.map(function (m) {
      var idx = by[m.machine] || [];
      return el("div", { class: "sl-machine" },
        el("h3", null, m.machine, m.hardware ? el("span", { class: "hw" }, m.hardware) : null,
          m.managed === false ? el("span", { class: "unmanaged" }, "not managed by the controller") : null),
        idx.length
          ? el("ol", null, idx.map(function (i) {
              var j = s.jobs[i], st = jobState(j);
              return el("li", { class: st },
                el("span", { class: "when" }, gmt(j.start_minute) + "–" + gmt(j.end_minute)),
                el("span", { class: "job" }, j.job, st ? el("span", { class: "state" }, STATE_LABEL[st]) : null));
            }))
          : el("p", { class: "empty" }, "No jobs, free all night"));
    }))];
  }

  function renderScheduleParts() {
    renderConflicts();
    renderMachines();
    renderPending();
    renderSchedule();
  }

  function loadSchedule() {
    return getJSON("api/schedule")
      .then(function (data) {
        var key = JSON.stringify(data);
        if (key === state.scheduleKey) return;
        state.scheduleKey = key;
        state.schedule = data;
        hideTip();
        renderScheduleParts();
      })
      .catch(function () { /* the status poll reports connection problems */ });
  }

  // tooltip for timeline bars, on hover and keyboard focus
  var tip = $("tip");
  function showTip(bar) {
    var s = state.schedule, j = s && s.jobs[bar.dataset.i];
    if (!j) return;
    var st = jobState(j);
    var clash = s.conflicts.filter(function (c) { return c.machine === j.machine && c.start_minute === j.start_minute; });
    replace(tip, [
      el("b", null, j.job),
      el("div", null, j.machine + (j.hardware ? " (" + j.hardware + ")" : "")),
      el("div", null, gmt(j.start_minute) + "–" + gmt(j.end_minute) + " GMT · " +
        yourTime(j.start_minute) + "–" + yourTime(j.end_minute) + " your time"),
      st && st !== "conflict" ? el("div", null, st === "now" ? "In its slot now" : "Done tonight") : null
    ].concat(clash.map(function (c) { return el("div", { class: "tip-warn" }, "⚠︎ ", conflictNodes(c)); })));
    tip.hidden = false;
    var r = bar.getBoundingClientRect();
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
    var top = r.top - h - 6 < 8 ? r.bottom + 6 : r.top - h - 6;
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  }
  function hideTip() { tip.hidden = true; }
  var sched = $("schedule");
  sched.addEventListener("mouseover", function (e) { var b = e.target.closest(".bar"); if (b) showTip(b); });
  sched.addEventListener("mouseout", function (e) { if (e.target.closest(".bar")) hideTip(); });
  sched.addEventListener("focusin", function (e) { var b = e.target.closest(".bar"); if (b) showTip(b); });
  sched.addEventListener("focusout", hideTip);
  sched.addEventListener("scroll", hideTip, true);
  window.addEventListener("scroll", hideTip, { passive: true });

  document.querySelectorAll(".seg-btn").forEach(function (b) {
    b.addEventListener("click", function () {
      state.view = b.dataset.view;
      state.scrolledToNow = false;
      try { localStorage.setItem("schedule-view", state.view); } catch (e) { /* private mode */ }
      renderSchedule();
    });
  });
  try { state.view = localStorage.getItem("schedule-view"); } catch (e) { /* private mode */ }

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

  // ------------------------------------------------------------- theme

  // Auto follows the system setting; Light and Dark stick (saved in this browser)
  var THEMES = ["auto", "light", "dark"];
  var THEME_ICON = {
    auto: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1.5a6.5 6.5 0 0 1 0 13z" fill="currentColor"/></svg>',
    light: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="currentColor"/><g stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1"/></g></svg>',
    dark: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.5 10.2A6 6 0 0 1 5.8 2.5a6 6 0 1 0 7.7 7.7z" fill="currentColor"/></svg>'
  };
  var systemDark = matchMedia("(prefers-color-scheme: dark)");

  function applyTheme(mode) {
    var root = document.documentElement;
    root.dataset.themeMode = mode;
    root.dataset.theme = mode === "dark" || (mode === "auto" && systemDark.matches) ? "dark" : "light";
    var label = mode === "auto" ? "Auto" : mode === "light" ? "Light" : "Dark";
    var btn = $("theme");
    btn.innerHTML = THEME_ICON[mode];  // fixed markup, no data in it
    btn.appendChild(document.createTextNode(label));
    btn.title = mode === "auto" ? "Theme follows your system (" + root.dataset.theme + "). Click to change." : label + " theme. Click to change.";
    btn.setAttribute("aria-label", "Theme: " + label + ". Click to change.");
  }

  $("theme").addEventListener("click", function () {
    var mode = THEMES[(THEMES.indexOf(document.documentElement.dataset.themeMode || "auto") + 1) % THEMES.length];
    try { localStorage.setItem("theme", mode); } catch (e) { /* private mode: not remembered */ }
    applyTheme(mode);
  });
  // in Auto, follow the system when it switches (e.g. at sunset)
  systemDark.addEventListener("change", function () {
    if ((document.documentElement.dataset.themeMode || "auto") === "auto") applyTheme("auto");
  });
  applyTheme(document.documentElement.dataset.themeMode || "auto");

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
