package handler

import (
	"context"
	"errors"

	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const memberChatDefaultQuota int64 = 10 << 30
const memberChatDraftRetention = 7 * 24 * time.Hour
const memberChatDraftLimit = 32

func memberChatStageDir() (string, error) {
	dir := os.Getenv("MULTICA_MEMBER_CHAT_STAGING_DIR")
	if dir == "" {
		cache, err := os.UserCacheDir()
		if err != nil {
			return "", err
		}
		dir = filepath.Join(cache, "multica", "member-chat-staging")
	}
	if !filepath.IsAbs(dir) {
		return "", errors.New("member chat staging directory must be absolute")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !info.IsDir() || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return "", errors.New("private member chat staging directory required")
	}
	return dir, nil
}

// Serialize quota admission per workspace across all replicas. Committed files
// are counted until their room is deleted. A replay reuses its existing row.
func admitMemberChatUpload(ctx context.Context, tx pgx.Tx, s memberChatScope, size int64) error {
	maxBytes := memberChatDefaultQuota
	if raw := os.Getenv("MULTICA_MEMBER_CHAT_STORAGE_BYTES"); raw != "" {
		limit, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || limit <= 0 {
			return errors.New("invalid MULTICA_MEMBER_CHAT_STORAGE_BYTES")
		}
		maxBytes = limit
	}
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, "member-chat-storage/"+s.ws); err != nil {
		return err
	}
	var used int64
	var drafts, files int
	err := tx.QueryRow(ctx, `SELECT coalesce(sum(f.size_bytes),0)::bigint,
	count(*) FILTER (WHERE f.uploader_id=$2 AND f.message_id IS NULL),count(*)
	FROM member_chat_file f JOIN member_chat_room r ON r.id=f.room_id WHERE r.workspace_id=$1`, s.ws, s.user).Scan(&used, &drafts, &files)
	if err != nil {
		return err
	}
	if size > maxBytes-used || drafts >= memberChatDraftLimit || files >= 50000 {
		return memberChatError{413, "member chat file quota reached"}
	}
	return nil
}

func (h *Handler) sweepMemberChatDrafts(ctx context.Context) (int64, error) {
	tag, err := h.DB.Exec(ctx, `WITH expired AS (
	SELECT id FROM member_chat_file WHERE message_id IS NULL AND created_at < $1
	ORDER BY created_at LIMIT 64 FOR UPDATE SKIP LOCKED)
	DELETE FROM member_chat_file f USING expired WHERE f.id=expired.id AND f.message_id IS NULL`, time.Now().Add(-memberChatDraftRetention))
	return tag.RowsAffected(), err
}
func sweepMemberChatStaging(now time.Time) error {
	dir, err := memberChatStageDir()
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !entry.Type().IsRegular() || !strings.HasPrefix(entry.Name(), "upload-") {
			continue
		}
		info, err := entry.Info()
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if now.Sub(info.ModTime()) > 24*time.Hour {
			if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return err
			}
		}
	}
	return nil
}
func (h *Handler) RunMemberChatCleanup(ctx context.Context) {
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for ctx.Err() == nil {
		// A bounded pass prevents an old backlog from monopolizing the DB.
		for i := 0; i < 16; i++ {
			sweep, cancel := context.WithTimeout(ctx, 15*time.Second)
			n, err := h.sweepMemberChatDrafts(sweep)
			cancel()
			if err != nil {
				if ctx.Err() == nil {
					slog.Error("member chat draft cleanup failed", "error", err)
				}
				break
			}
			if n < 64 {
				break
			}
		}
		if err := sweepMemberChatStaging(time.Now()); err != nil {
			slog.Error("member chat staging cleanup failed", "error", err)
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			return
		}
	}
}
