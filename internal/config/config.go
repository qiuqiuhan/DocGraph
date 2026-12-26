package config

import (
	"os"
	"path/filepath"
	"strings"
)

// Config 保存运行期路径与端口配置。
// 数据目录固定与可执行文件同目录（data/），便于整目录拷走。
type Config struct {
	Root     string
	DataDir  string
	FilesDir string
	LogsDir  string
	DBPath   string
	Port     int
}

func Resolve() (*Config, error) {
	root := ""
	if exe, err := os.Executable(); err == nil {
		dir := filepath.Dir(exe)
		low := strings.ToLower(dir)
		// go run 的临时目录不作为根目录
		if !strings.Contains(low, "go-build") && !strings.Contains(low, "\\temp\\") {
			root = dir
		}
	}
	if root == "" {
		wd, err := os.Getwd()
		if err != nil {
			return nil, err
		}
		root = wd
	}

	cfg := &Config{Root: root, Port: 8765}
	cfg.DataDir = filepath.Join(root, "data")
	cfg.FilesDir = filepath.Join(cfg.DataDir, "files")
	cfg.LogsDir = filepath.Join(cfg.DataDir, "logs")
	cfg.DBPath = filepath.Join(cfg.DataDir, "docgraph.db")

	for _, d := range []string{cfg.DataDir, cfg.FilesDir, cfg.LogsDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			return nil, err
		}
	}
	return cfg, nil
}