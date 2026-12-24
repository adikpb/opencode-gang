import { describe, expect, test } from "bun:test"
import { flagBool, flagInt, flagList, flagString, parseArgs } from "../src/gang.ts"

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
