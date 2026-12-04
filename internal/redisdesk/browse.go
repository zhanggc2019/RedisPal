package redisdesk

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/redis/go-redis/v9"
)

// maxImportEntries bounds untrusted backup uploads before they reach Redis.
const maxImportEntries = 100000

// batchChunkSize keeps pipelines small enough for large multi-key selections.
const batchChunkSize = 500

// Page is one bounded scan result and its opaque continuation.
type Page struct {
	Keys   []any  `json:"keys"`
	Cursor string `json:"cursor"`
}

// ServerInfo combines Redis INFO with the selectable logical databases.
type ServerInfo struct {
	Info      string `json:"info"`
	Databases []int  `json:"databases"`
	Size      int64  `json:"size"`
	Cluster   bool   `json:"cluster"`
}

// Backup preserves the exact Redis DUMP and an optional absolute expiry in milliseconds.
type Backup struct {
	Key       Argument `json:"key"`
	Dump      string   `json:"dump"`
	ExpiresAt int64    `json:"expiresAt"`
}

// BatchResult reports completed operations and individual failures.
type BatchResult struct {
	Imported int      `json:"imported"`
	Deleted  int      `json:"deleted"`
	Affected int      `json:"affected"`
	Skipped  int      `json:"skipped"`
	Changed  []int    `json:"changed,omitempty"`
	Errors   []string `json:"errors"`
}

// MemoryEntry shows the sampled memory footprint of one Redis key.
type MemoryEntry struct {
	Key   any   `json:"key"`
	Bytes int64 `json:"bytes"`
}

type scanPosition struct {
	Node  int
	Redis uint64
}

// masters returns clients in deterministic order so scan cursors can advance across Cluster.
func masters(ctx context.Context, client redis.UniversalClient) ([]*redis.Client, error) {
	if single, ok := client.(*redis.Client); ok {
		return []*redis.Client{single}, nil
	}
	cluster, ok := client.(*redis.ClusterClient)
	if !ok {
		return nil, fmt.Errorf("unsupported Redis topology %T", client)
	}
	var clients []*redis.Client
	var mu sync.Mutex
	err := cluster.ForEachMaster(ctx, func(_ context.Context, node *redis.Client) error {
		mu.Lock()
		clients = append(clients, node)
		mu.Unlock()
		return nil
	})
	sort.Slice(clients, func(i, j int) bool { return clients[i].Options().Addr < clients[j].Options().Addr })
	return clients, err
}

// Scan looks up an exact key or performs one bounded SCAN step on one primary.
func (s *Service) Scan(ctx context.Context, id string, db int, pattern, cursor string, exact bool, count int) (Page, error) {
	page := Page{Keys: []any{}}
	client, _, err := s.client(id, db)
	if err != nil {
		return page, err
	}
	if exact {
		found, err := client.Exists(ctx, pattern).Result()
		if found > 0 {
			page.Keys = append(page.Keys, pattern)
		}
		return page, err
	}
	var position scanPosition
	if cursor != "" {
		raw, err := base64.RawURLEncoding.DecodeString(cursor)
		if err != nil || json.Unmarshal(raw, &position) != nil || position.Node < 0 {
			return page, errors.New("invalid scan cursor")
		}
	}
	nodes, err := masters(ctx, client)
	if err != nil || position.Node >= len(nodes) {
		return page, err
	}
	if count == 0 {
		count = 400
	}
	count = min(10000, max(1, count))
	keys, next, err := nodes[position.Node].Scan(ctx, position.Redis, pattern, int64(count)).Result()
	if err != nil {
		return page, err
	}
	for _, key := range keys {
		page.Keys = append(page.Keys, wireString(key))
	}
	position.Redis = next
	if next == 0 {
		position.Node++
	}
	if position.Node < len(nodes) {
		raw, _ := json.Marshal(position)
		page.Cursor = base64.RawURLEncoding.EncodeToString(raw)
	}
	return page, nil
}

// Info reads Redis counters and discovers databases, with a fallback for restricted ACL users.
func (s *Service) Info(ctx context.Context, id string, db int) (ServerInfo, error) {
	info := ServerInfo{Databases: []int{0}}
	client, connection, err := s.client(id, db)
	if err != nil {
		return info, err
	}
	info.Cluster = connection.options.Mode == "cluster"
	nodes, err := masters(ctx, client)
	if err != nil {
		return info, err
	}
	for i, node := range nodes {
		if size, err := node.DBSize(ctx).Result(); err == nil {
			info.Size += size
		}
		if i == 0 {
			info.Info, err = node.Info(ctx).Result()
			if err != nil && !strings.Contains(err.Error(), "NOPERM") {
				return info, err
			}
		}
	}
	if !info.Cluster && len(nodes) > 0 {
		config, _ := nodes[0].ConfigGet(ctx, "databases").Result()
		n, _ := strconv.Atoi(config["databases"])
		if n > 0 && n <= 65536 {
			info.Databases = make([]int, n)
			for i := range info.Databases {
				info.Databases[i] = i
			}
		} else {
			for line := range strings.SplitSeq(info.Info, "\n") {
				if !strings.HasPrefix(line, "db") {
					continue
				}
				number, _, _ := strings.Cut(line[2:], ":")
				if value, err := strconv.Atoi(number); err == nil && value > 0 {
					info.Databases = append(info.Databases, value)
				}
			}
			sort.Ints(info.Databases)
			if len(info.Databases) == 1 && n == 0 && info.Info == "" {
				for i := 1; i < 16; i++ {
					info.Databases = append(info.Databases, i)
				}
			}
		}
	}
	return info, nil
}
