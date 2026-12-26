package store

import (
	"database/sql"
	"errors"
	"time"
)

var (
	ErrNotFound  = errors.New("not found")
	ErrActiveJob = errors.New("active job exists")
	ErrDuplicate = errors.New("duplicate")
)

func nowISO() string { return time.Now().UTC().Format(time.RFC3339) }

// Document 对应 documents 表。
type Document struct {
	ID         int64   `json:"id"`
	FileName   string  `json:"file_name"`
	StoredPath string  `json:"-"`
	Ext        string  `json:"ext"`
	SizeBytes  int64   `json:"size_bytes"`
	SHA256     string  `json:"sha256"`
	PageCount  *int    `json:"page_count"`
	CharCount  *int    `json:"char_count"`
	Status     string  `json:"status"`
	LastError  *string `json:"last_error"`
	CreatedAt  string  `json:"created_at"`
	UpdatedAt  string  `json:"updated_at"`
}

// Chunk 对应 document_chunks 表。
type Chunk struct {
	ChunkID      string  `json:"chunk_id"`
	DocumentID   int64   `json:"document_id"`
	OrderIndex   int     `json:"order_index"`
	SectionTitle *string `json:"section_title"`
	SectionPath  *string `json:"section_path"`
	Level        int     `json:"level"`
	PageNo       *int    `json:"page_no"`
	CharStart    int     `json:"char_start"`
	CharEnd      int     `json:"char_end"`
	Content      string  `json:"content"`
}

// Job 对应 analysis_jobs 表。
type Job struct {
	ID           int64   `json:"id"`
	DocumentID   int64   `json:"document_id"`
	JobType      string  `json:"job_type"`
	Status       string  `json:"status"`
	Attempt      int     `json:"attempt"`
	Progress     int     `json:"progress"`
	Stage        *string `json:"stage"`
	ErrorCode    *string `json:"error_code"`
	ErrorMessage *string `json:"error_message"`
	StartedAt    *string `json:"started_at"`
	FinishedAt   *string `json:"finished_at"`
	CreatedAt    string  `json:"created_at"`
}

// Version 对应 analysis_versions 表（不含 extraction_json，列表用）。
type Version struct {
	ID               int64   `json:"id"`
	DocumentID       int64   `json:"document_id"`
	VersionNo        int     `json:"version_no"`
	ParentVersionID  *int64  `json:"parent_version_id"`
	Source           string  `json:"source"`
	Note             *string `json:"note"`
	Provider         *string `json:"provider"`
	ModelName        *string `json:"model_name"`
	PromptVersion    *string `json:"prompt_version"`
	InputChars       *int    `json:"input_chars"`
	PromptTokens     *int    `json:"prompt_tokens"`
	CompletionTokens *int    `json:"completion_tokens"`
	ElapsedMS        *int    `json:"elapsed_ms"`
	IsCurrent        bool    `json:"is_current"`
	CreatedAt        string  `json:"created_at"`
}

// Diagram 对应 diagrams 表。
type Diagram struct {
	ID            int64  `json:"id"`
	VersionID     int64  `json:"version_id"`
	Type          string `json:"diagram_type"`
	Key           string `json:"diagram_key"`
	Title         string `json:"title"`
	MermaidSource string `json:"mermaid_source"`
	NodeMapJSON   string `json:"node_map_json"`
	OrderIndex    int    `json:"order_index"`
}

// Setting 对应 app_settings 表。
type Setting struct {
	Key    string `json:"key"`
	Value  string `json:"value"`
	Secret bool   `json:"is_secret"`
}

func nullableInt(n *int) sql.NullInt64 {
	if n == nil {
		return sql.NullInt64{}
	}
	return sql.NullInt64{Int64: int64(*n), Valid: true}
}

func nullableStr(s *string) sql.NullString {
	if s == nil {
		return sql.NullString{}
	}
	return sql.NullString{String: *s, Valid: true}
}

func intPtr(n sql.NullInt64) *int {
	if !n.Valid {
		return nil
	}
	v := int(n.Int64)
	return &v
}

func strPtr(s sql.NullString) *string {
	if !s.Valid {
		return nil
	}
	v := s.String
	return &v
}