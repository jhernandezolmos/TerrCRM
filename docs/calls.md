# Calls, transcripts and Omy

## Try a call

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

Omy starts no microphone, sends no invites, makes no model calls and never joins an external conference. Adding Omy to a record enables local review for people with transcript access. The server stores the selected template and transcript. It holds no audio or generated summary.

## Live captions

Get everyone’s agreement first. Open **Add transcript** or **Edit transcript** in a secure browser window. Live input can be appended to plain text. Open a blank draft to start fresh. The small captions window has two possible sources.

- **Live captions** uses this device’s microphone. People wearing headphones may hear remote voices that the microphone misses.
- **Caption a call tab** uses only audio played by the selected meeting tab. Pick a browser tab and enable tab audio. Your own microphone is off in this mode. The browser requires a video track to select a tab. Terr immediately stops that track. It rejects screens and windows.

Choose the spoken language, confirm everyone has agreed and start. If your browser offers **Download language pack**, that optional action installs the local recognition model through your browser. Use **Stop captions** to finish the last phrase. Close the window and review the draft in Terr. Only finalized phrases enter the draft. Timestamps reflect elapsed caption time. Live captions do not identify speakers. You can add labels before saving.

Browser support varies. Local speech recognition, the chosen language and, for call tabs, recognition from an audio track are required. If the browser lacks support, blocks popups or denies permission, use paste or file import. Terr has no cloud speech fallback. Physical microphone and conference audio capture are **NOT VERIFIED**. The browser tests simulate speech and media tracks.

## Access and retention

Migration 0039 adds `call_sessions` and `call_followups` with forced tenant row-level security. The commands require a signed-in human, direct access to an active, completed call or meeting and visibility of the activity type, status and notes. Access through a linked contact or account alone does not grant transcript access. Editing requires activity update rights and editable notes. Download requires export scope on that activity. Neither Pages nor MCP, external agents or background workflows receive these commands.

- `call.status` returns list indicators. `call.get` returns one authorized record and links to visible tasks. Generic activity reads, global search and calendar exports omit transcript text.
- `call.log` creates the activity and attaches Omy in one transaction. `call.assistant` changes the template or detaches it. `call.save_transcript` requires consent and `call.clear_transcript` requires confirmation. All edits check the version the person viewed. Clearing retains a version to reject stale saves. `call.export` also checks the version.
- `call.follow_up` runs normal task creation in the same transaction as the source link. It checks the source turn and prevents duplicate creation for a visible task on that turn. A changed or cleared transcript invalidates old turn offsets. The tasks remain linked with their own permissions and retention.
- Call command audit records and events carry metadata only. Ordinary task content that a person saves follows the normal task rules. A contact export includes linked transcripts within the caller’s activity export rights. Erasing a contact purges transcripts when the parent activity is deleted. Shared calls follow D26 and lose the contact link. Review shared text and separately saved tasks for personal data as part of erasure.
