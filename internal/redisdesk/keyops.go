package redisdesk

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

// Delete removes the explicitly selected keys, including keys in different Cluster slots.
func (s *Service) Delete(ctx context.Context, id string, db int, keys []Argument) (BatchResult, error) {
	result, err := s.batchKeyCommand(ctx, id, db, keys, "DEL", nil)
	result.Deleted, result.Affected = result.Affected, 0
	return result, err
}

// SetBatchTTL applies a positive timeout, clears it with -1, or expires selected keys immediately with 0.
func (s *Service) SetBatchTTL(ctx context.Context, id string, db int, keys []Argument, seconds int64) (BatchResult, error) {
	if seconds < -1 || seconds > 1<<31-1 {
		return BatchResult{}, errors.New("TTL must be between -1 and 2147483647 seconds")
	}
	if seconds == -1 {
		return s.batchKeyCommand(ctx, id, db, keys, "PERSIST", nil)
	}
	return s.batchKeyCommand(ctx, id, db, keys, "EXPIRE", func(string) []any { return []any{seconds} })
}

// TransferKeys copies or moves keys within one server while leaving destination conflicts untouched.
func (s *Service) TransferKeys(ctx context.Context, id string, db int, keys []Argument, destination int, move bool) (BatchResult, error) {
	if destination < 0 || destination == db {
		return BatchResult{}, errors.New("select a different destination database")
	}
	if move {
		return s.batchKeyCommand(ctx, id, db, keys, "MOVE", func(string) []any { return []any{destination} })
	}
	return s.batchKeyCommand(ctx, id, db, keys, "COPY", func(key string) []any { return []any{key, "DB", destination} })
}

// batchKeyCommand keeps each command in one slot and reports both Redis errors and skipped keys.
func (s *Service) batchKeyCommand(ctx context.Context, id string, db int, keys []Argument, command string, extra func(string) []any) (result BatchResult, err error) {
	result = BatchResult{Errors: []string{}}
	client, connection, err := s.client(id, db)
	if err != nil {
		return result, err
	}
	if connection.options.ReadOnly {
		return result, errors.New("this connection is read-only")
	}
	if _, cluster := client.(*redis.ClusterClient); cluster && (command == "COPY" || command == "MOVE") {
		return result, errors.New("Redis Cluster only supports database 0")
	}
	start := time.Now()
	var firstErr error
	if len(keys) > 0 {
		defer func() {
			if firstErr == nil {
				firstErr = err
			}
			s.recordCommand(id, db, command, start, firstErr)
		}()
	}
	for offset := 0; offset < len(keys); offset += batchChunkSize {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		end := min(offset+batchChunkSize, len(keys))
		pipe := client.Pipeline()
		calls := make([]*redis.Cmd, 0, end-offset)
		indices := make([]int, 0, end-offset)
		for i := offset; i < end; i++ {
			raw, keyErr := keys[i].raw()
			if keyErr != nil {
				result.Errors = append(result.Errors, fmt.Sprintf("key %d: %v", i+1, keyErr))
				if firstErr == nil {
					firstErr = keyErr
				}
				continue
			}
			args := []any{command, raw}
			if extra != nil {
				args = append(args, extra(raw)...)
			}
			call := pipe.Do(ctx, args...)
			call.SetFirstKeyPos(1)
			calls = append(calls, call)
			indices = append(indices, i)
		}
		if len(calls) == 0 {
			continue
		}
		_, execErr := pipe.Exec(ctx)
		if err := ctx.Err(); err != nil {
			return result, err
		}
		if execErr != nil && firstErr == nil {
			firstErr = execErr
		}
		for j, call := range calls {
			count, err := call.Int64()
			if err != nil {
				result.Errors = append(result.Errors, fmt.Sprintf("key %d: %v", indices[j]+1, err))
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			result.Affected += int(count)
			if count == 0 {
				result.Skipped++
			} else if command != "DEL" {
				result.Changed = append(result.Changed, indices[j])
			}
		}
	}
	return result, nil
}

// Memory reports memory used by the keys in one scan page.
func (s *Service) Memory(ctx context.Context, id string, db int, keys []Argument) ([]MemoryEntry, error) {
	client, _, err := s.client(id, db)
	if err != nil {
		return nil, err
	}
	pipe := client.Pipeline()
	calls := make([]*redis.IntCmd, len(keys))
	for i, key := range keys {
		raw, err := key.raw()
		if err != nil {
			return nil, err
		}
		calls[i] = pipe.MemoryUsage(ctx, raw)
	}
	if _, err := pipe.Exec(ctx); err != nil && !errors.Is(err, redis.Nil) {
		return nil, err
	}
	entries := make([]MemoryEntry, 0, len(keys))
	for i, call := range calls {
		switch err := call.Err(); {
		case err == nil:
			raw, _ := keys[i].raw()
			entries = append(entries, MemoryEntry{Key: wireString(raw), Bytes: call.Val()})
		case !errors.Is(err, redis.Nil):
			return nil, err
		}
	}
	return entries, nil
}

// Flush empties the selected database on all primaries, reporting any partial failure.
func (s *Service) Flush(ctx context.Context, id string, db int) error {
	client, connection, err := s.client(id, db)
	if err != nil {
		return err
	}
	if connection.options.ReadOnly {
		return errors.New("this connection is read-only")
	}
	nodes, err := masters(ctx, client)
	if err != nil {
		return err
	}
	if len(nodes) == 1 {
		_, err := s.command(ctx, id, db, []Argument{{Text: "FLUSHDB"}})
		return err
	}
	var failures []error
	for _, node := range nodes {
		if err := node.FlushDB(ctx).Err(); err != nil {
			failures = append(failures, fmt.Errorf("%s: %w", node.Options().Addr, err))
		}
	}
	return errors.Join(failures...)
}
