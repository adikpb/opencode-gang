import { describe, expect, test } from "bun:test"
import { flagBool, flagInt, flagList, flagString, parseArgs, renamedCommand } from "../src/gang.ts"

const CLI = new URL("../src/gang.ts", import.meta.url).pathname

describe("CLI argument parsing", () => {
  test("keeps positional commands and collects repeatable flags", () => {
    const args = parseArgs(["share", "--friend", "alice", "--tunnel", "--friend", "bob"])
    expect(args._).toEqual(["share"])
    expect(flagBool(args.flags, "tunnel")).toBe(true)
    expect(flagList(args.flags, "friend")).toEqual(["alice", "bob"])
  })

  test("supports comma lists, equals syntax and values with spaces", () => {
    const args = parseArgs(["--friend", "alice,bob", "--friend=Carol Smith", "--title=My room", "--port", "8791"])
    expect(flagList(args.flags, "friend")).toEqual(["alice", "bob", "Carol Smith"])
    expect(flagString(args.flags, "title")).toBe("My room")
    expect(flagInt(args.flags, "port")).toBe(8791)
  })

  test("boolean flags at end or before another flag", () => {
    const args = parseArgs(["down", "--force", "--help"])
    expect(flagBool(args.flags, "force")).toBe(true)
    expect(flagBool(args.flags, "help")).toBe(true)
    expect(flagString(args.flags, "force")).toBeUndefined()
    expect(flagList(args.flags, "friend")).toEqual([])
  })

  test("last value wins for single-value flags; invalid ports are rejected", () => {
    const args = parseArgs(["share", "--port", "8787", "--port", "8790", "--session", "ses_a", "--session", "ses_b"])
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
