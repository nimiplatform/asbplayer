# asbplayer

asbplayer is a local-first video and audio subtitle player for language immersion and sentence mining in Nimi Desktop and Hosted Web. Open local media and `.srt`, `.ass`, `.vtt`, or embedded subtitles completely offline, jump between subtitle lines, mine sentences with surrounding context, explain tricky lines with your Nimi AI Tutor, optionally transcribe local audio/video into timed subtitles, and sync mined study decks to your Nimi PC.

## First steps

1. Drag and drop a local video/audio file and a `.srt`, `.ass`, or `.vtt` subtitle file onto the workspace—or click the browse link on the landing page.
2. Play, loop, jump across cues, inspect mining history, and export `.srt` or local audio/image clips immediately in Guest Preview mode with zero sign-in wall and no AnkiConnect server required.
3. Click the **Nimi AI Lab** button in the top bar (or the AI Tutor action on any subtitle line) to explain grammar, idioms, pitch/register, and cultural nuance, generate timed subtitles from local audio/video, or save mined study cards to your Nimi PC. Nimi Center slides out on demand when a Nimi PC connection or model slot is needed.

## Models and configuration

All AI routing and credentials are managed by Nimi Center on your Nimi PC—asbplayer never collects or stores provider API keys.

- **AI Subtitle Tutor (`tutor`, required for AI tutoring):** Explains active or selected subtitle lines using surrounding subtitle context and drafts bilingual study notes and flashcard fields.
- **AI Subtitle Transcriber (`transcribe`, optional):** Transcribes a loaded or selected local audio/video file via Nimi Runtime into timed `.srt` cues and loads them straight into the player. Optional; if unset, all local subtitle loading and manual/AI tutoring continue to work normally.
- **Optional AnkiConnect:** Upstream AnkiConnect export in Settings remains preserved for users running local Anki, and stays cleanly inert with no errors when offline or unused.

## Data handling and storage

- **Local-first before connecting Nimi:** Mined study cards and AI notes are stored locally in an isolated browser store (`asbplayer-nimi-guest-cards-v1`) and are **not** synced to your Nimi PC until you explicitly save or load from Nimi PC. Local video/audio playback and upstream browser mining history remain strictly local.
- **Connected Nimi PC mode:** Mined study cards and decks are saved to Nimi PC Runtime managed storage (`asbplayer/v1/mined-cards.json`), with optional audio/screenshot attachments stored in Runtime managed assets (`asbplayer/v1/assets/...`).
- **Explicit local-to-Nimi PC sync:** Local cards and Nimi PC account decks are never silently merged, and no sign-in nag modals interrupt playback; use **Save to Nimi PC**, **Load from Nimi PC**, or **Import Local Cards** in the Deck tab whenever you choose.
- **Transient disconnects vs. sign-out / revocation:** Transient connection blips only cancel in-flight AI streams and never wipe active video/subtitle playback, local mined cards, or loaded deck state. Explicit sign-out, revocation, or account switch immediately cancels in-flight AI Tutor / transcription jobs and clears only the authenticated in-memory Nimi PC card cache.

## Known limitations

- **Local media files are not uploaded to Nimi storage:** Only mined study card text, AI study notes, and explicitly captured card clips/screenshots are saved to Nimi PC managed storage; source videos stay on your local disk.
- **AI transcription input size and format:** Local audio/video files uploaded for optional AI transcription must use a Nimi Runtime supported audio/video MIME type and stay within Runtime artifact limits; very large feature-length videos may need an extracted audio track.
- **Separate Desktop and Web partitions:** Desktop (`managed-web`) and Hosted Web (`web`) maintain separate Runtime storage partitions; export your mined deck as JSON, TSV/Anki CSV, or SRT to move copies across environments.
- **Offline edits:** If your Nimi PC disconnects mid-session, unconfirmed card edits remain clearly labeled as unsynced until connection and save confirmation succeed.

## Help and source

- Adapted repository: https://github.com/nimiplatform/asbplayer
- Upstream project: https://github.com/asbplayer/asbplayer
- Issue tracker and support: https://github.com/nimiplatform/asbplayer/issues
