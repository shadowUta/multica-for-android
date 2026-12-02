package handler

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

const memberChatFileLimit int64 = 100 << 20
const memberChatChunkSize = 128 << 10

// Bound temporary disk use before a staged upload reaches PostgreSQL.
var memberChatUploadSlots = make(chan struct{}, 4)

type stagedMemberChatFile struct {
	file       *os.File
	name, mime string
	size       int64
	digest     []byte
}

func (s stagedMemberChatFile) close() {
	s.file.Close()
	os.Remove(s.file.Name())
}

func stageMemberChatFile(w http.ResponseWriter, r *http.Request) (stagedMemberChatFile, error) {
	var out stagedMemberChatFile
	r.Body = http.MaxBytesReader(w, r.Body, memberChatFileLimit+(64<<10))
	reader, e := r.MultipartReader()
	if e != nil {
		return out, invalidMemberChatRequest
	}
	p, e := reader.NextPart()
	if e != nil {
		return out, invalidMemberChatRequest
	}
	name := p.FileName()
	if p.FormName() != "file" || name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\") || !utf8.ValidString(name) || len(name) > 255 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return out, invalidMemberChatRequest
	}
	contentType, _, e := mime.ParseMediaType(p.Header.Get("Content-Type"))
	if e != nil {
		contentType = "application/octet-stream"
	}
	if len(contentType) > 127 {
		contentType = "application/octet-stream"
	}
	dir, e := memberChatStageDir()
	if e != nil {
		return out, e
	}
	f, e := os.CreateTemp(dir, "upload-*")
	if e != nil {
		return out, e
	}
	out = stagedMemberChatFile{file: f, name: name, mime: contentType}
	complete := false
	defer func() {
		if !complete {
			out.close()
		}
	}()
	hasher := sha256.New()
	n, e := io.Copy(io.MultiWriter(f, hasher), io.LimitReader(p, memberChatFileLimit+1))
	if n > memberChatFileLimit {
		return out, memberChatError{413, "file exceeds 100 MiB"}
	}
	if e != nil {
		return out, invalidMemberChatRequest
	}
	if _, e = reader.NextPart(); e != io.EOF {
		return out, invalidMemberChatRequest
	}
	out.size = n
	out.digest = hasher.Sum(nil)
	if _, e = f.Seek(0, 0); e != nil {
		return out, e
	}
	complete = true
	return out, nil
}

func (h *Handler) uploadMemberChatFile(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	key := r.Header.Get("Idempotency-Key")
	if !validMemberChatID(key) {
		writeMemberChatError(w, invalidMemberChatRequest)
		return
	}
	// Authenticate before accepting bytes. Never hold DB locks while the
	// remote client sends its multipart body. Recheck access at commit time.
	s := memberChatScope{ws: ctxWorkspaceID(r.Context()), user: requestUserID(r), room: chi.URLParam(r, "room")}
	tx, e := h.TxStarter.Begin(r.Context())
	if e != nil {
		writeMemberChatError(w, e)
		return
	}
	e = authorizeMemberChat(r.Context(), tx, &s, true, false)
	_ = tx.Rollback(context.Background())
	if e != nil {
		writeMemberChatError(w, e)
		return
	}
	select {
	case memberChatUploadSlots <- struct{}{}:
		defer func() { <-memberChatUploadSlots }()
	default:
		writeMemberChatError(w, memberChatError{429, "other uploads are in progress"})
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(2 * time.Minute))
	defer http.NewResponseController(w).SetReadDeadline(time.Time{})
	staged, e := stageMemberChatFile(w, r)
	if e != nil {
		writeMemberChatError(w, e)
		return
	}
	defer staged.close()
	h.memberChatEndpoint(true, true, func(_ http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
		ctx := r.Context()
		var id string
		var digest []byte
		var name, ct string
		e := tx.QueryRow(ctx, `SELECT id::text,sha256,filename,content_type FROM member_chat_file WHERE room_id=$1 AND uploader_id=$2 AND submission_id=$3`, s.room, s.user, key).Scan(&id, &digest, &name, &ct)
		status := 200
		if errors.Is(e, pgx.ErrNoRows) {
			status = 201
			if e := admitMemberChatUpload(ctx, tx, s, staged.size); e != nil {
				return 0, nil, e
			}
			e = tx.QueryRow(ctx, `INSERT INTO member_chat_file(room_id,uploader_id,submission_id,filename,content_type,size_bytes,sha256) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id::text`, s.room, s.user, key, staged.name, staged.mime, staged.size, staged.digest).Scan(&id)
			if e != nil {
				return 0, nil, e
			}
			buffer := make([]byte, memberChatChunkSize)
			for i := 0; ; i++ {
				n, readErr := staged.file.Read(buffer)
				if n > 0 {
					if _, e = tx.Exec(ctx, `INSERT INTO member_chat_file_chunk(file_id,position,data) VALUES($1,$2,$3)`, id, i, buffer[:n]); e != nil {
						return 0, nil, e
					}
				}
				if readErr == io.EOF {
					break
				}
				if readErr != nil {
					return 0, nil, readErr
				}
			}
		} else if e != nil {
			return 0, nil, e
		} else if !bytes.Equal(digest, staged.digest) || name != staged.name || ct != staged.mime {
			return 0, nil, memberChatConflict
		}
		f, e := readMemberChatFile(ctx, tx, s, id)
		return status, f, e
	})(w, r)
}

func (h *Handler) getMemberChatFile(_ http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	f, e := readMemberChatFile(r.Context(), tx, s, chi.URLParam(r, "file"))
	return 200, f, e
}

func (h *Handler) downloadMemberChatFile(w http.ResponseWriter, r *http.Request, tx pgx.Tx, s memberChatScope) (int, any, error) {
	f, e := readMemberChatFile(r.Context(), tx, s, chi.URLParam(r, "file"))
	if e != nil {
		return 0, nil, e
	}
	// Shared membership/room locks order this request against a removal. Bound
	// a stalled receiver's lock lifetime. Files never leave the database via URLs.
	ctrl := http.NewResponseController(w)
	_ = ctrl.SetWriteDeadline(time.Now().Add(2 * time.Minute))
	defer ctrl.SetWriteDeadline(time.Time{})
	rows, e := tx.Query(r.Context(), `SELECT data FROM member_chat_file_chunk WHERE file_id=$1 ORDER BY position`, f.ID)
	if e != nil {
		return 0, nil, e
	}
	defer rows.Close()
	w.Header().Set("Content-Type", f.ContentType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": f.Filename}))
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", strconv.FormatInt(f.Size, 10))
	w.WriteHeader(200)
	for rows.Next() {
		var b []byte
		if e = rows.Scan(&b); e != nil {
			panic(http.ErrAbortHandler)
		}
		if _, e = w.Write(b); e != nil {
			panic(http.ErrAbortHandler)
		}
	}
	if rows.Err() != nil {
		panic(http.ErrAbortHandler)
	}
	return 0, nil, nil
}
