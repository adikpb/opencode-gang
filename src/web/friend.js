(function () {
  "use strict"

  const ui = window.GangUI
  const { h, toast } = ui
  const token = decodeURIComponent(location.pathname.split("/").filter(Boolean)[1] || "")
  const api = `/j/${encodeURIComponent(token)}/api`

  const els = {
    connDot: document.getElementById("conn-dot"),
    roomTitle: document.getElementById("room-title"),
    meName: document.getElementById("me-name"),
    membersPill: document.getElementById("members-pill"),
    banner: document.getElementById("banner"),
    transcript: document.getElementById("transcript"),
    composer: document.getElementById("composer"),
    input: document.getElementById("input"),
    send: document.getElementById("send"),
    footnote: document.getElementById("footnote"),
  }

  let current = null
  let lastKey = ""
  let loading = false
  let again = false
  let timer = null
  let sending = false
  let source = null
  let maxChars = 6000

  function schedule(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => load(), ms)
  }

  function updateSend() {
    els.send.disabled = sending || !els.input.value.trim()
  }

  function autosize() {
    els.input.style.height = "auto"
    els.input.style.height = `${Math.min(els.input.scrollHeight, 180)}px`
  }

  function setConn(ok) {
    ui.setConn(els.connDot, ok ? "ok" : "warn", ok ? "Live" : "Reconnecting…")
  }

  function gone() {
    setConn(false)
    els.roomTitle.textContent = "Invite no longer active"
    els.banner.classList.add("hidden")
    els.input.disabled = true
    els.send.disabled = true
    els.input.placeholder = "This invite was revoked."
    els.transcript.replaceChildren(
      h("div", { class: "empty", text: "This invite link is no longer active. Ask the owner for a new one." }),
    )
    els.footnote.textContent = "Nothing here is reachable without an active invite."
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
        gone()
        return
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setConn(false)
        if (body.error) toast(body.error, "error")
        return
      }
      const next = await res.json()
      setConn(true)
      const key = JSON.stringify(next)
      if (!force && key === lastKey) return
      lastKey = key
      current = next
      render(next)
    } catch {
      setConn(false)
    } finally {
      loading = false
      if (again) {
        again = false
        schedule(60)
      }
    }
  }

  function render(state) {
    maxChars = state.maxPromptChars || 6000
    els.input.maxLength = maxChars
    els.input.placeholder = `Prompt the agent… (up to ${maxChars} chars)`
    document.title = `${state.session.title || "Gang prompt"} · Gang prompt`
    els.roomTitle.textContent = state.session.title || "Gang prompt"
    els.meName.textContent = state.me.name
    const members = state.members || []
    els.membersPill.textContent = `${members.length} ${members.length === 1 ? "member" : "members"}`
    els.membersPill.title = members.join(", ")

    ui.renderTranscript(els.transcript, state.messages, {
      empty: "No messages yet. Say something to the agent.",
    })
    renderBanner(state)

    els.footnote.textContent =
      "Only this one shared session is reachable from here · " +
      (state.allowFriendApprovals
        ? "friends may approve permission requests (once/reject)"
        : "permission requests are approved by the owner")
    updateSend()
  }

  function renderBanner(state) {
    const pending = state.pendingPermissions || []
    els.banner.replaceChildren()
    if (pending.length) {
      els.banner.className = "banner"
      if (state.allowFriendApprovals) {
        els.banner.append(
          h("div", {
            text:
              pending.length === 1
                ? "The agent needs permission to continue:"
                : `The agent needs permission for ${pending.length} actions:`,
          }),
        )
        for (const permission of pending.slice(0, 4)) {
          const detail = `${permission.action}: ${(permission.resources || []).join(", ")}`
          els.banner.append(
            h(
              "div",
              { class: "perm-row" },
              h("code", { text: detail.length > 220 ? `${detail.slice(0, 220)}…` : detail }),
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
                  class: "btn small danger",
                  type: "button",
                  text: "Deny",
                  onclick: () => replyPermission(permission.id, "reject"),
                }),
              ),
            ),
          )
        }
        if (pending.length > 4) {
          els.banner.append(h("div", { class: "small", text: `…and ${pending.length - 4} more.` }))
        }
      } else {
        const labels = pending.map((p) => `${p.action}`).join(", ")
        els.banner.append(
          h("div", { text: `Waiting for the owner to approve: ${labels}` }),
          h("div", {
            class: "small",
            text: pending[0].message
              ? `Owner-only approvals. ${pending[0].message}`
              : "Only the owner can approve permission requests in this room.",
          }),
        )
      }
      return
    }
    if (state.activity === "working") {
      els.banner.className = "banner info"
      els.banner.append(h("div", { text: "Agent is working…" }))
      return
    }
    els.banner.className = "banner hidden"
  }

  async function replyPermission(id, decision) {
    try {
      const res = await fetch(`${api}/permission/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`)
      await load(true)
    } catch (error) {
      toast(error.message || "Could not answer the permission request.", "error")
      schedule(400)
    }
  }

  async function sendPrompt() {
    const text = els.input.value.trim()
    if (!text || sending) return
    sending = true
    updateSend()
    try {
      const res = await fetch(`${api}/prompt`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`)
      els.input.value = ""
      autosize()
      await load(true)
    } catch (error) {
      toast(error.message || "Could not send the prompt.", "error")
    } finally {
      sending = false
      updateSend()
    }
  }

  function connectEvents() {
    if (!("EventSource" in window)) return
    try {
      source = new EventSource(`${api}/events`)
    } catch {
      return
    }
    source.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data)
        if (message.kind === "update") schedule(180)
        else if (message.kind === "hello") {
          setConn(true)
          schedule(30)
        }
      } catch {
        // ignore malformed frames
      }
    }
    source.onerror = () => setConn(false)
  }

  els.composer.addEventListener("submit", (event) => {
    event.preventDefault()
    void sendPrompt()
  })

  els.input.addEventListener("input", () => {
    autosize()
    updateSend()
  })

  els.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      if (!sending && els.input.value.trim()) {
        els.composer.requestSubmit()
      }
    }
  })

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) schedule(20)
  })
  window.addEventListener("focus", () => schedule(20))

  void load(true)
  connectEvents()
  // Belt-and-braces polling in case the SSE stream is buffered by a proxy.
  setInterval(() => {
    if (!document.hidden) void load()
  }, 4000)
})()
