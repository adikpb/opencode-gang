import { describe, expect, test } from "bun:test"
import {
  flagBool,
  flagInt,
  flagList,
  flagString,
  parseArgs,
  renamedCommand,
  renamedFlag,
  validateFlags,
} from "../src/gang.ts"

const CLI = new URL("../src/gang.ts", import.meta.url).pathname

describe("CLI argument parsing", () => {
  test("keeps positional commands and collects repeatable flags", () => {
    const args = parseArgs(["up", "--homie", "alice", "--tunnel", "--homie", "bob"])
    expect(args._).toEqual(["up"])
    expect(flagBool(args.flags, "tunnel")).toBe(true)
    expect(flagList(args.flags, "homie")).toEqual(["alice", "bob"])
  })

  test("supports comma lists, equals syntax and values with spaces", () => {
    const args = parseArgs(["--homie", "alice,bob", "--homie=Carol Smith", "--title=My room", "--port", "8791"])
    expect(flagList(args.flags, "homie")).toEqual(["alice", "bob", "Carol Smith"])
    expect(flagString(args.flags, "title")).toBe("My room")
    expect(flagInt(args.flags, "port")).toBe(8791)
  })

  test("boolean flags at end or before another flag", () => {
    const args = parseArgs(["down", "--force", "--help"])
    expect(flagBool(args.flags, "force")).toBe(true)
    expect(flagBool(args.flags, "help")).toBe(true)
    expect(flagString(args.flags, "force")).toBeUndefined()
    expect(flagList(args.flags, "homie")).toEqual([])
  })

  test("last value wins for single-value flags; invalid ports are rejected", () => {
    const args = parseArgs(["up", "--port", "8787", "--port", "8790", "--session", "ses_a", "--session", "ses_b"])
    expect(flagString(args.flags, "session")).toBe("ses_b")
    expect(flagInt(args.flags, "port")).toBe(8790)
    expect(() => flagInt(parseArgs(["--port", "0"]).flags, "port")).toThrow(/port number/)
    expect(() => flagInt(parseArgs(["--port", "abc"]).flags, "port")).toThrow(/port number/)
  })

  test("-h maps to help", () => {
    expect(flagBool(parseArgs(["-h"]).flags, "help")).toBe(true)
  })
})

describe("command renames (hard migration)", () => {
  test("old names only produce a migration target, new names have none", () => {
    const renames: Record<string, string> = {
      share: "up",
      status: "rollcall",
      invite: "recruit",
      friends: "crew",
      revoke: "boot",
      approvals: "trust",
      owner: "boss",
    }
    for (const [oldName, newName] of Object.entries(renames)) {
      expect(renamedCommand(oldName)).toBe(newName)
    }
    for (const name of ["up", "down", "rollcall", "recruit", "crew", "boot", "trust", "boss", "lock", "tunnel", "public"]) {
      expect(renamedCommand(name)).toBeNull()
    }
  })

  test("old commands exit non-zero with a rename error instead of running", () => {
    for (const [oldName, newName] of [["share", "up"], ["status", "rollcall"], ["revoke", "boot"]]) {
      const result = Bun.spawnSync([process.execPath, CLI, oldName], { stdout: "pipe", stderr: "pipe" })
      expect(result.exitCode).toBe(1)
      const stderr = result.stderr.toString()
      expect(stderr).toContain(`\`gang ${oldName}\` was renamed to \`gang ${newName}\``)
      expect(stderr).toContain("old names are no longer accepted")
      expect(result.stdout.toString()).toBe("")
    }
  })

  test("help shows the new vocabulary and no alias promises", () => {
    const result = Bun.spawnSync([process.execPath, CLI, "help"], { stdout: "pipe", stderr: "pipe" })
    expect(result.exitCode).toBe(0)
    const out = result.stdout.toString()
    for (const name of ["gang up", "gang rollcall", "gang recruit", "gang crew", "gang boot", "gang trust", "gang boss"]) {
      expect(out).toContain(name)
    }
    expect(out).not.toContain("alias:")
    expect(out).not.toContain("still work")
    expect(out).toContain("Renamed in 0.1.2 (old names now error)")
  })
})

describe("flag rename (hard migration, social flag only)", () => {
  test("only --friend maps to a new name; technical flags stay unchanged", () => {
    expect(renamedFlag("friend")).toBe("homie")
    for (const name of ["project", "session", "title", "port", "tunnel", "server", "force", "new", "url", "clear"]) {
      expect(renamedFlag(name)).toBeNull()
    }
    expect(renamedFlag("homie")).toBeNull()
  })

  test("validateFlags accepts plain technical flags plus --homie, rejects --friend and unknown flags", () => {
    const up = parseArgs([
      "up",
      "--project",
      "/x",
      "--session",
      "ses_a",
      "--title",
      "room",
      "--port",
      "8790",
      "--homie",
      "alice",
      "--tunnel",
      "--server",
      "http://x",
    ])
    expect(() => validateFlags("up", up.flags)).not.toThrow()

    const init = parseArgs(["init", "--project", "/x", "--title", "t", "--session", "s", "--server", "u", "--force"])
    expect(() => validateFlags("init", init.flags)).not.toThrow()

    const recruit = parseArgs(["recruit", "alice", "--new", "--url", "http://x"])
    expect(() => validateFlags("recruit", recruit.flags)).not.toThrow()

    expect(() => validateFlags("public", parseArgs(["public", "--clear"]).flags)).not.toThrow()
    expect(() => validateFlags("start", parseArgs(["start", "--port", "8790"]).flags)).not.toThrow()

    expect(() => validateFlags("up", parseArgs(["up", "--friend", "alice"]).flags)).toThrow(
      /`--friend` was renamed to `--homie`/,
    )
    expect(() => validateFlags("up", parseArgs(["up", "--projekt", "/x"]).flags)).toThrow(
      /Unknown flag `--projekt` for `gang up`/,
    )
    expect(() => validateFlags("up", parseArgs(["up", "--new"]).flags)).toThrow(/Unknown flag `--new` for `gang up`/)
    expect(() => validateFlags("down", parseArgs(["down", "--tunnel"]).flags)).toThrow(/Unknown flag/)
    expect(() => validateFlags("recruit", parseArgs(["recruit", "alice", "--force"]).flags)).toThrow(/Unknown flag/)
  })

  test("old and unknown flags exit non-zero before touching state", () => {
    const cases: Array<[string[], RegExp]> = [
      [["up", "--friend", "alice"], /`--friend` was renamed to `--homie`/],
      [["up", "--projekt", "/tmp/x"], /Unknown flag `--projekt` for `gang up`/],
      [["up", "--new"], /Unknown flag `--new` for `gang up`/],
      [["recruit", "alice", "--port", "8790"], /Unknown flag `--port` for `gang recruit`/],
    ]
    for (const [argv, pattern] of cases) {
      const result = Bun.spawnSync([process.execPath, CLI, ...argv], { stdout: "pipe", stderr: "pipe" })
      expect(result.exitCode).toBe(1)
      expect(result.stderr.toString()).toMatch(pattern)
      expect(result.stdout.toString()).toBe("")
    }
  })

  test("help shows --homie and keeps technical flag names plain", () => {
    const result = Bun.spawnSync([process.execPath, CLI, "help"], { stdout: "pipe", stderr: "pipe" })
    expect(result.exitCode).toBe(0)
    const out = result.stdout.toString()
    expect(out).toContain("--homie NAME[,NAME...]")
    expect(out).toContain("--project DIR")
    expect(out).toContain("--session SES_ID")
    expect(out).toContain("--port PORT")
    expect(out).toContain("--tunnel")
    expect(out).toContain("--server URL")
    expect(out).toContain("--force")
    expect(out).toContain("--new")
    expect(out).toContain("--url BASE_URL")
    expect(out).toContain("--clear")
    expect(out).toContain("Renamed in 0.1.3 (old flag name now errors)")
    expect(out).not.toContain("--friend NAME")
  })
})
