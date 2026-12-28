package store

import (
	"database/sql"

	"docgraph/internal/secret"
)

// 设置项的默认值与键名集中定义，避免前后端各写一套字符串。
const (
	KeyProvider        = "model.provider" // deepseek（云端 OpenAI 兼容）| ollama（本地）
	KeyPreset          = "model.preset"   // 界面上的供应商预设，仅用于回显默认值
	KeyDeepSeekBaseURL = "deepseek.base_url"
	KeyDeepSeekAPIKey  = "deepseek.api_key"
	KeyDeepSeekModel   = "deepseek.model"
	KeyOllamaBaseURL   = "ollama.base_url"
	KeyOllamaModel     = "ollama.model"
)

var defaultSettings = map[string]string{
	KeyProvider:        "deepseek",
	KeyPreset:          "deepseek",
	KeyDeepSeekBaseURL: "https://api.deepseek.com",
	KeyDeepSeekAPIKey:  "",
	KeyDeepSeekModel:   "deepseek-chat",
	KeyOllamaBaseURL:   "http://127.0.0.1:11434",
	KeyOllamaModel:     "qwen2.5:7b",
}

func IsSecretKey(key string) bool { return key == KeyDeepSeekAPIKey }

func (s *Store) AllSettings() (map[string]string, error) {
	out := map[string]string{}
	for k, v := range defaultSettings {
		out[k] = v
	}
	rows, err := s.DB.Query(`SELECT key, value FROM app_settings`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var k string
		var v sql.NullString
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = v.String
		if IsSecretKey(k) {
			// 读出时解密；历史明文值原样返回，由 MigrateSecrets 负责加密
			if plain, err := secret.Decrypt(v.String); err == nil {
				out[k] = plain
			} else {
				out[k] = ""
			}
		}
	}
	return out, rows.Err()
}

// MigrateSecrets 把历史明文密钥加密为 DPAPI 密文（幂等）。
func (s *Store) MigrateSecrets() error {
	rows, err := s.DB.Query(`SELECT key, value FROM app_settings`)
	if err != nil {
		return err
	}
	type pair struct{ k, v string }
	var todo []pair
	for rows.Next() {
		var k string
		var v sql.NullString
		if err := rows.Scan(&k, &v); err != nil {
			rows.Close()
			return err
		}
		if IsSecretKey(k) && v.String != "" && !secret.IsEncrypted(v.String) {
			todo = append(todo, pair{k, v.String})
		}
	}
	rows.Close()
	for _, p := range todo {
		enc, err := secret.Encrypt(p.v)
		if err != nil || enc == "" {
			continue
		}
		if err := s.SetSetting(p.k, enc); err != nil {
			return err
		}
	}
	if len(todo) > 0 || !s.scrubbed() {
		// 加密后清掉 WAL 与空闲页里可能残留的历史明文
		if _, err := s.DB.Exec(`PRAGMA secure_delete=ON`); err != nil {
			return err
		}
		if _, err := s.DB.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
			return err
		}
		if _, err := s.DB.Exec(`VACUUM`); err != nil {
			return err
		}
		if _, err := s.DB.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
			return err
		}
		_ = s.SetSetting("security.wal_scrubbed", "2")
	}
	return nil
}

func (s *Store) scrubbed() bool {
	var v sql.NullString
	err := s.DB.QueryRow(`SELECT value FROM app_settings WHERE key='security.wal_scrubbed'`).Scan(&v)
	return err == nil && v.String == "2"
}

func (s *Store) SetSetting(key, value string) error {
	if IsSecretKey(key) && value != "" && !secret.IsEncrypted(value) {
		enc, err := secret.Encrypt(value)
		if err != nil {
			return err
		}
		value = enc
	}
	_, err := s.DB.Exec(`INSERT INTO app_settings (key, value, is_secret, updated_at) VALUES (?,?,?,?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value, is_secret=excluded.is_secret, updated_at=excluded.updated_at`,
		key, value, boolToInt(IsSecretKey(key)), nowISO())
	return err
}

func (s *Store) SetSettings(kv map[string]string) error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for k, v := range kv {
		if IsSecretKey(k) && v != "" && !secret.IsEncrypted(v) {
			enc, err := secret.Encrypt(v)
			if err != nil {
				return err
			}
			v = enc
		}
		if _, err := tx.Exec(`INSERT INTO app_settings (key, value, is_secret, updated_at) VALUES (?,?,?,?)
			ON CONFLICT(key) DO UPDATE SET value=excluded.value, is_secret=excluded.is_secret, updated_at=excluded.updated_at`,
			k, v, boolToInt(IsSecretKey(k)), nowISO()); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}