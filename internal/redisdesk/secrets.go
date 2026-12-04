package redisdesk

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
)

const maxProfileSecretBytes = 512 * 1024

// ProfileSecrets contains only the private parts of a saved connection.
type ProfileSecrets struct {
	Password         string `json:"password,omitempty"`
	SentinelPassword string `json:"sentinelPassword,omitempty"`
	SSHPassword      string `json:"sshPassword,omitempty"`
	SSHPassphrase    string `json:"sshPassphrase,omitempty"`
	SSHKey           string `json:"sshKey,omitempty"`
	TLSKey           string `json:"tlsKey,omitempty"`
}

// SecretStore associates opaque references with credentials protected by the current OS user.
type SecretStore struct {
	directory string
	mu        sync.Mutex
}

// NewSecretStore delays OS vault access until a profile actually uses credentials.
func NewSecretStore(directory string) *SecretStore {
	return &SecretStore{directory: directory}
}

// Save creates a new reference so the previous credentials remain usable until the workspace is committed.
func (s *SecretStore) Save(secrets ProfileSecrets) (ref string, err error) {
	if secrets == (ProfileSecrets{}) {
		return "", nil
	}
	if s.directory == "" {
		return "", errors.New("the OS credential store directory is unavailable")
	}
	raw, err := json.Marshal(secrets)
	if err != nil {
		return "", err
	}
	defer clear(raw)
	if len(raw) > maxProfileSecretBytes {
		return "", errors.New("connection credentials exceed the size limit")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(s.directory, 0700); err != nil {
		return "", err
	}
	sealed, err := s.seal(raw)
	if err != nil {
		return "", fmt.Errorf("protect connection credentials: %w", err)
	}
	var token [16]byte
	rand.Read(token[:])
	ref = hex.EncodeToString(token[:])
	path := filepath.Join(s.directory, ref)
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return "", err
	}
	_, writeErr := file.Write(sealed)
	if writeErr == nil {
		writeErr = file.Sync()
	}
	if err := errors.Join(writeErr, file.Close()); err != nil {
		_ = os.Remove(path)
		return "", err
	}
	return ref, nil
}

// Load restores one profile for an explicit edit/export or backend connection.
func (s *SecretStore) Load(ref string) (ProfileSecrets, error) {
	var secrets ProfileSecrets
	path, err := s.referencePath(ref)
	if err != nil {
		return secrets, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	file, err := os.Open(path)
	if err != nil {
		return secrets, fmt.Errorf("read saved credentials: %w", err)
	}
	defer file.Close()
	const maxCiphertext = 2 * maxProfileSecretBytes
	sealed, err := io.ReadAll(io.LimitReader(file, maxCiphertext+1))
	if err != nil {
		return secrets, err
	}
	if len(sealed) == 0 || len(sealed) > maxCiphertext {
		return secrets, errors.New("invalid protected credentials")
	}
	raw, err := s.open(sealed)
	if err != nil {
		return secrets, fmt.Errorf("unlock saved credentials: %w", err)
	}
	defer clear(raw)
	err = json.Unmarshal(raw, &secrets)
	return secrets, err
}

// Delete releases a reference after its profile has been replaced or removed.
func (s *SecretStore) Delete(ref string) error {
	path, err := s.referencePath(ref)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.Remove(path); !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// referencePath accepts only application-generated file names within this profile.
func (s *SecretStore) referencePath(ref string) (string, error) {
	if _, err := hex.DecodeString(ref); err != nil || len(ref) != 32 || s.directory == "" {
		return "", errors.New("invalid credential reference")
	}
	return filepath.Join(s.directory, ref), nil
}
