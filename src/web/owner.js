(function () {
  "use strict"

  const ui = window.GangUI
  const { h, toast } = ui
  const key = decodeURIComponent(location.pathname.split("/").filter(Boolean)[1] || "")
  const api = `/o/${encodeURIComponent(key)}/api`

  const $ = (id) => document.getElementById(id)
  const els = {
    connDot: $("conn-dot"),
    roomTitle: $("room-title"),
    roomSub: $("room-sub"),
    lockPill: $("lock-pill"),
    activityPill: $("activity-pill"),
    publicPill: $("public-pill"),
    pendingList: $("pending-list"),
    allowToggle: $("allow-toggle"),
    promptLimit: $("prompt-limit"),
    promptLimitSave: $("prompt-limit-save"),
    ownerComposer: $("owner-composer"),
    ownerInput: $("owner-input"),
    interruptBtn: $("interrupt-btn"),
    friendForm: $("friend-form"),
    friendName: $("friend-name"),
    inviteResult: $("invite-result"),
    friendsList: $("friends-list"),
    ownerTranscript: $("owner-transcript"),
    refreshHint: $("refresh-hint"),
  }

  let loading = false
  let again = false
  let lastKey = ""
  let seenPerms = new Set()
  let firstLoad = true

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

  async function load(force) {
    if (loading) {
      again = true
      return
    }
    loading = true
    try {
      const res = await fetch(`${api}/state`, { cache: "no-store", headers: { Accept: "application/json" } })
      if (res.status === 404) {
        els.roomTitle.textContent = "Owner console not found"
        els.roomSub.textContent = "Check the owner link printed by `gang owner`."
        return
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        toast(body.error || `Could not load state (${res.status})`, "error")
        return
      }
      const state = await res.json()
      const nextKey = JSON.stringify(state)
      if (!force && nextKey === lastKey) return
      lastKey = nextKey
      render(state)
    } catch {
      ui.setConn(els.connDot, "warn", "Owner console cannot reach the gateway")
      toast("Owner console cannot reach the gateway.", "error")
    } finally {
      loading = false
      if (again) {
        again = false
        setTimeout(() => load(), 80)
      }
    }
  }

  function baseUrl(state) {
    return (state.publicUrl || location.origin).replace(/\/+$/, "")
  }

  function render(state) {
    ui.setConn(
      els.connDot,
      state.connected ? "ok" : "warn",
      state.connected ? "Event stream connected" : "Event stream reconnecting…",
    )
    els.roomTitle.textContent = state.session.title || "Shared session"
    els.roomSub.textContent = `${state.session.directory || "?"} · ${state.session.id}`

    els.lockPill.textContent = state.locked ? "Permissions locked" : "LOCK MISSING"
    els.lockPill.className = `pill ${state.locked ? "ok" : "bad"}`
    els.lockPill.title = state.locked
      ? "External directories denied, shell requires approval, session is in the shared project"
      : "Run `gang lock` before sharing"

    els.activityPill.textContent = state.activity === "working" ? "Agent working" : "Agent idle"
    els.activityPill.className = `pill ${state.activity === "working" ? "warn" : ""}`

    els.publicPill.textContent = state.publicUrl ? "public URL set" : "local only"
    els.publicPill.className = `pill ${state.publicUrl ? "ok" : ""}`
    els.publicPill.title = state.publicUrl || `http://127.0.0.1:${state.port}`

    renderPending(state)
    renderControls(state)
    renderFriends(state)
    ui.renderTranscript(els.ownerTranscript, state.messages, { empty: "No messages yet." })
    els.refreshHint.textContent = state.publicUrl
      ? `Updated ${ui.formatTime(state.now)} · refreshes every 2s`
      : `Updated ${ui.formatTime(state.now)} · refreshes every 2s · local only — run \`gang tunnel on\` to give friends a public URL`
    firstLoad = false
  }

  function renderPending(state) {
    const pending = state.pendingPermissions || []
    const ids = pending.map((p) => p.id)
    const fresh = ids.filter((id) => !seenPerms.has(id))
    if (!firstLoad && fresh.length) {
      const labels = pending
        .filter((p) => fresh.includes(p.id))
        .map((p) => p.action)
        .join(", ")
      toast(`New permission request: ${labels}`)
    }
    seenPerms = new Set(ids)

    els.pendingList.replaceChildren()
    if (!pending.length) {
      els.pendingList.append(h("div", { class: "empty small", text: "No pending permission requests." }))
      return
    }
    for (const permission of pending) {
      const resources = (permission.resources || []).join("\n")
      const card = h(
        "div",
        { class: "perm-card" },
        h(
          "div",
          { class: "perm-title" },
          h("span", { class: "perm-action", text: permission.action }),
          permission.source && permission.source.type
            ? h("span", { class: "muted small", text: `from ${permission.source.type}` })
            : null,
        ),
        h("pre", { text: resources || "(no resources)" }),
      )
      if (permission.message) {
        card.append(h("div", { class: "small muted", text: permission.message, style: "margin-bottom: 8px" }))
      }
      card.append(
        h(
          "div",
          { class: "btn-row" },
          h("button", {
            class: "btn small ok",
            type: "button",
            text: "Allow once",
            onclick: () => replyPermission(permission.id, "once"),
          }),
          h("button", {
            class: "btn small",
            type: "button",
            text: "Allow always",
            title: "Saves this approval to the project's permission rules",
            onclick: () => replyPermission(permission.id, "always"),
          }),
          h("button", {
            class: "btn small danger",
            type: "button",
            text: "Deny",
            onclick: () => replyPermission(permission.id, "reject"),
          }),
        ),
      )
      els.pendingList.append(card)
    }
  }

  function renderControls(state) {
    if (document.activeElement !== els.allowToggle) {
      els.allowToggle.checked = !!state.settings.allowFriendApprovals
    }
    if (document.activeElement !== els.promptLimit) {
      els.promptLimit.value = String(state.settings.maxPromptChars || 6000)
    }
  }

  function renderFriends(state) {
    els.friendsList.replaceChildren()
    const friends = (state.friends || []).slice().sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt))
    if (!friends.length) {
      els.friendsList.append(h("div", { class: "empty small", text: "No friends yet. Create an invite above." }))
      return
    }
    const base = baseUrl(state)
    for (const friend of friends) {
      const row = h("div", { class: `friend-row${friend.revokedAt ? " revoked" : ""}` })
      const status = friend.revokedAt
        ? `revoked ${ui.formatRelative(friend.revokedAt)}`
        : friend.lastSeen
          ? `last seen ${ui.formatRelative(friend.lastSeen)}`
          : "not seen yet"
      const top = h(
        "div",
        { class: "friend-top" },
        h(
          "div",
          {},
          h("span", { class: "friend-name", text: friend.name }),
          " ",
          h("span", { class: "friend-meta", text: `· ${status} · added ${ui.formatRelative(friend.createdAt)}` }),
        ),
      )
      if (!friend.revokedAt) {
        const invite = `${base}${friend.invitePath}`
        const input = h("input", { type: "text", readonly: true, value: invite })
        const copyButton = h("button", {
          class: "btn small",
          type: "button",
          text: "Copy link",
          onclick: () => ui.copyText(input.value, copyButton),
        })
        top.append(
          h(
            "div",
            { class: "btn-row" },
            h("button", {
              class: "btn small danger",
              type: "button",
              text: "Revoke",
              onclick: () => revokeFriend(friend),
            }),
          ),
        )
        row.append(top, h("div", { class: "invite-line" }, input, copyButton))
      } else {
        row.append(top)
      }
      els.friendsList.append(row)
    }
  }

  async function replyPermission(id, decision) {
    try {
      await apiPost(`/permission/${encodeURIComponent(id)}`, { decision })
      await load(true)
    } catch (error) {
      toast(error.message || "Could not answer the permission request.", "error")
      await load(true)
    }
  }

  async function revokeFriend(friend) {
    try {
      await apiPost(`/friend/${encodeURIComponent(friend.id)}/revoke`, {})
      toast(`${friend.name}'s invite was revoked.`)
      await load(true)
    } catch (error) {
      toast(error.message || "Could not revoke that invite.", "error")
    }
  }

  els.allowToggle.addEventListener("change", async () => {
    const allow = els.allowToggle.checked
    try {
      await apiPost("/settings", { allowFriendApprovals: allow })
      toast(allow ? "Friends can now approve permission requests (once/reject)." : "Permissions are owner-only again.")
      await load(true)
    } catch (error) {
      toast(error.message || "Could not change the setting.", "error")
      await load(true)
    }
  })

  els.promptLimitSave.addEventListener("click", async () => {
    const value = Number(els.promptLimit.value)
    try {
      await apiPost("/settings", { maxPromptChars: value })
      toast(`Max prompt length set to ${value} characters.`)
      await load(true)
    } catch (error) {
      toast(error.message || "Could not save the prompt limit.", "error")
      await load(true)
    }
  })

  els.ownerComposer.addEventListener("submit", async (event) => {
    event.preventDefault()
    const text = els.ownerInput.value.trim()
    if (!text) return
    try {
      await apiPost("/prompt", { text })
      els.ownerInput.value = ""
      await load(true)
    } catch (error) {
      toast(error.message || "Could not send the prompt.", "error")
    }
  })

  els.ownerInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      els.ownerComposer.requestSubmit()
    }
  })

  els.interruptBtn.addEventListener("click", async () => {
    try {
      await apiPost("/interrupt", {})
      toast("Interrupt sent.")
      await load(true)
    } catch (error) {
      toast(error.message || "Could not interrupt the agent.", "error")
    }
  })

  els.friendForm.addEventListener("submit", async (event) => {
    event.preventDefault()
    const name = els.friendName.value.trim()
    if (!name) return
    try {
      const result = await apiPost("/friend", { name })
      els.friendName.value = ""
      const invite = `${baseUrlFromLast()}${result.invitePath}`
      els.inviteResult.className = "invite-result"
      els.inviteResult.replaceChildren()
      const input = h("input", { type: "text", readonly: true, value: invite })
      const copyButton = h("button", {
        class: "btn small",
        type: "button",
        text: "Copy link",
        onclick: () => ui.copyText(input.value, copyButton),
      })
      els.inviteResult.append(
        h("div", { class: "small", text: `Invite link for ${result.friend.name} — send it to them privately.` }),
        h("div", { class: "invite-line" }, input, copyButton),
      )
      toast(`Invite created for ${result.friend.name}.`)
      await load(true)
    } catch (error) {
      toast(error.message || "Could not create the invite.", "error")
    }
  })

  function baseUrlFromLast() {
    try {
      const state = JSON.parse(lastKey)
      return baseUrl(state)
    } catch {
      return location.origin
    }
  }

  void load(true)
  setInterval(() => {
    if (!document.hidden) void load()
  }, 2000)
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void load()
  })
})()
