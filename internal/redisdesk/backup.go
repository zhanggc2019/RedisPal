package redisdesk

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

// Export reads pairs of DUMP/PTTL commands in bounded batches, preserving the caller's key order.
func (s *Service) Export(ctx context.Context, id string, db int, keys []Argument) ([]Backup, error) {
	client, _, err := s.client(id, db)
	if err != nil {
		return nil, err
	}
	entries := make([]Backup, 0, len(keys))
	for offset := 0; offset < len(keys); offset += batchChunkSize {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		batch := keys[offset:min(offset+batchChunkSize, len(keys))]
		var pipe redis.Pipeliner
		// Cluster transactions reject cross-slot commands.
		if _, cluster := client.(*redis.ClusterClient); cluster {
			pipe = client.Pipeline()
		} else {
			pipe = client.TxPipeline()
		}
		dumps := make([]*redis.StringCmd, len(batch))
		ttls := make([]*redis.DurationCmd, len(batch))
		for i, key := range batch {
			raw, err := key.raw()
			if err != nil {
				return nil, err
			}
			dumps[i] = pipe.Dump(ctx, raw)
			ttls[i] = pipe.PTTL(ctx, raw)
		}
		if _, err := pipe.Exec(ctx); err != nil && !errors.Is(err, redis.Nil) {
			return nil, err
		}
		now := time.Now()
		for i, key := range batch {
			dump, ttl := dumps[i], ttls[i]
			if err := dump.Err(); err != nil && !errors.Is(err, redis.Nil) {
				return nil, err
			}
			if err := ttl.Err(); err != nil {
				return nil, err
			}
			if errors.Is(dump.Err(), redis.Nil) || ttl.Val() == -2 {
				continue // The key did not exist for one or both reads.
			}
			entry := Backup{Key: key, Dump: hex.EncodeToString([]byte(dump.Val()))}
			if ttl.Val() >= 0 {
				entry.ExpiresAt = now.Add(ttl.Val()).UnixMilli()
			}
			entries = append(entries, entry)
		}
	}
	return entries, nil
}

// Import restores dump entries independently and reports key conflicts or malformed rows.
func (s *Service) Import(ctx context.Context, id string, db int, entries []Backup, replace bool) (BatchResult, error) {
	result := BatchResult{Errors: []string{}}
	if len(entries) > maxImportEntries {
		return result, fmt.Errorf("backup contains %d keys; the limit is %d", len(entries), maxImportEntries)
	}
	client, connection, err := s.client(id, db)
	if err != nil {
		return result, err
	}
	if connection.options.ReadOnly {
		return result, errors.New("this connection is read-only")
	}
	for offset := 0; offset < len(entries); offset += batchChunkSize {
		if err := ctx.Err(); err != nil {
			return result, err
		}
		end := min(offset+batchChunkSize, len(entries))
		pipe := client.Pipeline()
		calls := make([]*redis.StatusCmd, 0, end-offset)
		indices := make([]int, 0, end-offset)
		for i := offset; i < end; i++ {
			entry := entries[i]
			key, keyErr := entry.Key.raw()
			dump, dumpErr := hex.DecodeString(entry.Dump)
			if keyErr != nil || dumpErr != nil || len(dump) == 0 {
				result.Errors = append(result.Errors, fmt.Sprintf("row %d: invalid hexadecimal key or dump", i+1))
				continue
			}
			var ttl time.Duration
			if entry.ExpiresAt > 0 {
				remaining := entry.ExpiresAt - time.Now().UnixMilli()
				if remaining <= 0 {
					result.Errors = append(result.Errors, fmt.Sprintf("row %d: entry has expired", i+1))
					continue
				}
				if remaining > int64((1<<63-1)/time.Millisecond) {
					result.Errors = append(result.Errors, fmt.Sprintf("row %d: expiry is out of range", i+1))
					continue
				}
				ttl = time.Duration(remaining) * time.Millisecond
			}
			if replace {
				calls = append(calls, pipe.RestoreReplace(ctx, key, ttl, string(dump)))
			} else {
				calls = append(calls, pipe.Restore(ctx, key, ttl, string(dump)))
			}
			indices = append(indices, i)
		}
		if len(calls) == 0 {
			continue
		}
		_, _ = pipe.Exec(ctx)
		if err := ctx.Err(); err != nil {
			return result, err
		}
		for j, call := range calls {
			if err := call.Err(); err != nil {
				result.Errors = append(result.Errors, fmt.Sprintf("row %d: %v", indices[j]+1, err))
				continue
			}
			result.Imported++
		}
	}
	return result, nil
}
