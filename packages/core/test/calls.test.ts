import { describe, expect, it } from "vitest";
import { clockTime, meetingLink, parseTranscript, turnLimit } from "../src/calls.js";

describe("transcript sources", () => {
  it("keeps Unicode names, handles optional times and preserves free text and action labels", () => {
    expect(parseTranscript("[00:02] María-José: ¿Para cuándo?\r\n01:02:11.105\nAlex: Friday.\nAction: Send plan.\nNo name.").turns).toEqual([
      { start: 2, speaker: "María-José", text: "¿Para cuándo?" },
      { start: 3731, speaker: "Alex", text: "Friday." },
      { start: null, speaker: null, text: "Action: Send plan." },
      { start: null, speaker: null, text: "No name." },
    ]);
    expect(clockTime(13)).toBe("00:13");
    expect(clockTime(3731)).toBe("01:02:11");
    expect(parseTranscript("<script>alert(1)</script>").turns?.[0]?.text).toBe("<script>alert(1)</script>");
  });

  it("understands WebVTT voices, optional cue settings, comments, multiple voices and encoded text", () => {
    const input = "\uFEFFWEBVTT\n\nNOTE metadata\nignored\n\ncue-1\n00:04.220 --> 00:11.000 align:start\n<v Jo>Research &amp; tests.</v>\n<v Alex><i>We agreed</i> &lt;today&gt;</v>\n\n00:11.200 --> 00:14.600\n<v.full Sam>Hello";
    expect(parseTranscript(input).turns).toEqual([
      { start: 4, speaker: "Jo", text: "Research & tests." },
      { start: 4, speaker: "Alex", text: "We agreed <today>" },
      { start: 11, speaker: "Sam", text: "Hello" },
    ]);
  });

  it("parses SRT with multi-line cues, commas and CRLF", () => {
    const input = "1\r\n00:00:02,200 --> 00:00:08,100\r\nSam: Hello\r\nagain.\r\n\r\n2\r\n00:01:10,300 --> 00:01:15,000\r\nThank you.";
    expect(parseTranscript(input, "srt").turns).toEqual([
      { start: 2, speaker: "Sam", text: "Hello again." },
      { start: 70, speaker: null, text: "Thank you." },
    ]);
    expect(parseTranscript(input)).toEqual(parseTranscript(input, "srt"));
  });

  it("handles long blank runs, repeated tag starts and the exact turn boundary", () => {
    expect(parseTranscript("Opening" + "\n".repeat(150_000) + "Closing").turns).toHaveLength(2);
    const words = "<c.".repeat(25_000);
    expect(parseTranscript("WEBVTT\n\n00:01.000 --> 00:02.000\n" + words).turns?.[0]?.text).toBe(words);
    expect(parseTranscript("A\n".repeat(turnLimit)).turns).toHaveLength(turnLimit);
    expect(parseTranscript("ab\u0001cd").error).toBeTruthy();
  });

  it("refuses malformed, binary, empty or oversized content without treating it as speech", () => {
    for (const raw of ["", "  ", "00:20", "a\0", "\ud800", "x".repeat(200001), "A\n".repeat(turnLimit+1),
      "WEBVTT\n\nNOTE Comment", "WEBVTT\n\n00:10.000 --> 00:05.000\nno", "00:00.000 --> 00:01.000\nx\n00:01.000 --> 00:02.000\ny"]) {
      expect(parseTranscript(raw).error).toBeTruthy();
    }
    expect(parseTranscript("Plain text with the wrong extension", "srt").error).toBeTruthy();
  });
});

describe("attendee links", () => {
  it("recognizes direct business links and retains only necessary meeting parameters", () => {
    expect(meetingLink(" https://meet.google.com/abc-defg-hij?authuser=3&hs=123 ")).toEqual({
      platform: "meet", url: "https://meet.google.com/abc-defg-hij",
    });
    expect(meetingLink("https://us02web.zoom.us/j/12345678901?from=desktop&pwd=sample.2")).toEqual({
      platform: "zoom", url: "https://us02web.zoom.us/j/12345678901?pwd=sample.2",
    });
    for (const host of ["teams.microsoft.com", "teams.cloud.microsoft"]) {
      const modern = "https://" + host + "/meet/123456789012?p=demo";
      expect(meetingLink(modern)).toEqual({ platform: "teams", url: modern });
      const base = "https://" + host + "/l/meetup-join/19%3ameeting_abc%40thread.v2/0";
      const Tid = "00000000-0000-7000-8000-000000000001";
      const old = base + "?context=" + encodeURIComponent(JSON.stringify({ Tid, extra: "unrelated" }));
      const parsed = meetingLink(old)!;
      expect(parsed.platform).toBe("teams");
      expect(new URL(parsed.url).searchParams.get("context")).toBe(JSON.stringify({ Tid }));
      expect(meetingLink(parsed.url)).toEqual(parsed);
    }
  });

  it("rejects foreign sites, ambiguous forms, private addresses and privileged invite credentials", () => {
    for (const value of [
      "https://example.test/abc-defg-hij", "https://meet.google.com.attacker.test/abc-defg-hij",
      "https://user@meet.google.com/abc-defg-hij", "http://meet.google.com/abc-defg-hij", "https://meet.google.com:9000/abc-defg-hij",
      "https://meet.google.com/%2e%2e/abc-defg-hij", "https://meet.google.com/abc-defg-hij#extra",
      "https://zoom.us/j/123456789?pwd=a&pwd=b", "https://zoom.us/s/123456789?zak=host",
      "https://company.zoom.us/j/123456789?zak=host", "https://zoom.us/j/123456789?tk=attendee",
      "https://127.0.0.1/j/1234567890", "https://teams.live.com/meet/123456789", "https://teams.microsoft.com/l/message/private",
      "https://teams.microsoft.com/l/meetup-join/%/0", "https://meet.google.com/abc-defg-hij?" + "x".repeat(4096),
    ]) expect(meetingLink(value), value).toBeNull();
  });
});
