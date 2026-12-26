//go:build windows

package secret

import (
	"encoding/base64"
	"fmt"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	crypt32      = windows.NewLazySystemDLL("crypt32.dll")
	kernel32     = windows.NewLazySystemDLL("kernel32.dll")
	procProtect  = crypt32.NewProc("CryptProtectData")
	procntUnprot = crypt32.NewProc("CryptUnprotectData")
	procFree     = kernel32.NewProc("LocalFree")
)

const cryptProtectUIForbidden = 0x1

type dataBlob struct {
	cbData uint32
	pbData *byte
}

func newBlob(b []byte) dataBlob {
	if len(b) == 0 {
		return dataBlob{}
	}
	return dataBlob{cbData: uint32(len(b)), pbData: &b[0]}
}

func (b dataBlob) bytes() []byte {
	if b.cbData == 0 || b.pbData == nil {
		return nil
	}
	out := make([]byte, b.cbData)
	copy(out, unsafe.Slice(b.pbData, b.cbData))
	return out
}

// Encrypt 用当前 Windows 用户的 DPAPI 主密钥加密字符串。
func Encrypt(plain string) (string, error) {
	if plain == "" {
		return "", nil
	}
	if IsEncrypted(plain) {
		return plain, nil
	}
	in := newBlob([]byte(plain))
	var out dataBlob
	r, _, err := procProtect.Call(
		uintptr(unsafe.Pointer(&in)),
		0, 0, 0, 0,
		cryptProtectUIForbidden,
		uintptr(unsafe.Pointer(&out)),
	)
	if r == 0 {
		return "", fmt.Errorf("DPAPI 加密失败：%v", err)
	}
	defer procFree.Call(uintptr(unsafe.Pointer(out.pbData)))
	return prefix + base64.StdEncoding.EncodeToString(out.bytes()), nil
}

// Decrypt 解密 DPAPI 密文；非密文的旧值原样返回，便于平滑迁移。
func Decrypt(stored string) (string, error) {
	if stored == "" || !IsEncrypted(stored) {
		return stored, nil
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, prefix))
	if err != nil {
		return "", fmt.Errorf("密文格式错误：%v", err)
	}
	in := newBlob(raw)
	var out dataBlob
	r, _, callErr := procntUnprot.Call(
		uintptr(unsafe.Pointer(&in)),
		0, 0, 0, 0,
		cryptProtectUIForbidden,
		uintptr(unsafe.Pointer(&out)),
	)
	if r == 0 {
		return "", fmt.Errorf("DPAPI 解密失败（可能换了 Windows 账户或拷贝到了别的机器）：%v", callErr)
	}
	defer procFree.Call(uintptr(unsafe.Pointer(out.pbData)))
	return string(out.bytes()), nil
}