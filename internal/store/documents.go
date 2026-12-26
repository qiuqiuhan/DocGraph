package store

import (
	"database/sql"
	"errors"
)

func (s *Store) CreateDocument(d *Document) error {
	now := nowISO()
	res, err := s.DB.Exec(`INSERT INTO documents
		(file_name, stored_path, ext, size_bytes, sha256, page_count, char_count, status, last_error, created_at, updated_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
		d.FileName, d.StoredPath, d.Ext, d.SizeBytes, d.SHA256,
		nullableInt(d.PageCount), nullableInt(d.CharCount), d.Status, nullableStr(d.LastError), now, now)
	if err != nil {
		return err
	}
	d.ID, err = res.LastInsertId()
	d.CreatedAt, d.UpdatedAt = now, now
	return err
}

const docColumns = `id, file_name, stored_path, ext, size_bytes, sha256, page_count, char_count, status, last_error, created_at, updated_at`

func scanDocument(sc interface{ Scan(...any) error }) (*Document, error) {
	var d Document
	var pageCount, charCount sql.NullInt64
	var lastErr sql.NullString
	err := sc.Scan(&d.ID, &d.FileName, &d.StoredPath, &d.Ext, &d.SizeBytes, &d.SHA256,
		&pageCount, &charCount, &d.Status, &lastErr, &d.CreatedAt, &d.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	d.PageCount = intPtr(pageCount)
	d.CharCount = intPtr(charCount)
	d.LastError = strPtr(lastErr)
	return &d, nil
}

func (s *Store) ListDocuments(status string) ([]Document, error) {
	q := `SELECT ` + docColumns + ` FROM documents`
	args := []any{}
	if status != "" {
		q += ` WHERE status = ?`
		args = append(args, status)
	}
	q += ` ORDER BY created_at DESC, id DESC`
	rows, err := s.DB.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []Document{}
	for rows.Next() {
		d, err := scanDocument(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *d)
	}
	return out, rows.Err()
}

func (s *Store) GetDocument(id int64) (*Document, error) {
	row := s.DB.QueryRow(`SELECT `+docColumns+` FROM documents WHERE id = ?`, id)
	return scanDocument(row)
}

func (s *Store) FindDocumentBySHA(sha string) (*Document, error) {
	row := s.DB.QueryRow(`SELECT `+docColumns+` FROM documents WHERE sha256 = ?`, sha)
	d, err := scanDocument(row)
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	return d, err
}

// UpdateDocStatus 更新状态；page/char/lastErr 传 nil 表示保持原值。
func (s *Store) UpdateDocStatus(id int64, status string, pageCount, charCount *int, lastErr *string) error {
	_, err := s.DB.Exec(`UPDATE documents SET
			status = ?,
			page_count = COALESCE(?, page_count),
			char_count = COALESCE(?, char_count),
			last_error = ?,
			updated_at = ?
		WHERE id = ?`,
		status, nullableInt(pageCount), nullableInt(charCount), nullableStr(lastErr), nowISO(), id)
	return err
}

// DeleteDocument 删除记录并返回物理文件路径，由调用方删除文件。
func (s *Store) DeleteDocument(id int64) (string, error) {
	d, err := s.GetDocument(id)
	if err != nil {
		return "", err
	}
	if _, err := s.DB.Exec(`DELETE FROM documents WHERE id = ?`, id); err != nil {
		return "", err
	}
	return d.StoredPath, nil
}

func (s *Store) CountDocuments() (int, error) {
	var n int
	err := s.DB.QueryRow(`SELECT COUNT(*) FROM documents`).Scan(&n)
	return n, err
}