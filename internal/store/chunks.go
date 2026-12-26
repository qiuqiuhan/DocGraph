package store

import (
	"database/sql"
	"fmt"
	"strings"
)

// ChunkInput 是写入切片时的入参（chunk_id 由数据库自增后回填）。
type ChunkInput struct {
	OrderIndex   int
	SectionTitle string
	SectionPath  string
	Level        int
	PageNo       int
	CharStart    int
	CharEnd      int
	Content      string
}

// ReplaceChunks 清空并重写某文档的全部切片，同一事务内完成。
func (s *Store) ReplaceChunks(docID int64, list []ChunkInput) error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, err := tx.Exec(`DELETE FROM document_chunks WHERE document_id = ?`, docID); err != nil {
		return err
	}
	ins, err := tx.Prepare(`INSERT INTO document_chunks
		(chunk_id, document_id, order_index, section_title, section_path, level, page_no, char_start, char_end, content, created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer ins.Close()
	upd, err := tx.Prepare(`UPDATE document_chunks SET chunk_id = ? WHERE id = ?`)
	if err != nil {
		return err
	}
	defer upd.Close()

	now := nowISO()
	for _, c := range list {
		var page any
		if c.PageNo > 0 {
			page = c.PageNo
		}
		res, err := ins.Exec("", docID, c.OrderIndex, c.SectionTitle, c.SectionPath, c.Level, page,
			c.CharStart, c.CharEnd, c.Content, now)
		if err != nil {
			return err
		}
		id, err := res.LastInsertId()
		if err != nil {
			return err
		}
		if _, err := upd.Exec(fmt.Sprintf("c-%06d", id), id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

const chunkColumns = `chunk_id, document_id, order_index, section_title, section_path, level, page_no, char_start, char_end, content`

func scanChunk(sc interface{ Scan(...any) error }) (*Chunk, error) {
	var c Chunk
	var title, path sql.NullString
	var page sql.NullInt64
	err := sc.Scan(&c.ChunkID, &c.DocumentID, &c.OrderIndex, &title, &path, &c.Level, &page,
		&c.CharStart, &c.CharEnd, &c.Content)
	if errorsIsNoRows(err) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	c.SectionTitle = strPtr(title)
	c.SectionPath = strPtr(path)
	c.PageNo = intPtr(page)
	return &c, nil
}

// ChunksByIDs 按 chunk_id 批量取切片，限定在某文档内，保持传入顺序。
func (s *Store) ChunksByIDs(docID int64, ids []string) ([]Chunk, error) {
	if len(ids) == 0 {
		return []Chunk{}, nil
	}
	placeholders := make([]string, len(ids))
	args := make([]any, 0, len(ids)+1)
	args = append(args, docID)
	for i, id := range ids {
		placeholders[i] = "?"
		args = append(args, id)
	}
	q := `SELECT ` + chunkColumns + ` FROM document_chunks WHERE document_id = ? AND chunk_id IN (` + strings.Join(placeholders, ",") + `)`
	rows, err := s.DB.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	byID := map[string]Chunk{}
	for rows.Next() {
		c, err := scanChunk(rows)
		if err != nil {
			return nil, err
		}
		byID[c.ChunkID] = *c
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]Chunk, 0, len(ids))
	for _, id := range ids {
		if c, ok := byID[id]; ok {
			out = append(out, c)
		}
	}
	return out, nil
}

func (s *Store) ListChunks(docID int64) ([]Chunk, error) {
	rows, err := s.DB.Query(`SELECT `+chunkColumns+` FROM document_chunks WHERE document_id = ? ORDER BY order_index`, docID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Chunk{}
	for rows.Next() {
		c, err := scanChunk(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *c)
	}
	return out, rows.Err()
}

func (s *Store) CountChunks(docID int64) (int, error) {
	var n int
	err := s.DB.QueryRow(`SELECT COUNT(*) FROM document_chunks WHERE document_id = ?`, docID).Scan(&n)
	return n, err
}