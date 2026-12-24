(function () {
  "use strict"

  const ui = window.GangUI
  const { h, icon, formatRelative, initials } = ui
  const root = document.getElementById("app")
  const toastEl = document.getElementById("toast")
  const key = decodeURIComponent(location.pathname.split("/").filter(Boolean)[1] || "")
  const api = `/o/${encodeURIComponent(key)}/api`

  const app = {
    data: null,
    loaded: false,
    fatal: null,
    fetchOk: true,
    errorShown: "",
    asideOpen: window.innerWidth >= 900,
    draft: "",
    sending: false,
    inviteName: "",
    maxDraft: "",
    forceBottom: false,
  }
  const busy = new Set()
  let loading = false
  let again = false
  let lastKey = ""
  let toastTimer = null

  function toast(message) {
    if (!toastEl) return
    toastEl.textContent = message
    toastEl.classList.remove("hidden")
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => toastEl.classList.add("hidden"), 3200)
  }

  function button(label, onClick, opts) {
    const o = opts || {}
    const b = h("button", {
      class: `btn${o.variant ? ` ${o.variant}` : ""}${o.small ? " small" : ""}`.trim(),
      type: "button",
      text: label,
      disabled: !!o.disabled,
    })
    b.addEventListener("click", onClick)
    return b
  }

  async function act(name, fn) {
    if (busy.has(name)) return
    busy.add(name)
    try {
      await fn()
    } catch (error) {
      toast(error && error.message ? error.message : "Something went wrong.")
    } finally {
      busy.delete(name)
    }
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
  function projectName(directory) {
    if (!directory) return "Room"
    const parts = String(directory).replace(/\/+$/, "").split("/").filter(Boolean)
    return parts[parts.length - 1] || "Room"
  }
  function baseUrl(data) {
    return (data.publicUrl || location.origin).replace(/\/+$/, "")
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
        app.fatal = { heading: "Owner console not found", message: "Check the owner link printed by `gang owner`." }
        app.fetchOk = true
        render()
        return
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const message = body.error || `Could not load state (${res.status})`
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
      const prev = app.data
      const firstLoad = !app.loaded
      const nextKey = fingerprint(state)
      if (force || firstLoad || nextKey !== lastKey || prevOk !== app.fetchOk) {
        app.data = state
        app.loaded = true
        app.fatal = null
        lastKey = nextKey
        if (firstLoad || !app.maxDraft || (prev && prev.settings.maxPromptChars !== state.settings.maxPromptChars)) {
          app.maxDraft = String(state.settings.maxPromptChars || 6000)
        }
        render()
      }
    } catch {
      app.fetchOk = false
      if (!app.data) {
        app.fatal = {
          heading: "Cannot reach the gateway",
          message: "Still trying to reconnect. Check that the gateway is running.",
        }
        render()
      } else if (prevOk) {
        if (app.errorShown !== "offline") {
          app.errorShown = "offline"
          toast("Owner console cannot reach the gateway.")
        }
        render()
      }
    } finally {
      loading = false
      if (again) {
        again = false
        setTimeout(() => load(), 80)
      }
    }
  }

  async function replyPermission(id, decision) {
    await act(`permission:${id}`, async () => {
      await apiPost(`/permission/${encodeURIComponent(id)}`, { decision })
      const label = decision === "once" ? "Allowed once" : decision === "always" ? "Allowed always" : "Denied"
      toast(label)
      await load(true)
    })
  }
  async function revokeFriend(friend) {
    await act(`friend:${friend.id}`, async () => {
      await apiPost(`/friend/${encodeURIComponent(friend.id)}/revoke`, {})
      toast(`${friend.name}'s invite was revoked.`)
      await load(true)
    })
  }
  async function createFriend() {
    const name = app.inviteName.trim()
    if (!name) {
      toast("Enter a friend's name first.")
      return
    }
    await act("invite", async () => {
      await apiPost("/friend", { name })
      app.inviteName = ""
      toast(`Invite created for ${name}.`)
      await load(true)
      const input = document.getElementById("invite-name")
      if (input) input.focus()
    })
  }
  async function toggleApprovals(next) {
    await act("approvals", async () => {
      await apiPost("/settings", { allowFriendApprovals: next })
      toast(next ? "Friends can now answer permission requests (once/reject)." : "Permissions are owner-only again.")
      await load(true)
    })
  }
  async function saveMaxPrompt() {
    const value = Number(app.maxDraft)
    if (!Number.isInteger(value) || value < 100 || value > 20000) {
      toast("Max prompt length must be between 100 and 20,000.")
      return
    }
    await act("max-prompt", async () => {
      await apiPost("/settings", { maxPromptChars: value })
      app.maxDraft = String(value)
      toast(`Max prompt length set to ${value.toLocaleString()} characters.`)
      await load(true)
    })
  }
  async function interrupt() {
    await act("interrupt", async () => {
      await apiPost("/interrupt", {})
      toast("Interrupt sent.")
      await load(true)
    })
  }
  async function submitPrompt(text) {
    if (app.sending || !text) return
    const max = (app.data && app.data.settings && app.data.settings.maxPromptChars) || 6000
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
  function toggleAside() {
    app.asideOpen = !app.asideOpen
    render()
  }
  function copyLinkButton(link) {
    const btn = button(
      "Copy link",
      async () => {
        const ok = await ui.copyText(link)
        if (ok) {
          toast("Invite link copied.")
          btn.textContent = "Copied"
          setTimeout(() => {
            if (btn.isConnected) btn.textContent = "Copy link"
          }, 1300)
        } else {
          toast("Could not copy the invite link.")
        }
      },
      { small: true },
    )
    return btn
  }

  function renderApprovalCard(perm) {
    const resources = (perm.resources || []).join(", ") || "(no resources)"
    const cards = [
      h(
        "div",
        { class: "aside-approval-top" },
        h("div", { class: "approval-icon" }, icon(ui.actionIcon(perm.action), 14)),
        h(
          "div",
          { class: "approval-main" },
          h("div", { class: "approval-resource", text: resources, title: resources }),
          h(
            "div",
            { class: "approval-question" },
            icon("alert", 12),
            h("span", { text: perm.message || "Permission requested" }),
          ),
        ),
      ),
    ]
    return h(
      "div",
      { class: "aside-approval" },
      ...cards,
      h(
        "div",
        { class: "aside-approval-actions" },
        button("Deny", () => replyPermission(perm.id, "reject"), { small: true }),
        button("Allow always", () => replyPermission(perm.id, "always"), { small: true }),
        button("Allow once", () => replyPermission(perm.id, "once"), { small: true, variant: "primary" }),
      ),
    )
  }

  function renderInviteForm() {
    const input = h("input", {
      id: "invite-name",
      class: "field",
      type: "text",
      placeholder: "Friend's name",
      "aria-label": "Friend's name",
      maxlength: "32",
      autocomplete: "off",
    })
    input.value = app.inviteName
    input.addEventListener("input", () => {
      app.inviteName = input.value
    })
    const form = h(
      "form",
      { class: "aside-invite", autocomplete: "off" },
      input,
      h("button", { class: "btn primary small", type: "submit", text: "Create invite" }),
    )
    form.addEventListener("submit", (event) => {
      event.preventDefault()
      createFriend()
    })
    return form
  }

  function friendStatus(friend, now) {
    const added = `added ${formatRelative(friend.createdAt, now)}`
    if (friend.revokedAt) return `revoked ${formatRelative(friend.revokedAt, now)} · ${added}`
    if (friend.lastSeen) return `last seen ${formatRelative(friend.lastSeen, now)} · ${added}`
    return `not seen yet · ${added}`
  }

  function renderFriendItem(friend, data) {
    const item = h("div", { class: `aside-friend${friend.revokedAt ? " is-revoked" : ""}` })
    item.append(
      h(
        "div",
        { class: "friend-top" },
        h(
          "div",
          { class: "friend-id" },
          h("span", { class: "friend-glyph", text: initials(friend.name) }),
          h(
            "div",
            { class: "friend-main" },
            h("div", { class: "friend-name", text: friend.name }),
            h("div", { class: "friend-meta", text: friendStatus(friend, data.now) }),
          ),
        ),
        friend.revokedAt
          ? null
          : h(
              "div",
              { class: "friend-actions" },
              button("Revoke", () => revokeFriend(friend), { small: true, variant: "danger" }),
            ),
      ),
    )
    if (!friend.revokedAt && friend.invitePath) {
      const link = baseUrl(data) + friend.invitePath
      const input = h("input", {
        class: "field",
        type: "text",
        readOnly: true,
        value: link,
        "aria-label": `Invite link for ${friend.name}`,
      })
      input.addEventListener("click", () => input.select())
      item.append(h("div", { class: "invite-line" }, input, copyLinkButton(link)))
    }
    return item
  }

  function switchButton(checked, onToggle, label) {
    const btn = h("button", {
      class: "switch",
      type: "button",
      role: "switch",
      "aria-checked": checked ? "true" : "false",
      "aria-label": label,
    })
    btn.addEventListener("click", () => onToggle(!checked))
    return btn
  }

  function renderSettings(data) {
    const allowRow = h(
      "div",
      { class: "aside-row" },
      h(
        "div",
        { class: "row-main" },
        h("div", { class: "row-title", text: "Friends can approve requests" }),
        h("div", { class: "row-desc", text: "Allow once or reject only. Permanent Always stays owner-only." }),
      ),
      switchButton(data.settings.allowFriendApprovals, toggleApprovals, "Friends can approve permission requests"),
    )
    const limitInput = h("input", {
      id: "max-prompt-input",
      class: "field is-number",
      type: "number",
      min: "100",
      max: "20000",
      step: "100",
      "aria-label": "Max prompt length",
      value: app.maxDraft || String(data.settings.maxPromptChars || 6000),
    })
    limitInput.addEventListener("input", () => {
      app.maxDraft = limitInput.value
    })
    limitInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault()
        saveMaxPrompt()
      }
    })
    const limitRow = h(
      "div",
      { class: "aside-row" },
      h(
        "div",
        { class: "row-main" },
        h("div", { class: "row-title", text: "Max prompt length" }),
        h("div", { class: "row-desc", text: "Characters allowed per prompt (100–20,000)." }),
        h("div", { class: "aside-inline" }, limitInput, button("Save", saveMaxPrompt, { small: true })),
      ),
    )
    const interruptRow = h(
      "div",
      { class: "aside-row" },
      h(
        "div",
        { class: "row-main" },
        h("div", { class: "row-title", text: "Interrupt agent" }),
        h("div", { class: "row-desc", text: "Stop the current agent run. Only the owner can interrupt." }),
      ),
      button("Interrupt", interrupt, { small: true, variant: "danger", disabled: data.activity !== "working" }),
    )
    return h("div", { class: "aside-group" }, allowRow, limitRow, interruptRow)
  }

  function statusValue(text, kind) {
    return h(
      "span",
      { class: "status-value" },
      h("span", { class: `dot${kind ? ` ${kind}` : ""}` }),
      h("span", { text }),
    )
  }

  function renderSidebar(data) {
    const pending = data.pendingPermissions || []
    const approvals = h(
      "div",
      { class: "aside-block" },
      h(
        "h3",
        { class: "aside-label" },
        "Pending approvals",
        pending.length ? h("span", { class: "aside-count", text: String(pending.length) }) : null,
      ),
      pending.length
        ? h("div", { class: "aside-approvals" }, ...pending.map(renderApprovalCard))
        : h("div", { class: "aside-empty" }, icon("check", 13), h("span", { text: "No pending permission requests." })),
    )
    const friends = [...(data.friends || [])]
      .sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt))
      .map((friend) => renderFriendItem(friend, data))
    const activeCount = (data.friends || []).filter((f) => !f.revokedAt).length
    const friendsBlock = h(
      "div",
      { class: "aside-block" },
      h(
        "h3",
        { class: "aside-label" },
        "Friends & invites",
        activeCount ? h("span", { class: "aside-count", text: String(activeCount) }) : null,
      ),
      renderInviteForm(),
      ...friends,
    )
    const settingsBlock = h(
      "div",
      { class: "aside-block" },
      h("h3", { class: "aside-label", text: "Room settings" }),
      renderSettings(data),
    )
    const access = data.publicUrl
      ? h("a", { class: "meta-link", href: data.publicUrl, target: "_blank", rel: "noreferrer", text: data.publicUrl })
      : h("span", { text: `Local only · 127.0.0.1:${data.port ?? "?"}` })
    const roomBlock = h(
      "div",
      { class: "aside-block" },
      h("h3", { class: "aside-label", text: "Room" }),
      h(
        "dl",
        { class: "aside-kv" },
        h(
          "div",
          { class: "aside-kv-row" },
          h("dt", { text: "Permissions" }),
          h("dd", {}, statusValue(data.locked ? "Locked" : "Lock missing", data.locked ? "ok" : "warn")),
        ),
        h("div", { class: "aside-kv-row" }, h("dt", { text: "Access" }), h("dd", {}, access)),
        h(
          "div",
          { class: "aside-kv-row" },
          h("dt", { text: "Session" }),
          h("dd", { class: "mono", text: data.session.id, title: data.session.id }),
        ),
      ),
    )
    const aside = h(
      "aside",
      { class: "room-aside admin-aside", "aria-label": "Admin controls" },
      h(
        "div",
        { class: "room-aside-head" },
        h("h2", { text: "Admin" }),
        h(
          "button",
          { class: "icon-btn", type: "button", "aria-label": "Close admin sidebar", onclick: toggleAside },
          icon("x", 15),
        ),
      ),
      h("div", { class: "room-aside-scroll" }, approvals, friendsBlock, settingsBlock, roomBlock),
    )
    return aside
  }

  function buildApp(data) {
    const pending = data.pendingPermissions || []
    const connected = app.fetchOk && !!data.connected
    const title = data.session.title || "Gang prompt"
    const header = ui.renderApp({
      title,
      projectLabel: projectName(data.session.directory),
      activity: data.activity,
      connected,
      asideOpen: app.asideOpen,
      pendingBadge: pending.length,
      sidebarLabel: "admin sidebar",
      onToggleAside: toggleAside,
      body: ui.sessionBody(data.messages || [], pending.length > 0),
      dock: h(
        "div",
        { class: "composer-dock" },
        pending.length
          ? ui.renderPermissionCard({ pending, role: "owner" })
          : ui.renderComposer({
              role: "owner",
              maxChars: data.settings.maxPromptChars || 6000,
              draft: app.draft,
              locked: !!data.locked,
              allowFriendApprovals: false,
              onDraft: (value) => {
                app.draft = value
              },
              onSubmit: submitPrompt,
            }),
      ),
      sidebar: app.asideOpen ? renderSidebar(data) : null,
    })
    return header
  }

  function render() {
    if (!app.data) {
      if (app.fatal) {
        root.replaceChildren(ui.renderLoadState(app.fatal.heading, app.fatal.message, "error"))
      } else {
        root.replaceChildren(ui.renderLoadState("Loading the room", "Connecting to the owner console…"))
      }
      return
    }
    const snapshot = ui.captureView(root)
    const next = buildApp(app.data)
    root.replaceChildren(next)
    ui.restoreView(root, snapshot, { forceBottom: app.forceBottom })
    app.forceBottom = false
    const title = app.data.session.title
    document.title = title ? `${title} · owner` : "Gang prompt — owner"
  }

  render()
  void load(true)
  setInterval(() => {
    if (!document.hidden) void load()
  }, 2000)
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void load()
  })
})()
