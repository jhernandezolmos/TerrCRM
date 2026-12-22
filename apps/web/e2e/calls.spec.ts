import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { postCommand, storageFor } from "./helpers.js";

test.use({ storageState: storageFor("owner") });

const sample = readFileSync(new URL("../../../docs/examples/workshop.vtt", import.meta.url), "utf8");

async function layout(page: Page, view: string) {
  const size = page.viewportSize()!;
  if (process.env.TERR_LAYOUT_PREVIEW) await page.evaluate(() => window.scrollTo(0, 0));
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth), view + " at " + width).toBeLessThanOrEqual(width);
    if (process.env.TERR_LAYOUT_PREVIEW) await page.screenshot({ path: test.info().outputPath(view + "-" + width + ".png") });
  }
  await page.setViewportSize(size);
}

async function fixture(page: Page, subject: string, type = "call") {
  const response = await postCommand(page.request, "activity.create", { type, subject, occurred_at: "2031-02-05T12:00:00Z" });
  expect(response.ok()).toBe(true);
  return (await response.json()).result.id as string;
}
const workspace = (page: Page) => page.getByRole("region", { name: "Call workspace" });
const consent = (page: Page) => page.getByRole("checkbox", { name: /permission to save/ });

test("add Omy when logging a call, import captions, check the source and review a task", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/calendar/calls");
  await page.getByRole("button", { name: "Log call" }).click();
  await page.getByLabel("Subject", { exact: true }).fill("Harbor workshop pilot");
  await page.getByLabel("Notes", { exact: true }).fill("Discussed the summer program.");
  await page.getByRole("checkbox", { name: "Add Omy" }).check();
  await page.getByLabel("Review template").selectOption("discovery");
  await layout(page, "call-log");
  const logged = page.waitForResponse(r => r.url().endsWith("/commands/call.log") && r.ok());
  await page.getByRole("button", { name: "Save activity" }).click();
  const id = (await (await logged).json()).result.id;
  const row = page.getByRole("article").filter({ has: page.locator('a[href="/work/activity/' + id + '"]') });
  await expect(row.getByRole("link", { name: "Omy added" })).toBeVisible();
  await row.getByRole("link", { name: "Add transcript" }).click();
  const area = workspace(page);
  await expect(area.getByRole("button", { name: "Omy · Sales discovery" })).toBeVisible();
  await layout(page, "call-editor");
  const file = area.locator('input[type="file"]');
  await file.setInputFiles({ name: "invalid.srt", mimeType: "text/plain", buffer: Buffer.from("No timings") });
  await expect(area.getByRole("alert")).toContainText("timestamps");
  await file.setInputFiles({ name: "workshop.vtt", mimeType: "text/vtt", buffer: Buffer.from(sample) });
  await expect(area.getByLabel("Transcript text")).toHaveValue(sample);
  const save = area.getByRole("button", { name: "Save transcript" });
  await expect(save).toBeDisabled();
  await consent(page).check();
  await save.click();
  const decision = area.getByRole("region", { name: "Decisions" });
  await expect(decision).toContainText("We agreed to pilot");
  await expect(area.getByRole("region", { name: "Budget" })).toContainText("still under review");
  await expect(page.getByText("Discussed the summer program.", { exact: true })).toBeVisible();
  await layout(page, "call-summary");
  await area.getByRole("button", { name: "Show transcript for Nora" }).click();
  await expect(area.getByLabel("Filter by speaker")).toHaveValue("Nora");
  await expect(area.getByRole("article")).toHaveCount(3);
  await area.getByRole("button", { name: "Summary" }).click();
  await decision.getByRole("button", { name: /Show source at 00:35/ }).click();
  await expect(area.getByRole("article", { name: "00:35 · Leo" })).toBeFocused();
  await area.getByRole("searchbox", { name: "Search transcript" }).fill("budget");
  await expect(area.locator("mark")).toHaveCount(2);
  await area.getByLabel("Filter by speaker").selectOption("Nora");
  await expect(area.getByRole("article")).toHaveCount(1);
  await area.getByRole("button", { name: "Clear filters" }).click();
  await layout(page, "call-transcript");
  const download = page.waitForEvent("download");
  await area.getByRole("button", { name: "Download TXT" }).click();
  expect((await download).suggestedFilename()).toBe("terr-transcript.txt");
  await area.getByRole("button", { name: /Follow-ups/ }).click();
  await area.getByRole("button", { name: /Create task from 00:48/ }).click();
  const dialog = page.getByRole("dialog", { name: "Review follow-up" });
  const title = dialog.getByLabel("Subject", { exact: true });
  await expect(title).toHaveValue("I’ll send the workshop schedule on Friday.");
  await title.fill("Send the workshop schedule");
  await dialog.getByLabel("Due date").fill("2031-02-07");
  await layout(page, "call-review");
  await dialog.getByRole("button", { name: "Create task" }).click();
  await expect(area.getByText("Task created and linked to this call.")).toBeVisible();
  await layout(page, "call-tasks");
  await page.reload();
  await area.getByRole("button", { name: /Follow-ups/ }).click();
  await expect(area.getByRole("button", { name: /Create task from/ })).toHaveCount(0);
  await area.getByRole("link", { name: "Send the workshop schedule" }).click();
  await expect(page.getByRole("heading", { name: "Send the workshop schedule" })).toBeVisible();
});

test("configure Omy on an existing meeting, preserve a conflicting draft and explicitly erase speech", async ({ page }) => {
  const id = await fixture(page, "Pier walk-through", "meeting");
  await page.goto("/calendar/meetings");
  const row = page.getByRole("article").filter({ has: page.locator('a[href="/work/activity/' + id + '"]') });
  await row.getByRole("link", { name: "Add Omy" }).click();
  const area = workspace(page);
  const prompt = page.getByRole("dialog", { name: "Add Omy" });
  await prompt.getByRole("radio", { name: /Customer support/ }).check();
  await layout(page, "call-setup");
  await prompt.getByRole("button", { name: "Add Omy" }).click();
  await area.getByRole("button", { name: "Add transcript" }).click();
  const text = area.getByLabel("Transcript text");
  await text.fill("Eli: The old booking display is broken.");
  await page.getByRole("link", { name: /Back to meetings/ }).click();
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(text).toHaveValue("Eli: The old booking display is broken.");
  const newText = "00:01 Jo: A bug blocked the display.\n00:24 Jan: Try the updated build.";
  expect((await postCommand(page.request, "call.save_transcript", { id, version: 1, transcript: newText, consent: true })).ok()).toBe(true);
  await consent(page).check();
  await area.getByRole("button", { name: "Save transcript" }).click();
  await expect(area.getByText(/This call changed while/)).toBeVisible();
  await expect(text).toHaveValue("Eli: The old booking display is broken.");
  await area.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Discard changes" }).click();
  await area.getByRole("button", { name: "Summary" }).click();
  await expect(area.getByRole("region", { name: "Reported issues" })).toContainText("A bug blocked the display.");
  await area.getByRole("button", { name: /Omy · Customer support/ }).click();
  await page.getByRole("button", { name: "Remove Omy" }).click();
  await expect(area.getByText("Omy removed.")).toBeVisible();
  await expect(area.getByRole("article", { name: "00:01 · Jo" })).toContainText("A bug blocked the display.");
  await area.getByRole("button", { name: "Clear transcript" }).click();
  await page.getByRole("button", { name: "Confirm clear" }).click();
  await expect(area.getByText("No transcript yet")).toBeVisible();
  await page.reload();
  await expect(area.getByRole("button", { name: "Add Omy" })).toBeVisible();
  await expect(area.getByText("No transcript yet")).toBeVisible();
  const note = await fixture(page, "An ordinary note", "note");
  await page.goto("/work/activity/" + note);
  await expect(page.getByRole("heading", { name: "An ordinary note" })).toBeVisible();
  await expect(workspace(page)).toHaveCount(0);
});

test("live captions require agreement and local processing, append final speech only and stay unsaved", async ({ page, context }) => {
  const id = await fixture(page, "Device caption check");
  await context.addInitScript(() => {
    class DeviceSpeech {
      processLocally = false;
      lang = "";
      onstart = () => {};
      onresult = (_: object) => {};
      onend = () => {};
      static async available(opts: { processLocally: boolean }) { return opts.processLocally ? "available" : "unavailable"; }
      start() {
        if (!this.processLocally || this.lang !== "es-ES") throw new Error("On-device Spanish required");
        this.onstart();
        this.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: "unfinished" } }] });
        this.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "Voy a enviar el resumen." } }] });
      }
      stop() { this.onend(); }
      abort() { this.onend(); }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: DeviceSpeech });
  });
  await page.goto("/work/activity/" + id);
  const area = workspace(page);
  await area.getByRole("button", { name: "Add transcript" }).click();
  const open = page.waitForEvent("popup");
  await area.getByRole("button", { name: "Live captions" }).click();
  const captions = await open;
  const start = captions.getByRole("button", { name: "Start captions" });
  await expect(captions.getByRole("status")).toContainText("Ready");
  await expect(start).toBeDisabled();
  await captions.getByLabel("Spoken language").selectOption("es-ES");
  await captions.getByRole("checkbox").check();
  await start.click();
  const text = area.getByLabel("Transcript text");
  await expect(text).toHaveValue(/^\[00:0\d\] Voy a enviar el resumen\.$/);
  await expect(text).toHaveAttribute("readonly", "");
  await expect(area.getByRole("button", { name: "Save transcript" })).toBeDisabled();
  await captions.getByRole("button", { name: "Stop captions" }).click();
  await expect(captions.getByRole("status")).toContainText("stopped");
  await captions.close();
  await expect(text).toBeEditable();
  expect((await (await postCommand(page.request, "call.get", { id })).json()).result.transcript).toBeNull();
  await consent(page).check();
  await area.getByRole("button", { name: "Save transcript" }).click();
  await expect(area.getByText("Voy a enviar el resumen.")).toBeVisible();
});

test("a remote-only recognizer cannot start and untrusted text is rendered literally", async ({ page, context }) => {
  const id = await fixture(page, "Offline import");
  await context.addInitScript(() => {
    class RemoteOnly { start() { document.title = "unexpected"; } }
    Object.defineProperty(window, "SpeechRecognition", { value: RemoteOnly });
  });
  await page.goto("/work/activity/" + id);
  const area = workspace(page);
  await area.getByRole("button", { name: "Add transcript" }).click();
  const popup = page.waitForEvent("popup");
  await area.getByRole("button", { name: "Live captions" }).click();
  const child = await popup;
  await expect(child.getByRole("status")).toContainText("unavailable");
  await expect(child.getByRole("button", { name: "Start captions" })).toBeDisabled();
  await area.getByRole("button", { name: "Close captions" }).click();
  await expect.poll(() => child.isClosed()).toBe(true);
  const text = area.getByLabel("Transcript text");
  await text.fill("Eli: Draft.");
  await area.locator('input[type="file"]').setInputFiles({
    name: "captions.srt", mimeType: "text/plain", buffer: Buffer.from("1\n00:04:25,000 --> 00:04:29,000\nSam: <img src=broken> [$]."),
  });
  await page.getByRole("button", { name: "Replace draft" }).click();
  await consent(page).check();
  await area.getByRole("button", { name: "Save transcript" }).click();
  await expect(area.getByText("<img src=broken> [$].", { exact: true })).toBeVisible();
  await expect(area.locator("img")).toHaveCount(0);
  await area.getByRole("searchbox", { name: "Search transcript" }).fill("[$]");
  await expect(area.locator("mark")).toHaveText("[$]");
  await expect(area.getByRole("article", { name: "04:25 · Sam" })).toBeVisible();
});

test("tab captioning rejects a screen and releases video and audio tracks", async ({ page, context }) => {
  const id = await fixture(page, "Tab meeting", "meeting");
  await context.addInitScript(() => {
    let pick = 0;
    class Track extends EventTarget {
      readyState = "live";
      kind: string;
      constructor(kind: string) { super(); this.kind = kind; }
      stop() { this.readyState = "ended"; document.body.dataset[this.kind] = "stopped"; }
      getSettings() { return { displaySurface: pick === 1 ? "monitor" : "browser" }; }
    }
    const audio = () => {
      pick++;
      delete document.body.dataset.audio;
      delete document.body.dataset.video;
      const a = new Track("audio"), v = new Track("video");
      return { getAudioTracks: () => [a], getVideoTracks: () => [v], getTracks: () => [v, a] };
    };
    Object.defineProperty(navigator, "mediaDevices", { value: { getDisplayMedia: audio } });
    class LocalSpeech {
      processLocally = false;
      onstart = () => {};
      onresult = (_: object) => {};
      onend = () => {};
      start(track: Track) {
        if (!this.processLocally || track.kind !== "audio" || track.readyState !== "live" || document.body.dataset.video !== "stopped") throw new Error();
        this.onstart();
        this.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "We agreed to pilot in July." } }] });
      }
      stop() { this.onend(); }
      abort() { this.onend(); }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: LocalSpeech });
  });
  await page.goto("/work/activity/" + id);
  const area = workspace(page);
  await area.getByRole("button", { name: "Add transcript" }).click();
  const popup = page.waitForEvent("popup");
  await area.getByRole("button", { name: "Caption a call tab" }).click();
  const child = await popup;
  const choose = child.getByRole("button", { name: "Choose call tab" });
  await expect(choose).toBeDisabled();
  await child.getByRole("checkbox").check();
  await choose.click();
  await expect(child.locator("body")).toHaveAttribute("data-video", "stopped");
  await expect(child.locator("body")).toHaveAttribute("data-audio", "stopped");
  await expect(area.getByLabel("Transcript text")).toHaveValue("");
  await choose.click();
  await expect(area.getByLabel("Transcript text")).toHaveValue(/We agreed to pilot in July\./);
  await expect(child.locator("body")).not.toHaveAttribute("data-audio", "stopped");
  await child.getByRole("button", { name: "Stop captions" }).click();
  await expect(child.locator("body")).toHaveAttribute("data-audio", "stopped");
  await area.getByRole("button", { name: "Close captions" }).click();
  await expect.poll(() => child.isClosed()).toBe(true);
  await expect(area.getByLabel("Transcript text")).toBeEditable();
});

test("a cited turn on a later page stays attached to its transcript revision", async ({ page }) => {
  const logged = await postCommand(page.request, "call.log", {
    activity: { type: "call", subject: "Long workshop briefing", occurred_at: "2031-02-08T10:00:00Z" }, assistant: "general",
  });
  const { id } = (await logged.json()).result;
  const lines = Array.from({ length: 64 }, (_, i) => "Jo: Workshop item " + (i + 1) + ".");
  lines.push("Sam: We agreed to reopen in June.");
  expect((await postCommand(page.request, "call.save_transcript", {
    id, version: 1, transcript: lines.join("\n"), consent: true,
  })).ok()).toBe(true);
  await page.goto("/work/activity/" + id);
  const area = workspace(page);
  await area.getByRole("button", { name: "Show source at Turn 65 · Sam" }).click();
  await expect(area.getByRole("article", { name: "Turn 65 · Sam" })).toBeFocused();
  await expect(area.getByText("61–65 of 65")).toBeVisible();
  expect((await postCommand(page.request, "call.save_transcript", {
    id, version: 2, transcript: "Jo: The corrected statement.", consent: true,
  })).ok()).toBe(true);
  // A normal record update also refreshes call permissions and source data.
  await page.getByRole("button", { name: "Edit details" }).click();
  await page.getByLabel("Notes", { exact: true }).fill("Revised after the workshop.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(area.getByRole("article", { name: "Turn 1 · Jo" })).toContainText("The corrected statement.");
  await expect(area.locator(".chosen")).toHaveCount(0);
  await expect(area.getByText("61–65 of 65")).toHaveCount(0);
});

test("invite a visible meeting guest, follow its admission and receive cited captions after leaving", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/calendar/meetings");
  await page.getByRole("button", { name: "Invite Omy" }).click();
  const dialog = page.getByRole("dialog", { name: "Invite Omy to a meeting" });
  await dialog.getByLabel("Subject", { exact: true }).fill("Harbor workshop planning");
  const url = dialog.getByLabel("Meeting link", { exact: true });
  const invite = dialog.getByRole("button", { name: "Invite now" });
  await url.fill("https://meet.google.com.example.test/no");
  await expect(invite).toBeDisabled();
  await url.fill("https://us02web.zoom.us/j/98765432101?pwd=fictional");
  await expect(dialog.getByText(/Zoom · Admit/)).toBeVisible();
  await expect(invite).toBeDisabled();
  const agreement = dialog.getByRole("checkbox");
  await agreement.check();
  await url.fill("https://teams.microsoft.com/meet/123456789012?p=fictional");
  await expect(agreement).not.toBeChecked();
  await expect(dialog.getByText(/Microsoft Teams · Admit/)).toBeVisible();
  await url.fill("https://meet.google.com/abc-defg-hij");
  await dialog.getByLabel("Spoken language").selectOption("en");
  await dialog.getByLabel("Review template").selectOption("discovery");
  await agreement.check();
  await layout(page, "bot-invite");
  const requested = page.waitForResponse(r => r.url().endsWith("/commands/call.invite"));
  await invite.click();
  const response = await requested;
  expect(response.status()).toBe(200);
  expect(await response.text()).not.toContain("meet.google.com");
  const { id } = (await response.json()).result;
  await expect(page).toHaveURL(new RegExp("/work/activity/" + id + "$"));
  const area = workspace(page);
  await expect(area.getByText(/Google Meet · Joining meeting/)).toBeVisible();
  await expect(area.getByRole("button", { name: "Invite Omy" })).toHaveCount(0);
  const check = area.getByRole("button", { name: "Check status" });
  await check.click();
  await expect(area.getByText(/In the waiting room/)).toBeVisible();
  await layout(page, "bot-waiting");
  await page.reload();
  await check.click();
  await expect(area.getByText(/Google Meet · In the meeting/)).toBeVisible();
  await layout(page, "bot-admitted");
  await area.getByRole("button", { name: "Ask Omy to leave" }).click();
  await page.getByRole("button", { name: "Leave now" }).click();
  await expect(area.getByText(/Leaving meeting/)).toBeVisible();
  await check.click();
  await expect(area.getByRole("region", { name: "Decisions" })).toContainText("We agreed to pilot");
  await area.getByRole("button", { name: /Show source at 00:35/ }).click();
  await expect(area.getByRole("article", { name: "00:35 · Nora" })).toBeFocused();
  await area.getByRole("button", { name: /Follow-ups/ }).click();
  await expect(area.getByRole("button", { name: /Create task from 00:48/ })).toBeVisible();
  await page.getByRole("link", { name: /Back to meetings/ }).click();
  await expect(page.getByRole("article").filter({ hasText: "Harbor workshop planning" })
    .getByRole("link", { name: "Transcript" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("abc-defg-hij");
});

test("invite Omy on an existing call without overwriting an earlier transcript", async ({ page }) => {
  const id = await fixture(page, "Warehouse review");
  await page.goto("/work/activity/" + id);
  const area = workspace(page);
  await area.getByRole("button", { name: "Invite Omy" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Subject", { exact: true })).toHaveCount(0);
  await dialog.getByLabel("Meeting link", { exact: true }).fill("https://zoom.us/j/98765432101?pwd=demo");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Invite now" }).click();
  await expect(area.getByText(/Zoom · Joining meeting/)).toBeVisible();
  await area.getByRole("button", { name: /Omy · General/ }).click();
  await expect(page.getByRole("button", { name: "Remove Omy" })).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel" }).click();
  const save = await postCommand(page.request, "call.save_transcript", {
    id, version: 1, transcript: "Eli: This is my corrected transcript.", consent: true,
  });
  expect(save.ok()).toBe(true);
  await area.getByRole("button", { name: "Ask Omy to leave" }).click();
  await page.getByRole("button", { name: "Leave now" }).click();
  await expect(area.getByText(/Leaving meeting/)).toBeVisible();
  await area.getByRole("button", { name: "Check status" }).click();
  await expect(area.getByText(/Your edits were kept/)).toBeVisible();
  await expect(area.getByRole("article")).toContainText("This is my corrected transcript.");
  await expect(area.getByRole("button", { name: "Invite Omy" })).toHaveCount(0);
});

test("an unconfigured workspace explains setup and still allows local transcripts", async ({ page }) => {
  await page.route("**/api/commands/call.meeting_options", route =>
    route.fulfill({ json: { status: "executed", result: { enabled: false } } }));
  const id = await fixture(page, "Local review");
  await page.goto("/work/activity/" + id);
  const area = workspace(page);
  await area.getByRole("button", { name: "Invite Omy" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Meeting invitations are off")).toBeVisible();
  await expect(dialog.getByLabel("Meeting link")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Invite now" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await area.getByRole("button", { name: "Add transcript" }).click();
  await expect(area.getByLabel("Transcript text")).toBeEditable();
});
