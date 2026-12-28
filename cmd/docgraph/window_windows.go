//go:build windows

package main

import (
	"fmt"
	"log"
	"os"
	"os/signal"
	"runtime"
	"syscall"
	"unsafe"

	webview2 "github.com/jchv/go-webview2"
	"github.com/jchv/go-webview2/webviewloader"
)

// openWindow 创建一个 WebView2 原生窗口加载 url，阻塞到窗口被关闭为止。
// 返回 false 表示没能创建窗口（例如系统缺少 WebView2 运行时），由调用方回退到浏览器。
func openWindow(title, url, dataPath string) bool {
	// 先确认系统装了 WebView2 运行时：直接 New 的话窗口已经建出来了，Embed 失败会留一个白窗
	if v, err := webviewloader.GetInstalledVersion(); err != nil || v == "" {
		log.Printf("未检测到 WebView2 运行时（version=%q err=%v）", v, err)
		return false
	}

	// WebView2 的窗口和消息循环必须待在同一个 OS 线程上，Go 的 goroutine 会漂移
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	w := webview2.NewWithOptions(webview2.WebViewOptions{
		DataPath:  dataPath,
		AutoFocus: true,
		WindowOptions: webview2.WindowOptions{
			Title:  title,
			Width:  1440,
			Height: 900,
			IconId: 1, // cmd/docgraph/rsrc_*_amd64.syso 里的图标资源 ID
			Center: true,
		},
	})
	if w == nil {
		return false
	}
	defer w.Destroy()

	w.SetSize(1024, 700, webview2.HintMin)
	w.Navigate(url)

	// 控制台版构建里 Ctrl+C 也要能关掉窗口；GUI 版收不到这个信号，挂着无副作用
	go func() {
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, os.Interrupt, syscall.SIGTERM)
		<-ch
		w.Dispatch(func() { w.Destroy() })
	}()

	w.Run()
	return true
}

// messageBox 弹一个系统原生错误框。GUI 版没有控制台，启动失败必须能看见原因。
func messageBox(title, text string) {
	proc := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")
	t, err1 := syscall.UTF16PtrFromString(text)
	c, err2 := syscall.UTF16PtrFromString(title)
	if err1 != nil || err2 != nil {
		return
	}
	const mbIconError = 0x00000010
	_, _, _ = proc.Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), mbIconError)
}

// fatal 记日志、弹框，然后退出。
func fatal(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	log.Print(msg)
	messageBox("DocGraph 启动失败", msg+"\n\n完整日志见 data\\logs\\docgraph.log")
	os.Exit(1)
}