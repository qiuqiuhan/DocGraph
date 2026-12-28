package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"docgraph/internal/api"
	"docgraph/internal/app"
	"docgraph/internal/config"
	"docgraph/internal/store"
	"docgraph/web"
)

var version = "1.1.0-m1"

type runtimeInfo struct {
	Port      int    `json:"port"`
	PID       int    `json:"pid"`
	StartedAt string `json:"started_at"`
}

func main() {
	noBrowser := flag.Bool("no-browser", false, "启动后不自动打开浏览器")
	portFlag := flag.Int("port", 0, "指定端口（默认 8765 起自动探测）")
	flag.Parse()

	cfg, err := config.Resolve()
	if err != nil {
		log.Fatalf("初始化目录失败: %v", err)
	}
	setupLog(cfg)

	runtimePath := filepath.Join(cfg.DataDir, "runtime.json")
	if port, alive := runningInstance(runtimePath); alive {
		log.Printf("检测到已运行实例（端口 %d），直接打开界面", port)
		if !*noBrowser {
			openBrowser(port)
		}
		return
	}

	st, err := store.Open(cfg.DBPath)
	if err != nil {
		log.Fatalf("打开数据库失败: %v", err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		log.Fatalf("数据库迁移失败: %v", err)
	}
	if err := st.FailInterrupted(); err != nil {
		log.Printf("清理上次中断任务失败: %v", err)
	}
	if err := st.MigrateSecrets(); err != nil {
		log.Printf("密钥加密迁移失败（不影响启动）: %v", err)
	}

	application := app.New(st, cfg)

	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		log.Fatalf("内嵌资源不可用: %v", err)
	}
	router := api.NewRouter(&api.Handler{App: application, Version: version}, dist)

	ln, port, err := listen(*portFlag)
	if err != nil {
		log.Fatalf("端口监听失败: %v", err)
	}

	info := runtimeInfo{Port: port, PID: os.Getpid(), StartedAt: time.Now().Format(time.RFC3339)}
	if b, err := json.Marshal(info); err == nil {
		_ = os.WriteFile(runtimePath, b, 0o644)
	}

	srv := &http.Server{Handler: router, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		log.Printf("DocGraph %s 已启动: http://127.0.0.1:%d", version, port)
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("HTTP 服务异常: %v", err)
		}
	}()

	if !*noBrowser {
		openBrowser(port)
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop

	log.Println("正在退出…")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
	// 先让 App 收尾：取消进行中的模型调用、把排队/运行中的任务标失败，再关队列。
	// 只调 Queue.Stop 的话，缓冲里排队的任务会被一个个执行完，窗口迟迟关不掉。
	application.Shutdown(5 * time.Second)
	_ = os.Remove(runtimePath)
	_, _ = st.DB.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
}

// runningInstance 读取 runtime.json 并健康检查，判断是否已有实例在跑。
func runningInstance(path string) (int, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	var info runtimeInfo
	if err := json.Unmarshal(b, &info); err != nil || info.Port == 0 {
		return 0, false
	}
	client := &http.Client{Timeout: 800 * time.Millisecond}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/api/health", info.Port))
	if err != nil {
		return 0, false
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, resp.Body)
	return info.Port, resp.StatusCode == http.StatusOK
}

func listen(fixed int) (net.Listener, int, error) {
	if fixed > 0 {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", fixed))
		return ln, fixed, err
	}
	for p := 8765; p <= 8795; p++ {
		ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", p))
		if err == nil {
			return ln, p, nil
		}
	}
	return nil, 0, errors.New("8765-8795 端口均被占用")
}

func openBrowser(port int) {
	url := fmt.Sprintf("http://127.0.0.1:%d", port)
	if err := exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start(); err != nil {
		log.Printf("自动打开浏览器失败，请手动访问 %s", url)
	}
}

func setupLog(cfg *config.Config) {
	path := filepath.Join(cfg.LogsDir, "docgraph.log")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		log.Printf("日志文件不可写: %v", err)
		return
	}
	log.SetOutput(io.MultiWriter(os.Stdout, f))
	log.SetFlags(log.LstdFlags)
	log.Printf("---- 启动 pid=%d ----", os.Getpid())
}