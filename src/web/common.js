(function () {
  "use strict"

  const NS = "http://www.w3.org/2000/svg"
  const shapes = {
    panelRight: [
      ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
      ["path", { d: "M15 3v18" }],
    ],
    lock: [
      ["rect", { width: "18", height: "11", x: "3", y: "11", rx: "2" }],
      ["path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }],
    ],
    shield: [["path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" }]],
    user: [
      ["path", { d: "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" }],
      ["circle", { cx: "12", cy: "7", r: "4" }],
    ],
    alert: [
      ["path", { d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" }],
      ["path", { d: "M12 9v4" }],
      ["path", { d: "M12 17h.01" }],
    ],
    folder: [
      [
        "path",
        {
          d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
        },
      ],
    ],
    terminal: [
      ["polyline", { points: "4 17 10 11 4 5" }],
      ["line", { x1: "12", x2: "20", y1: "19", y2: "19" }],
    ],
    file: [
      ["path", { d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" }],
      ["path", { d: "M14 2v4a2 2 0 0 0 2 2h4" }],
    ],
    chevronRight: [["path", { d: "m9 18 6-6-6-6" }]],
    copy: [
      ["rect", { width: "14", height: "14", x: "8", y: "8", rx: "2" }],
      ["path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }],
    ],
    check: [["path", { d: "M20 6 9 17l-5-5" }]],
    x: [
      ["path", { d: "M18 6 6 18" }],
      ["path", { d: "m6 6 12 12" }],
    ],
    arrowUp: [
      ["path", { d: "m5 12 7-7 7 7" }],
      ["path", { d: "M12 19V5" }],
    ],
    inbox: [
      ["polyline", { points: "22 12 16 12 14 15 10 15 8 12 2 12" }],
      [
        "path",
        {
          d: "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
        },
      ],
    ],
  }

  function icon(name, size) {
    const s = size || 16
    const svg = document.createElementNS(NS, "svg")
    svg.setAttribute("viewBox", "0 0 24 24")
    svg.setAttribute("width", String(s))
    svg.setAttribute("height", String(s))
    svg.setAttribute("fill", "none")
    svg.setAttribute("stroke", "currentColor")
    svg.setAttribute("stroke-width", "1.5")
    svg.setAttribute("stroke-linecap", "round")
    svg.setAttribute("stroke-linejoin", "round")
    svg.setAttribute("aria-hidden", "true")
    for (const [tag, attrs] of shapes[name] || []) {
      const el = document.createElementNS(NS, tag)
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
      svg.append(el)
    }
    return svg
  }

  function append(node, children) {
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false || child === true) continue
      node.append(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child)
    }
  }

  function h(tag, props, ...children) {
    const el = document.createElement(tag)
    for (const [key, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue
      if (key === "class") el.className = value
      else if (key === "text") el.textContent = value
      else if (key === "value") el.value = value
      else if (key === "checked" || key === "disabled" || key === "readOnly" || key === "hidden") {
        if (value) el[key] = true
      } else if (key === "open") {
        if (value) el.setAttribute("open", "")
      } else if (key.startsWith("on") && typeof value === "function") {
        el.addEventListener(key.slice(2).toLowerCase(), value)
      } else {
        el.setAttribute(key, value === true ? "" : String(value))
      }
    }
    append(el, children)
    return el
  }

  function inlineNodes(text) {
    const out = []
    const raw = String(text == null ? "" : text)
    const re = /`([^`]+)`/g
    let last = 0
    let match
    while ((match = re.exec(raw))) {
      if (match.index > last) out.push(raw.slice(last, match.index))
      out.push(h("code", { class: "ic", text: match[1] }))
      last = re.lastIndex
    }
    if (last < raw.length) out.push(raw.slice(last))
    return out
  }

  function paragraph(text) {
    const p = h("p")
    append(p, inlineNodes(text))
    return p
  }

  function renderBlocks(text) {
    const lines = String(text == null ? "" : text).replace(/\r\n/g, "\n").split("\n")
    const blocks = []
    let para = []
    let i = 0

    function flushPara() {
      if (!para.length) return
      blocks.push(paragraph(para.join(" ")))
      para = []
    }

    while (i < lines.length) {
      const line = lines[i]
      if (/^\s*```/.test(line)) {
        flushPara()
        const code = []
        i++
        while (i < lines.length && !/^\s*```/.test(lines[i])) {
          code.push(lines[i])
          i++
        }
        i++
        blocks.push(h("pre", { class: "code-block" }, h("code", { text: code.join("\n") })))
        continue
      }
      if (/^\s*[-*]\s+/.test(line)) {
        flushPara()
        const list = h("ul")
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          const item = h("li")
          append(item, inlineNodes(lines[i].replace(/^\s*[-*]\s+/, "")))
          list.append(item)
          i++
        }
        blocks.push(list)
        continue
      }
      if (!line.trim()) {
        flushPara()
        i++
        continue
      }
      para.push(line.trim())
      i++
    }
    flushPara()
    return blocks
  }

  function toolLabel(part) {
    const name = String(part.name || "tool").toLowerCase()
    const status = String(part.status || "")
    const maps = {
      shell: { completed: "Ran command", error: "Command failed", running: "Running command…", streaming: "Running command…" },
      read: { completed: "Read file", error: "Could not read file", running: "Reading file…", streaming: "Reading file…" },
      edit: { completed: "Edited file", error: "Could not edit file", running: "Editing file…", streaming: "Editing file…" },
      write: { completed: "Wrote file", error: "Could not write file", running: "Writing file…", streaming: "Writing file…" },
      grep: { completed: "Searched files", error: "Search failed", running: "Searching files…", streaming: "Searching files…" },
      glob: { completed: "Listed files", error: "Listing failed", running: "Listing files…", streaming: "Listing files…" },
    }
    const set = maps[name]
    if (set) return set[status] || `Used ${part.name || "tool"}`
    if (status === "running" || status === "streaming") return `Using ${part.name || "tool"}…`
    if (status === "error") return `${part.name || "tool"} failed`
    return `Used ${part.name || "tool"}`
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {
      // fall through to the legacy path
    }
    try {
      const area = document.createElement("textarea")
      area.value = text
      area.setAttribute("readonly", "")
      area.className = "sr-only"
      document.body.append(area)
      area.select()
      const ok = document.execCommand("copy")
      area.remove()
      return ok
    } catch {
      return false
    }
  }

  function plainTextOf(message) {
    if (!message) return ""
    if (message.role === "user" || message.role === "note") return message.text || ""
    return (message.content || [])
      .map((part) => {
        if (part.kind === "text" || part.kind === "reasoning") return part.text || ""
        if (part.kind === "tool") return [part.name, part.input, part.error, part.output].filter(Boolean).join("\n")
        return ""
      })
      .filter(Boolean)
      .join("\n\n")
  }

  function renderMessage(message) {
    if (!message || !message.role) return null
    if (message.role === "note") {
      return h("div", { class: "msg-note", text: message.text || "" })
    }
    if (message.role === "user") {
      const author = h("div", { class: "msg-author", text: message.author || "Owner" })
      if (message.time) author.title = new Date(message.time).toLocaleString()
      return h("div", { class: "msg-user" }, author, h("div", { class: "bubble", text: message.text || "" }))
    }
    const wrap = h("div", { class: "msg-assistant" })
    const parts = message.content || []
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index]
      if (part.kind === "text") {
        wrap.append(h("div", { class: "msg-text md" }, ...renderBlocks(part.text || "")))
      } else if (part.kind === "reasoning") {
        wrap.append(
          h(
            "details",
            { class: "fold fold-reasoning", "data-fold": `${message.id || ""}:r:${index}` },
            h("summary", {}, h("span", { class: "chev" }, icon("chevronRight", 14)), "Thought"),
            h("div", { class: "fold-body reasoning-body", text: part.text || "" }),
          ),
        )
      } else if (part.kind === "tool") {
        const body = h("div", { class: "fold-body" })
        if (part.input) {
          body.append(h("div", { class: "block-label", text: part.name === "shell" ? "Command" : "Input" }))
          body.append(h("pre", { text: part.input }))
        }
        if (part.error) {
          body.append(h("div", { class: "block-label", text: "Error" }))
          body.append(h("pre", { class: "is-error", text: part.error }))
        }
        if (part.output) {
          body.append(h("div", { class: "block-label", text: "Output" }))
          body.append(h("pre", { text: part.output }))
        }
        if (!part.input && !part.error && !part.output) {
          body.append(h("div", { class: "block-label", text: part.status === "running" ? "Running…" : "No output" }))
        }
        wrap.append(
          h(
            "details",
            { class: "fold fold-tool", "data-fold": `${message.id || ""}:t:${part.id || index}` },
            h(
              "summary",
              {},
              h("span", { class: "chev" }, icon("chevronRight", 14)),
              h("span", { text: toolLabel(part) }),
            ),
            body,
          ),
        )
      }
    }
    const copyBtn = h(
      "button",
      {
        class: "msg-action",
        type: "button",
        "aria-label": "Copy response",
        title: "Copy response",
      },
      icon("copy", 15),
    )
    copyBtn.addEventListener("click", async () => {
      const ok = await copyText(plainTextOf(message))
      copyBtn.replaceChildren(icon(ok ? "check" : "x", 15))
      setTimeout(() => copyBtn.replaceChildren(icon("copy", 15)), 1200)
    })
    wrap.append(h("div", { class: "msg-actions" }, copyBtn))
    return wrap
  }

  function renderTranscript(messages, opts) {
    const options = opts || {}
    const stream = h("div", { class: "stream" })
    if (!messages || !messages.length) {
      stream.append(
        h(
          "div",
          { class: "empty-state" },
          h("div", { class: "empty-glyph" }, icon("inbox", 20)),
          h("div", { text: options.empty || "No messages yet. Say something to the agent." }),
        ),
      )
      return stream
    }
    for (const message of messages) {
      const node = renderMessage(message)
      if (node) stream.append(node)
    }
    return stream
  }

  function sessionBody(messages, hasPending) {
    const body = h("div", { class: "session-body" })
    const stream = renderTranscript(messages, { empty: "No messages yet. Prompt the agent to start the room." })
    if (hasPending) stream.append(h("div", { class: "waiting-note", text: "Waiting for approval" }))
    body.append(stream)
    return body
  }

  function formatRelative(ms, nowMs) {
    if (!ms) return "never"
    const now = nowMs || Date.now()
    const diff = Math.max(0, now - ms)
    if (diff < 45_000) return "just now"
    const minutes = Math.round(diff / 60_000)
    if (minutes < 60) return `${minutes}m ago`
    const hours = Math.round(minutes / 60)
    if (hours < 24) return `${hours}h ago`
    return `${Math.round(hours / 24)}d ago`
  }

  function initials(name) {
    const clean = String(name || "?").trim()
    const match = clean.match(/[A-Za-z0-9]/)
    return (match ? match[0] : "?").toUpperCase()
  }

  function actionIcon(action) {
    const a = String(action || "")
    if (a.includes("shell") || a.includes("command")) return "terminal"
    if (a.includes("external") || a.includes("directory")) return "folder"
    if (a.includes("read") || a.includes("edit") || a.includes("write")) return "file"
    return "shield"
  }

  function topBars(title, connected) {
    const label = title || "Gang prompt"
    const desktop = h(
      "header",
      { class: "topbar desktop-topbar", role: "tablist", "aria-label": "Room views" },
      h(
        "div",
        { class: "tab", role: "tab", "aria-selected": "true" },
        h("span", { class: "tab-glyph", text: "G" }),
        h("span", { class: "tab-label", text: label }),
      ),
    )
    const titleRight =
      typeof connected === "boolean"
        ? h(
            "span",
            { class: `head-chip ${connected ? "is-live" : "is-warn"}` },
            h("span", { class: "dot" }),
            h("span", { text: connected ? "Live" : "Reconnecting" }),
          )
        : null
    const mobile = h(
      "div",
      { class: "mobile-bar" },
      h(
        "div",
        { class: "mobile-titlebar" },
        h("span", { class: "project-glyph", text: "G" }),
        h("span", { class: "title", text: label }),
        titleRight,
      ),
      h(
        "div",
        { class: "mobile-tabs", role: "tablist", "aria-label": "Room views" },
        h("div", { class: "mobile-tab", role: "tab", "aria-selected": "true", text: "Session" }),
      ),
    )
    return [desktop, mobile]
  }

  function renderApp(cfg) {
    const bars = topBars(cfg.title, !!cfg.connected)
    const badge = cfg.pendingBadge || 0
    const toggleLabel = `${cfg.asideOpen ? "Close" : "Open"} ${cfg.sidebarLabel || "sidebar"}`
    const right = []
    if (cfg.activity === "working") {
      right.push(
        h(
          "span",
          { class: "head-chip is-working", title: "Agent is working" },
          h("span", { class: "dot" }),
          "Working",
        ),
      )
    }
    right.push(
      h(
        "span",
        {
          class: `head-chip ${cfg.connected ? "is-live" : "is-warn"}`,
          title: cfg.connected ? "Live connection to the gateway" : "Reconnecting to the gateway",
        },
        h("span", { class: "dot" }),
        cfg.connected ? "Live" : "Reconnecting",
      ),
    )
    if (cfg.onToggleAside) {
      const toggle = h(
        "button",
        {
          class: `icon-btn sidebar-toggle${badge ? " has-badge" : ""}`,
          type: "button",
          "aria-label": toggleLabel,
          title: toggleLabel,
          "aria-pressed": cfg.asideOpen ? "true" : "false",
          onclick: cfg.onToggleAside,
        },
        icon("panelRight", 15),
        badge ? h("span", { class: "toggle-count", text: String(badge) }) : null,
      )
      right.push(toggle)
    }
    const header = h(
      "header",
      { class: "panel-head" },
      h(
        "div",
        { class: "head-project" },
        h("span", { class: "project-glyph", text: "G" }),
        h("span", { class: "project-label", text: cfg.projectLabel || "Shared room" }),
      ),
      h("span", { class: "head-sep", text: "/" }),
      h("span", { class: "head-title", text: cfg.title || "Gang prompt" }),
      h("div", { class: "head-right" }, ...right),
    )
    const main = h("div", { class: "split-main" }, header, cfg.body, cfg.dock)
    const split = h("div", { class: "panel-split" }, main)
    if (cfg.asideOpen && cfg.sidebar) {
      split.append(
        h("button", {
          class: "aside-backdrop",
          type: "button",
          "aria-label": "Close sidebar",
          onclick: cfg.onToggleAside,
        }),
        cfg.sidebar,
      )
    }
    return h("div", { class: "app" }, bars[0], bars[1], h("main", { class: "panel" }, split))
  }

  function renderLoadState(heading, message, kind) {
    const bars = topBars("Gang prompt", null)
    const state = h(
      "div",
      { class: "state-screen" },
      h(
        "div",
        { class: `state-inner${kind === "error" ? " is-error" : ""}` },
        h("div", { class: "state-glyph" }, icon(kind === "error" ? "alert" : "inbox", 20)),
        h("h1", { text: heading }),
        h("p", { text: message }),
      ),
    )
    return h("div", { class: "app" }, bars[0], bars[1], h("main", { class: "panel" }, state))
  }

  function renderPermissionCard(opts) {
    const pending = opts.pending || []
    const perm = pending[0]
    if (!perm) return null
    const total = pending.length
    const actions = []
    if (opts.role === "owner") {
      actions.push(h("span", { class: "perm-passive" }, icon("panelRight", 13), "Awaiting your approval"))
    } else if (opts.allowFriendApprovals) {
      const deny = h("button", { class: "btn", type: "button", text: "Deny" })
      deny.addEventListener("click", () => opts.onDecision(perm.id, "reject"))
      const once = h("button", { class: "btn primary", type: "button", text: "Allow once" })
      once.addEventListener("click", () => opts.onDecision(perm.id, "once"))
      actions.push(deny, once)
    } else {
      actions.push(h("span", { class: "perm-owneronly" }, icon("lock", 14), "Owner only"))
    }
    const resources = (perm.resources || []).join(", ") || "(no resources)"
    const question = perm.message || `Allow ${perm.action || "this action"}?`
    return h(
      "div",
      { class: "permission-card", role: "group", "aria-label": "Permission request" },
      h(
        "div",
        { class: "perm-resource" },
        icon(actionIcon(perm.action), 16),
        h("span", { class: "perm-path", text: resources, title: resources }),
      ),
      h(
        "div",
        { class: "perm-row2" },
        h(
          "div",
          { class: "perm-question" },
          icon("alert", 15),
          h("span", { class: "q-text", text: question, title: question }),
          h("span", { class: "perm-count", text: `1 of ${total}` }),
        ),
        h("div", { class: "perm-actions" }, ...actions),
      ),
    )
  }

  function autosizeTextarea(ta) {
    if (!ta) return
    ta.style.height = "auto"
    ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`
  }

  function renderComposer(opts) {
    const maxChars = opts.maxChars || 6000
    const ta = h("textarea", {
      id: "composer-input",
      rows: "1",
      placeholder: "Prompt the agent…",
      "aria-label": "Prompt the agent",
      maxlength: String(maxChars),
    })
    ta.value = opts.draft || ""
    let policyIcon = "lock"
    let policyText = "Owner approves permissions"
    if (opts.role === "owner") {
      policyIcon = opts.locked ? "shield" : "alert"
      policyText = opts.locked ? "Permissions locked" : "Lock missing"
    } else if (opts.allowFriendApprovals) {
      policyIcon = "shield"
      policyText = "Friends can approve (once/reject)"
    }
    const counter = h("span", {
      class: "composer-limit",
      text: `${(opts.draft || "").length.toLocaleString()} / ${maxChars.toLocaleString()}`,
    })
    const send = h(
      "button",
      {
        class: "send-btn",
        type: "submit",
        "aria-label": "Send prompt",
        disabled: !String(opts.draft || "").trim() || String(opts.draft || "").length > maxChars,
      },
      icon("arrowUp", 15),
    )
    const form = h(
      "form",
      { class: "composer", autocomplete: "off" },
      ta,
      h(
        "div",
        { class: "composer-row" },
        h(
          "span",
          { class: "composer-person" },
          icon("user", 14),
          h("strong", { text: opts.role === "owner" ? "Owner" : opts.meName || "Friend" }),
          opts.role === "friend" ? h("span", { class: "you", text: "· you" }) : null,
        ),
        h(
          "span",
          {
            class: `composer-chip is-desktop-only${opts.role === "owner" && !opts.locked ? " is-warn" : ""}`,
            title: policyText,
          },
          icon(policyIcon, 14),
          h("span", { text: policyText }),
        ),
        counter,
        send,
      ),
    )
    function refresh() {
      const len = ta.value.length
      counter.textContent = `${len.toLocaleString()} / ${maxChars.toLocaleString()}`
      send.disabled = !ta.value.trim() || len > maxChars
    }
    function submit() {
      const text = ta.value.trim()
      if (!text || text.length > maxChars) return
      opts.onSubmit(text)
    }
    ta.addEventListener("input", () => {
      autosizeTextarea(ta)
      refresh()
      if (opts.onDraft) opts.onDraft(ta.value)
    })
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault()
        submit()
      }
    })
    form.addEventListener("submit", (e) => {
      e.preventDefault()
      submit()
    })
    return form
  }

  function captureView(root) {
    const active = document.activeElement
    let focus = null
    if (active && root.contains(active) && active.id) {
      focus = { id: active.id, start: null, end: null }
      try {
        if (typeof active.selectionStart === "number") {
          focus.start = active.selectionStart
          focus.end = active.selectionEnd
        }
      } catch {
        // non-text input
      }
    }
    const openFolds = []
    root.querySelectorAll("details[data-fold][open]").forEach((node) => openFolds.push(node.getAttribute("data-fold")))
    const body = root.querySelector(".session-body")
    let scroll = null
    if (body) {
      scroll = {
        pinned: body.scrollHeight - body.scrollTop - body.clientHeight < 120,
        top: body.scrollTop,
      }
    }
    const aside = root.querySelector(".room-aside-scroll")
    return {
      focus,
      openFolds,
      scroll,
      hadBody: !!body,
      asideScroll: aside ? aside.scrollTop : null,
    }
  }

  function restoreView(root, snap, opts) {
    if (!snap) return
    const options = opts || {}
    const open = new Set(snap.openFolds || [])
    root.querySelectorAll("details[data-fold]").forEach((node) => {
      if (open.has(node.getAttribute("data-fold"))) node.setAttribute("open", "")
    })
    const body = root.querySelector(".session-body")
    if (body) {
      if (options.forceBottom || !snap.hadBody || (snap.scroll && snap.scroll.pinned)) {
        body.scrollTop = body.scrollHeight
      } else if (snap.scroll) {
        body.scrollTop = snap.scroll.top
      }
    }
    const aside = root.querySelector(".room-aside-scroll")
    if (aside && snap.asideScroll != null) aside.scrollTop = snap.asideScroll
    const ta = root.querySelector("#composer-input")
    if (ta) autosizeTextarea(ta)
    if (snap.focus && snap.focus.id) {
      const el = document.getElementById(snap.focus.id)
      if (el && typeof el.focus === "function") {
        try {
          el.focus({ preventScroll: true })
        } catch {
          el.focus()
        }
        if (snap.focus.start != null && typeof el.setSelectionRange === "function") {
          try {
            el.setSelectionRange(snap.focus.start, snap.focus.end)
          } catch {
            // ignore
          }
        }
      }
    }
  }

  window.GangUI = {
    h,
    icon,
    renderTranscript,
    renderMessage,
    renderBlocks,
    plainTextOf,
    copyText,
    formatRelative,
    initials,
    actionIcon,
    sessionBody,
    renderApp,
    renderLoadState,
    renderPermissionCard,
    renderComposer,
    autosizeTextarea,
    captureView,
    restoreView,
  }
})()
