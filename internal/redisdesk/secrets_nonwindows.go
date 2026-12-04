//go:build !windows

package redisdesk

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"os"

	"github.com/zalando/go-keyring"
)

// seal uses a random AES key held in Keychain or the desktop Secret Service.
func (s *SecretStore) seal(raw []byte) ([]byte, error) {
	aead, err := s.keyringCipher(true)
	if err != nil {
		return nil, err
	}
	return aead.Seal(nil, nil, raw, nil), nil
}

// open requires the existing platform key before accessing a saved profile.
func (s *SecretStore) open(sealed []byte) ([]byte, error) {
	aead, err := s.keyringCipher(false)
	if err != nil {
		return nil, err
	}
	return aead.Open(nil, nil, sealed, nil)
}

// keyringCipher creates a key only for an empty store and never replaces a missing key for existing credentials.
func (s *SecretStore) keyringCipher(create bool) (cipher.AEAD, error) {
	const service = "com.redispal.desktop"
	digest := sha256.Sum256([]byte(s.directory))
	account := hex.EncodeToString(digest[:])
	value, err := keyring.Get(service, account)
	if create && errors.Is(err, keyring.ErrNotFound) {
		entries, readErr := os.ReadDir(s.directory)
		if readErr != nil {
			return nil, readErr
		}
		if len(entries) != 0 {
			return nil, errors.New("the workspace encryption key is missing from the OS credential store")
		}
		var key [32]byte
		rand.Read(key[:])
		value = base64.StdEncoding.EncodeToString(key[:])
		clear(key[:])
		err = keyring.Set(service, account, value)
	}
	if err != nil {
		return nil, err
	}
	key, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		return nil, err
	}
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}
