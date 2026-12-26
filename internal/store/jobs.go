package store

import (
	"database/sql"
	"errors"
)

func errorsIsNoRows(err error) bool { return errors.Is(err, sql.ErrNoRows) }

func (s *Store) CreateJob(docID int64, jobType string) (int64, error) {
	res, err := s.DB.Exec(`INSERT INTO analysis_jobs (document_id, job_type, status, attempt, progress, created_at)
		VALUES (?,?,'queued',1,0,?)`, docID, jobType, nowISO())
	if err != nil {
		if isUniqueViolation(err) {
			return 0, ErrActiveJob
		}
		return 0, err
	}
	return res.LastInsertId()
}

// CreateRetryJob 为重试创建任务，attempt 沿用上一次的次数 +1。
func (s *Store) CreateRetryJob(docID int64, jobType string) (int64, error) {
	var lastAttempt sql.NullInt64
	_ = s.DB.QueryRow(`SELECT MAX(attempt) FROM analysis_jobs WHERE document_id=? AND job_type=?`,
		docID, jobType).Scan(&lastAttempt)
	attempt := 1
	if lastAttempt.Valid {
		attempt = int(lastAttempt.Int64) + 1
	}
	res, err := s.DB.Exec(`INSERT INTO analysis_jobs (document_id, job_type, status, attempt, progress, created_at)
		VALUES (?,?,'queued',?,0,?)`, docID, jobType, attempt, nowISO())
	if err != nil {
		if isUniqueViolation(err) {
			return 0, ErrActiveJob
		}
		return 0, err
	}
	return res.LastInsertId()
}

func (s *Store) StartJob(id int64) error {
	_, err := s.DB.Exec(`UPDATE analysis_jobs SET status='running', started_at=?, progress=0 WHERE id=?`, nowISO(), id)
	return err
}

func (s *Store) UpdateJobProgress(id int64, progress int, stage string) error {
	_, err := s.DB.Exec(`UPDATE analysis_jobs SET progress=?, stage=? WHERE id=?`, progress, stage, id)
	return err
}

func (s *Store) FinishJob(id int64, code, message string, progress int) error {
	status := "succeeded"
	if code != "" {
		status = "failed"
	}
	_, err := s.DB.Exec(`UPDATE analysis_jobs SET status=?, progress=?, error_code=?, error_message=?, finished_at=? WHERE id=?`,
		status, progress, nullIfEmpty(code), nullIfEmpty(message), nowISO(), id)
	return err
}

func nullIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

const jobColumns = `id, document_id, job_type, status, attempt, progress, stage, error_code, error_message, started_at, finished_at, created_at`

func scanJob(sc interface{ Scan(...any) error }) (*Job, error) {
	var j Job
	var stage, code, msg, started, finished sql.NullString
	err := sc.Scan(&j.ID, &j.DocumentID, &j.JobType, &j.Status, &j.Attempt, &j.Progress,
		&stage, &code, &msg, &started, &finished, &j.CreatedAt)
	if errorsIsNoRows(err) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	j.Stage, j.ErrorCode, j.ErrorMessage = strPtr(stage), strPtr(code), strPtr(msg)
	j.StartedAt, j.FinishedAt = strPtr(started), strPtr(finished)
	return &j, nil
}

func (s *Store) GetJob(id int64) (*Job, error) {
	return scanJob(s.DB.QueryRow(`SELECT `+jobColumns+` FROM analysis_jobs WHERE id=?`, id))
}

func (s *Store) ListJobs(docID int64) ([]Job, error) {
	rows, err := s.DB.Query(`SELECT `+jobColumns+` FROM analysis_jobs WHERE document_id=? ORDER BY id DESC`, docID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Job{}
	for rows.Next() {
		j, err := scanJob(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *j)
	}
	return out, rows.Err()
}

func (s *Store) LatestJob(docID int64, jobType string) (*Job, error) {
	j, err := scanJob(s.DB.QueryRow(`SELECT `+jobColumns+` FROM analysis_jobs
		WHERE document_id=? AND job_type=? ORDER BY id DESC LIMIT 1`, docID, jobType))
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	return j, err
}

// LatestAnyJob 返回该文档最新的一条任务（解析或分析），用于前端展示进度。
func (s *Store) LatestAnyJob(docID int64) (*Job, error) {
	j, err := scanJob(s.DB.QueryRow(`SELECT `+jobColumns+` FROM analysis_jobs
		WHERE document_id=? ORDER BY id DESC LIMIT 1`, docID))
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	return j, err
}

func isUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return contains(msg, "UNIQUE constraint failed") || contains(msg, "constraint failed: UNIQUE")
}

func contains(s, sub string) bool {
	return len(sub) == 0 || (len(s) >= len(sub) && indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}