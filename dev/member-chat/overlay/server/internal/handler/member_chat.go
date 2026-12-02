package handler

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

type memberChatMember struct {
	ID   string `json:"user_id"`
	Name string `json:"name"`
}
type memberChatRoom struct {
	ID          string             `json:"id"`
	WorkspaceID string             `json:"workspace_id"`
	Kind        string             `json:"kind"`
	Title       string             `json:"title"`
	Owner       *string            `json:"owner_id"`
	Members     []memberChatMember `json:"members"`
	Updated     time.Time          `json:"updated_at"`
}
type memberChatFile struct {
	ID          string  `json:"id"`
	WorkspaceID string  `json:"workspace_id"`
	RoomID      string  `json:"room_id"`
	UploaderID  string  `json:"uploader_id"`
	Filename    string  `json:"filename"`
	ContentType string  `json:"content_type"`
	Size        int64   `json:"size_bytes"`
	MessageID   *string `json:"message_id"`
}
type memberChatMessage struct {
	ID          string           `json:"id"`
	WorkspaceID string           `json:"workspace_id"`
	RoomID      string           `json:"room_id"`
	SenderID    string           `json:"sender_id"`
	Submission  string           `json:"submission_id"`
	Content     string           `json:"content"`
	Created     time.Time        `json:"created_at"`
	Files       []memberChatFile `json:"attachments"`
}
type memberChatScope struct{ ws, user, member, room string }
type memberChatError struct {
	code    int
	message string
}

func (e memberChatError) Error() string { return e.message }

var memberChatAbsent = memberChatError{404, "room or resource not found"}
var invalidMemberChatRequest = memberChatError{400, "invalid member chat request"}
var memberChatConflict = memberChatError{409, "member chat state changed"}

type memberChatAction func(http.ResponseWriter, *http.Request, pgx.Tx, memberChatScope) (int, any, error)

// Register inside the authenticated workspace middleware. Human session and
// current workspace membership are both checked again at the transaction.
func (h *Handler) MemberChatRoutes(r chi.Router) {
	r.Use(RequireHumanActor)
	r.Get("/members", h.memberChatEndpoint(false, false, h.memberChatDirectory))
	r.Get("/rooms", h.memberChatEndpoint(false, false, h.listMemberChatRooms))
	r.Post("/rooms", h.memberChatEndpoint(false, false, h.createMemberChatRoom))
	r.Route("/rooms/{room}", func(r chi.Router) {
		r.Get("/", h.memberChatEndpoint(true, false, h.getMemberChatRoom))
		r.Post("/members", h.memberChatEndpoint(true, true, h.addMemberChatMember))
		r.Delete("/members/{user}", h.memberChatEndpoint(true, true, h.removeMemberChatMember))
		r.Post("/leave", h.memberChatEndpoint(true, true, h.leaveMemberChatRoom))
		r.Get("/messages", h.memberChatEndpoint(true, false, h.memberChatHistory))
		r.Post("/messages", h.memberChatEndpoint(true, true, h.sendMemberChatMessage))
		r.Get("/submissions/{submission}", h.memberChatEndpoint(true, false, h.getMemberChatReceipt))
		r.Post("/files", h.uploadMemberChatFile)
		r.Get("/files/{file}", h.memberChatEndpoint(true, false, h.getMemberChatFile))
		r.Get("/files/{file}/download", h.memberChatEndpoint(true, false, h.downloadMemberChatFile))
	})
}

func validMemberChatID(s string) bool {
	id, e := uuid.Parse(s)
	return e == nil && id != uuid.Nil && id.String() == s
}

func decodeMemberChatRequest(w http.ResponseWriter, r *http.Request, v any) error {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || d.Decode(&struct{}{}) != io.EOF {
		return invalidMemberChatRequest
	}
	return nil
}

func writeMemberChatError(w http.ResponseWriter, err error) {
	var e memberChatError
	if errors.As(err, &e) {
		writeError(w, e.code, e.message)
		return
	}
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, memberChatAbsent.message)
		return
	}
	slog.Error("member chat transaction failed", "error", err)
	writeError(w, 500, "member chat unavailable")
}

const memberChatRoles = "('owner','admin','member')"

func authorizeMemberChat(ctx context.Context, tx pgx.Tx, s *memberChatScope, room, exclusive bool) error {
	if !validMemberChatID(s.ws) || !validMemberChatID(s.user) {
		return memberChatAbsent
	}
	err := tx.QueryRow(ctx, `SELECT id::text FROM member WHERE workspace_id=$1 AND user_id=$2 AND role IN `+memberChatRoles+` FOR SHARE`, s.ws, s.user).Scan(&s.member)
	if err != nil {
		return err
	}
	if !room {
		return nil
	}
	if !validMemberChatID(s.room) {
		return memberChatAbsent
	}
	lock := " FOR SHARE OF r"
	if exclusive {
		lock = " FOR UPDATE OF r"
	}
	var exists bool
	// Serialize mutations on a room before re-reading the participant row.
	err = tx.QueryRow(ctx, `SELECT true FROM member_chat_room r WHERE r.id=$1 AND r.workspace_id=$2 AND EXISTS
	(SELECT 1 FROM member_chat_participant p WHERE p.room_id=r.id AND p.user_id=$3)`+lock, s.room, s.ws, s.user).Scan(&exists)
	if err != nil {
		return err
	}
	return tx.QueryRow(ctx, `SELECT true FROM member_chat_participant WHERE room_id=$1 AND user_id=$2 FOR SHARE`, s.room, s.user).Scan(&exists)
}

func (h *Handler) memberChatEndpoint(room, exclusive bool, action memberChatAction) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		tx, e := h.TxStarter.Begin(r.Context())
		if e != nil {
			writeMemberChatError(w, e)
			return
		}
		defer tx.Rollback(context.Background())
		s := memberChatScope{ws: ctxWorkspaceID(r.Context()), user: requestUserID(r), room: chi.URLParam(r, "room")}
		if e = authorizeMemberChat(r.Context(), tx, &s, room, exclusive); e != nil {
			writeMemberChatError(w, e)
			return
		}
		status, out, e := action(w, r, tx, s)
		if e != nil {
			writeMemberChatError(w, e)
			return
		}
		if e = tx.Commit(r.Context()); e != nil {
			if status != 0 {
				writeMemberChatError(w, e)
			}
			return
		}
		if status == 0 {
			return
		} // Streaming response already sent.
		if status == 204 {
			w.WriteHeader(status)
			return
		}
		writeJSON(w, status, out)
	}
}

func (h *Handler) memberChatDirectory(_ http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	rows, e := tx.Query(r.Context(), `SELECT m.user_id::text,u.name FROM member m JOIN "user" u ON u.id=m.user_id WHERE m.workspace_id=$1 AND m.role IN `+memberChatRoles+` ORDER BY lower(u.name),u.id`, s.ws)
	if e != nil {
		return 0, nil, e
	}
	defer rows.Close()
	out := []memberChatMember{}
	for rows.Next() {
		var m memberChatMember
		if e := rows.Scan(&m.ID, &m.Name); e != nil {
			return 0, nil, e
		}
		out = append(out, m)
	}
	return 200, map[string]any{"members": out}, rows.Err()
}

const memberChatRoomSelect = `SELECT r.id::text,r.workspace_id::text,r.kind,r.title,r.updated_at,
 (SELECT coalesce(jsonb_agg(jsonb_build_object('user_id',p.user_id,'name',u.name) ORDER BY p.joined_seq),'[]'::jsonb)
 FROM member_chat_participant p JOIN member m ON (m.workspace_id,m.user_id)=(p.workspace_id,p.user_id)
 JOIN "user" u ON u.id=p.user_id WHERE p.room_id=r.id AND m.role IN ` + memberChatRoles + `)
 FROM member_chat_room r JOIN member_chat_participant mine ON mine.room_id=r.id AND mine.user_id=$2
 WHERE r.workspace_id=$1`

func scanMemberChatRoom(row pgx.Row) (memberChatRoom, error) {
	var o memberChatRoom
	e := row.Scan(&o.ID, &o.WorkspaceID, &o.Kind, &o.Title, &o.Updated, &o.Members)
	if e == nil && len(o.Members) > 0 && o.Kind == "group" {
		o.Owner = &o.Members[0].ID
	}
	return o, e
}

func memberChatRoomByID(ctx context.Context, tx pgx.Tx, s memberChatScope) (memberChatRoom, error) {
	return scanMemberChatRoom(tx.QueryRow(ctx, memberChatRoomSelect+" AND r.id=$3", s.ws, s.user, s.room))
}

func (h *Handler) getMemberChatRoom(_ http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	o, e := memberChatRoomByID(r.Context(), tx, s)
	return 200, o, e
}

func (h *Handler) listMemberChatRooms(_ http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	rows, e := tx.Query(r.Context(), memberChatRoomSelect+" ORDER BY r.updated_at DESC,r.id", s.ws, s.user)
	if e != nil {
		return 0, nil, e
	}
	defer rows.Close()
	out := []memberChatRoom{}
	for rows.Next() {
		o, e := scanMemberChatRoom(rows)
		if e != nil {
			return 0, nil, e
		}
		out = append(out, o)
	}
	return 200, map[string]any{"rooms": out}, rows.Err()
}

// Both callers pass concrete request structs containing only strings and slices.
func memberChatFingerprint(v any) []byte {
	serialized, _ := json.Marshal(v)
	digest := sha256.Sum256(serialized)
	return digest[:]
}

func memberChatWorkspaceMember(ctx context.Context, tx pgx.Tx, ws, user string) (string, error) {
	if !validMemberChatID(user) {
		return "", invalidMemberChatRequest
	}
	var m string
	e := tx.QueryRow(ctx, `SELECT id::text FROM member WHERE workspace_id=$1 AND user_id=$2 AND role IN `+memberChatRoles+` FOR SHARE`, ws, user).Scan(&m)
	return m, e
}

func (h *Handler) createMemberChatRoom(w http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	var in struct {
		Kind       string   `json:"kind"`
		Title      string   `json:"title"`
		Users      []string `json:"member_ids"`
		Submission string   `json:"submission_id"`
	}
	if e := decodeMemberChatRequest(w, r, &in); e != nil {
		return 0, nil, e
	}
	in.Title = strings.TrimSpace(in.Title)
	sort.Strings(in.Users)
	if !validMemberChatID(in.Submission) || len(in.Users) < 1 || len(in.Users) > 63 || strings.ContainsRune(in.Title, 0) ||
		(in.Kind != "direct" && in.Kind != "group") || (in.Kind == "direct" && (len(in.Users) != 1 || in.Title != "")) ||
		(in.Kind == "group" && (in.Title == "" || utf8.RuneCountInString(in.Title) > 100)) {
		return 0, nil, invalidMemberChatRequest
	}
	ctx := r.Context()
	fingerprint := memberChatFingerprint(in)
	var saved []byte
	if _, e := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, s.member+"/"+in.Submission); e != nil {
		return 0, nil, e
	}
	e := tx.QueryRow(ctx, `SELECT room_id::text,fingerprint FROM member_chat_creation WHERE workspace_id=$1 AND member_id=$2 AND submission_id=$3`, s.ws, s.member, in.Submission).Scan(&s.room, &saved)
	if e == nil {
		if !bytes.Equal(saved, fingerprint) {
			return 0, nil, memberChatConflict
		}
		o, e := memberChatRoomByID(ctx, tx, s)
		return 200, o, e
	}
	if !errors.Is(e, pgx.ErrNoRows) {
		return 0, nil, e
	}
	seen := map[string]bool{s.user: true}
	var pair *string
	for _, user := range in.Users {
		if seen[user] {
			return 0, nil, invalidMemberChatRequest
		}
		seen[user] = true
		id, e := memberChatWorkspaceMember(ctx, tx, s.ws, user)
		if e != nil {
			return 0, nil, e
		}
		if in.Kind == "direct" {
			ids := []string{s.member, id}
			sort.Strings(ids)
			key := strings.Join(ids, ":")
			pair = &key
		}
	}
	e = tx.QueryRow(ctx, `INSERT INTO member_chat_room(workspace_id,kind,title,direct_key) VALUES($1,$2,$3,$4)
	 ON CONFLICT(workspace_id,direct_key) DO NOTHING RETURNING id::text`, s.ws, in.Kind, in.Title, pair).Scan(&s.room)
	status := 201
	if errors.Is(e, pgx.ErrNoRows) && pair != nil {
		status = 200
		e = tx.QueryRow(ctx, `SELECT id::text FROM member_chat_room WHERE workspace_id=$1 AND direct_key=$2`, s.ws, pair).Scan(&s.room)
	}
	if e != nil {
		return 0, nil, e
	}
	if status == 201 {
		for _, user := range append([]string{s.user}, in.Users...) {
			if _, e = tx.Exec(ctx, `INSERT INTO member_chat_participant(workspace_id,room_id,user_id) VALUES($1,$2,$3)`, s.ws, s.room, user); e != nil {
				return 0, nil, e
			}
		}
	}
	_, e = tx.Exec(ctx, `INSERT INTO member_chat_creation(workspace_id,member_id,submission_id,fingerprint,room_id) VALUES($1,$2,$3,$4,$5)`, s.ws, s.member, in.Submission, fingerprint, s.room)
	if e != nil {
		return 0, nil, e
	}
	o, e := memberChatRoomByID(ctx, tx, s)
	return status, o, e
}

func requireMemberChatOwner(ctx context.Context, tx pgx.Tx, s memberChatScope) (memberChatRoom, error) {
	o, e := memberChatRoomByID(ctx, tx, s)
	if e != nil {
		return o, e
	}
	if o.Kind != "group" {
		return o, memberChatConflict
	}
	if o.Owner == nil || *o.Owner != s.user {
		return o, memberChatError{403, "room owner required"}
	}
	return o, nil
}

func touchMemberChatRoom(ctx context.Context, tx pgx.Tx, room string) error {
	_, e := tx.Exec(ctx, `UPDATE member_chat_room SET updated_at=clock_timestamp() WHERE id=$1`, room)
	return e
}

func (h *Handler) addMemberChatMember(w http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	o, e := requireMemberChatOwner(r.Context(), tx, s)
	if e != nil {
		return 0, nil, e
	}
	var in struct {
		User string `json:"user_id"`
	}
	if e := decodeMemberChatRequest(w, r, &in); e != nil {
		return 0, nil, e
	}
	if _, e := memberChatWorkspaceMember(r.Context(), tx, s.ws, in.User); e != nil {
		return 0, nil, e
	}
	for _, m := range o.Members {
		if m.ID == in.User {
			return 200, o, nil
		}
	}
	var seats int
	if e := tx.QueryRow(r.Context(), "SELECT count(*) FROM member_chat_participant WHERE room_id=$1", s.room).Scan(&seats); e != nil {
		return 0, nil, e
	}
	if seats >= 64 {
		return 0, nil, memberChatConflict
	}
	_, e = tx.Exec(r.Context(), `INSERT INTO member_chat_participant(workspace_id,room_id,user_id) VALUES($1,$2,$3)`, s.ws, s.room, in.User)
	if e != nil {
		return 0, nil, e
	}
	if e = touchMemberChatRoom(r.Context(), tx, s.room); e != nil {
		return 0, nil, e
	}
	return h.getMemberChatRoom(w, r, tx, s)
}

func removeMemberChatParticipant(ctx context.Context, tx pgx.Tx, s memberChatScope, user string) error {
	_, e := tx.Exec(ctx, `DELETE FROM member_chat_participant WHERE room_id=$1 AND user_id=$2`, s.room, user)
	return e
}

func (h *Handler) removeMemberChatMember(w http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	if _, e := requireMemberChatOwner(r.Context(), tx, s); e != nil {
		return 0, nil, e
	}
	user := chi.URLParam(r, "user")
	if !validMemberChatID(user) || user == s.user {
		return 0, nil, invalidMemberChatRequest
	}
	if e := removeMemberChatParticipant(r.Context(), tx, s, user); e != nil {
		return 0, nil, e
	}
	if e := touchMemberChatRoom(r.Context(), tx, s.room); e != nil {
		return 0, nil, e
	}
	return h.getMemberChatRoom(w, r, tx, s)
}

func (h *Handler) leaveMemberChatRoom(_ http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	o, e := memberChatRoomByID(r.Context(), tx, s)
	if e != nil {
		return 0, nil, e
	}
	if o.Kind != "group" {
		return 0, nil, memberChatConflict
	}
	if e = removeMemberChatParticipant(r.Context(), tx, s, s.user); e != nil {
		return 0, nil, e
	}
	if len(o.Members) == 1 {
		_, e = tx.Exec(r.Context(), `DELETE FROM member_chat_room WHERE id=$1`, s.room)
	} else {
		e = touchMemberChatRoom(r.Context(), tx, s.room)
	}
	return 204, nil, e
}
