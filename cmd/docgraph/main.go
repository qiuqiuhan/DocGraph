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
	noUI := flag.Bool("no-browser", false, "启动后不打开任何界面，只在后台提供本地服务")
	useBrowser := flag.Bool("browser", false, "用系统默认浏览器打开界面，不使用内置窗口")
	portFlag := flag.Int("port", 0, "指定端口（默认 8765 起自动探测）")
	flag.Parse()

	cfg, err := config.Resolve()
	if err != nil {
		fatal("初始化目录失败: %v", err)
	}
	setupLog(cfg)

	runtimePath := filepath.Join(cfg.DataDir, "runtime.json")
	if port, alive := runningInstance(runtimePath); alive {
		log.Printf("检测到已运行实例（端口 %d），直接打开界面", port)
		if !*noUI {
			if *useBrowser {
				openBrowser(port)
			} else {
				openDesktop(port, cfg)
			}
		}
		return
	}

	st, err := store.Open(cfg.DBPath)
	if err != nil {
		fatal("打开数据库失败: %v", err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		fatal("数据库迁移失败: %v", err)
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
		fatal("内嵌资源不可用: %v", err)
	}
	router := api.NewRouter(&api.Handler{App: application, Version: version}, dist)

	ln, port, err := listen(*portFlag)
	if err != nil {
		fatal("端口监听失败: %v（8765-8795 都被占用，可用 -port 指定其它端口）", err)
	}

	info := runtimeInfo{Port: port, PID: os.Getpid(), StartedAt: time.Now().Format(time.RFC3339)}
	if b, err := json.Marshal(info); err == nil {
		_ = os.WriteFile(runtimePath, b, 0o644)
	}

	srv := &http.Server{Handler: router, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		log.Printf("DocGraph %s 已启动: http://127.0.0.1:%d", version, port)
		if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			fatal("HTTP 服务异常: %v", err)
		}
	}()

	// 收尾：先关 HTTP，再让 App 取消进行中的模型调用、把排队/运行中的任务标失败，最后清 runtime.json。
	stop := func() {
		log.Println("正在退出…")
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
		application.Shutdown(5 * time.Second)
		_ = os.Remove(runtimePath)
		_, _ = st.DB.Exec("PRAGMA wal_checkpoint(TRUNCATE)")
	}

	windowClosed := false
	if !*noUI {
		if *useBrowser {
			openBrowser(port)
		} else {
			// 内置窗口会一直阻塞到用户关掉它
			windowClosed = openDesktop(port, cfg)
		}
	}
	if windowClosed {
		stop()
		return
	}

	// 没有窗口（-no-browser / -browser / 窗口创建失败已回退浏览器）：等 Ctrl+C 或 SIGTERM
	stopCh := make(chan os.Signal, 1)
	signal.Notify(stopCh, os.Interrupt, syscall.SIGTERM)
	<-stopCh
	stop()
}

// openDesktop 用内置的 WebView2 原生窗口打开界面，阻塞到窗口关闭为止。
// 返回 true 表示窗口被正常打开并已关闭；false 表示窗口不可用，已经回退到系统浏览器。
func openDesktop(port int, cfg *config.Config) bool {
	url := fmt.Sprintf("http://127.0.0.1:%d", port)
	dataPath := filepath.Join(cfg.DataDir, "webview2")
	if openWindow("DocGraph 轻量版 "+version, url, dataPath) {
		return true
	}
	log.Printf("内置窗口不可用（可能缺少 WebView2 运行时），改用系统浏览器打开 %s", url)
	openBrowser(port)
	return false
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
	// GUI 版没有控制台，写 os.Stdout 会报错；用 fanout 忽略单个目标的错误，保证文件一定写到
	log.SetOutput(fanout{os.Stdout, f})
	log.SetFlags(log.LstdFlags)
	log.Printf("---- 启动 pid=%d ----", os.Getpid())
}

// fanout 把日志同时写给多个目标，任一目标失败（例如 GUI 进程没有 stdout）不影响其它目标。
type fanout []io.Writer

func (w fanout) Write(p []byte) (int, error) {
	for _, dst := range w {
		_, _ = dst.Write(p)
	}
	return len(p), nil
}