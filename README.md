# NexGen LMS


## LiveKit Meetings and Automatic Recordings

NexGen uses LiveKit Cloud for in-page video meetings. The legacy external meeting integration and its configuration have been removed. The application remains Flask/Jinja with its existing PostgreSQL pool.
The browser loads `livekit-client` as an ES module from jsDelivr because this project has no Node/React build pipeline. The S3-compatible driver uses `boto3` on the existing Python backend rather than adding a separate Node service.

### Setup

1. Create a LiveKit Cloud project and copy its WebSocket URL, API key, and API secret.
2. Install dependencies in the project virtual environment: `pip install -r requirements.txt`.
3. Copy `.env.example` values into your local `.env` (preserve your existing PostgreSQL, Flask, and Razorpay settings). Set `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`. These credentials are server-only.
4. Keep `STORAGE_DRIVER=local` for local recordings. Ensure the app process can write to `uploads/recordings`.
5. Start NexGen normally. Startup applies the additive LiveKit migration (`meetings`, `recordings`, and the small `meeting_lobby_requests` queue) through the existing PostgreSQL connection. The standalone SQL is also in `migrations/add_livekit_meetings_recordings.sql`.

### Environment variables

- `LIVEKIT_URL`: LiveKit Cloud WebSocket URL (`wss://...`).
- `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`: backend-only LiveKit credentials.
- `STORAGE_DRIVER`: `local` or `s3`.
- `LOCAL_UPLOAD_DIR`: local recording directory (default `uploads/recordings`).
- `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`: optional S3-compatible settings. `S3_REGION` defaults to `auto` (set your bucket region if required).
- `RECORDING_RETENTION_DAYS`: automatic cleanup age (default 30 days).

### Test a meeting

1. Sign in as an administrator or assigned trainer and open Sessions.
2. Create a meeting link for a scheduled session, then join as host and allow camera/microphone access. The host browser starts composite recording automatically.
3. Open a second browser profile or private window, sign in as a student assigned to that session, and join. The guest waits for host approval.
4. Test chat, participant list, reactions, raise hand, screen sharing, mute-all, participant removal, and end-meeting controls.
5. End the meeting. As host, open Recordings to watch the completed WebM file.

Use `localhost` for development or HTTPS in production; browsers restrict camera and microphone access on insecure origins. Test with two separate authenticated sessions, not merely two tabs sharing one login cookie.

### Switch to cloud storage later

Configure the S3-compatible endpoint and credentials in `.env`, then change only `STORAGE_DRIVER=s3` and restart the app. The S3 driver spools incoming browser chunks locally, uploads the finalized WebM object to the bucket, and serves it through short-lived signed URLs. Cloudflare R2 and Supabase S3-compatible endpoints can be used.

### Recording limitations

Recording is performed in the host's browser with `MediaRecorder`; it is not LiveKit server-side Egress. It requires the host browser to remain open and connected. Chunk uploads reduce data loss, and page-exit finalization is best-effort, but an abrupt browser/process/device failure can leave a recording incomplete. The recording composite includes the first 16 rendered participant tiles and mixes audio tracks received by the host.
