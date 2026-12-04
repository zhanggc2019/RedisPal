package redisdesk

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

// TestSecretStore protects stored bytes, resolves them after restart, and checks reference boundaries.
func TestSecretStore(t *testing.T) {
	dir := t.TempDir()
	secrets := ProfileSecrets{Password: "test-redis-private-value", SSHKey: "test-ssh-private-value"}
	store := NewSecretStore(dir)
	ref, err := store.Save(secrets)
	if err != nil || ref == "" {
		t.Fatalf("save reference: %q, %v", ref, err)
	}
	ciphertext, err := os.ReadFile(filepath.Join(dir, ref))
	if err != nil || bytes.Contains(ciphertext, []byte(secrets.Password)) || bytes.Contains(ciphertext, []byte(secrets.SSHKey)) {
		t.Fatalf("credential file is missing or unprotected: %v", err)
	}
	store = NewSecretStore(dir)
	service := NewWorkspaceService(nil, store)
	options, err := service.resolveCredentials(Connection{Addr: "localhost:6379", SecretRef: ref})
	if err != nil || options.Password != secrets.Password || options.SSHKey != secrets.SSHKey || options.Addr != "localhost:6379" {
		t.Fatalf("could not restore profile: %v", err)
	}
	if _, err := store.Load("../outside"); err == nil {
		t.Fatal("unsafe reference was accepted")
	}
	if err := store.Delete(ref); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Load(ref); err == nil {
		t.Fatal("removed credentials can still be read")
	}
}
