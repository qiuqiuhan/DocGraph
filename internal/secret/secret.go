// Package secret 负责本地敏感配置（如模型 API Key）的加密存储。
// Windows 下使用 DPAPI（CryptProtectData），密文与当前 Windows 用户账户绑定，
// 拷贝数据库文件到别的机器或别的用户账户下无法解密。
package secret

import "strings"

const prefix = "dpapi:"

// IsEncrypted 判断存储值是否已是 DPAPI 密文。
func IsEncrypted(stored string) bool { return strings.HasPrefix(stored, prefix) }