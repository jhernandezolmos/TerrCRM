# Calls, transcripts and Omy

## Invite Omy to a meeting

1. Open **Calendar → Meetings** or **Calendar → Calls**. Choose **Invite Omy** for a new activity. On an existing call or meeting, open the record and select **Invite Omy** beside **Add transcript**. Invitations require an empty transcript and edit access.
2. Enter a subject for a new activity and paste a direct attendee link. Terr recognizes Google Meet, Zoom and Microsoft Teams for work or school. Use the guest URL including the passcode, never a host or registration link. Choose the spoken language and review template.
3. Get everyone's agreement to invite the guest, process captions through Recall.ai EU and save the transcript. Confirm and select **Invite now**. Omy requests entry immediately. Ask the host to admit **Omy (transcribing)** and enable captions and any required recording permissions. Omy identifies itself in meeting chat where supported.
4. The record shows the guest's progress, including the waiting room. **Check status** asks the provider for an update. Use **Ask Omy to leave → Leave now** to end attendance early. If entry is unconfirmed, check the participant list and use **Check status** before sending any further invitation. The host can always remove the guest.
5. After the call, open **Summary**, **Transcript** or **Follow-ups**. Signed provider updates can finish the transcript even after the tab closes. If someone saved or cleared the transcript in the meantime, their changes take priority. If the meeting platform blocked captions, use a transcript from an approved source.

This optional integration starts off. If **Meeting invitations are off** appears, the administrator can review the [setup](#operator-setup) below. Local review and transcript import are available independently.

## Try a call without a provider

1. Open **Calendar → Calls → Log call** or **Calendar → Meetings → Log meeting**. Enter the subject, select **Add Omy** and choose a review template. Save the activity and open it. You can also use **Add Omy** on a saved call or meeting.
2. Select **Add transcript**. Paste one speaker turn per line or import a UTF-8 TXT, WebVTT or SRT file. Try the [fictional workshop transcript](examples/workshop.vtt) with **Sales discovery**. Confirm that you have permission to save the text. Select **Save transcript**.
3. In **Summary**, check the decisions, next steps and questions. Select the timestamp or turn number to see the source. Select a speaker to see their turns. Counts refer to entries in the transcript. The **Transcript** section also supports search, speaker filters, corrections and clearing.
4. Open **Follow-ups**. Review the proposed wording and pick a due date, assignee or related record if needed. **Create task** saves a normal CRM task and links it to this call. You can start a task from any transcript turn. Consider who can see the task before copying sensitive content into it.
5. The Omy button changes the review template or removes Omy. Removing Omy keeps the transcript and existing tasks. **Clear transcript** removes the text and highlights after confirmation. It leaves regular notes and reviewed tasks intact.

You can save a transcript without adding Omy. A plain-text example looks like this.

```text
[00:04] Alex: What do we need for launch?
[00:12] Sam: I’ll send the supply list on Friday.
```

Use up to 200,000 characters and 4,000 turns. Timestamps and speaker labels are optional. A turn is one nonempty text line or a caption cue. WebVTT voice tags can identify multiple speakers within a cue. Unknown markup stays text. Check the original file if the import cannot recognize the timestamps.

## What Omy does

This call assistant runs in the viewer’s browser. Local rules find matching phrases in English, Spanish and German. The general template highlights decisions, commitments and questions. Sales discovery also looks for needs, budget and timing. Customer support adds issues, impact and possible fixes. Each highlighted quote points back to its source. A phrase may have several meanings, so check the context. A missed commitment can still become a task from the transcript.

**Add Omy** enables local review for people with transcript access. **Invite Omy** separately asks a guest to join an online meeting. The guest listens for native meeting captions. It has no CRM tools and does not speak, answer questions or assign tasks. The server stores the selected template and transcript. Terr holds no audio, video or generated summary and sends no text to a language model.

## Live captions

Get everyone’s agreement first. Open **Add transcript** or **Edit transcript** in a secure browser window. Live input can be appended to plain text. Open a blank draft to start fresh. The small captions window has two possible sources.

- **Live captions** uses this device’s microphone. People wearing headphones may hear remote voices that the microphone misses.
- **Caption a call tab** uses only audio played by the selected meeting tab. Pick a browser tab and enable tab audio. Your own microphone is off in this mode. The browser requires a video track to select a tab. Terr immediately stops that track. It rejects screens and windows.

Choose the spoken language, confirm everyone has agreed and start. If your browser offers **Download language pack**, that optional action installs the local recognition model through your browser. Use **Stop captions** to finish the last phrase. Close the window and review the draft in Terr. Only finalized phrases enter the draft. Timestamps reflect elapsed caption time. Live captions do not identify speakers. You can add labels before saving.

Browser support varies. Local speech recognition, the chosen language and, for call tabs, recognition from an audio track are required. If the browser lacks support, blocks popups or denies permission, use paste or file import. Terr has no cloud speech fallback. Physical microphone and conference audio capture are **NOT VERIFIED**. The browser tests simulate speech and media tracks.

## Operator setup

Live service, actual guest admission and provider retention are **NOT VERIFIED**. The automated checks use a simulated provider with the real API, database and browser. Leave the service off until the owner has approved the processor, data processing agreement, participant notice, use of data and cost limits.

1. Apply migrations 0039 and 0040. Configure a dedicated [Recall.ai EU workspace](https://docs.recall.ai/docs/regions) in Frankfurt. The provider API origin is fixed. Keep the keys in the API's secret store. For local configuration see [the environment example](../.env.example). Keep secret values out of the web app, URLs, logs and support tickets.
2. In [Recall Webhooks](https://docs.recall.ai/docs/status-change-webhooks-setup-verification), add the CRM's public HTTPS origin with the path `/api/meetings/events`. This is a POST endpoint. Preserve the raw JSON and signature headers at the proxy. The Pages host does not receive events.
3. Subscribe to `bot.joining_call`, `bot.in_waiting_room`, `bot.in_call_not_recording`, `bot.recording_permission_denied`, `bot.in_call_recording`, `bot.call_ended`, `bot.done`, `bot.fatal`, `transcript.done` and `transcript.failed`. The app uses signed updates. Browser status refreshes read Terr's database. A person can request a provider lookup to reconcile missed updates.
4. Configure the API process and restart it. All settings below are required. Omitting credentials, leaving the workspace list empty or setting either limit to zero keeps invitations off.
5. After authorization, verify with consenting testers and fictional data. Check admission, caption permissions, a speaker-labelled transcript, manual departure and provider expiry. Confirm a signed event can complete the transcript with the CRM tab closed. Do not send live customer data during setup.

| API variable | Purpose |
|---|---|
| `TERR_RECALL_API_KEY` | Dedicated EU service API key |
| `TERR_RECALL_WEBHOOK_SECRET` | Workspace verification secret, or the Svix endpoint secret for a [legacy account](https://docs.recall.ai/docs/authenticating-requests-from-recallai) |
| `TERR_RECALL_WORKSPACES` | Comma-separated Terr workspace UUIDs with owner approval. Wildcards are ignored. |
| `TERR_RECALL_DAILY_LIMIT` | Maximum committed invitations per workspace per UTC day. Failed attempts also consume a slot. |
| `TERR_RECALL_MAX_MINUTES` | Maximum in-call caption time per invitation, from 1 to 240 minutes |

The limits restrict usage. The provider determines the bill, including waiting time. The configured waiting room and empty meeting limits are five minutes each. The provider may refuse unauthenticated guests. [Native meeting captions](https://docs.recall.ai/docs/meeting-caption-transcription) depend on host and organization settings. Personal Teams meetings are unsupported. No external transcription fallback runs.

If a response is lost, Terr looks up the original reservation when an editor checks status. It never automatically repeats a join. An unmatched reservation can be released by checking again after two minutes. If the provider is unreachable, use the host's participant controls. Before revoking an API key, disabling a workspace or removing the inviting member, end any active attendance and reconcile pending transcripts.

## Access and retention

Migration 0039 adds `call_sessions` and `call_followups` with forced tenant row-level security. The commands require a signed-in human, direct access to an active, completed call or meeting and visibility of the activity type, status and notes. Access through a linked contact or account alone does not grant transcript access. Editing requires activity update rights and editable notes. Download requires export scope on that activity. Neither Pages nor MCP, external agents or background workflows receive these commands.

- `call.status` returns list indicators. `call.get` returns one authorized record and links to visible tasks. Generic activity reads, global search and calendar exports omit transcript text.
- `call.log` creates the activity and attaches Omy in one transaction. `call.assistant` changes the template or detaches it. `call.save_transcript` requires consent and `call.clear_transcript` requires confirmation. All edits check the version the person viewed. Clearing retains a version to reject stale saves. `call.export` also checks the version.
- `call.follow_up` runs normal task creation in the same transaction as the source link. It checks the source turn and prevents duplicate creation for a visible task on that turn. A changed or cleared transcript invalidates old turn offsets. The tasks remain linked with their own permissions and retention.
- Call command audit records and events carry metadata only. Ordinary task content that a person saves follows the normal task rules. A contact export includes linked transcripts within the caller’s activity export rights. Erasing a contact purges transcripts when the parent activity is deleted. Shared calls follow D26 and lose the contact link. Review shared text and separately saved tasks for personal data as part of erasure.

### Meeting data

Migration 0040 adds `call_participants` and `call_bot_usage` with forced row-level security. `call.invite` commits the activity, template, consent audit, reservation and daily usage together before dispatch. `call.leave` and `call.check_participant` require a matching active reservation and edit access. The private event command runs with the member's current rights. Its webhook route verifies the signature and timestamp before looking up the opaque ticket. It rejects mismatched bot IDs, ignores completed reservations and never takes transcript text or download destinations from a webhook.

- Recall receives the attendee link, including any passcode, caption language, bot configuration and a random invitation identifier. Terr sends no existing CRM notes, record titles or transcript. It keeps a keyed fingerprint of the room only during the active request. The provider bot identifier and invitation status remain on the call until the parent is purged.
- The guest requests native captions with stored audio, video, participant events and meeting metadata outputs disabled. Recall processes the meeting to provide this service. Requested [media retention](https://docs.recall.ai/docs/storage-and-playback) is 24 hours after processing completes. Meeting URLs, bot metadata and provider logs follow separate provider policies. Clearing a Terr transcript does not clear provider data. Include both systems in any required erasure review.
- A saved transcript follows the activity access model above. Webhook delivery cannot replace an edited or cleared transcript. The participant cannot create tasks or approve proposals. Review any copied task text separately.
