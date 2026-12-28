package app

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"docgraph/internal/config"
	"docgraph/internal/store"
)

// 退出时正在等模型返回：Shutdown 必须能打断这次调用并很快返回，
// 而不是陪着 HTTP 请求一直等下去（这就是用户反馈的「关窗口卡住」）。
func TestShutdownCancelsRunningAnalyze(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 一直不返回，直到测试结束或请求被取消
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	defer srv.Close()
	defer close(release)

	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "docgraph.db"))
	if err != nil {
		t.Fatalf("打开数据库失败: %v", err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatalf("迁移失败: %v", err)
	}
	if err := st.SetSettings(map[string]string{
		store.KeyProvider:        "deepseek",
		store.KeyDeepSeekBaseURL: srv.URL,
		store.KeyDeepSeekAPIKey:  "test-key-not-real",
		store.KeyDeepSeekModel:   "stub",
	}); err != nil {
		t.Fatalf("写设置失败: %v", err)
	}

	doc := &store.Document{
		FileName: "t.md", StoredPath: filepath.Join(dir, "t.md"), Ext: "md",
		SizeBytes: 10, SHA256: "abc", Status: "parsed",
	}
	if err := st.CreateDocument(doc); err != nil {
		t.Fatalf("建文档失败: %v", err)
	}
	if err := st.ReplaceChunks(doc.ID, []store.ChunkInput{
		{OrderIndex: 1, Content: "需求正文一段", CharStart: 0, CharEnd: 6},
	}); err != nil {
		t.Fatalf("写切片失败: %v", err)
	}

	cfg := &config.Config{Root: dir, DataDir: dir, FilesDir: dir, LogsDir: dir, DBPath: filepath.Join(dir, "docgraph.db")}
	a := New(st, cfg)

	jobID, err := a.SubmitAnalyze(doc.ID)
	if err != nil {
		t.Fatalf("提交分析失败: %v", err)
	}

	// 等 worker 真正进入模型调用
	deadline := time.Now().Add(5 * time.Second)
	for {
		if j, _ := st.GetJob(jobID); j != nil && j.Status == "running" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("任务没有进入 running")
		}
		time.Sleep(50 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)

	begin := time.Now()
	a.Shutdown(3 * time.Second)
	elapsed := time.Since(begin)
	if elapsed > 8*time.Second {
		t.Fatalf("Shutdown 用了 %s，没有及时返回", elapsed)
	}

	// 退出后任务与文档都不能停在「运行中/分析中」
	if j, _ := st.GetJob(jobID); j != nil && (j.Status == "running" || j.Status == "queued") {
		t.Fatalf("退出后任务仍是 %s", j.Status)
	}
	if d, _ := st.GetDocument(doc.ID); d != nil && d.Status == "analyzing" {
		t.Fatal("退出后文档仍停在 analyzing")
	}
}

// 启动清理：uploaded 状态的文档也要收成 failed，否则它会永远停在「待解析」。
func TestFailInterruptedClearsUploaded(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "docgraph.db"))
	if err != nil {
		t.Fatalf("打开数据库失败: %v", err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatalf("迁移失败: %v", err)
	}
	doc := &store.Document{
		FileName: "t.md", StoredPath: filepath.Join(dir, "t.md"), Ext: "md",
		SizeBytes: 1, SHA256: "zzz", Status: "uploaded",
	}
	if err := st.CreateDocument(doc); err != nil {
		t.Fatalf("建文档失败: %v", err)
	}
	if err := st.FailInterrupted(); err != nil {
		t.Fatalf("FailInterrupted 失败: %v", err)
	}
	d, _ := st.GetDocument(doc.ID)
	if d.Status != "failed" {
		t.Fatalf("uploaded 文档没被收成 failed，仍是 %s", d.Status)
	}
}