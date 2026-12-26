//go:build !windows

package secret

// 非 Windows 平台没有 DPAPI，退化为明文存储（本工具交付目标是 Windows 单 exe）。
func Encrypt(plain string) (string, error) { return plain, nil }

func Decrypt(stored string) (string, error) { return stored, nil }