package redisdesk

import (
	"bytes"
	"unsafe"

	"golang.org/x/sys/windows"
)

// seal uses DPAPI with user scope so copied files do not carry their decryption key.
func (*SecretStore) seal(raw []byte) ([]byte, error) {
	input := windows.DataBlob{Size: uint32(len(raw)), Data: &raw[0]}
	var output windows.DataBlob
	if err := windows.CryptProtectData(&input, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output); err != nil {
		return nil, err
	}
	return copyDPAPIBlob(output), nil
}

// open restores a DPAPI blob using the current user's credentials.
func (*SecretStore) open(sealed []byte) ([]byte, error) {
	input := windows.DataBlob{Size: uint32(len(sealed)), Data: &sealed[0]}
	var output windows.DataBlob
	if err := windows.CryptUnprotectData(&input, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output); err != nil {
		return nil, err
	}
	return copyDPAPIBlob(output), nil
}

// copyDPAPIBlob frees the native buffer after transferring its contents to Go.
func copyDPAPIBlob(blob windows.DataBlob) []byte {
	data := unsafe.Slice(blob.Data, blob.Size)
	result := bytes.Clone(data)
	clear(data)
	_, _ = windows.LocalFree(windows.Handle(unsafe.Pointer(blob.Data)))
	return result
}
