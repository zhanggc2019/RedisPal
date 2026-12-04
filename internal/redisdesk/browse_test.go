package redisdesk

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/redis/go-redis/v9"
)

// TestImportRejectsOversizedBackup enforces the entry limit before any Redis call.
func TestImportRejectsOversizedBackup(t *testing.T) {
	service := NewService()
	_, err := service.Import(context.Background(), "missing", 0, make([]Backup, maxImportEntries+1), false)
	if err == nil || !strings.Contains(err.Error(), "limit") {
		t.Fatalf("oversized backup: %v", err)
	}
}

// TestBackupAcrossBatches covers missing, binary, expiring, and existing keys across the batch boundary.
func TestBackupAcrossBatches(t *testing.T) {
	ctx := context.Background()
	server := miniredis.RunT(t)
	service := NewService()
	t.Cleanup(service.close)
	if err := service.Connect(ctx, "fixture", Connection{Addr: server.Addr()}); err != nil {
		t.Fatal(err)
	}
	keys := make([]Argument, 0, batchChunkSize+2)
	for i := range batchChunkSize {
		key := fmt.Sprintf("key:%04d", i)
		if err := server.Set(key, "value"); err != nil {
			t.Fatal(err)
		}
		keys = append(keys, Argument{Text: key})
	}
	const binary = "key:\xff"
	if err := server.Set(binary, "expiring"); err != nil {
		t.Fatal(err)
	}
	server.SetTTL(binary, time.Minute)
	keys = append(keys, Argument{Text: "missing"}, Argument{Hex: "6b65793aff"})
	rows, err := service.Export(ctx, "fixture", 0, keys)
	if err != nil || len(rows) != batchChunkSize+1 {
		t.Fatalf("exported %d rows: %v", len(rows), err)
	}
	last := rows[len(rows)-1]
	if last.Key != keys[len(keys)-1] || last.ExpiresAt <= time.Now().UnixMilli() || rows[0].ExpiresAt != 0 {
		t.Fatal("backup lost a binary key or changed its expiry")
	}
	result, err := service.Delete(ctx, "fixture", 0, keys)
	if err != nil || result.Deleted != len(rows) || result.Imported != 0 || len(result.Errors) != 0 || len(service.Logs()) != 1 {
		t.Fatalf("delete result: %+v, %v", result, err)
	}
	result, err = service.Import(ctx, "fixture", 0, rows, false)
	if err != nil || result.Imported != len(rows) || len(result.Errors) != 0 || server.TTL(binary) <= 0 {
		t.Fatalf("restore result: %+v, %v", result, err)
	}
	result, err = service.Import(ctx, "fixture", 0, rows[:1], false)
	if err != nil || result.Imported != 0 || len(result.Errors) != 1 {
		t.Fatalf("conflict result: %+v, %v", result, err)
	}
	ctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := service.Import(ctx, "fixture", 0, rows, true); err != context.Canceled {
		t.Fatalf("cancelled import: %v", err)
	}
}

// TestMastersRejectUnsupportedClients verifies that implementations outside the supported topology return errors.
func TestMastersRejectUnsupportedClients(t *testing.T) {
	ring := redis.NewRing(&redis.RingOptions{})
	defer ring.Close()
	if _, err := masters(context.Background(), ring); err == nil {
		t.Fatal("unsupported topology was accepted")
	}
}

// TestBatchKeyChanges reports changed keys and preserves conflicts, TTLs and read-only protections.
func TestBatchKeyChanges(t *testing.T) {
	ctx := context.Background()
	server := miniredis.RunT(t)
	service := NewService()
	t.Cleanup(service.close)
	for _, options := range []struct {
		id       string
		readOnly bool
	}{{id: "fixture"}, {id: "read-only", readOnly: true}} {
		if err := service.Connect(ctx, options.id, Connection{Addr: server.Addr(), ReadOnly: options.readOnly}); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"first", "second"} {
		if err := server.Set(name, name); err != nil {
			t.Fatal(err)
		}
	}
	keys := []Argument{{Text: "first"}, {Text: "missing"}, {Text: "second"}}
	changed, err := service.SetBatchTTL(ctx, "fixture", 0, keys, 45)
	if err != nil || changed.Affected != 2 || changed.Skipped != 1 || len(changed.Errors) != 0 || server.TTL("first") != 45*time.Second {
		t.Fatalf("batch expiry: %+v, %v", changed, err)
	}
	target := server.DB(1)
	if err := target.Set("second", "conflict"); err != nil {
		t.Fatal(err)
	}
	copied, err := service.TransferKeys(ctx, "fixture", 0, keys, 1, false)
	if err != nil || copied.Affected != 1 || copied.Skipped != 2 || len(copied.Changed) != 1 || copied.Changed[0] != 0 ||
		!server.Exists("first") || target.TTL("first") != 45*time.Second {
		t.Fatalf("copy result: %+v, %v", copied, err)
	}
	moved, err := service.TransferKeys(ctx, "fixture", 0, keys, 2, true)
	if err != nil || moved.Affected != 2 || moved.Skipped != 1 || server.Exists("first") || !server.DB(2).Exists("first") {
		t.Fatalf("move result: %+v, %v", moved, err)
	}
	if value, err := target.Get("second"); err != nil || value != "conflict" {
		t.Fatal("destination conflict was overwritten")
	}
	if _, err := service.SetBatchTTL(ctx, "read-only", 2, keys, 0); err == nil {
		t.Fatal("read-only profile changed a key")
	}
	if _, err := service.TransferKeys(ctx, "fixture", 2, keys, 2, false); err == nil {
		t.Fatal("same-database copy was accepted")
	}
	persisted, err := service.SetBatchTTL(ctx, "fixture", 2, keys, -1)
	if err != nil || persisted.Affected != 2 || server.DB(2).TTL("first") != 0 {
		t.Fatalf("persist result: %+v, %v", persisted, err)
	}
}
