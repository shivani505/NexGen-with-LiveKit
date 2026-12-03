-- Additive migration: does not alter or drop any existing LMS tables.
CREATE TABLE IF NOT EXISTS meetings (
    id SERIAL PRIMARY KEY,
    room_name VARCHAR(100) UNIQUE NOT NULL,
    title VARCHAR(200),
    host_id INT,
    started_at TIMESTAMP DEFAULT NOW(),
    ended_at TIMESTAMP
);

CREATE TABLE IF NOT EXISTS recordings (
    id SERIAL PRIMARY KEY,
    meeting_id INT REFERENCES meetings(id) ON DELETE CASCADE,
    file_path TEXT,
    storage_driver VARCHAR(10),
    size_bytes BIGINT,
    duration_sec INT,
    status VARCHAR(20) DEFAULT 'recording',
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_recordings_meeting_created
    ON recordings(meeting_id, created_at DESC);

-- Host approval queue for the in-app waiting room.
CREATE TABLE IF NOT EXISTS meeting_lobby_requests (
    id BIGSERIAL PRIMARY KEY,
    room_name VARCHAR(100) NOT NULL,
    user_id BIGINT NOT NULL,
    display_name VARCHAR(100),
    status VARCHAR(20) NOT NULL DEFAULT 'waiting',
    created_at TIMESTAMP DEFAULT NOW(),
    UNIQUE(room_name, user_id)
);
