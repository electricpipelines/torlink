import { describe, it, expect } from "vitest";
import { parseProgress, rsyncVersionError, isFalseCloseFailure } from "./rsync";

describe("rsyncVersionError (the no-fallback gate)", () => {
  it("accepts modern rsync", () => {
    const banner = "rsync  version 3.4.1  protocol version 32\nCopyright (C) 1996-2025";
    expect(rsyncVersionError(banner)).toBeNull();
  });

  it("rejects Apple's openrsync (reports itself 2.6.9 compatible)", () => {
    const banner =
      "openrsync: protocol version 29\nrsync version 2.6.9 compatible\n";
    expect(rsyncVersionError(banner)).toMatch(/too old/);
  });

  it("rejects pre-3.1 rsync (no --info=progress2)", () => {
    expect(rsyncVersionError("rsync version 3.0.9 protocol version 30")).toMatch(/too old/);
  });

  it("rejects output it cannot recognize instead of guessing", () => {
    expect(rsyncVersionError("some other tool 9.9")).toMatch(/unrecognized/);
  });
});

describe("parseProgress (--info=progress2 output)", () => {
  it("parses a mid-transfer progress line", () => {
    const p = parseProgress("  1,442,120,315  42%  109.23MB/s    0:00:12 (xfr#3, ir-chk=1010/1200)");
    expect(p).toEqual({ copiedBytes: 1_442_120_315, progress: 42, speed: 109.23e6 });
  });

  it("takes the newest line from a \\r-separated burst", () => {
    const chunk =
      "      1,000  0%    0.00kB/s    0:00:00\r     52,428,800  50%   10.00MB/s    0:00:05\r";
    const p = parseProgress(chunk);
    expect(p?.progress).toBe(50);
    expect(p?.copiedBytes).toBe(52_428_800);
    expect(p?.speed).toBe(10e6);
  });

  it("decodes kB/GB rates", () => {
    expect(parseProgress("  1,024  1%  500.00kB/s  0:00:01")?.speed).toBe(500e3);
    expect(parseProgress("  1,024  1%  1.50GB/s  0:00:01")?.speed).toBe(1.5e9);
  });

  it("returns null for non-progress output (file lists, blank lines)", () => {
    expect(parseProgress("building file list ... done\n")).toBeNull();
    expect(parseProgress("")).toBeNull();
  });
});

describe("isFalseCloseFailure", () => {
  it("recognizes a close that failed with EAGAIN", () => {
    const stderr =
      'rsync: [receiver] close failed on "/Volumes/video/plex/Movie/.Movie.mkv.TcCIqw": Resource temporarily unavailable (35)\n' +
      "rsync error: error in file IO (code 11) at receiver.c(1299) [receiver=3.5.2]\n";
    expect(isFalseCloseFailure(stderr)).toBe(true);
  });

  it("does not treat other close or IO failures as verifiable", () => {
    expect(
      isFalseCloseFailure('rsync: [receiver] close failed on "/Volumes/video/plex/a.mkv": Device not configured (6)\n'),
    ).toBe(false);
    expect(isFalseCloseFailure('rsync: [receiver] write failed on "/x/a.mkv": No space left on device (28)\n')).toBe(false);
    expect(isFalseCloseFailure("")).toBe(false);
  });
});
