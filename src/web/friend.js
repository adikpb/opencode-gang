(function () {
  "use strict"

  const ui = window.GangUI
  const { h, icon, initials } = ui
  const root = document.getElementById("app")
  const toastEl = document.getElementById("toast")
  const token = decodeURIComponent(location.pathname.split("/").filter(Boolean)[1] || "")
  const api = `/j/${encodeURIComponent(token)}/api`

  const app = {
    data: null,
    loaded: false,
    fatal: null,
    fetchOk: true,
    errorShown: "",
    asideOpen: window.innerWidth >= 900,
    draft: "",
    sending: false,
    forceBottom: false,
  }
  let loading = false
  let again = false
  let lastKey = ""
  let toastTimer = null
  let timer = null
  let source = null

  function toast(message) {
    if (!toastEl) return
    toastEl.textContent = message
    toastEl.classList.remove("hidden")
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3200)
  }

  function schedule(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => load(), ms)
  }

  async function apiPost(path, body) {
    const res = await fetch(api + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
    return data
  }

  function fingerprint(state) {
    const { now, ...rest } = state || {}
    return JSON.stringify(rest)
  }

  async function load(force) {
    if (loading) {
      again = true
      return
    }
    loading = true
    const prevOk = app.fetchOk
    try {
      const res = await fetch(`${api}/state`, { cache: "no-store", headers: { Accept: "application/json" } })
      if (res.status === 404) {
        app.data = null
        app.fatal = {
          heading: "Invite no longer active",
          message: "This invite link is no longer active. Ask the owner for a new one.",
        }
        app.fetchOk = true
        render()
        return
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const message = body.error || `Could not load state (${res.status})`
        if (res.status === 409) {
          app.data = null
          app.fatal = { heading: "Room paused", message }
          app.fetchOk = true
          render()
          return
        }
        app.fetchOk = true
        if (app.data) {
          if (app.errorShown !== message) {
            app.errorShown = message
            toast(message)
          }
          if (prevOk !== app.fetchOk) render()
        } else {
          app.fatal = { heading: "Could not load the room", message }
          render()
        }
        return
      }
      const state = await res.json()
      app.fetchOk = true
      app.errorShown = ""
      const nextKey = fingerprint(state)
      if (force || !app.loaded || nextKey !== lastKey || prevOk !== app.fetchOk) {
        app.data = state
        app.loaded = true
        app.fatal = null
        lastKey = nextKey
        render()
      }
    } catch {
      app.fetchOk = false
      if (!app.data) {
        app.fatal = {
          heading: "Cannot reach the gateway",
          message: "Still trying to reconnect. Check your connection and try again.",
        }
        render()
      } else if (prevOk) {
        if (app.errorShown !== "offline") {
          app.errorShown = "offline"
          toast("Cannot reach the room right now.")
        }
        render()
      }
    } finally {
      loading = false
      if (again) {
        again = false
        schedule(60)
      }
    }
  }

  async function submitPrompt(text) {
    if (app.sending || !text) return
    const max = (app.data && app.data.maxPromptChars) || 6000
    if (text.length > max) {
      toast(`Prompt is longer than ${max.toLocaleString()} characters.`)
      return
    }
    app.sending = true
    try {
      await apiPost("/prompt", { text })
      app.draft = ""
      app.forceBottom = true
      await load(true)
    } catch (error) {
      toast(error && error.message ? error.message : "Could not send the prompt.")
    } finally {
      app.sending = false
    }
  }

  async function replyPermission(id, decision) {
    try {
      await apiPost(`/permission/${encodeURIComponent(id)}`, { decision })
      await load(true)
    } catch (error) {
      toast(error && error.message ? error.message : "Could not answer the permission request.")
      schedule(300)
    }
  }

  function toggleAside() {
    app.asideOpen = !app.asideOpen
    render()
  }

  function renderSidebar(data) {
    const members = data.members || []
    const friendsBlock = h("div", { class: "aside-block" }, h("h3", { class: "aside-label", text: "Friends in this room" }))
    if (!members.length) {
      friendsBlock.append(h("p", { class: "aside-note", text: "Only you are here right now." }))
    }
    for (const name of members) {
      friendsBlock.append(
        h(
          "div",
          { class: "aside-member" },
          h("span", { class: "friend-glyph", text: initials(name) }),
          h("span", { text: name }),
          name === data.me.name ? h("span", { class: "you-tag", text: "you" }) : null,
        ),
      )
    }
    const policy = h(
      "div",
      { class: "aside-block" },
      h("h3", { class: "aside-label", text: "Policy" }),
      h(
        "dl",
        { class: "aside-kv" },
        h(
          "div",
          { class: "aside-kv-row" },
          h("dt", { text: "Approvals" }),
          h("dd", { text: data.allowFriendApprovals ? "Friends: once / reject" : "Owner only" }),
        ),
        h(
          "div",
          { class: "aside-kv-row" },
          h("dt", { text: "Prompt limit" }),
          h("dd", { text: `${Number(data.maxPromptChars || 6000).toLocaleString()} chars` }),
        ),
        h("div", { class: "aside-kv-row" }, h("dt", { text: "Connection" }), h("dd", { text: app.fetchOk ? "Live" : "Reconnecting" })),
        h(
          "div",
          { class: "aside-kv-row" },
          h("dt", { text: "Agent" }),
          h("dd", { text: data.activity === "working" ? "Working" : "Idle" }),
        ),
      ),
    )
    const session = h(
      "div",
      { class: "aside-block" },
      h("h3", { class: "aside-label", text: "Session" }),
      h("p", { class: "aside-note", text: data.session.title || "Shared session" }),
      h("p", {
        class: "aside-note",
        text: "Only this one shared OpenCode session is reachable from the room. Nothing else on the owner's machine is exposed.",
      }),
    )
    return h(
      "aside",
      { class: "room-aside", "aria-label": "Room details" },
      h(
        "div",
        { class: "room-aside-head" },
        h("h2", { text: "Room" }),
        h(
          "button",
          { class: "icon-btn", type: "button", "aria-label": "Close room details", onclick: toggleAside },
          icon("x", 15),
        ),
      ),
      h("div", { class: "room-aside-scroll" }, friendsBlock, policy, session),
    )
  }

  function buildApp(data) {
    const pending = data.pendingPermissions || []
    const allow = !!data.allowFriendApprovals
    return ui.renderApp({
      title: data.session.title || "Gang prompt",
      projectLabel: "Shared room",
      activity: data.activity,
      connected: app.fetchOk,
      asideOpen: app.asideOpen,
      pendingBadge: allow ? pending.length : 0,
      sidebarLabel: "room details",
      onToggleAside: toggleAside,
      body: ui.sessionBody(data.messages || [], pending.length > 0),
      dock: h(
        "div",
        { class: "composer-dock" },
        pending.length
          ? ui.renderPermissionCard({
              pending,
              role: "friend",
              allowFriendApprovals: allow,
              onDecision: replyPermission,
            })
          : ui.renderComposer({
              role: "friend",
              meName: data.me.name,
              maxChars: data.maxPromptChars || 6000,
              draft: app.draft,
              allowFriendApprovals: allow,
              onDraft: (value) => {
                app.draft = value
              },
              onSubmit: submitPrompt,
            }),
      ),
      sidebar: app.asideOpen ? renderSidebar(data) : null,
    })
  }

  function render() {
    if (!app.data) {
      if (app.fatal) {
        root.replaceChildren(ui.renderLoadState(app.fatal.heading, app.fatal.message, "error"))
      } else {
        root.replaceChildren(ui.renderLoadState("Loading the room", "Connecting to the shared session…"))
      }
      return
    }
    const snapshot = ui.captureView(root)
    const next = buildApp(app.data)
    root.replaceChildren(next)
    ui.restoreView(root, snapshot, { forceBottom: app.forceBottom })
    app.forceBottom = false
    const title = app.data.session.title
    document.title = title ? `${title} · Gang prompt` : "Gang prompt"
  }

  function connectEvents() {
    if (!("EventSource" in window)) return
    try {
      source = new EventSource(`${api}/events`)
    } catch {
      return
    }
    source.onopen = () => {
      schedule(60)
    }
    source.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data)
        if (message.kind === "update") schedule(180)
        else if (message.kind === "hello") schedule(30)
      } catch {
        // ignore malformed frames
      }
    }
    source.onerror = () => {
      // EventSource reconnects on its own; polling keeps the room fresh meanwhile.
    }
  }

  render()
  void load(true)
  connectEvents()
  setInterval(() => {
    if (!document.hidden) void load()
  }, 4000)
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) schedule(20)
  })
  window.addEventListener("focus", () => schedule(20))
})()
