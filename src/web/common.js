(function () {
  "use strict"

  /**
   * Tiny DOM helper. Text always goes through textContent / createTextNode, so nothing
   * coming from OpenCode (model output, tool output, names) is ever parsed as HTML.
   */
  function h(tag, props, ...children) {
    const node = document.createElement(tag)
    const attrs = props || {}
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue
      if (key === "class") node.className = value
      else if (key === "text") node.textContent = value
      else if (key.startsWith("on") && typeof value === "function") {
        node.addEventListener(key.slice(2).toLowerCase(), value)
      } else if (key === "open" || key === "disabled" || key === "checked" || key === "readOnly") {
        if (value) node[key] = true
      } else {
        node.setAttribute(key, value === true ? "" : String(value))
      }
    }
    append(node, children)
    return node
  }

  function append(node, children) {
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue
      node.append(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child)
    }
  }

  function formatTime(ms) {
    if (!ms) return ""
    const date = new Date(ms)
    const now = new Date()
    const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    if (date.toDateString() === now.toDateString()) return time
    return `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`
  }

  function formatRelative(ms) {
    if (!ms) return "never"
    const diff = Date.now() - ms
    if (diff < 45_000) return "just now"
    const minutes = Math.round(diff / 60_000)
    if (minutes < 60) return `${minutes}m ago`
    const hours = Math.round(minutes / 60)
    if (hours < 24) return `${hours}h ago`
    return `${Math.round(hours / 24)}d ago`
  }

  function renderMessage(msg) {
    if (msg.role === "note") {
      return h("div", { class: "msg note", text: msg.text || "" })
    }
    if (msg.role === "user") {
      return h(
        "div",
        { class: "msg user" },
        h(
          "div",
          { class: "msg-head" },
          h("span", { class: "author", text: msg.author || "Owner" }),
          h("span", { class: "time", text: formatTime(msg.time) }),
        ),
        h("div", { class: "msg-text", text: msg.text || "" }),
      )
    }
    const nodes = [
      h(
        "div",
        { class: "msg-head" },
        h("span", { class: "author", text: "Agent" }),
        h("span", { class: "time", text: formatTime(msg.time) }),
      ),
    ]
    for (const part of msg.content || []) {
      if (part.kind === "text") {
        nodes.push(h("div", { class: "msg-text", text: part.text || "" }))
      } else if (part.kind === "reasoning") {
        nodes.push(
          h(
            "details",
            { class: "reasoning" },
            h("summary", { text: "Reasoning" }),
            h("pre", { text: part.text || "" }),
          ),
        )
      } else if (part.kind === "tool") {
        const status = String(part.status || "unknown").replace(/[^a-zA-Z0-9_-]/g, "")
        const body = []
        if (part.input) {
          body.push(h("div", { class: "block-label", text: "Input" }), h("pre", { text: part.input }))
        }
        if (part.error) {
          body.push(h("div", { class: "block-label", text: "Error" }), h("pre", { text: part.error }))
        }
        if (part.output) {
          body.push(h("div", { class: "block-label", text: "Output" }), h("pre", { text: part.output }))
        }
        nodes.push(
          h(
            "details",
            { class: `tool status-${status}`, open: part.status === "error" },
            h(
              "summary",
              {},
              h("span", { class: "tool-name", text: part.name || "tool" }),
              h("span", { class: "tool-status", text: part.status || "unknown" }),
            ),
            ...body,
          ),
        )
      }
    }
    return h("div", { class: "msg assistant" }, ...nodes)
  }

  /**
   * Rebuilds the transcript in `container`. Keeps the view pinned to the bottom if it was
   * already near the bottom, so streaming updates do not fight someone reading history.
   */
  function renderTranscript(container, messages, opts) {
    const options = opts || {}
    const nearBottom =
      container.childElementCount === 0 ||
      container.scrollHeight - container.scrollTop - container.clientHeight < 160
    const frag = document.createDocumentFragment()
    if (!messages || !messages.length) {
      frag.append(h("div", { class: "empty", text: options.empty || "No messages yet. Say something to the agent." }))
    } else {
      for (const message of messages) frag.append(renderMessage(message))
    }
    container.replaceChildren(frag)
    if (nearBottom || options.forceBottom) container.scrollTop = container.scrollHeight
  }

  let toastTimer = null
  function toast(message, kind) {
    const node = document.getElementById("toast")
    if (!node) return
    node.textContent = message
    node.className = "toast" + (kind === "error" ? " error" : "")
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => node.classList.add("hidden"), 4500)
  }

  async function copyText(text, button) {
    let ok = false
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text)
        ok = true
      }
    } catch {
      ok = false
    }
    if (!ok) {
      try {
        const area = document.createElement("textarea")
        area.value = text
        area.setAttribute("readonly", "")
        area.style.position = "fixed"
        area.style.opacity = "0"
        document.body.append(area)
        area.select()
        ok = document.execCommand("copy")
        area.remove()
      } catch {
        ok = false
      }
    }
    if (button) {
      const original = button.dataset.label || button.textContent
      button.dataset.label = original
      button.textContent = ok ? "Copied" : "Copy failed"
      setTimeout(() => {
        button.textContent = original
      }, 1500)
    }
    return ok
  }

  function setConn(dot, cls, title) {
    if (!dot) return
    dot.className = `dot ${cls}`
    if (title) dot.title = title
  }

  window.GangUI = { h, formatTime, formatRelative, renderTranscript, toast, copyText, setConn }
})()
