package handler

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

const memberChatMessages = `SELECT m.id::text,m.room_id::text,m.sender_id::text,m.submission_id::text,m.content,m.created_at,m.seq,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('id',f.id,'workspace_id',r.workspace_id,'room_id',f.room_id,
 'filename',f.filename,'content_type',f.content_type,'size_bytes',f.size_bytes,'uploader_id',f.uploader_id,
 'message_id',f.message_id) ORDER BY f.position),'[]'::jsonb) FROM member_chat_file f WHERE f.room_id=m.room_id AND f.message_id=m.id)
 FROM member_chat_message m JOIN member_chat_room r ON r.id=m.room_id WHERE m.room_id=$1`

func scanMemberChatMessage(row pgx.Row, ws string) (memberChatMessage, int64, error) {
	var o memberChatMessage
	var seq int64
	o.WorkspaceID = ws
	e := row.Scan(&o.ID, &o.RoomID, &o.SenderID, &o.Submission, &o.Content, &o.Created, &seq, &o.Files)
	return o, seq, e
}

func (h *Handler) getMemberChatReceipt(_ http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	id := chi.URLParam(r, "submission")
	if !validMemberChatID(id) {
		return 0, nil, invalidMemberChatRequest
	}
	o, _, e := scanMemberChatMessage(tx.QueryRow(r.Context(), memberChatMessages+" AND m.sender_id=$2 AND m.submission_id=$3", s.room, s.user, id), s.ws)
	if errors.Is(e, pgx.ErrNoRows) {
		return 0, nil, memberChatError{404, "submission not found"}
	}
	return 200, o, e
}

func (h *Handler) memberChatHistory(_ http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	q := r.URL.Query()
	limit := 50
	var e error
	if raw := q.Get("limit"); raw != "" {
		limit, e = strconv.Atoi(raw)
		if e != nil || limit < 1 || limit > 100 {
			return 0, nil, invalidMemberChatRequest
		}
	}
	var before int64
	if raw := q.Get("before"); raw != "" {
		before, e = strconv.ParseInt(raw, 10, 64)
		if e != nil || before < 1 {
			return 0, nil, invalidMemberChatRequest
		}
	}
	rows, e := tx.Query(r.Context(), memberChatMessages+" AND ($2::bigint=0 OR m.seq<$2) ORDER BY m.seq DESC LIMIT $3", s.room, before, limit+1)
	if e != nil {
		return 0, nil, e
	}
	defer rows.Close()
	out := []memberChatMessage{}
	var lowest int64
	var next *string
	for rows.Next() {
		o, seq, e := scanMemberChatMessage(rows, s.ws)
		if e != nil {
			return 0, nil, e
		}
		if len(out) == limit {
			v := strconv.FormatInt(lowest, 10)
			next = &v
			break
		}
		out = append(out, o)
		lowest = seq
	}
	if e := rows.Err(); e != nil {
		return 0, nil, e
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return 200, map[string]any{"messages": out, "next_cursor": next}, nil
}

func (h *Handler) sendMemberChatMessage(w http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	var in struct {
		Submission string   `json:"submission_id"`
		Content    string   `json:"content"`
		Files      []string `json:"attachment_ids"`
	}
	if e := decodeMemberChatRequest(w, r, &in); e != nil {
		return 0, nil, e
	}
	if in.Files == nil {
		in.Files = []string{}
	}
	if !validMemberChatID(in.Submission) || strings.ContainsRune(in.Content, 0) || utf8.RuneCountInString(in.Content) > 16000 || len(in.Files) > 16 ||
		(strings.TrimSpace(in.Content) == "" && len(in.Files) == 0) {
		return 0, nil, invalidMemberChatRequest
	}
	seen := map[string]bool{}
	for _, f := range in.Files {
		if !validMemberChatID(f) || seen[f] {
			return 0, nil, invalidMemberChatRequest
		}
		seen[f] = true
	}
	ctx := r.Context()
	fp := memberChatFingerprint(in)
	var id string
	var saved []byte
	e := tx.QueryRow(ctx, `SELECT id::text,fingerprint FROM member_chat_message WHERE room_id=$1 AND sender_id=$2 AND submission_id=$3`, s.room, s.user, in.Submission).Scan(&id, &saved)
	status := 200
	switch {
	case e == nil:
		if !bytes.Equal(fp, saved) {
			return 0, nil, memberChatConflict
		}
	case errors.Is(e, pgx.ErrNoRows):
		o, e := memberChatRoomByID(ctx, tx, s)
		if e != nil {
			return 0, nil, e
		}
		if o.Kind == "direct" && len(o.Members) != 2 {
			return 0, nil, memberChatConflict
		}
		status = 201
		e = tx.QueryRow(ctx, `INSERT INTO member_chat_message(room_id,sender_id,submission_id,fingerprint,content) VALUES($1,$2,$3,$4,$5) RETURNING id::text`, s.room, s.user, in.Submission, fp, in.Content).Scan(&id)
		if e != nil {
			return 0, nil, e
		}
		for i, f := range in.Files {
			tag, e := tx.Exec(ctx, `UPDATE member_chat_file SET message_id=$1,position=$2 WHERE id=$3 AND room_id=$4 AND uploader_id=$5 AND message_id IS NULL`, id, i, f, s.room, s.user)
			if e != nil {
				return 0, nil, e
			}
			if tag.RowsAffected() != 1 {
				return 0, nil, memberChatConflict
			}
		}
		if e = touchMemberChatRoom(ctx, tx, s.room); e != nil {
			return 0, nil, e
		}
	default:
		return 0, nil, e
	}
	o, _, e := scanMemberChatMessage(tx.QueryRow(ctx, memberChatMessages+" AND m.id=$2", s.room, id), s.ws)
	return status, o, e
}

func readMemberChatFile(ctx context.Context, tx pgx.Tx, s memberChatScope, id string) (memberChatFile, error) {
	var f memberChatFile
	f.WorkspaceID = s.ws
	if !validMemberChatID(id) {
		return f, memberChatAbsent
	}
	e := tx.QueryRow(ctx, `SELECT f.id::text,f.room_id::text,f.uploader_id::text,f.filename,f.content_type,f.size_bytes,f.message_id::text
	FROM member_chat_file f JOIN member_chat_participant p ON p.room_id=f.room_id AND p.user_id=$3
	JOIN member m ON (m.workspace_id,m.user_id)=(p.workspace_id,p.user_id)
	WHERE f.id=$1 AND f.room_id=$2 AND p.workspace_id=$4 AND m.role IN `+memberChatRoles+`
	AND (f.message_id IS NOT NULL OR f.uploader_id=$3)`, id, s.room, s.user, s.ws).
		Scan(&f.ID, &f.RoomID, &f.UploaderID, &f.Filename, &f.ContentType, &f.Size, &f.MessageID)
	return f, e
}
