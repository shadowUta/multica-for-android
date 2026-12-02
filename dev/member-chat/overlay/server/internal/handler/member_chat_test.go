package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/middleware"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestMemberChatAccessPolicy(t *testing.T) {
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Member chat fixture", "member-"+uuid.NewString())
	user := func(name, role string) string {
		u := dbfx.User(t, name, uuid.NewString()+"@example.test")
		dbfx.Member(t, ws, u, role)
		return u
	}
	owner := user("Owner", "member")
	peer := user("Peer", "member")
	admin := user("Admin", "admin")
	outsider := user("Workspace member", "member")
	room := uuid.NewString()
	dbfx.Exec(t, "INSERT INTO member_chat_room(id,workspace_id,kind,title) VALUES($1,$2,'group','Fixture')", room, ws)
	for _, u := range []string{owner, peer} {
		dbfx.Exec(t, "INSERT INTO member_chat_participant(workspace_id,room_id,user_id) VALUES($1,$2,$3)", ws, room, u)
	}
	file := uuid.NewString()
	dbfx.Exec(t, "INSERT INTO member_chat_file(id,room_id,uploader_id,submission_id,filename,content_type,size_bytes,sha256) VALUES($1,$2,$3,$4,'fixture','text/plain',0,'')", file, room, owner, uuid.NewString())
	policy := func(name, u, space string, roomAllowed, fileAllowed, manageAllowed bool) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			tx, e := testPool.Begin(ctx)
			if e != nil {
				t.Fatal(e)
			}
			defer tx.Rollback(ctx)
			s := memberChatScope{user: u, ws: space, room: room}
			e = authorizeMemberChat(ctx, tx, &s, true, false)
			if (e == nil) != roomAllowed {
				t.Fatalf("room access %v", e)
			}
			if !roomAllowed {
				req := withURLParam(newRequest(http.MethodGet, "/", nil), "room", room)
				chi.RouteContext(req.Context()).URLParams.Add("file", file)
				req.Header.Set("X-User-ID", u)
				req = req.WithContext(middleware.SetMemberContext(req.Context(), space, db.Member{}))
				for _, action := range []memberChatAction{testHandler.memberChatHistory, testHandler.getMemberChatFile, testHandler.downloadMemberChatFile, testHandler.sendMemberChatMessage} {
					rec := httptest.NewRecorder()
					testHandler.memberChatEndpoint(true, false, action)(rec, req)
					if rec.Code != 404 {
						t.Fatalf("member-only action was not denied (%d)", rec.Code)
					}
				}
				rec := httptest.NewRecorder()
				testHandler.memberChatEndpoint(false, false, testHandler.listMemberChatRooms)(rec, req)
				if rec.Code != 404 && (rec.Code != 200 || bytes.Contains(rec.Body.Bytes(), []byte(room))) {
					t.Fatal("directory showed unavailable room")
				}
			}
			_, e = readMemberChatFile(ctx, tx, s, file)
			if (e == nil) != fileAllowed {
				t.Fatalf("file access %v", e)
			}
			if roomAllowed {
				_, e = requireMemberChatOwner(ctx, tx, s)
				if (e == nil) != manageAllowed {
					t.Fatalf("room management %v", e)
				}
			}
		})
	}
	policy("owner reads draft", owner, ws, true, true, true)
	policy("normal peer cannot read another draft", peer, ws, true, false, false)
	policy("workspace member outside room", outsider, ws, false, false, false)
	policy("workspace admin without room membership", admin, ws, false, false, false)
	policy("other workspace", owner, testWorkspaceID, false, false, false)
	// A failed send is one atomic transaction, including its earlier file binds.
	payload := map[string]any{"submission_id": uuid.NewString(), "content": "Fixture", "attachment_ids": []string{file, uuid.NewString()}}
	req := withURLParam(newRequest(http.MethodPost, "/", payload), "room", room)
	req.Header.Set("X-User-ID", owner)
	req = req.WithContext(middleware.SetMemberContext(req.Context(), ws, db.Member{}))
	rec := httptest.NewRecorder()
	testHandler.memberChatEndpoint(true, true, testHandler.sendMemberChatMessage)(rec, req)
	if rec.Code != 409 {
		t.Fatalf("expected binding rejection, got %d", rec.Code)
	}
	var count int
	dbfx.QueryRow(t, "SELECT count(*) FROM member_chat_message WHERE room_id=$1", room).Scan(&count)
	if count != 0 {
		t.Fatal("partial message committed")
	}
	var attached bool
	dbfx.QueryRow(t, "SELECT message_id IS NOT NULL FROM member_chat_file WHERE id=$1", file).Scan(&attached)
	if attached {
		t.Fatal("file partially bound")
	}
	// Deliver the legitimate file in a separate, successful transaction.
	payload["submission_id"] = uuid.NewString()
	payload["attachment_ids"] = []string{file}
	req = withURLParam(newRequest(http.MethodPost, "/", payload), "room", room)
	req.Header.Set("X-User-ID", owner)
	req = req.WithContext(middleware.SetMemberContext(req.Context(), ws, db.Member{}))
	rec = httptest.NewRecorder()
	testHandler.memberChatEndpoint(true, true, testHandler.sendMemberChatMessage)(rec, req)
	if rec.Code != 201 {
		t.Fatalf("legitimate send failed: %d %s", rec.Code, rec.Body.String())
	}
	policy("active peer reads bound file", peer, ws, true, true, false)
	dbfx.Exec(t, "UPDATE member SET role='guest' WHERE workspace_id=$1 AND user_id=$2", ws, peer)
	policy("downgraded guest", peer, ws, false, false, false)
	dbfx.Exec(t, "UPDATE member SET role='member' WHERE workspace_id=$1 AND user_id=$2", ws, peer)
	dbfx.Exec(t, "DELETE FROM member_chat_participant WHERE room_id=$1 AND user_id=$2", room, peer)
	policy("removed group participant", peer, ws, false, false, false)
	otherDraft := uuid.NewString()
	dbfx.Exec(t, "INSERT INTO member_chat_file(id,room_id,uploader_id,submission_id,filename,content_type,size_bytes,sha256) VALUES($1,$2,$3,$4,'draft','text/plain',0,'')", otherDraft, room, owner, uuid.NewString())
	dbfx.Exec(t, "DELETE FROM member WHERE workspace_id=$1 AND user_id=$2", ws, owner)
	policy("removed workspace member", owner, ws, false, false, false)
	dbfx.QueryRow(t, "SELECT count(*) FROM member_chat_file WHERE id=$1", otherDraft).Scan(&count)
	if count != 0 {
		t.Fatal("unsent file survived workspace removal")
	}
	if e := testPool.QueryRow(ctx, "SELECT count(*) FROM member_chat_file WHERE id=$1", file).Scan(&count); e != nil || count != 1 {
		t.Fatal("sent file lost after sender left")
	}
}

func TestMemberChatUploadCleanup(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("MULTICA_MEMBER_CHAT_STAGING_DIR", dir)
	t.Setenv("TMPDIR", dir)
	t.Setenv("TEMP", dir)
	t.Setenv("TMP", dir)
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, e := writer.CreateFormFile("file", "sample.txt")
	if e != nil {
		t.Fatal(e)
	}
	part.Write([]byte("fixture"))
	writer.WriteField("unexpected", "value")
	writer.Close()
	req := httptest.NewRequest("POST", "/", &body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	_, e = stageMemberChatFile(httptest.NewRecorder(), req)
	if !errors.Is(e, invalidMemberChatRequest) {
		t.Fatalf("unexpected result: %v", e)
	}
	files, e := os.ReadDir(dir)
	if e != nil || len(files) != 0 {
		t.Fatal("staged file remains after rejected upload")
	}
}

func TestMemberChatStorageLifecycle(t *testing.T) {
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Quota fixture", "member-quota-"+uuid.NewString())
	owner := dbfx.User(t, "Quota", uuid.NewString()+"@example.test")
	dbfx.Member(t, ws, owner, "member")
	room := uuid.NewString()
	dbfx.Exec(t, "INSERT INTO member_chat_room(id,workspace_id,kind,title) VALUES($1,$2,'group','Fixture')", room, ws)
	dbfx.Exec(t, "INSERT INTO member_chat_participant(workspace_id,room_id,user_id) VALUES($1,$2,$3)", ws, room, owner)
	msg := uuid.NewString()
	dbfx.Exec(t, "INSERT INTO member_chat_message(id,room_id,sender_id,submission_id,fingerprint,content) VALUES($1,$2,$3,$4,'','Saved')", msg, room, owner, uuid.NewString())
	insert := func(msgID any, age string) string {
		id := uuid.NewString()
		dbfx.Exec(t, "INSERT INTO member_chat_file(id,room_id,uploader_id,submission_id,filename,content_type,size_bytes,sha256,message_id,created_at) VALUES($1,$2,$3,$4,'sample','text/plain',1,'',$5,now()-$6::interval)", id, room, owner, uuid.NewString(), msgID, age)
		dbfx.Exec(t, "INSERT INTO member_chat_file_chunk(file_id,position,data) VALUES($1,0,'x')", id)
		return id
	}
	oldDraft := insert(nil, "8 days")
	newDraft := insert(nil, "1 hour")
	sent := insert(msg, "8 days")
	t.Setenv("MULTICA_MEMBER_CHAT_STORAGE_BYTES", "5")
	tx, e := testPool.Begin(ctx)
	if e != nil {
		t.Fatal(e)
	}
	s := memberChatScope{ws: ws, user: owner, room: room}
	if e := admitMemberChatUpload(ctx, tx, s, 2); e != nil {
		t.Fatal("exactly at quota", e)
	}
	if e := admitMemberChatUpload(ctx, tx, s, 3); e == nil {
		t.Fatal("exceeded quota")
	}
	tx.Rollback(ctx)
	if _, e := testHandler.sweepMemberChatDrafts(ctx); e != nil {
		t.Fatal(e)
	}
	for _, tc := range []struct {
		id    string
		count int
	}{{oldDraft, 0}, {newDraft, 1}, {sent, 1}} {
		var n int
		dbfx.QueryRow(t, "SELECT count(*) FROM member_chat_file_chunk WHERE file_id=$1", tc.id).Scan(&n)
		if n != tc.count {
			t.Fatal("unexpected cleanup result")
		}
	}
	dir := t.TempDir()
	t.Setenv("MULTICA_MEMBER_CHAT_STAGING_DIR", dir)
	for _, name := range []string{"upload-old", "upload-recent", "unrelated"} {
		if e := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0600); e != nil {
			t.Fatal(e)
		}
	}
	old := time.Now().Add(-48 * time.Hour)
	for _, name := range []string{"upload-old", "unrelated"} {
		if e := os.Chtimes(filepath.Join(dir, name), old, old); e != nil {
			t.Fatal(e)
		}
	}
	if e := sweepMemberChatStaging(time.Now()); e != nil {
		t.Fatal(e)
	}
	for _, name := range []string{"upload-recent", "unrelated"} {
		if _, e := os.Stat(filepath.Join(dir, name)); e != nil {
			t.Fatal("removed current/unrelated file")
		}
	}
	if _, e := os.Stat(filepath.Join(dir, "upload-old")); !os.IsNotExist(e) {
		t.Fatal("old generated staging file survived")
	}
}

func TestMemberChatRejoinedDirectConversation(t *testing.T) {
	ws := dbfx.Workspace(t, "Rejoin fixture", "rejoin-"+uuid.NewString())
	alice := dbfx.User(t, "Alice", uuid.NewString()+"@example.test")
	bob := dbfx.User(t, "Bob", uuid.NewString()+"@example.test")
	dbfx.Member(t, ws, alice, "member")
	dbfx.Member(t, ws, bob, "member")
	request := func(user, room, method string, payload any, roomGuard, exclusive bool, action memberChatAction, want int) []byte {
		t.Helper()
		req := withURLParam(newRequest(method, "/", payload), "room", room)
		req.Header.Set("X-User-ID", user)
		req = req.WithContext(middleware.SetMemberContext(req.Context(), ws, db.Member{}))
		w := httptest.NewRecorder()
		testHandler.memberChatEndpoint(roomGuard, exclusive, action)(w, req)
		if w.Code != want {
			t.Fatalf("want %d, got %d: %s", want, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	create := func(user, peer string) memberChatRoom {
		t.Helper()
		body := request(user, "", "POST", map[string]any{"kind": "direct", "member_ids": []string{peer}, "submission_id": uuid.NewString()}, false, false, testHandler.createMemberChatRoom, 201)
		var room memberChatRoom
		if e := json.Unmarshal(body, &room); e != nil {
			t.Fatal(e)
		}
		return room
	}
	msg := func(text string) map[string]any {
		return map[string]any{"content": text, "submission_id": uuid.NewString()}
	}
	original := create(alice, bob)
	request(alice, original.ID, "POST", msg("Original history"), true, true, testHandler.sendMemberChatMessage, 201)
	dbfx.Exec(t, "DELETE FROM member WHERE workspace_id=$1 AND user_id=$2", ws, bob)
	dbfx.Member(t, ws, bob, "member")
	fresh := create(bob, alice)
	if fresh.ID == original.ID {
		t.Fatal("new workspace membership reused original room")
	}
	request(bob, original.ID, "GET", nil, true, false, testHandler.memberChatHistory, 404)
	old := request(alice, original.ID, "GET", nil, true, false, testHandler.memberChatHistory, 200)
	if !bytes.Contains(old, []byte("Original history")) {
		t.Fatal("surviving member lost old history")
	}
	request(alice, original.ID, "POST", msg("Archived"), true, true, testHandler.sendMemberChatMessage, 409)
	initial := request(bob, fresh.ID, "GET", nil, true, false, testHandler.memberChatHistory, 200)
	if bytes.Contains(initial, []byte("Original history")) {
		t.Fatal("new room inherited archived history")
	}
	request(bob, fresh.ID, "POST", msg("Fresh message"), true, true, testHandler.sendMemberChatMessage, 201)
	history := request(alice, fresh.ID, "GET", nil, true, false, testHandler.memberChatHistory, 200)
	if !bytes.Contains(history, []byte("Fresh message")) {
		t.Fatal("new room did not accept messages")
	}
}
