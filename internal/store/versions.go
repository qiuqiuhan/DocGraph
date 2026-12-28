package store

import "database/sql"

const versionColumns = `id, document_id, version_no, parent_version_id, source, note, provider, model_name,
	prompt_version, input_chars, prompt_tokens, completion_tokens, elapsed_ms, is_current, created_at`

func scanVersion(sc interface{ Scan(...any) error }) (*Version, error) {
	var v Version
	var parent, inputChars, promptTok, compTok, elapsed sql.NullInt64
	var note, provider, model, promptVer sql.NullString
	var isCurrent int
	err := sc.Scan(&v.ID, &v.DocumentID, &v.VersionNo, &parent, &v.Source, &note, &provider, &model,
		&promptVer, &inputChars, &promptTok, &compTok, &elapsed, &isCurrent, &v.CreatedAt)
	if errorsIsNoRows(err) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if parent.Valid {
		id := parent.Int64
		v.ParentVersionID = &id
	}
	v.Note, v.Provider, v.ModelName, v.PromptVersion = strPtr(note), strPtr(provider), strPtr(model), strPtr(promptVer)
	v.InputChars, v.PromptTokens, v.CompletionTokens, v.ElapsedMS = intPtr(inputChars), intPtr(promptTok), intPtr(compTok), intPtr(elapsed)
	v.IsCurrent = isCurrent == 1
	return &v, nil
}

func (s *Store) ListVersions(docID int64) ([]Version, error) {
	rows, err := s.DB.Query(`SELECT `+versionColumns+` FROM analysis_versions WHERE document_id=? ORDER BY version_no DESC`, docID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Version{}
	for rows.Next() {
		v, err := scanVersion(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *v)
	}
	return out, rows.Err()
}

func (s *Store) GetVersion(id int64) (*Version, error) {
	return scanVersion(s.DB.QueryRow(`SELECT `+versionColumns+` FROM analysis_versions WHERE id=?`, id))
}

func (s *Store) GetVersionExtraction(id int64) (*Version, string, error) {
	v, err := s.GetVersion(id)
	if err != nil {
		return nil, "", err
	}
	var body string
	if err := s.DB.QueryRow(`SELECT extraction_json FROM analysis_versions WHERE id=?`, id).Scan(&body); err != nil {
		return nil, "", err
	}
	return v, body, nil
}

func (s *Store) CurrentVersion(docID int64) (*Version, error) {
	v, err := scanVersion(s.DB.QueryRow(`SELECT `+versionColumns+` FROM analysis_versions
		WHERE document_id=? AND is_current=1`, docID))
	if err == ErrNotFound {
		return nil, nil
	}
	return v, err
}

// CreateVersion 在事务内分配版本号、写版本与图表，并切换 current 指针。
func (s *Store) CreateVersion(v *Version, extractionJSON string, diagrams []Diagram) error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var maxNo sql.NullInt64
	if err := tx.QueryRow(`SELECT MAX(version_no) FROM analysis_versions WHERE document_id=?`, v.DocumentID).Scan(&maxNo); err != nil {
		return err
	}
	v.VersionNo = 1
	if maxNo.Valid {
		v.VersionNo = int(maxNo.Int64) + 1
	}

	res, err := tx.Exec(`INSERT INTO analysis_versions
		(document_id, version_no, parent_version_id, source, note, provider, model_name, prompt_version,
		 input_chars, prompt_tokens, completion_tokens, elapsed_ms, extraction_json, is_current, created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,?)`,
		v.DocumentID, v.VersionNo, nullableInt64(v.ParentVersionID), v.Source, nullableStr(v.Note),
		nullableStr(v.Provider), nullableStr(v.ModelName), nullableStr(v.PromptVersion),
		nullableInt(v.InputChars), nullableInt(v.PromptTokens), nullableInt(v.CompletionTokens), nullableInt(v.ElapsedMS),
		extractionJSON, nowISO())
	if err != nil {
		return err
	}
	v.ID, err = res.LastInsertId()
	if err != nil {
		return err
	}
	v.CreatedAt = nowISO()

	for i := range diagrams {
		d := &diagrams[i]
		if _, err := tx.Exec(`INSERT INTO diagrams
			(version_id, diagram_type, diagram_key, title, mermaid_source, node_map_json, order_index)
			VALUES (?,?,?,?,?,?,?)`,
			v.ID, d.Type, d.Key, d.Title, d.MermaidSource, d.NodeMapJSON, d.OrderIndex); err != nil {
			return err
		}
	}

	if _, err := tx.Exec(`UPDATE analysis_versions SET is_current=0 WHERE document_id=?`, v.DocumentID); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE analysis_versions SET is_current=1 WHERE id=?`, v.ID); err != nil {
		return err
	}
	v.IsCurrent = true
	return tx.Commit()
}

func (s *Store) SetCurrentVersion(docID, versionID int64) error {
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE analysis_versions SET is_current=0 WHERE document_id=?`, docID); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE analysis_versions SET is_current=1 WHERE id=? AND document_id=?`, versionID, docID); err != nil {
		return err
	}
	return tx.Commit()
}

// DeleteVersion 删除一个版本，图表随外键级联删除；子版本的 parent_version_id 置空。
func (s *Store) DeleteVersion(id int64) error {
	// 子版本里的 parent_version_id 由外键 ON DELETE SET NULL 处理
	_, err := s.DB.Exec(`DELETE FROM analysis_versions WHERE id=?`, id)
	return err
}

func (s *Store) ListDiagrams(versionID int64) ([]Diagram, error) {
	rows, err := s.DB.Query(`SELECT id, version_id, diagram_type, diagram_key, title, mermaid_source, node_map_json, order_index
		FROM diagrams WHERE version_id=? ORDER BY order_index, id`, versionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Diagram{}
	for rows.Next() {
		var d Diagram
		if err := rows.Scan(&d.ID, &d.VersionID, &d.Type, &d.Key, &d.Title, &d.MermaidSource, &d.NodeMapJSON, &d.OrderIndex); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *Store) UpdateDiagramSource(diagramID int64, source string) error {
	_, err := s.DB.Exec(`UPDATE diagrams SET mermaid_source=? WHERE id=?`, source, diagramID)
	return err
}

func nullableInt64(n *int64) any {
	if n == nil {
		return nil
	}
	return *n
}