-- Kept separate from agent chat and the general attachment table: member files
-- have no object URL, anonymous capability, or cross-resource adoption path.
CREATE TABLE member_chat_room (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('direct', 'group')),
    title text NOT NULL,
    direct_key text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((kind = 'direct') = (direct_key IS NOT NULL)),
    UNIQUE (workspace_id, direct_key),
    UNIQUE (workspace_id, id)
);
CREATE TABLE member_chat_participant (
    workspace_id uuid NOT NULL,
    room_id uuid NOT NULL,
    user_id uuid NOT NULL,
    joined_seq bigserial NOT NULL,
    PRIMARY KEY (room_id, user_id),
    FOREIGN KEY (workspace_id, room_id) REFERENCES member_chat_room(workspace_id, id) ON DELETE CASCADE,
    FOREIGN KEY (workspace_id, user_id) REFERENCES member(workspace_id, user_id) ON DELETE CASCADE
);
CREATE INDEX member_chat_inbox ON member_chat_participant(workspace_id, user_id, room_id);
CREATE TABLE member_chat_creation (
    workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
    member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
    submission_id uuid NOT NULL,
    fingerprint bytea NOT NULL,
    room_id uuid NOT NULL,
    PRIMARY KEY (workspace_id, member_id, submission_id)
);
CREATE TABLE member_chat_message (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id uuid NOT NULL REFERENCES member_chat_room(id) ON DELETE CASCADE,
    seq bigserial NOT NULL UNIQUE,
    sender_id uuid NOT NULL,
    submission_id uuid NOT NULL,
    fingerprint bytea NOT NULL,
    content text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (room_id, sender_id, submission_id),
    UNIQUE (room_id, id)
);
CREATE INDEX member_chat_history ON member_chat_message(room_id, seq DESC);
CREATE TABLE member_chat_file (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id uuid NOT NULL REFERENCES member_chat_room(id) ON DELETE CASCADE,
    uploader_id uuid NOT NULL,
    submission_id uuid NOT NULL,
    filename text NOT NULL,
    content_type text NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 0 AND 104857600),
    sha256 bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    message_id uuid,
    position smallint,
    UNIQUE (room_id, uploader_id, submission_id),
    FOREIGN KEY (room_id, message_id) REFERENCES member_chat_message(room_id, id) ON DELETE CASCADE,
    UNIQUE (message_id, position)
);
CREATE INDEX member_chat_file_message ON member_chat_file(room_id, message_id);
CREATE INDEX member_chat_file_drafts ON member_chat_file(created_at) WHERE message_id IS NULL;
CREATE TABLE member_chat_file_chunk (
    file_id uuid NOT NULL REFERENCES member_chat_file(id) ON DELETE CASCADE,
    position integer NOT NULL,
    data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 131072),
    PRIMARY KEY(file_id, position)
);

-- Workspace membership removals also cascade through participant. Only
-- discard unsent files: a delivered message retains its immutable attachments.
CREATE FUNCTION member_chat_drop_drafts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM member_chat_file
    WHERE room_id=OLD.room_id AND uploader_id=OLD.user_id AND message_id IS NULL;
    RETURN OLD;
END;
$$;
CREATE TRIGGER member_chat_remove_drafts AFTER DELETE ON member_chat_participant
FOR EACH ROW EXECUTE FUNCTION member_chat_drop_drafts();
