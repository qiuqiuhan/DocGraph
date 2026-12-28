package store

import (
	"database/sql"
	"embed"
	"fmt"
	"sort"

	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrationFS embed.FS

type Store struct {
	DB *sql.DB
}

func Open(path string) (*Store, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)

	for _, p := range []string{
		"PRAGMA journal_mode = WAL",
		"PRAGMA foreign_keys = ON",
		"PRAGMA synchronous = NORMAL",
		"PRAGMA busy_timeout = 5000",
	} {
		if _, err := db.Exec(p); err != nil {
			db.Close()
			return nil, fmt.Errorf("%s: %w", p, err)
		}
	}
	return &Store{DB: db}, nil
}

func (s *Store) Close() error { return s.DB.Close() }

// Migrate 按文件名顺序执行未应用的迁移，版本号记在 PRAGMA user_version。
func (s *Store) Migrate() error {
	var current int
	if err := s.DB.QueryRow("PRAGMA user_version").Scan(&current); err != nil {
		return err
	}

	entries, err := migrationFS.ReadDir("migrations")
	if err != nil {
		return err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if !e.IsDir() {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)

	for i, name := range names {
		version := i + 1
		if version <= current {
			continue
		}
		body, err := migrationFS.ReadFile("migrations/" + name)
		if err != nil {
			return err
		}
		tx, err := s.DB.Begin()
		if err != nil {
			return err
		}
		if _, err := tx.Exec(string(body)); err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %s: %w", name, err)
		}
		if _, err := tx.Exec(fmt.Sprintf("PRAGMA user_version = %d", version)); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// FailInterrupted 启动时把上次异常退出留下的任务与文档状态置为失败。
func (s *Store) FailInterrupted() error {
	now := nowISO()
	if _, err := s.DB.Exec(`UPDATE analysis_jobs
		SET status='failed', error_code='9002', error_message='程序上次异常退出', finished_at=?
		WHERE status IN ('queued','running')`, now); err != nil {
		return err
	}
	// uploaded 也要收：上次是「传完文件还没开始解析」就退出了，
	// 这种文档既不会自己往前走，也没有任何入口能推它，会永久卡在「待解析」。
	_, err := s.DB.Exec(`UPDATE documents
		SET status='failed', last_error='程序上次异常退出，任务中断，请点「重试」', updated_at=?
		WHERE status IN ('uploaded','parsing','analyzing')`, now)
	return err
}

// FailActiveJobs 在正常退出时收尾：排队/运行中的任务一律标记失败，
// 正在解析/分析的文档同步置为失败，让用户下次打开看到明确状态而不是转圈。
func (s *Store) FailActiveJobs(code, message string) error {
	now := nowISO()
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, err := tx.Exec(`UPDATE analysis_jobs
		SET status='failed', error_code=?, error_message=?, finished_at=?
		WHERE status IN ('queued','running')`, code, message, now); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE documents
		SET status='failed', last_error=?, updated_at=?
		WHERE status IN ('parsing','analyzing')`, message, now); err != nil {
		return err
	}
	return tx.Commit()
}